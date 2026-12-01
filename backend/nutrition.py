"""Food diary maths: daily targets and the day/week/month/year summaries.

Pure functions (no database, no web) so they are easy to test. Everything is stored in metric
(kg, cm, ml); the app converts for display."""
from collections import defaultdict
from datetime import date, timedelta

MIN_KCAL = 1200            # no plan, suggested or typed, goes below this
ADULT_AGE = 18             # under this: maintain only, no weight-loss or gain plans
ACTIVITY = {"sedentary": 1.2, "light": 1.375, "moderate": 1.55, "active": 1.725, "very": 1.9}
# protein / carbs / fat as a share of calories
SPLITS = {"lose": (0.30, 0.40, 0.30), "maintain": (0.25, 0.45, 0.30), "gain": (0.25, 0.50, 0.25)}
KCAL_PER_KG = 7700         # roughly what a kilo of body weight is worth
MEALS = ("breakfast", "lunch", "dinner", "snack")


def age_of(birth_year: int | None, today: date | None = None) -> int | None:
    if not birth_year:
        return None
    return (today or date.today()).year - int(birth_year)


def bmr(sex: str | None, weight_kg: float, height_cm: float, age: int) -> float:
    """Mifflin-St Jeor: calories the body burns at rest."""
    base = 10 * weight_kg + 6.25 * height_cm - 5 * age
    return base + (5 if sex == "male" else -161 if sex == "female" else -78)


def effective_goal(goal: str | None, age: int | None) -> str:
    """Children and teens only ever get a "maintain" plan."""
    if goal not in SPLITS:
        goal = "maintain"
    if age is not None and age < ADULT_AGE:
        return "maintain"
    return goal


def suggest_targets(*, sex, birth_year, height_cm, weight_kg, activity, goal, pace_kg_week,
                    today: date | None = None) -> dict:
    """The plan worked out from the person's body and goal. Raises ValueError when something is missing."""
    age = age_of(birth_year, today)
    if not (age and height_cm and weight_kg):
        raise ValueError("Age, height and weight are needed")
    goal = effective_goal(goal, age)
    tdee = bmr(sex, weight_kg, height_cm, age) * ACTIVITY.get(activity or "light", 1.375)
    pace = min(max(float(pace_kg_week or 0.5), 0.1), 1.0)
    if goal == "lose":
        kcal = tdee - pace * KCAL_PER_KG / 7
    elif goal == "gain":
        kcal = tdee + pace * KCAL_PER_KG / 7 * 0.6   # gaining takes a gentler push than losing
    else:
        kcal = tdee
    floored = kcal < MIN_KCAL
    kcal = max(int(round(kcal / 10.0)) * 10, MIN_KCAL)
    p, c, f = SPLITS[goal]
    water = int(round(min(max(weight_kg * 35, 1500), 3500) / 50.0)) * 50
    return {
        "goal": goal, "age": age, "maintenance_kcal": int(round(tdee)), "kcal_target": kcal,
        "protein_g": int(round(kcal * p / 4)), "carbs_g": int(round(kcal * c / 4)),
        "fat_g": int(round(kcal * f / 9)), "water_ml": water, "floored": floored,
    }


def sum_entries(entries) -> dict:
    out = {"kcal": 0.0, "protein": 0.0, "carbs": 0.0, "fat": 0.0, "fiber": 0.0, "sugar": 0.0}
    for e in entries:
        for k in out:
            out[k] += getattr(e, k, None) or 0
    return {k: round(v, 1) for k, v in out.items()}


def on_target(kcal: float, target: int | None) -> bool:
    """A day counts as on target when it lands between three quarters and 105% of the goal."""
    return bool(target) and 0.75 * target <= kcal <= 1.05 * target


# ---------------------------------------------------------------------------
def range_bounds(kind: str, end: date, first_day: date | None) -> tuple[date, date, str]:
    """(start, end, bucket) for week / month / year / all. Week and month show days, the rest months."""
    if kind == "week":
        return end - timedelta(days=6), end, "day"
    if kind == "month":
        return end - timedelta(days=29), end, "day"
    if kind == "year":
        y, m = end.year, end.month   # the last 12 calendar months, this one included
        return (date(y, 1, 1) if m == 12 else date(y - 1, m + 1, 1)), end, "month"
    start = first_day or end
    return start, end, "month"


def _month_start(d: date) -> date:
    return date(d.year, d.month, 1)


def _next_month(d: date) -> date:
    return date(d.year + (d.month == 12), 1 if d.month == 12 else d.month + 1, 1)


def build_stats(kind: str, end: date, food_by_day: dict, water_by_day: dict, weights: list,
                target: dict, first_day: date | None, burned_by_day: dict | None = None) -> dict:
    """Summaries for a range.

    food_by_day  {date: {"kcal","protein","carbs","fat",...}} — only days with something logged
    water_by_day {date: ml}
    weights      [(date, kg)] oldest first
    burned_by_day {date: active kcal from workouts}
    target       {"kcal","protein","carbs","fat","water"} (any may be None)
    """
    start, end, bucket = range_bounds(kind, end, first_day)
    days = [start + timedelta(days=i) for i in range((end - start).days + 1)]
    burned_by_day = burned_by_day or {}
    logged = [d for d in days if d in food_by_day]
    burn = lambda d: burned_by_day.get(d, 0.0)  # noqa: E731

    # Buckets: each day, or each calendar month (average of the days that were logged)
    buckets = []
    if bucket == "day":
        for d in days:
            f = food_by_day.get(d)
            buckets.append({"key": d.isoformat(), "label": d.isoformat(), "logged": bool(f),
                            "kcal": f["kcal"] if f else 0, "protein": f["protein"] if f else 0,
                            "carbs": f["carbs"] if f else 0, "fat": f["fat"] if f else 0,
                            "water_ml": water_by_day.get(d, 0), "days_logged": 1 if f else 0,
                            "burned": round(burn(d)), "net": round((f["kcal"] if f else 0) - burn(d))})
    else:
        cur = _month_start(start)
        while cur <= end:
            nxt = _next_month(cur)
            mdays = [d for d in logged if cur <= d < nxt]
            n = len(mdays)
            wdays = [water_by_day[d] for d in water_by_day if cur <= d < nxt and start <= d <= end]
            avg = lambda k: round(sum(food_by_day[d][k] for d in mdays) / n, 1) if n else 0
            buckets.append({"key": cur.isoformat(), "label": cur.isoformat(), "logged": n > 0,
                            "kcal": avg("kcal"), "protein": avg("protein"), "carbs": avg("carbs"), "fat": avg("fat"),
                            "water_ml": round(sum(wdays) / len(wdays)) if wdays else 0, "days_logged": n,
                            "burned": round(sum(burn(d) for d in mdays) / n) if n else 0,
                            "net": round(sum(food_by_day[d]["kcal"] - burn(d) for d in mdays) / n) if n else 0})
            cur = nxt

    n = len(logged)
    totals = {k: round(sum(food_by_day[d][k] for d in logged), 1) for k in ("kcal", "protein", "carbs", "fat")}
    avg_day = {k: round(v / n, 1) if n else 0 for k, v in totals.items()}
    macro_kcal = {"protein": avg_day["protein"] * 4, "carbs": avg_day["carbs"] * 4, "fat": avg_day["fat"] * 9}
    mk = sum(macro_kcal.values())
    split = {k: round(100 * v / mk) if mk else 0 for k, v in macro_kcal.items()}
    water_days = [d for d in days if d in water_by_day]
    kt = target.get("kcal")
    hit = [d for d in logged if on_target(food_by_day[d]["kcal"] - burn(d), kt)]   # net: workouts earn food back
    active = [d for d in days if burn(d) > 0]
    burned_total = round(sum(burn(d) for d in days))
    top = max(logged, key=lambda d: food_by_day[d]["kcal"], default=None)
    low = min(logged, key=lambda d: food_by_day[d]["kcal"], default=None)

    ws = [(d, kg) for d, kg in weights if start <= d <= end]
    weight = {
        "points": [{"day": d.isoformat(), "kg": kg} for d, kg in ws],
        "first": ws[0][1] if ws else None, "last": ws[-1][1] if ws else None,
        "change": round(ws[-1][1] - ws[0][1], 1) if len(ws) > 1 else None,
    }
    return {
        "range": kind, "bucket": bucket, "start": start.isoformat(), "end": end.isoformat(),
        "buckets": buckets, "target": target,
        "summary": {
            "days_in_range": len(days), "days_logged": n, "total": totals, "average": avg_day,
            "split_pct": split, "days_on_target": len(hit),
            "burned_total": burned_total, "active_days": len(active),
            "avg_burned": round(burned_total / len(active)) if active else 0,
            "avg_net": round(sum(food_by_day[d]["kcal"] - burn(d) for d in logged) / n) if n else 0,
            "avg_water_ml": round(sum(water_by_day[d] for d in water_days) / len(water_days)) if water_days else 0,
            "highest": {"day": top.isoformat(), "kcal": food_by_day[top]["kcal"]} if top else None,
            "lowest": {"day": low.isoformat(), "kcal": food_by_day[low]["kcal"]} if low else None,
        },
        "weight": weight,
    }


def streaks(logged_days: set, today: date) -> dict:
    """Days in a row with something logged. The current run still counts if today isn't logged yet."""
    cur = 0
    d = today if today in logged_days else today - timedelta(days=1)
    while d in logged_days:
        cur += 1
        d -= timedelta(days=1)
    best = run = 0
    prev = None
    for d in sorted(logged_days):
        run = run + 1 if prev and d - prev == timedelta(days=1) else 1
        best = max(best, run)
        prev = d
    return {"current": cur, "best": best}


# ---------------------------------------------------------------------------
# Health numbers Emerald quotes. Worked out here, never by the language model, so a small local
# model gives the same answers as the main one.
LB = 2.2046226
ALCOHOL = ("beer", "wine", "vodka", "whisk", "rum", "gin", "tequila", "cocktail", "margarita", "seltzer", "cider",
           "sake", "liquor", "bourbon", "brandy", "champagne", "prosecco", "mimosa", "sangria")


def bmi(weight_kg: float, height_cm: float) -> float:
    m = height_cm / 100
    return round(weight_kg / (m * m), 1)


def bmi_category(value: float) -> str:
    """Adult categories only (WHO). Children and teens are judged on age charts, not these cut-offs."""
    return ("underweight" if value < 18.5 else "in the healthy range" if value < 25
            else "overweight" if value < 30 else "in the obese range")


def healthy_weight_kg(height_cm: float) -> tuple[float, float]:
    """The adult weight range that gives a BMI of 18.5 to 24.9 at this height."""
    m = height_cm / 100
    return round(18.5 * m * m, 1), round(24.9 * m * m, 1)


def protein_range_g(weight_kg: float, activity: str | None) -> tuple[int, int]:
    """Grams a day: 0.8 g/kg is the baseline; active people and anyone losing weight do well nearer 1.2-1.6."""
    hi = 1.6 if activity in ("active", "very") else 1.2
    return int(round(weight_kg * 0.8)), int(round(weight_kg * hi))


def weeks_to_goal(weight_kg: float, goal_kg: float, pace_kg_week: float) -> float | None:
    pace = min(max(float(pace_kg_week or 0.5), 0.1), 1.0)
    if abs(weight_kg - goal_kg) < 0.1:
        return 0.0
    return round(abs(weight_kg - goal_kg) / pace, 1)


def heart_rate_zones(age: int) -> dict:
    mx = 220 - age
    return {"max": mx, "moderate": (round(mx * 0.5), round(mx * 0.7)), "vigorous": (round(mx * 0.7), round(mx * 0.85))}


def macro_kcal(protein: float, carbs: float, fat: float) -> float:
    return round((protein or 0) * 4 + (carbs or 0) * 4 + (fat or 0) * 9, 1)


def reconcile_kcal(name: str, kcal: float, protein: float, carbs: float, fat: float) -> float:
    """A model's calorie figure checked against its own macros (4/4/9 kcal per gram). When they disagree by more
    than a third, the macros win: small models slip on one number more often than on three. Drinks with alcohol
    keep their figure, since alcohol has calories the macros don't show."""
    m = macro_kcal(protein, carbs, fat)
    if m <= 0:
        return kcal
    if kcal <= 0:
        return round(m)
    if max(kcal, m) < 50 or any(w in (name or "").lower() for w in ALCOHOL):   # black coffee, a pickle: rounding noise
        return kcal
    if abs(kcal - m) / max(kcal, m) > 0.35:
        return round(m)
    return kcal
