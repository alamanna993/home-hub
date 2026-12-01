"""The household meal plan, reflected in each person's private food diary.

When the family plans "Tacos" for dinner, everyone who keeps a food diary (and hasn't turned this off) gets one
serving of it logged once dinner time has come. They can edit it, or remove it if they ate something else; a
removed meal is never added back. Someone who already logged that meal themselves is left alone.

One serving's calories and macros are estimated once per recipe (or per plan without a recipe) by the
scheduler, never while a page loads, and reused for every person and every time the recipe comes back."""
import hashlib
import logging
import time as _time
from datetime import date, datetime, time, timedelta

from models import DiaryPlanSync, DiaryProfile, FoodEntry, MealPlan, Recipe

logger = logging.getLogger("homehub-family-meals")

# A planned meal counts from this time of day (and in full for any earlier day)
SLOT_TIME = {"breakfast": time(7, 0), "lunch": time(11, 30), "snack": time(15, 0), "dinner": time(17, 0)}
RETRY_SECONDS = 30 * 60          # a failed estimate is tried again after this long, not every minute
CATCH_UP_DAYS = 1                # yesterday is filled in late (say the server was down at dinner time)
_FAILED: dict[str, float] = {}   # nutrition key -> when the last attempt failed
VAGUE = ("leftover", "eating out", "eat out", "out to eat", "takeout", "take out", "restaurant", "fend for",
         "fasting", "no dinner", "skip", "tbd", "?")


def _key(*parts) -> str:
    return hashlib.sha1("|".join(str(p) for p in parts).encode("utf-8")).hexdigest()[:16]


def _source(db, plan: MealPlan):
    """Where this plan's estimate lives and what it's worked out from: (holder, key, description)."""
    r = db.get(Recipe, plan.recipe_id) if plan.recipe_id else None
    if r and not r.deleted_at:
        ingredients = [str(i) for i in (r.ingredients or [])][:60]
        key = _key(r.title, r.servings, *ingredients)
        text = (f"ONE serving of the recipe \"{r.title}\""
                + (f", which makes {r.servings} servings" if r.servings else ", assuming it makes 4 servings")
                + (". Ingredients for the whole recipe: " + "; ".join(ingredients) if ingredients else "")
                + ". Estimate one serving only, as a single item.")
        return r, key, text
    return plan, _key(plan.title), f"One typical serving of {plan.title}, as a single item."


def known(db, plan: MealPlan) -> dict | None:
    """The saved per-serving estimate, if it's current (None: not worked out yet)."""
    holder, key, _ = _source(db, plan)
    n = holder.nutrition
    return n if isinstance(n, dict) and n.get("key") == key else None


async def estimate(db, plan: MealPlan) -> dict | None:
    """Work out one serving once and save it on the recipe (or the plan). Throttled when it fails."""
    holder, key, text = _source(db, plan)
    n = known(db, plan)
    if n:
        return n
    if any(v in plan.title.lower() for v in VAGUE) and not plan.recipe_id:
        holder.nutrition = {"key": key, "skip": True}   # "Leftovers", "Eating out": nothing to log
        db.commit()
        return holder.nutrition
    if _time.time() - _FAILED.get(key, 0) < RETRY_SECONDS:
        return None
    import diary_ai
    try:
        draft = await diary_ai.analyze(db, text, None)
    except diary_ai.DiaryAIError as e:
        logger.info("couldn't estimate %r yet: %s", plan.title, e)
        _FAILED[key] = _time.time()
        return None
    foods = draft["foods"]
    if not draft["is_food"] or not foods or sum(f["kcal"] for f in foods) <= 0:
        holder.nutrition = {"key": key, "skip": True}
    else:
        tot = lambda k: round(sum(f[k] or 0 for f in foods), 1)  # noqa: E731
        holder.nutrition = {"key": key, "kcal": round(tot("kcal")), "protein": tot("protein"), "carbs": tot("carbs"),
                            "fat": tot("fat")}
    db.commit()
    _FAILED.pop(key, None)
    return holder.nutrition


def _due(plan: MealPlan, now: datetime) -> bool:
    if plan.date < now.date():
        return True
    return plan.date == now.date() and now.time() >= SLOT_TIME.get(plan.meal_type, time(17, 0))


async def sync_person(db, p: DiaryProfile, now: datetime | None = None, work_out: bool = True) -> int:
    """Add the family's planned meals that are due to this person's diary. Returns how many were added.
    work_out=False only uses estimates already saved (for a page load); the scheduler passes True."""
    now = now or datetime.now()
    if p.family_meals is False:
        return 0
    if not p.family_meals_since:
        p.family_meals_since = now.date()   # existing diaries start the day this arrived, never earlier
        db.commit()
    start = max(p.family_meals_since, now.date() - timedelta(days=CATCH_UP_DAYS))
    plans = (db.query(MealPlan).filter(MealPlan.date >= start, MealPlan.date <= now.date())
             .order_by(MealPlan.date, MealPlan.id).all())
    done = {s.meal_plan_id for s in db.query(DiaryPlanSync).filter(
        DiaryPlanSync.user_id == p.user_id, DiaryPlanSync.meal_plan_id.in_([pl.id for pl in plans] or [0])).all()}
    added = 0
    for plan in plans:
        if plan.id in done or not _due(plan, now):
            continue
        meal = plan.meal_type if plan.meal_type in SLOT_TIME else "dinner"
        own = db.query(FoodEntry).filter(FoodEntry.user_id == p.user_id, FoodEntry.day == plan.date,
                                         FoodEntry.meal == meal, FoodEntry.source != "plan").first()
        if own:   # they logged this meal themselves: don't add a second one
            db.add(DiaryPlanSync(user_id=p.user_id, meal_plan_id=plan.id, outcome="skipped"))
            db.commit()
            continue
        n = (await estimate(db, plan)) if work_out else known(db, plan)
        if not n:
            continue   # not worked out yet: the next tick tries again
        if n.get("skip"):
            db.add(DiaryPlanSync(user_id=p.user_id, meal_plan_id=plan.id, outcome="skipped"))
            db.commit()
            continue
        db.add(FoodEntry(user_id=p.user_id, day=plan.date, meal=meal, name=plan.title[:200], amount="1 serving",
                         kcal=n["kcal"], protein=n["protein"], carbs=n["carbs"], fat=n["fat"], source="plan",
                         meal_plan_id=plan.id))
        db.add(DiaryPlanSync(user_id=p.user_id, meal_plan_id=plan.id, outcome="added"))
        db.commit()
        added += 1
    return added


async def sync_all(db, now: datetime | None = None) -> int:
    added = 0
    for p in db.query(DiaryProfile).filter(DiaryProfile.family_meals.isnot(False)).all():
        try:
            added += await sync_person(db, p, now)
        except Exception:  # noqa: BLE001 — one person's problem mustn't stop the others
            db.rollback()
            logger.exception("family meal sync failed for user %s", p.user_id)
    return added


def replace_planned(db, uid: int, day: date, meal: str, names: list[str]) -> list[str]:
    """Someone tells Emerald "I had the tacos for dinner" after the plan already put Tacos in their diary: drop the
    planned entry so the meal isn't counted twice. Returns the names removed."""
    import re
    from health_skills import _stem
    said = {_stem(w) for w in re.findall(r"[a-z]{3,}", " ".join(names).lower())}
    gone = []
    for e in db.query(FoodEntry).filter(FoodEntry.user_id == uid, FoodEntry.day == day, FoodEntry.meal == meal,
                                        FoodEntry.source == "plan").all():
        words = {_stem(w) for w in re.findall(r"[a-z]{3,}", e.name.lower())} - {"with", "and", "the"}
        # most of the planned dish's name: "beef tacos" matches Tacos, "chicken salad" isn't Chicken Tikka Masala
        if words and len(words & said) * 2 >= len(words) + (1 if len(words) > 2 else 0):
            gone.append(e.name)
            db.delete(e)
    return gone
