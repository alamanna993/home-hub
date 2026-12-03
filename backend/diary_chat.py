"""The food diary through Emerald: tools for logging and asking, linking a Telegram chat to a
person, and the gentle reminders and weekly recap.

Whose diary a chat message belongs to is never taken from a name. The web app is the signed-in
person; Telegram counts only once that private chat has been linked from the person's own
signed-in session with a one-time code."""
import contextvars
import os
import re
import secrets
import time
from datetime import date, datetime, timedelta
from types import SimpleNamespace

from models import CustomWorkout, DiaryProfile, FastingSession, FoodEntry, User, WaterEntry, WeightEntry, WorkoutEntry
import nutrition as nu
from health_skills import HEALTH_NAMES, HEALTH_TOOLS

# ---------------------------------------------------------------------------
# Who is this chat message from?
_UID: contextvars.ContextVar[int | None] = contextvars.ContextVar("diary_uid", default=None)
ML = {"ml": 1.0, "milliliter": 1.0, "milliliters": 1.0, "oz": 29.5735, "ounce": 29.5735, "ounces": 29.5735,
      "cup": 236.6, "cups": 236.6, "glass": 236.6, "glasses": 236.6, "l": 1000.0, "liter": 1000.0, "liters": 1000.0,
      "litre": 1000.0, "litres": 1000.0, "bottle": 500.0, "bottles": 500.0}


def bind(uid: int | None) -> None:
    _UID.set(uid)


def current_uid() -> int | None:
    """The person at this chat. Inside Codex's tool bridge the id arrives in the environment."""
    v = _UID.get()
    if v:
        return v
    env = os.environ.get("HOMEHUB_DIARY_UID", "")
    return int(env) if env.isdigit() else None


def resolve_uid(db, user, via_key: bool, chat_id: int | None) -> int | None:
    if not via_key:
        return None if (user.account_kind or "person") == "service" else user.id   # a shared screen has no diary
    if chat_id and chat_id > 0:
        p = db.query(DiaryProfile).filter(DiaryProfile.telegram_chat_id == str(chat_id)).first()
        return p.user_id if p else None
    return None


# ---------------------------------------------------------------------------
# Linking a Telegram chat: the person asks for a code on the web, then sends it to the bot
_CODES: dict[str, tuple[int, float]] = {}
CODE_MINUTES = 15
LINK_RE = re.compile(r"^\s*link\s+(\d{6})\s*$", re.I)


def new_link_code(uid: int) -> str:
    now = time.time()
    for k in [k for k, (_, exp) in _CODES.items() if exp < now]:
        _CODES.pop(k, None)
    for k in [k for k, (u, _) in _CODES.items() if u == uid]:
        _CODES.pop(k, None)
    code = f"{secrets.randbelow(900000) + 100000}"
    _CODES[code] = (uid, now + CODE_MINUTES * 60)
    return code


def try_link(db, text: str, chat_id: int | None, source: str) -> str | None:
    """If this message is a link code, link the chat and say so. None when it isn't one."""
    m = LINK_RE.match(text or "")
    if not m:
        return None
    if not source.startswith("telegram:") or not chat_id:
        return "Linking is done from Telegram: send that code to me there."
    if chat_id < 0:
        return "For privacy, I only link a one-to-one chat, not a group. Open a private chat with me and send the code again."
    hit = _CODES.pop(m.group(1), None)
    if not hit or hit[1] < time.time():
        return "That code didn't work. Ask for a new one in the Food diary settings (they last 15 minutes)."
    p = db.query(DiaryProfile).filter(DiaryProfile.user_id == hit[0]).first()
    if not p:
        return "Set up your food diary in HomeHub first, then try again."
    for other in db.query(DiaryProfile).filter(DiaryProfile.telegram_chat_id == str(chat_id), DiaryProfile.id != p.id).all():
        other.telegram_chat_id = None
    p.telegram_chat_id = str(chat_id)
    db.commit()
    return "✅ Linked. I can log your food, water and weight here now, and send you gentle reminders. Try: “I had two eggs and toast for breakfast.”"


# ---------------------------------------------------------------------------
# Tools for the agent
def _tool(name, description, params, required=None):
    return {"type": "function", "function": {
        "name": name, "description": description,
        "parameters": {"type": "object", "properties": params, "required": required or []}}}


_S = lambda d: {"type": "string", "description": d}  # noqa: E731
_N = lambda d: {"type": "number", "description": d}  # noqa: E731
FOOD_PROP = {"type": "array", "description": "one entry per food or drink, with YOUR best estimate for the whole portion eaten", "items": {
    "type": "object", "properties": {
        "name": _S("plain name, e.g. 'Scrambled eggs'"), "amount": _S("the portion, e.g. '2 large eggs'"),
        "kcal": _N("calories"), "protein_g": _N("protein in grams"), "carbs_g": _N("carbohydrates in grams"),
        "fat_g": _N("fat in grams")}, "required": ["name", "kcal"]}}
PRIVATE = ("The person's PRIVATE food diary (what they eat, calories and macros), not the family's meal plan or "
           "the pantry inventory. ")

DIARY_TOOLS = [
    _tool("diary_log_food", PRIVATE + "Log food or drink the person says they ate or drank. Estimate calories and macros "
          "yourself, realistically, counting oil, butter and sauces. Then tell them plainly what you logged, that the numbers "
          "are estimates, and the day's total so far. Use for 'I had...', 'I ate...', 'log my lunch'.",
          {"foods": FOOD_PROP, "meal": _S("breakfast|lunch|dinner|snack; if not said, pick by time of day"),
           "day": _S("YYYY-MM-DD; default today")}, ["foods"]),
    _tool("diary_remove_food", PRIVATE + "Remove the most recent diary entry whose name matches, e.g. when they say they didn't "
          "eat that or it was logged twice.", {"name": _S("food name or part of it"), "day": _S("YYYY-MM-DD; default today")}, ["name"]),
    _tool("diary_log_water", PRIVATE + "Log water the person drank.",
          {"amount": _N("how much"), "unit": _S("ml|oz|cups|liters|glasses|bottles; default is the person's usual unit"),
           "day": _S("YYYY-MM-DD; default today")}, ["amount"]),
    _tool("diary_log_weight", PRIVATE + "Log the person's body weight.",
          {"weight": _N("the number"), "unit": _S("kg|lb; default is the person's usual unit"), "day": _S("YYYY-MM-DD; default today")}, ["weight"]),
    _tool("diary_summary", PRIVATE + "How the person is doing: calories, carbs, protein and fat against their goals, water, weight, "
          "streak. Use for 'how am I doing', 'what have I eaten', 'how many calories left'.",
          {"period": _S("today|yesterday|week|month (default today)")}),
    _tool("diary_fasting", PRIVATE + "Start, end or check the person's intermittent fast.",
          {"action": _S("start|stop|status"), "plan": _S("12:12|14:10|16:8|18:6|20:4|24:0 (start only)"),
           "hours": _N("custom length in hours (start only)"), "started_hours_ago": _N("when the last meal was, hours ago (start only)")},
          ["action"]),
    _tool("diary_log_workout", PRIVATE + "Log exercise the person did (a run, walk, bike ride, gym session, class, sport, yard "
          "work...). Calories burned are worked out by the app from the workout, time and their weight; never estimate them "
          "yourself. Burned calories come off what they ate that day. Pass the activity in plain words.",
          {"activity": _S("what they did, in their words: 'running', 'bike ride', 'yoga', 'pickleball'"),
           "minutes": _N("how long, in minutes (convert hours)"), "distance": _N("how far, if they said"),
           "distance_unit": _S("mi|km (default: the person's usual unit)"), "intensity": _S("easy|moderate|hard, if they said"),
           "day": _S("YYYY-MM-DD; default today")}, ["activity"]),
] + HEALTH_TOOLS
DIARY_NAMES = {t["function"]["name"] for t in DIARY_TOOLS}
NEED_YOU = ("I can only use a personal food diary when I know exactly who you are. In HomeHub on the web, I do. On Telegram, "
            "link your private chat first: Food diary → Goals and settings → Telegram.")


def _day(text, today=None) -> date:
    try:
        return date.fromisoformat((text or "")[:10])
    except ValueError:
        return today or date.today()


TIME_WORDS = re.compile(r"yesterday|last night|\bago\b|\b(mon|tues|wednes|thurs|fri|satur|sun)day\b|\d{1,2}[/-]\d{1,2}|"
                        r"\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.? \d", re.I)


def _day_arg(text, today: date) -> date:
    """The day a model asked to log on. Small local models fill in dates from their training years (2022!), so a
    date more than a month back is ignored, and on a local model so is any date the person didn't mention."""
    import health_skills
    d = _day(text, today)
    if not (today - timedelta(days=31) <= d <= today + timedelta(days=1)):
        return today
    msg = health_skills._MSG.get()
    if msg and d != today and not TIME_WORDS.search(msg):
        return today
    return d


def _meal_for(text, now=None) -> str:
    if text and text.lower() in nu.MEALS:
        return text.lower()
    h = (now or datetime.now()).hour + (now or datetime.now()).minute / 60
    return "breakfast" if h < 10.5 else "lunch" if h < 15 else "dinner" if h < 21 else "snack"


def _num(v, hi=20000.0) -> float:
    try:
        return round(min(max(float(v), 0.0), hi), 1)
    except (TypeError, ValueError):
        return 0.0


def _left_line(db, uid: int, day: date) -> str:
    from routers.diary import day_summary
    d = day_summary(db, SimpleNamespace(id=uid), day)
    t, kt = d["totals"], d["target"]["kcal"]
    line = f"{round(t['kcal'])} kcal so far (carbs {round(t['carbs'])} g, protein {round(t['protein'])} g, fat {round(t['fat'])} g)"
    if d["burned_kcal"]:
        line += f", {d['burned_kcal']} burned in workouts, net {d['net_kcal']}"
    if kt:
        left = d["remaining_kcal"]   # goal minus net: workouts earn food back
        line += f"; goal {kt}, " + (f"{left} left" if left >= 0 else f"{-left} over")
    return line


async def run(name: str, args: dict, db) -> str | dict:
    import health_skills
    uid = current_uid()
    health_skills.note_call(name)   # what ran this turn, for the local-model safety net in agent.py
    if name in HEALTH_NAMES:   # health maths and food values: personal only with a known person, "what if" for anyone
        return await health_skills.run(name, args, db, uid)
    if not uid:
        return NEED_YOU
    p = db.query(DiaryProfile).filter(DiaryProfile.user_id == uid).first()
    if not p:
        return "They haven't set up their food diary yet. Ask them to open Food diary in HomeHub and answer a few questions first."
    today = date.today()

    if name == "diary_log_food":
        foods = args.get("foods") or []
        if not isinstance(foods, list) or not foods:
            return "Missing required argument: foods"
        day = _day_arg(args.get("day"), today)
        if day > today + timedelta(days=1):
            return "That date is in the future."
        meal = _meal_for(args.get("meal"))
        msg = health_skills._MSG.get()
        if msg:   # a local model: its own calorie guesses run low, so take the numbers from the meal estimator
            import diary_ai
            try:
                draft = await diary_ai.analyze(db, msg, None)
                # only the foods in THIS call ("eggs for breakfast and pizza for dinner" arrives as two calls)
                asked = " ".join(str(f.get("name") or "") for f in foods if isinstance(f, dict))
                better = [{"name": f["name"], "amount": f["amount"], "kcal": f["kcal"], "protein_g": f["protein"],
                           "carbs_g": f["carbs"], "fat_g": f["fat"]} for f in draft["foods"]
                          if f["kcal"] > 0 and health_skills.mentioned(f["name"], asked)]
                if draft["is_food"] and better:
                    unmatched = [f for f in foods if isinstance(f, dict)
                                 and not any(health_skills.mentioned(b["name"], str(f.get("name") or "")) for b in better)]
                    foods = better + unmatched
            except diary_ai.DiaryAIError:
                pass
        rows = []
        skipped = []
        for f in foods[:30]:
            fname = str(f.get("name") or "").strip()[:200]
            if not fname:
                continue
            if not health_skills.mentioned(fname):   # on a local model: only what the person actually said
                skipped.append(fname)
                continue
            pr, ca, fa = _num(f.get("protein_g"), 5000), _num(f.get("carbs_g"), 5000), _num(f.get("fat_g"), 5000)
            kcal = nu.reconcile_kcal(fname, _num(f.get("kcal"), 5000), pr, ca, fa)
            rows.append(FoodEntry(user_id=uid, day=day, meal=meal, name=fname, amount=(str(f.get("amount") or "").strip()[:100] or None),
                                  kcal=kcal, protein=pr, carbs=ca, fat=fa, source="ai"))
        if not rows:
            return ("Nothing logged: " + ", ".join(skipped) + " isn't in what they said. Log only the foods they named."
                    if skipped else "Nothing to log: no food names given.")
        import family_meals
        replaced = family_meals.replace_planned(db, uid, day, meal, [r.name for r in rows])
        db.add_all(rows)
        db.commit()
        total = round(sum(r.kcal for r in rows))
        swap = f" (in place of the planned {', '.join(replaced)})" if replaced else ""
        return (f"Logged to {meal} on {day.isoformat()}{swap}: " + "; ".join(f"{r.name} ({round(r.kcal)} kcal)" for r in rows)
                + f". That is about {total} kcal (an estimate). Day total: {_left_line(db, uid, day)}.")

    if name == "diary_remove_food":
        word = (args.get("name") or "").strip()
        day = _day_arg(args.get("day"), today)
        row = (db.query(FoodEntry).filter(FoodEntry.user_id == uid, FoodEntry.day == day, FoodEntry.name.ilike(f"%{word}%"))
               .order_by(FoodEntry.id.desc()).first())
        if not word or not row:
            return f"Nothing matching '{word}' is logged on {day.isoformat()}."
        label = f"{row.name} ({round(row.kcal or 0)} kcal)"
        db.delete(row)
        db.commit()
        return f"Removed {label}. Day total: {_left_line(db, uid, day)}."

    if name == "diary_log_water":
        unit = (args.get("unit") or ("oz" if (p.units or "us") == "us" else "ml")).lower().strip()
        per = ML.get(unit)
        if per is None:
            return f"I don't know the unit '{unit}'. Use ml, oz, cups, liters, glasses or bottles."
        ml = round(float(args.get("amount") or 0) * per)
        if not (1 <= ml <= 3000):
            return "That amount of water doesn't look right."
        day = _day_arg(args.get("day"), today)
        db.add(WaterEntry(user_id=uid, day=day, ml=ml))
        db.commit()
        total = sum(w.ml for w in db.query(WaterEntry).filter(WaterEntry.user_id == uid, WaterEntry.day == day).all())
        goal = p.water_ml or 2000
        fmt = (lambda v: f"{round(v / 29.5735)} oz") if (p.units or "us") == "us" else (lambda v: f"{round(v)} ml")
        return f"Logged {fmt(ml)} of water. {fmt(total)} of {fmt(goal)} so far on {day.isoformat()}."

    if name == "diary_log_weight":
        unit = (args.get("unit") or ("lb" if (p.units or "us") == "us" else "kg")).lower().strip()
        w = float(args.get("weight") or 0)
        kg = w / 2.2046226 if unit in ("lb", "lbs", "pound", "pounds") else w
        if not (15 <= kg <= 400):
            return "That weight doesn't look right."
        day = _day_arg(args.get("day"), today)
        row = db.query(WeightEntry).filter(WeightEntry.user_id == uid, WeightEntry.day == day).first()
        if row:
            row.kg = round(kg, 2)
        else:
            db.add(WeightEntry(user_id=uid, day=day, kg=round(kg, 2)))
        db.commit()
        fmt = f"{round(kg * 2.2046226, 1)} lb" if (p.units or "us") == "us" else f"{round(kg, 1)} kg"
        extra = ""
        if p.goal_weight_kg:
            gap = kg - p.goal_weight_kg
            extra = f" That is {abs(round(gap * (2.2046226 if (p.units or 'us') == 'us' else 1), 1))} {'lb' if (p.units or 'us') == 'us' else 'kg'} " \
                    f"{'above' if gap > 0 else 'below'} their goal weight."
        return f"Logged weight {fmt} for {day.isoformat()}.{extra}"

    if name == "diary_summary":
        period = (args.get("period") or "today").lower()
        from routers.diary import _targets
        if period in ("today", "yesterday"):
            day = today if period == "today" else today - timedelta(days=1)
            from routers.diary import day_summary
            d = day_summary(db, SimpleNamespace(id=uid), day)
            return {"day": d["day"], "eaten": d["totals"], "goal": d["target"], "kcal_left": d["remaining_kcal"],
                    "burned_kcal": d["burned_kcal"], "net_kcal": d["net_kcal"],
                    "water_ml": d["water_ml"], "weight_kg": d["weight_kg"],
                    "foods": [f"{e['meal']}: {e['name']} ({round(e['kcal'])} kcal)" for e in d["entries"]],
                    "workouts": [f"{w['name']} {round(w['minutes'])} min ({w['kcal']} kcal)" for w in d["workouts"]]}
        days = 7 if period == "week" else 30
        from sqlalchemy import func
        rows = (db.query(FoodEntry.day, func.sum(FoodEntry.kcal), func.sum(FoodEntry.protein), func.sum(FoodEntry.carbs), func.sum(FoodEntry.fat))
                .filter(FoodEntry.user_id == uid, FoodEntry.day > today - timedelta(days=days)).group_by(FoodEntry.day).all())
        by_day = {d: {"kcal": float(k or 0), "protein": float(pr or 0), "carbs": float(c or 0), "fat": float(f or 0)} for d, k, pr, c, f in rows}
        water = {d: int(ml or 0) for d, ml in db.query(WaterEntry.day, func.sum(WaterEntry.ml)).filter(
            WaterEntry.user_id == uid, WaterEntry.day > today - timedelta(days=days)).group_by(WaterEntry.day).all()}
        weights = [(w.day, w.kg) for w in db.query(WeightEntry).filter(WeightEntry.user_id == uid).order_by(WeightEntry.day).all()]
        burned = {d: float(k or 0) for d, k in db.query(WorkoutEntry.day, func.sum(WorkoutEntry.kcal)).filter(
            WorkoutEntry.user_id == uid, WorkoutEntry.day > today - timedelta(days=days)).group_by(WorkoutEntry.day).all()}
        stats = nu.build_stats("week" if days == 7 else "month", today, by_day, water, weights, _targets(p), None, burned)
        s = stats["summary"]
        return {"period": period, "days_logged": s["days_logged"], "average_per_logged_day": s["average"], "goal": stats["target"],
                "workouts": {"active_days": s["active_days"], "burned_total": s["burned_total"], "avg_net_kcal": s["avg_net"]},
                "split_percent": s["split_pct"], "days_on_target": s["days_on_target"], "avg_water_ml": s["avg_water_ml"],
                "weight_change_kg": stats["weight"]["change"], "streak": nu.streaks(set(by_day), today)}

    if name == "diary_log_workout":
        return log_workout(db, p, args, today)

    if name == "diary_fasting":
        action = (args.get("action") or "status").lower()
        from routers.diary import FAST_PLANS, fast_to_dict
        active = (db.query(FastingSession).filter(FastingSession.user_id == uid, FastingSession.ended_at.is_(None))
                  .order_by(FastingSession.id.desc()).first())
        now = datetime.utcnow()
        if action == "status":
            if not active:
                return "No fast is running."
            f = fast_to_dict(active, now)
            return f"Fasting for {f['hours']:.1f} h of {active.target_hours:g} h ({active.plan}); " + ("goal reached." if f["reached"] else f"{active.target_hours - f['hours']:.1f} h to go.")
        if action == "stop":
            if not active:
                return "No fast is running."
            active.ended_at = now
            db.commit()
            f = fast_to_dict(active)
            return f"Ended the fast after {f['hours']:.1f} h" + (" — goal reached!" if f["reached"] else f" (goal was {active.target_hours:g} h).")
        if action == "start":
            if active:
                return "A fast is already running."
            plan = args.get("plan")
            if plan in FAST_PLANS:
                hours = FAST_PLANS[plan]
            elif args.get("hours") and 1 <= float(args["hours"]) <= 72:
                hours, plan = float(args["hours"]), "custom"
            else:
                plan = p.fasting_plan if p.fasting_plan in FAST_PLANS else "16:8"
                hours = FAST_PLANS[plan]
            ago = min(max(float(args.get("started_hours_ago") or 0), 0), 72)
            db.add(FastingSession(user_id=uid, started_at=now - timedelta(hours=ago), plan=plan, target_hours=hours))
            db.commit()
            return f"Started a {hours:g}-hour fast ({plan}), beginning {'now' if not ago else f'{ago:g} h ago'}."
        return "Use action start, stop or status."
    return f"Unknown tool: {name}"


async def backdate_fast(db, uid: int, hours: float) -> str:
    """The running fast really began some hours ago (the person said when their last meal was)."""
    from routers.diary import fast_to_dict
    active = (db.query(FastingSession).filter(FastingSession.user_id == uid, FastingSession.ended_at.is_(None))
              .order_by(FastingSession.id.desc()).first())
    if not active:
        return "No fast is running."
    hours = min(max(hours, 0), 72)
    active.started_at = datetime.utcnow() - timedelta(hours=hours)
    db.commit()
    f = fast_to_dict(active, datetime.utcnow())
    return (f"Started a {active.target_hours:g}-hour fast ({active.plan}), counted from your last meal {hours:g} h ago: "
            f"{f['hours']:.1f} h done, {max(active.target_hours - f['hours'], 0):.1f} h to go.")


# ---------------------------------------------------------------------------
# Workouts by chat: the activity is matched and the calories worked out in code (workouts.py), never by the model
PACE_MIN_PER_KM = {"walk": 12.4, "run": 6.2, "bike": 3.1, "swim": 25.0, "row": 7.5}   # when only a distance is given


def log_workout(db, p: DiaryProfile, args: dict, today: date) -> str:
    import workouts as wk
    from fastapi import HTTPException
    from routers.diary import work_out
    uid = p.user_id
    said = str(args.get("activity") or "").strip()
    if not said:
        return "Missing required argument: activity"
    us = (p.units or "us") == "us"
    try:
        dist = float(args["distance"]) if args.get("distance") not in (None, "") else None
    except (TypeError, ValueError):
        dist = None
    unit = str(args.get("distance_unit") or ("mi" if us else "km")).lower()
    km = (dist * wk.KM_PER_MI if unit.startswith("mi") else dist) if dist else None
    # their own workouts first ("Tuesday boot camp"), then the built-in list
    own = next((c for c in db.query(CustomWorkout).filter(CustomWorkout.user_id == uid).all()
                if c.name.lower() in said.lower() or said.lower() in c.name.lower()), None)
    hits = [] if own else wk.search(said)
    if not own and not hits:
        return (f"I don't have '{said}' in the workout list. Ask them what it's most like (walking, running, cycling, "
                "gym, a class, a sport...) or they can add it as their own workout in the Food diary.")
    a = hits[0] if hits else None
    try:
        minutes = float(args.get("minutes") or 0)
    except (TypeError, ValueError):
        minutes = 0
    if not minutes and km and a and a.get("speed"):
        minutes = round(km * PACE_MIN_PER_KM[a["speed"]])   # "I ran 2 miles": a typical pace
    if not minutes:
        minutes = own.minutes if own else 0
    if not minutes:
        return f"How long did they do {a['name'] if a else own.name} for? Ask, then log it with the minutes."
    intensity = str(args.get("intensity") or "").lower()
    day = _day_arg(args.get("day"), today)
    try:
        calc = work_out(db, uid, activity=None if own else a["key"], custom_id=own.id if own else None, minutes=minutes,
                        distance_km=km if (a and a.get("distance")) else None,
                        intensity=intensity if intensity in ("easy", "moderate", "hard") else None)
    except HTTPException as e:
        return str(e.detail)
    db.add(WorkoutEntry(user_id=uid, day=day, activity=calc["activity"], custom_id=calc["custom_id"], name=calc["name"],
                        minutes=minutes, distance_km=km if (a and a.get("distance")) else None,
                        intensity=intensity if intensity in ("easy", "moderate", "hard") else None, met=calc["met"],
                        kcal=calc["kcal"], source="ai"))
    db.commit()
    dist_txt = (f", {round(km / wk.KM_PER_MI, 2) if us else round(km, 2)} {'mi' if us else 'km'}" if km and a and a.get("distance") else "")
    guess = " (I assumed a typical pace for the time)" if not args.get("minutes") and km else ""
    weight_note = " (no weight logged yet, so I assumed 70 kg)" if calc.get("weight_assumed") else ""
    return (f"Logged {calc['name']}, {round(minutes)} min{dist_txt}{guess}: about {calc['kcal']} kcal burned{weight_note}. "
            f"Today: {_left_line(db, uid, day)}.")


# ---------------------------------------------------------------------------
# Reminders and the weekly recap (sent only to a person's own linked private chat)
NUDGE_HOUR = 13        # nothing logged by 1 pm
RECAP_WEEKDAY = 6      # Sunday
RECAP_HOUR = 18


def nudge_texts(db, p: DiaryProfile, now: datetime) -> list[tuple[str, str]]:
    """(key, text) reminders that are due for this person right now. The caller sends each key once a day."""
    uid, today = p.user_id, now.date()
    out = []
    active = db.query(FastingSession).filter(FastingSession.user_id == uid, FastingSession.ended_at.is_(None)).first()
    logged = db.query(FoodEntry).filter(FoodEntry.user_id == uid, FoodEntry.day == today).count()
    if now.hour >= NUDGE_HOUR and now.hour < NUDGE_HOUR + 4 and not logged and not active:
        out.append(("nudge", "🍽️ Nothing in your food diary yet today. Just tell me what you've eaten, or send a photo of your plate."))
    if now.weekday() == RECAP_WEEKDAY and RECAP_HOUR <= now.hour < RECAP_HOUR + 4:
        out.append(("recap", weekly_recap(db, p, today)))
    return out


def weekly_recap(db, p: DiaryProfile, today: date) -> str:
    from sqlalchemy import func
    uid = p.user_id
    start = today - timedelta(days=6)
    rows = (db.query(FoodEntry.day, func.sum(FoodEntry.kcal)).filter(FoodEntry.user_id == uid, FoodEntry.day >= start)
            .group_by(FoodEntry.day).all())
    if not rows:
        return "📊 Your week in the food diary: nothing logged yet. A photo of your next meal is the easiest way to start."
    kcals = [float(k or 0) for _, k in rows]
    avg = round(sum(kcals) / len(kcals))
    kt = p.kcal_target
    burned = {d: float(k or 0) for d, k in db.query(WorkoutEntry.day, func.sum(WorkoutEntry.kcal)).filter(
        WorkoutEntry.user_id == uid, WorkoutEntry.day >= start).group_by(WorkoutEntry.day).all()}
    on = sum(1 for d, k in rows if nu.on_target(float(k or 0) - burned.get(d, 0), kt)) if kt else 0   # after workouts
    w = db.query(WeightEntry).filter(WeightEntry.user_id == uid, WeightEntry.day >= start).order_by(WeightEntry.day).all()
    line = f"📊 Your week: logged {len(rows)} of 7 days, averaging {avg} kcal a day" + (f" (goal {kt}), {on} days on target" if kt else "") + "."
    if len(w) > 1:
        ch = w[-1].kg - w[0].kg
        unit, mult = ("lb", 2.2046226) if (p.units or "us") == "us" else ("kg", 1)
        line += f" Weight {'down' if ch < 0 else 'up'} {abs(round(ch * mult, 1))} {unit}."
    wk_rows = db.query(WorkoutEntry).filter(WorkoutEntry.user_id == uid, WorkoutEntry.day >= start).all()
    if wk_rows:
        days_active = len({r.day for r in wk_rows})
        line += (f" {len(wk_rows)} workout{'s' if len(wk_rows) != 1 else ''} on {days_active} day{'s' if days_active != 1 else ''}, "
                 f"{round(sum(r.kcal or 0 for r in wk_rows))} kcal burned. 💪")
    return line


MEAL_WORD = re.compile(r"\b(breakfast|lunch|dinner|snack)\b", re.I)


async def log_text(db, uid: int, message: str) -> str | None:
    """'I had two eggs and toast': estimate it with the structured meal schema and log it. Used when a small local
    model said it logged food but never called the tool. None when it isn't food or can't be worked out."""
    import diary_ai
    p = db.query(DiaryProfile).filter(DiaryProfile.user_id == uid).first()
    if not p:
        return None
    try:
        draft = await diary_ai.analyze(db, message, None)
    except diary_ai.DiaryAIError:
        return None
    import health_skills
    foods = [f for f in draft["foods"] if f["kcal"] > 0 and health_skills.mentioned(f["name"], message)]   # never what it made up
    if not draft["is_food"] or not foods:
        return None
    m = MEAL_WORD.search(message or "")
    meal = _meal_for(m.group(1) if m else None)
    today = date.today()
    rows = [FoodEntry(user_id=uid, day=today, meal=meal, name=f["name"], amount=f["amount"] or None, kcal=f["kcal"], protein=f["protein"],
                      carbs=f["carbs"], fat=f["fat"], fiber=f["fiber"], sugar=f["sugar"], source="ai") for f in foods]
    import family_meals
    family_meals.replace_planned(db, uid, today, meal, [r.name for r in rows])   # not counted twice
    db.add_all(rows)
    db.commit()
    total = round(sum(r.kcal for r in rows))
    lines = "\n".join(f"• {r.name}{f' ({r.amount})' if r.amount else ''}: {round(r.kcal)} kcal" for r in rows)
    return (f"🍽️ Logged to {meal}, about {total} kcal (an estimate):\n{lines}\n"
            f"Today: {_left_line(db, uid, today)}.\nTap Undo if that's wrong, or fix any entry in the Food diary.")


async def log_photo(db, uid: int, disk_path: str, public_path: str, message: str) -> str | None:
    """A photo sent with 'log this' or a meal name: estimate it and log it, with an Undo. None when it isn't food
    (the caller then treats it as any other photo)."""
    import diary_ai
    p = db.query(DiaryProfile).filter(DiaryProfile.user_id == uid).first()
    if not p:
        return "Set up your food diary in HomeHub first (Food diary in the menu), then send the photo again."
    try:
        draft = await diary_ai.analyze(db, message or "", disk_path)
    except diary_ai.DiaryAIError as e:
        return f"📷 {e}"
    if not draft["is_food"]:
        return None
    m = MEAL_WORD.search(message or "")
    meal = _meal_for(m.group(1) if m else None)
    today = date.today()
    rows = [FoodEntry(user_id=uid, day=today, meal=meal, name=f["name"], amount=f["amount"] or None, kcal=f["kcal"], protein=f["protein"],
                      carbs=f["carbs"], fat=f["fat"], fiber=f["fiber"], sugar=f["sugar"], source="photo", photo_url=public_path)
            for f in draft["foods"]]
    import family_meals
    family_meals.replace_planned(db, uid, today, meal, [r.name for r in rows])   # not counted twice
    db.add_all(rows)
    db.commit()
    total = round(sum(r.kcal for r in rows))
    lines = "\n".join(f"• {r.name}{f' ({r.amount})' if r.amount else ''}: {round(r.kcal)} kcal" for r in rows)
    return (f"🍽️ Logged to {meal}, about {total} kcal (an estimate):\n{lines}\n{draft['note']}\n"
            f"Today: {_left_line(db, uid, today)}.\nTap Undo if that's wrong, or fix any entry in the Food diary.")
