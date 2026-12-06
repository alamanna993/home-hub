"""Food diary: what each person eats and drinks, their weight, and their targets.

Private to each person: every query is filtered by the signed-in user, never by anyone else's id,
and the bot's API key (which acts as admin) is refused outright."""
import os
import re
from datetime import date, datetime, timedelta
from typing import Optional

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, UploadFile
from pydantic import BaseModel
from sqlalchemy import func
from sqlalchemy.orm import Session

import diary_ai
import nutrition as nu
from auth import get_current_user
from database import get_db
from models import (CustomWorkout, DiaryProfile, FastingSession, FoodEntry, SavedFood, SavedMeal, User, WaterEntry,
                    WeightEntry, WorkoutEntry)


def diary_user(user: User = Depends(get_current_user)) -> User:
    if getattr(user, "via_key", False):
        raise HTTPException(status_code=403, detail="The food diary is private to each person")
    if (user.account_kind or "person") == "service":
        raise HTTPException(status_code=403, detail="This is a shared account; it has no food diary")
    return user


router = APIRouter(prefix="/diary", tags=["diary"], dependencies=[Depends(diary_user)])

SEXES = ("male", "female", "other")
UNITS = ("metric", "us")


def _today() -> date:
    return date.today()


def _check_day(d: date) -> date:
    if d > _today() + timedelta(days=2):
        raise HTTPException(status_code=400, detail="That date is in the future")
    if d < date(2000, 1, 1):
        raise HTTPException(status_code=400, detail="That date is too far back")
    return d


# ---------------------------------------------------------------------------
# Profile and targets
class ProfileIn(BaseModel):
    units: Optional[str] = None
    sex: Optional[str] = None
    birth_year: Optional[int] = None
    height_cm: Optional[float] = None
    weight_kg: Optional[float] = None          # today's weight; logged as a weigh-in
    activity: Optional[str] = None
    goal: Optional[str] = None
    goal_weight_kg: Optional[float] = None
    pace_kg_week: Optional[float] = None
    kcal_target: Optional[int] = None
    protein_g: Optional[int] = None
    carbs_g: Optional[int] = None
    fat_g: Optional[int] = None
    water_ml: Optional[int] = None
    fasting_plan: Optional[str] = None
    reminders: Optional[bool] = None
    family_meals: Optional[bool] = None
    chat_name: Optional[str] = None


def _latest_weight(db: Session, user_id: int) -> float | None:
    row = (db.query(WeightEntry).filter(WeightEntry.user_id == user_id)
           .order_by(WeightEntry.day.desc(), WeightEntry.id.desc()).first())
    return row.kg if row else None


def profile_to_dict(p: DiaryProfile, weight: float | None) -> dict:
    return {
        "units": p.units or "us", "sex": p.sex, "birth_year": p.birth_year, "age": nu.age_of(p.birth_year),
        "height_cm": p.height_cm, "weight_kg": weight, "activity": p.activity or "light",
        "goal": p.goal or "maintain", "goal_weight_kg": p.goal_weight_kg, "pace_kg_week": p.pace_kg_week or 0.5,
        "kcal_target": p.kcal_target, "protein_g": p.protein_g, "carbs_g": p.carbs_g, "fat_g": p.fat_g,
        "water_ml": p.water_ml or 2000, "fasting_plan": p.fasting_plan, "reminders": p.reminders is not False,
        "chat_name": p.chat_name, "telegram_linked": bool(p.telegram_chat_id),
        "family_meals": p.family_meals is not False,
    }


def _targets(p: DiaryProfile | None) -> dict:
    if not p:
        return {"kcal": None, "protein": None, "carbs": None, "fat": None, "water": 2000}
    return {"kcal": p.kcal_target, "protein": p.protein_g, "carbs": p.carbs_g, "fat": p.fat_g, "water": p.water_ml or 2000}


def _need(v, name: str, lo: float, hi: float):
    if v is not None and not (lo <= v <= hi):
        raise HTTPException(status_code=400, detail=f"{name} doesn't look right")


@router.get("/profile")
def get_profile(user: User = Depends(diary_user), db: Session = Depends(get_db)):
    p = db.query(DiaryProfile).filter(DiaryProfile.user_id == user.id).first()
    weight = _latest_weight(db, user.id)
    return {"profile": profile_to_dict(p, weight) if p else None, "latest_weight_kg": weight}


class SuggestIn(BaseModel):
    sex: Optional[str] = None
    birth_year: Optional[int] = None
    height_cm: Optional[float] = None
    weight_kg: Optional[float] = None
    activity: Optional[str] = None
    goal: Optional[str] = None
    pace_kg_week: Optional[float] = None


@router.post("/profile/suggest")
def suggest(data: SuggestIn):
    """The plan the numbers work out to, without saving anything (the setup page previews it)."""
    try:
        return nu.suggest_targets(sex=data.sex, birth_year=data.birth_year, height_cm=data.height_cm,
                                  weight_kg=data.weight_kg, activity=data.activity, goal=data.goal,
                                  pace_kg_week=data.pace_kg_week)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.put("/profile")
def save_profile(data: ProfileIn, user: User = Depends(diary_user), db: Session = Depends(get_db)):
    if data.units and data.units not in UNITS:
        raise HTTPException(status_code=400, detail="Units must be metric or us")
    if data.sex and data.sex not in SEXES:
        raise HTTPException(status_code=400, detail="Sex must be male, female or other")
    if data.activity and data.activity not in nu.ACTIVITY:
        raise HTTPException(status_code=400, detail="Unknown activity level")
    if data.goal and data.goal not in nu.SPLITS:
        raise HTTPException(status_code=400, detail="Goal must be lose, maintain or gain")
    _need(data.birth_year, "Birth year", 1900, _today().year)
    _need(data.height_cm, "Height", 50, 260)
    _need(data.weight_kg, "Weight", 15, 400)
    _need(data.goal_weight_kg, "Goal weight", 15, 400)
    _need(data.pace_kg_week, "Pace", 0.1, 1.0)
    _need(data.protein_g, "Protein", 0, 1000)
    _need(data.carbs_g, "Carbs", 0, 2000)
    _need(data.fat_g, "Fat", 0, 1000)
    _need(data.water_ml, "Water goal", 500, 8000)
    if data.kcal_target is not None and data.kcal_target < nu.MIN_KCAL:
        raise HTTPException(status_code=400, detail=f"A daily calorie goal under {nu.MIN_KCAL} isn't safe to plan for")
    _need(data.kcal_target, "Calorie goal", 0, 10000)

    p = db.query(DiaryProfile).filter(DiaryProfile.user_id == user.id).first()
    fresh = p is None
    if fresh:
        p = DiaryProfile(user_id=user.id)
        db.add(p)
    for k in ("units", "sex", "birth_year", "height_cm", "activity", "goal", "goal_weight_kg", "pace_kg_week",
              "kcal_target", "protein_g", "carbs_g", "fat_g", "water_ml", "reminders"):
        v = getattr(data, k)
        if v is not None:
            setattr(p, k, v)
    if data.family_meals is not None:
        if data.family_meals and (p.family_meals is False or not p.family_meals_since):
            p.family_meals_since = _today()   # turning it on adds today's meals onward, never the past
        p.family_meals = data.family_meals
    elif fresh:
        p.family_meals, p.family_meals_since = True, _today()
    if data.fasting_plan is not None:
        p.fasting_plan = data.fasting_plan or None
    if data.chat_name is not None:
        p.chat_name = data.chat_name.strip() or None

    # Under 18 only ever maintains
    age = nu.age_of(p.birth_year)
    p.goal = nu.effective_goal(p.goal, age)

    if data.weight_kg is not None:
        _log_weight(db, user.id, _today(), data.weight_kg)
        db.flush()
    weight = _latest_weight(db, user.id)

    # Anything left blank is filled from the person's body and goal
    if None in (p.kcal_target, p.protein_g, p.carbs_g, p.fat_g) and p.sex and p.height_cm and weight and p.birth_year:
        sug = nu.suggest_targets(sex=p.sex, birth_year=p.birth_year, height_cm=p.height_cm, weight_kg=weight,
                                 activity=p.activity, goal=p.goal, pace_kg_week=p.pace_kg_week)
        p.kcal_target = p.kcal_target or sug["kcal_target"]
        p.protein_g = p.protein_g if p.protein_g is not None else sug["protein_g"]
        p.carbs_g = p.carbs_g if p.carbs_g is not None else sug["carbs_g"]
        p.fat_g = p.fat_g if p.fat_g is not None else sug["fat_g"]
        if data.water_ml is None and fresh:
            p.water_ml = sug["water_ml"]
    db.commit()
    db.refresh(p)
    return {"profile": profile_to_dict(p, weight), "latest_weight_kg": weight}


# ---------------------------------------------------------------------------
# Food entries
class EntryIn(BaseModel):
    day: date
    meal: str = "snack"
    name: str
    amount: Optional[str] = None
    servings: float = 1          # the numbers below are the totals for this many
    kcal: float = 0
    protein: float = 0
    carbs: float = 0
    fat: float = 0
    fiber: Optional[float] = None
    sugar: Optional[float] = None
    source: str = "manual"
    photo_url: Optional[str] = None


class EntriesIn(BaseModel):
    entries: list[EntryIn]


class EntryPatch(BaseModel):
    day: Optional[date] = None
    meal: Optional[str] = None
    name: Optional[str] = None
    amount: Optional[str] = None
    servings: Optional[float] = None   # alone: the numbers are scaled to match (2 cheese sticks -> 3)
    kcal: Optional[float] = None
    protein: Optional[float] = None
    carbs: Optional[float] = None
    fat: Optional[float] = None
    fiber: Optional[float] = None
    sugar: Optional[float] = None


SOURCES = ("manual", "photo", "ai", "search", "barcode", "saved", "plan")
MACRO_FIELDS = ("kcal", "protein", "carbs", "fat", "fiber", "sugar")


def entry_to_dict(e: FoodEntry) -> dict:
    return {"id": e.id, "day": e.day.isoformat(), "meal": e.meal, "name": e.name, "amount": e.amount,
            "servings": e.servings or 1, "kcal": e.kcal or 0, "protein": e.protein or 0, "carbs": e.carbs or 0, "fat": e.fat or 0,
            "fiber": e.fiber, "sugar": e.sugar, "source": e.source, "photo_url": e.photo_url,
            "meal_plan_id": e.meal_plan_id}


def _clean(model, partial: bool = False) -> dict:
    """Validated values from an entry body."""
    out = {}
    for k in ("kcal", "protein", "carbs", "fat", "fiber", "sugar"):
        v = getattr(model, k)
        if v is None:
            continue
        if not (0 <= v <= (20000 if k == "kcal" else 5000)):
            raise HTTPException(status_code=400, detail=f"{k.capitalize()} doesn't look right")
        out[k] = round(float(v), 1)
    meal = getattr(model, "meal", None)
    if meal is not None:
        out["meal"] = meal if meal in nu.MEALS else "snack"
    if model.name is not None:
        name = model.name.strip()
        if not name:
            raise HTTPException(status_code=400, detail="Give the food a name")
        out["name"] = name[:200]
    elif not partial:
        raise HTTPException(status_code=400, detail="Give the food a name")
    if model.amount is not None:
        out["amount"] = model.amount.strip()[:100] or None
    sv = getattr(model, "servings", None)
    if sv is not None:
        if not (0.1 <= sv <= 50):
            raise HTTPException(status_code=400, detail="Servings should be between 0.1 and 50")
        out["servings"] = round(float(sv), 2)
    if getattr(model, "day", None) is not None:
        out["day"] = _check_day(model.day)
    return out


@router.post("/entries", status_code=201)
def add_entries(data: EntriesIn, user: User = Depends(diary_user), db: Session = Depends(get_db)):
    if not data.entries or len(data.entries) > 50:
        raise HTTPException(status_code=400, detail="Send between 1 and 50 foods")
    rows = []
    for e in data.entries:
        vals = _clean(e)
        photo = e.photo_url if (e.photo_url or "").startswith("/media/") else None
        rows.append(FoodEntry(user_id=user.id, source=e.source if e.source in SOURCES and e.source != "plan" else "manual",
                              photo_url=photo, **vals))
    db.add_all(rows)
    db.commit()
    for r in rows:
        db.refresh(r)
    return [entry_to_dict(r) for r in rows]


def _own_entry(db: Session, user: User, entry_id: int) -> FoodEntry:
    e = db.query(FoodEntry).filter(FoodEntry.id == entry_id, FoodEntry.user_id == user.id).first()
    if not e:
        raise HTTPException(status_code=404, detail="Entry not found")
    return e


@router.patch("/entries/{entry_id}")
def update_entry(entry_id: int, data: EntryPatch, user: User = Depends(diary_user), db: Session = Depends(get_db)):
    e = _own_entry(db, user, entry_id)
    vals = _clean(data, partial=True)
    if "servings" in vals and not any(k in vals for k in MACRO_FIELDS):
        # Only the count changed ("I had 3, not 1"): the numbers follow it
        ratio = vals["servings"] / (e.servings or 1)
        for k in MACRO_FIELDS:
            v = getattr(e, k)
            if v is not None:
                setattr(e, k, round(v * ratio, 1))
    for k, v in vals.items():
        setattr(e, k, v)
    db.commit()
    db.refresh(e)
    return entry_to_dict(e)


@router.delete("/entries/{entry_id}", status_code=204)
def delete_entry(entry_id: int, user: User = Depends(diary_user), db: Session = Depends(get_db)):
    db.delete(_own_entry(db, user, entry_id))
    db.commit()


class CopyIn(BaseModel):
    from_day: date
    to_day: date
    meal: Optional[str] = None      # only this meal; omit for the whole day


@router.post("/entries/copy", status_code=201)
def copy_entries(data: CopyIn, user: User = Depends(diary_user), db: Session = Depends(get_db)):
    """'Same as yesterday': copies a day (or one meal of it) onto another day."""
    to_day = _check_day(data.to_day)
    q = db.query(FoodEntry).filter(FoodEntry.user_id == user.id, FoodEntry.day == data.from_day)
    if data.meal:
        q = q.filter(FoodEntry.meal == data.meal)
    src = q.order_by(FoodEntry.id).all()
    if not src:
        raise HTTPException(status_code=404, detail="Nothing was logged then")
    rows = [FoodEntry(user_id=user.id, day=to_day, meal=s.meal, name=s.name, amount=s.amount, servings=s.servings or 1, kcal=s.kcal,
                      protein=s.protein, carbs=s.carbs, fat=s.fat, fiber=s.fiber, sugar=s.sugar,
                      source=s.source, photo_url=s.photo_url) for s in src]
    db.add_all(rows)
    db.commit()
    for r in rows:
        db.refresh(r)
    return [entry_to_dict(r) for r in rows]


# ---------------------------------------------------------------------------
# Water
class WaterIn(BaseModel):
    day: Optional[date] = None
    ml: int


@router.post("/water", status_code=201)
def add_water(data: WaterIn, user: User = Depends(diary_user), db: Session = Depends(get_db)):
    if not (1 <= data.ml <= 3000):
        raise HTTPException(status_code=400, detail="That amount of water doesn't look right")
    w = WaterEntry(user_id=user.id, day=_check_day(data.day or _today()), ml=data.ml)
    db.add(w)
    db.commit()
    db.refresh(w)
    return {"id": w.id, "day": w.day.isoformat(), "ml": w.ml}


@router.delete("/water/{water_id}", status_code=204)
def delete_water(water_id: int, user: User = Depends(diary_user), db: Session = Depends(get_db)):
    w = db.query(WaterEntry).filter(WaterEntry.id == water_id, WaterEntry.user_id == user.id).first()
    if not w:
        raise HTTPException(status_code=404, detail="Not found")
    db.delete(w)
    db.commit()


# ---------------------------------------------------------------------------
# Weight
class WeightIn(BaseModel):
    day: Optional[date] = None
    kg: float


def _log_weight(db: Session, user_id: int, day: date, kg: float) -> WeightEntry:
    """One weigh-in per day: logging again the same day replaces it."""
    if not (15 <= kg <= 400):
        raise HTTPException(status_code=400, detail="That weight doesn't look right")
    row = db.query(WeightEntry).filter(WeightEntry.user_id == user_id, WeightEntry.day == day).first()
    if row:
        row.kg = round(kg, 2)
    else:
        row = WeightEntry(user_id=user_id, day=day, kg=round(kg, 2))
        db.add(row)
    return row


@router.get("/weight")
def list_weight(user: User = Depends(diary_user), db: Session = Depends(get_db)):
    rows = db.query(WeightEntry).filter(WeightEntry.user_id == user.id).order_by(WeightEntry.day).all()
    p = db.query(DiaryProfile).filter(DiaryProfile.user_id == user.id).first()
    return {"entries": [{"id": r.id, "day": r.day.isoformat(), "kg": r.kg} for r in rows],
            "goal_kg": p.goal_weight_kg if p else None}


@router.post("/weight", status_code=201)
def add_weight(data: WeightIn, user: User = Depends(diary_user), db: Session = Depends(get_db)):
    row = _log_weight(db, user.id, _check_day(data.day or _today()), data.kg)
    db.commit()
    db.refresh(row)
    return {"id": row.id, "day": row.day.isoformat(), "kg": row.kg}


@router.delete("/weight/{weight_id}", status_code=204)
def delete_weight(weight_id: int, user: User = Depends(diary_user), db: Session = Depends(get_db)):
    w = db.query(WeightEntry).filter(WeightEntry.id == weight_id, WeightEntry.user_id == user.id).first()
    if not w:
        raise HTTPException(status_code=404, detail="Not found")
    db.delete(w)
    db.commit()


# ---------------------------------------------------------------------------
# A day, and the longer summaries
def day_summary(db: Session, user: User, day: date) -> dict:
    entries = (db.query(FoodEntry).filter(FoodEntry.user_id == user.id, FoodEntry.day == day)
               .order_by(FoodEntry.created_at, FoodEntry.id).all())
    water = (db.query(WaterEntry).filter(WaterEntry.user_id == user.id, WaterEntry.day == day)
             .order_by(WaterEntry.id).all())
    weight = db.query(WeightEntry).filter(WeightEntry.user_id == user.id, WeightEntry.day == day).first()
    p = db.query(DiaryProfile).filter(DiaryProfile.user_id == user.id).first()
    target = _targets(p)
    totals = nu.sum_entries(entries)
    meals = {m: nu.sum_entries([e for e in entries if e.meal == m]) for m in nu.MEALS}
    kt = target["kcal"]
    workouts = (db.query(WorkoutEntry).filter(WorkoutEntry.user_id == user.id, WorkoutEntry.day == day)
                .order_by(WorkoutEntry.created_at, WorkoutEntry.id).all())
    burned = round(sum(w.kcal or 0 for w in workouts))
    net = round(totals["kcal"] - burned)   # ate 300, burned 400: -100
    return {
        "day": day.isoformat(), "entries": [entry_to_dict(e) for e in entries], "totals": totals, "meals": meals,
        "workouts": [workout_to_dict(w) for w in workouts], "burned_kcal": burned, "net_kcal": net,
        "target": target, "remaining_kcal": round(kt - net) if kt else None,
        "water_ml": sum(w.ml for w in water), "water": [{"id": w.id, "ml": w.ml} for w in water],
        "weight_kg": weight.kg if weight else None, "has_profile": p is not None,
        "units": (p.units if p else None) or "us",
    }


@router.get("/day")
async def get_day(day: Optional[date] = None, user: User = Depends(diary_user), db: Session = Depends(get_db)):
    day = day or _today()
    if day >= _today() - timedelta(days=1):
        # family meals that came due since the scheduler last ran (only already-worked-out estimates: no AI wait here)
        import family_meals
        p = db.query(DiaryProfile).filter(DiaryProfile.user_id == user.id).first()
        if p:
            await family_meals.sync_person(db, p, work_out=False)
    return day_summary(db, user, day)


@router.get("/stats")
def get_stats(range: str = Query("week", pattern="^(week|month|year|all)$"), end: Optional[date] = None,
              user: User = Depends(diary_user), db: Session = Depends(get_db)):
    end = end or _today()
    p = db.query(DiaryProfile).filter(DiaryProfile.user_id == user.id).first()
    food_rows = (db.query(FoodEntry.day, func.sum(FoodEntry.kcal), func.sum(FoodEntry.protein),
                          func.sum(FoodEntry.carbs), func.sum(FoodEntry.fat))
                 .filter(FoodEntry.user_id == user.id).group_by(FoodEntry.day).all())
    food_by_day = {d: {"kcal": float(k or 0), "protein": float(pr or 0), "carbs": float(c or 0), "fat": float(f or 0)}
                   for d, k, pr, c, f in food_rows}
    water_rows = (db.query(WaterEntry.day, func.sum(WaterEntry.ml)).filter(WaterEntry.user_id == user.id)
                  .group_by(WaterEntry.day).all())
    water_by_day = {d: int(ml or 0) for d, ml in water_rows}
    weights = [(w.day, w.kg) for w in db.query(WeightEntry).filter(WeightEntry.user_id == user.id)
               .order_by(WeightEntry.day).all()]
    burned_by_day = {d: float(k or 0) for d, k in db.query(WorkoutEntry.day, func.sum(WorkoutEntry.kcal))
                     .filter(WorkoutEntry.user_id == user.id).group_by(WorkoutEntry.day).all()}
    first = min(list(food_by_day) + list(water_by_day) + [d for d, _ in weights] + list(burned_by_day), default=None)
    out = nu.build_stats(range, end, food_by_day, water_by_day, weights, _targets(p), first, burned_by_day)
    out["streak"] = nu.streaks(set(food_by_day), _today())
    out["goal_weight_kg"] = p.goal_weight_kg if p else None
    return out


# ---------------------------------------------------------------------------
# Telegram: tie one private chat to this person's diary (so Emerald there can log for them)
@router.post("/telegram/link-code")
def telegram_link_code(user: User = Depends(diary_user), db: Session = Depends(get_db)):
    import diary_chat
    if not db.query(DiaryProfile).filter(DiaryProfile.user_id == user.id).first():
        raise HTTPException(status_code=400, detail="Set up your food diary first")
    return {"code": diary_chat.new_link_code(user.id), "minutes": diary_chat.CODE_MINUTES}


# Their assistant (John, Honey): the same one-time code, given to the assistant instead of sent on Telegram
@router.get("/assistants")
def assistants_list(user: User = Depends(diary_user), db: Session = Depends(get_db)):
    from models import AssistantLink
    rows = db.query(AssistantLink).filter(AssistantLink.user_id == user.id).order_by(AssistantLink.id).all()
    return [{"id": r.id, "assistant": r.assistant, "created_at": r.created_at.isoformat() if r.created_at else None,
             "last_used_at": r.last_used_at.isoformat() if r.last_used_at else None} for r in rows]


@router.delete("/assistants/{link_id}", status_code=204)
def assistants_remove(link_id: int, user: User = Depends(diary_user), db: Session = Depends(get_db)):
    from models import AssistantLink
    db.query(AssistantLink).filter(AssistantLink.id == link_id, AssistantLink.user_id == user.id).delete()
    db.commit()


@router.delete("/telegram", status_code=204)
def telegram_unlink(user: User = Depends(diary_user), db: Session = Depends(get_db)):
    p = db.query(DiaryProfile).filter(DiaryProfile.user_id == user.id).first()
    if p:
        p.telegram_chat_id = None
        db.commit()


# ---------------------------------------------------------------------------
# Intermittent fasting
FAST_PLANS = {"12:12": 12, "14:10": 14, "16:8": 16, "18:6": 18, "20:4": 20, "24:0": 24}


def _iso(dt: datetime | None) -> str | None:
    return dt.isoformat() + "Z" if dt else None


def fast_to_dict(f: FastingSession, now: datetime | None = None) -> dict:
    end = f.ended_at or now or datetime.utcnow()
    hours = max(0.0, (end - f.started_at).total_seconds() / 3600)
    return {"id": f.id, "started_at": _iso(f.started_at), "ended_at": _iso(f.ended_at), "plan": f.plan,
            "target_hours": f.target_hours, "hours": round(hours, 2), "reached": hours >= f.target_hours,
            "goal_at": _iso(f.started_at + timedelta(hours=f.target_hours))}


class FastStart(BaseModel):
    plan: Optional[str] = None
    hours: Optional[float] = None          # for a custom length
    started_at: Optional[datetime] = None  # when the last meal was, if earlier than now (UTC)


class FastPatch(BaseModel):
    started_at: Optional[datetime] = None
    ended_at: Optional[datetime] = None


def _naive_utc(d: datetime) -> datetime:
    from datetime import timezone
    return d.astimezone(timezone.utc).replace(tzinfo=None) if d.tzinfo else d


def _active_fast(db: Session, user_id: int) -> FastingSession | None:
    return (db.query(FastingSession).filter(FastingSession.user_id == user_id, FastingSession.ended_at.is_(None))
            .order_by(FastingSession.id.desc()).first())


@router.get("/fasting")
def get_fasting(user: User = Depends(diary_user), db: Session = Depends(get_db)):
    now = datetime.utcnow()
    p = db.query(DiaryProfile).filter(DiaryProfile.user_id == user.id).first()
    active = _active_fast(db, user.id)
    done = (db.query(FastingSession).filter(FastingSession.user_id == user.id, FastingSession.ended_at.isnot(None))
            .order_by(FastingSession.ended_at.desc()).limit(60).all())
    hist = [fast_to_dict(f) for f in done]
    month = [h for h in hist if h["ended_at"] and datetime.fromisoformat(h["ended_at"][:-1]) >= now - timedelta(days=30)]
    return {
        "now": _iso(now), "plan": (p.fasting_plan if p else None) or "16:8", "plans": FAST_PLANS,
        "active": fast_to_dict(active, now) if active else None, "history": hist[:30],
        "summary": {"completed_30d": sum(1 for h in month if h["reached"]), "fasts_30d": len(month),
                    "avg_hours_30d": round(sum(h["hours"] for h in month) / len(month), 1) if month else 0,
                    "longest_hours": max((h["hours"] for h in hist), default=0)},
    }


@router.post("/fasting/start", status_code=201)
def start_fast(data: FastStart, user: User = Depends(diary_user), db: Session = Depends(get_db)):
    if _active_fast(db, user.id):
        raise HTTPException(status_code=409, detail="A fast is already running")
    now = datetime.utcnow()
    if data.plan in FAST_PLANS:
        hours, plan = FAST_PLANS[data.plan], data.plan
    elif data.hours and 1 <= data.hours <= 72:
        hours, plan = float(data.hours), "custom"
    else:
        raise HTTPException(status_code=400, detail="Choose a plan, or a length between 1 and 72 hours")
    started = _naive_utc(data.started_at) if data.started_at else now
    if started > now + timedelta(minutes=5):
        raise HTTPException(status_code=400, detail="The start time can't be in the future")
    if started < now - timedelta(hours=72):
        raise HTTPException(status_code=400, detail="That start time is too far back")
    f = FastingSession(user_id=user.id, started_at=min(started, now), plan=plan, target_hours=hours)
    db.add(f)
    p = db.query(DiaryProfile).filter(DiaryProfile.user_id == user.id).first()
    if p and plan != "custom":
        p.fasting_plan = plan
    db.commit()
    db.refresh(f)
    return fast_to_dict(f)


@router.post("/fasting/stop")
def stop_fast(user: User = Depends(diary_user), db: Session = Depends(get_db)):
    f = _active_fast(db, user.id)
    if not f:
        raise HTTPException(status_code=404, detail="No fast is running")
    f.ended_at = datetime.utcnow()
    db.commit()
    db.refresh(f)
    return fast_to_dict(f)


@router.patch("/fasting/{fast_id}")
def edit_fast(fast_id: int, data: FastPatch, user: User = Depends(diary_user), db: Session = Depends(get_db)):
    f = db.query(FastingSession).filter(FastingSession.id == fast_id, FastingSession.user_id == user.id).first()
    if not f:
        raise HTTPException(status_code=404, detail="Not found")
    now = datetime.utcnow()
    start = _naive_utc(data.started_at) if data.started_at else f.started_at
    end = _naive_utc(data.ended_at) if data.ended_at else f.ended_at
    if start > now + timedelta(minutes=5) or (end and end > now + timedelta(minutes=5)):
        raise HTTPException(status_code=400, detail="That time is in the future")
    if end and end <= start:
        raise HTTPException(status_code=400, detail="The fast has to end after it starts")
    if (end or now) - start > timedelta(hours=96):
        raise HTTPException(status_code=400, detail="A fast can't be longer than 4 days")
    f.started_at, f.ended_at = start, end
    db.commit()
    db.refresh(f)
    return fast_to_dict(f)


@router.delete("/fasting/{fast_id}", status_code=204)
def delete_fast(fast_id: int, user: User = Depends(diary_user), db: Session = Depends(get_db)):
    f = db.query(FastingSession).filter(FastingSession.id == fast_id, FastingSession.user_id == user.id).first()
    if not f:
        raise HTTPException(status_code=404, detail="Not found")
    db.delete(f)
    db.commit()


# ---------------------------------------------------------------------------
# Fast logging: AI estimates, the food database, saved foods and meals
@router.post("/analyze")
async def analyze_meal(file: Optional[UploadFile] = File(None), text: str = Form(""),
                       user: User = Depends(diary_user), db: Session = Depends(get_db)):
    """A draft of what is on the plate, from a photo and/or a description. Nothing is saved:
    the person looks it over, changes what is off, and saves it with POST /diary/entries."""
    from routers import media
    photo_url = disk_path = None
    if file is not None and file.filename:
        data = await file.read()
        if len(data) > media.MAX_BYTES:
            raise HTTPException(status_code=413, detail="That photo is larger than 15 MB.")
        try:
            photo_url = media.save_image(data)
        except media.MediaError as e:
            raise HTTPException(status_code=400, detail=str(e))
        disk_path = os.path.join(media.MEDIA_DIR, photo_url.removeprefix("/media/"))
    try:
        draft = await diary_ai.analyze(db, text[:1000], disk_path)
    except diary_ai.DiaryAIError as e:
        raise HTTPException(status_code=503, detail=str(e))
    return {**draft, "photo_url": photo_url if draft["is_food"] else None}


@router.get("/foods/search")
async def search_foods(q: str = Query("", max_length=100)):
    try:
        return {"results": await diary_ai.search_foods(q)}
    except diary_ai.FoodLookupError as e:
        raise HTTPException(status_code=503, detail=str(e))


@router.get("/foods/barcode/{code}")
async def barcode(code: str):
    try:
        food = await diary_ai.barcode_food(code)
    except diary_ai.FoodLookupError as e:
        raise HTTPException(status_code=503 if "answer" in str(e) else 400, detail=str(e))
    if not food:
        raise HTTPException(status_code=404, detail="That barcode isn't in the food database yet. Type the food in by hand.")
    return food


class FoodIn(BaseModel):
    name: str
    amount: Optional[str] = None
    kcal: float = 0
    protein: float = 0
    carbs: float = 0
    fat: float = 0
    fiber: Optional[float] = None
    sugar: Optional[float] = None
    barcode: Optional[str] = None


def food_to_dict(f: SavedFood) -> dict:
    return {"id": f.id, "name": f.name, "amount": f.amount, "kcal": f.kcal or 0, "protein": f.protein or 0,
            "carbs": f.carbs or 0, "fat": f.fat or 0, "fiber": f.fiber, "sugar": f.sugar, "barcode": f.barcode}


@router.get("/foods/saved")
def list_saved_foods(user: User = Depends(diary_user), db: Session = Depends(get_db)):
    rows = db.query(SavedFood).filter(SavedFood.user_id == user.id).order_by(func.lower(SavedFood.name)).all()
    return [food_to_dict(f) for f in rows]


@router.post("/foods/saved", status_code=201)
def save_food(data: FoodIn, user: User = Depends(diary_user), db: Session = Depends(get_db)):
    vals = _clean(data)
    if db.query(SavedFood).filter(SavedFood.user_id == user.id).count() >= 500:
        raise HTTPException(status_code=400, detail="You have 500 saved foods, which is the limit. Remove some first.")
    dup = db.query(SavedFood).filter(SavedFood.user_id == user.id, func.lower(SavedFood.name) == vals["name"].lower(),
                                     SavedFood.amount == vals.get("amount")).first()
    f = dup or SavedFood(user_id=user.id)
    for k, v in vals.items():
        if k != "meal":
            setattr(f, k, v)
    f.barcode = re.sub(r"\D", "", data.barcode or "")[:14] or None
    db.add(f)
    db.commit()
    db.refresh(f)
    return food_to_dict(f)


@router.delete("/foods/saved/{food_id}", status_code=204)
def delete_saved_food(food_id: int, user: User = Depends(diary_user), db: Session = Depends(get_db)):
    f = db.query(SavedFood).filter(SavedFood.id == food_id, SavedFood.user_id == user.id).first()
    if not f:
        raise HTTPException(status_code=404, detail="Not found")
    db.delete(f)
    db.commit()


@router.get("/foods/recent")
def recent_foods(user: User = Depends(diary_user), db: Session = Depends(get_db)):
    """The last distinct foods this person logged, newest first, for one-tap re-logging."""
    rows = (db.query(FoodEntry).filter(FoodEntry.user_id == user.id, FoodEntry.day >= _today() - timedelta(days=60))
            .order_by(FoodEntry.day.desc(), FoodEntry.id.desc()).limit(300).all())
    seen, out = set(), []
    for e in rows:
        key = (e.name.lower(), e.amount or "")
        if key in seen:
            continue
        seen.add(key)
        out.append({"name": e.name, "amount": e.amount, "kcal": e.kcal or 0, "protein": e.protein or 0, "carbs": e.carbs or 0,
                    "fat": e.fat or 0, "fiber": e.fiber, "sugar": e.sugar})
        if len(out) >= 20:
            break
    return out


class MealIn(BaseModel):
    name: str
    items: list[FoodIn]


@router.get("/meals/saved")
def list_saved_meals(user: User = Depends(diary_user), db: Session = Depends(get_db)):
    rows = db.query(SavedMeal).filter(SavedMeal.user_id == user.id).order_by(func.lower(SavedMeal.name)).all()
    return [{"id": m.id, "name": m.name, "items": m.items, "kcal": round(sum(i.get("kcal") or 0 for i in m.items))} for m in rows]


@router.post("/meals/saved", status_code=201)
def save_meal(data: MealIn, user: User = Depends(diary_user), db: Session = Depends(get_db)):
    name = data.name.strip()[:200]
    if not name or not data.items or len(data.items) > 30:
        raise HTTPException(status_code=400, detail="Give the meal a name and at least one food")
    items = []
    for i in data.items:
        v = _clean(i)
        items.append({k: v.get(k) for k in ("name", "amount", "kcal", "protein", "carbs", "fat", "fiber", "sugar")})
    existing = db.query(SavedMeal).filter(SavedMeal.user_id == user.id, func.lower(SavedMeal.name) == name.lower()).first()
    m = existing or SavedMeal(user_id=user.id, name=name, items=items)
    m.items = items
    db.add(m)
    db.commit()
    db.refresh(m)
    return {"id": m.id, "name": m.name, "items": m.items, "kcal": round(sum(i.get("kcal") or 0 for i in m.items))}


@router.delete("/meals/saved/{meal_id}", status_code=204)
def delete_saved_meal(meal_id: int, user: User = Depends(diary_user), db: Session = Depends(get_db)):
    m = db.query(SavedMeal).filter(SavedMeal.id == meal_id, SavedMeal.user_id == user.id).first()
    if not m:
        raise HTTPException(status_code=404, detail="Not found")
    db.delete(m)
    db.commit()


class LogMealIn(BaseModel):
    day: date
    meal: str = "snack"


@router.post("/meals/saved/{meal_id}/log", status_code=201)
def log_saved_meal(meal_id: int, data: LogMealIn, user: User = Depends(diary_user), db: Session = Depends(get_db)):
    m = db.query(SavedMeal).filter(SavedMeal.id == meal_id, SavedMeal.user_id == user.id).first()
    if not m:
        raise HTTPException(status_code=404, detail="Not found")
    day = _check_day(data.day)
    meal = data.meal if data.meal in nu.MEALS else "snack"
    rows = [FoodEntry(user_id=user.id, day=day, meal=meal, source="saved", **{k: i.get(k) for k in
            ("name", "amount", "kcal", "protein", "carbs", "fat", "fiber", "sugar")}) for i in m.items]
    db.add_all(rows)
    db.commit()
    for r in rows:
        db.refresh(r)
    return [entry_to_dict(r) for r in rows]


# ---------------------------------------------------------------------------
# Workouts: calories burned come off what was eaten that day (worked out in code, editable by the person)
import workouts as wk  # noqa: E402

INTENSITIES = ("easy", "moderate", "hard")


def workout_to_dict(w: WorkoutEntry) -> dict:
    a = wk.BY_KEY.get(w.activity or "")
    return {"id": w.id, "day": w.day.isoformat(), "activity": w.activity, "custom_id": w.custom_id, "name": w.name,
            "emoji": (a or {}).get("emoji") or "💪", "minutes": w.minutes, "distance_km": w.distance_km,
            "intensity": w.intensity, "met": w.met, "kcal": round(w.kcal or 0), "kcal_edited": bool(w.kcal_edited),
            "source": w.source, "notes": w.notes}


def custom_to_dict(c: CustomWorkout) -> dict:
    return {"id": c.id, "name": c.name, "met": c.met, "minutes": c.minutes, "emoji": c.emoji or "💪"}


def work_out(db: Session, uid: int, *, activity: Optional[str], custom_id: Optional[int], minutes: float,
             distance_km: Optional[float], intensity: Optional[str]) -> dict:
    """Name, MET and calories for a workout, from the built-in list or the person's own. Raises HTTPException."""
    if not (1 <= minutes <= 24 * 60):
        raise HTTPException(status_code=400, detail="Minutes should be between 1 and 1440")
    if distance_km is not None and not (0 < distance_km <= 500):
        raise HTTPException(status_code=400, detail="That distance doesn't look right")
    weight = _latest_weight(db, uid)
    if custom_id:
        c = db.query(CustomWorkout).filter(CustomWorkout.id == custom_id, CustomWorkout.user_id == uid).first()
        if not c:
            raise HTTPException(status_code=404, detail="That workout isn't in your list")
        return {"name": c.name, "met": c.met, "kcal": wk.kcal(c.met, weight, minutes), "activity": None,
                "custom_id": c.id, "weight_assumed": not weight}
    if activity not in wk.BY_KEY:
        raise HTTPException(status_code=400, detail="Pick a workout from the list")
    e = wk.estimate(activity, minutes, weight, intensity=intensity if intensity in INTENSITIES else None,
                    distance_km=distance_km)
    return {"name": e["name"], "met": e["met"], "kcal": e["kcal"], "activity": activity, "custom_id": None,
            "weight_assumed": e["weight_assumed"], "speed_kmh": e.get("speed_kmh")}


@router.get("/workouts/catalog")
def workout_catalog(user: User = Depends(diary_user), db: Session = Depends(get_db)):
    mine = db.query(CustomWorkout).filter(CustomWorkout.user_id == user.id).order_by(CustomWorkout.name).all()
    recent_rows = (db.query(WorkoutEntry).filter(WorkoutEntry.user_id == user.id)
                   .order_by(WorkoutEntry.created_at.desc()).limit(40).all())
    recent, seen = [], set()
    for r in recent_rows:   # the last few different things they did, newest first
        key = ("c", r.custom_id) if r.custom_id else ("a", r.activity)
        if key in seen or not (r.custom_id or r.activity):
            continue
        seen.add(key)
        recent.append({"activity": r.activity, "custom_id": r.custom_id, "name": r.name, "minutes": r.minutes,
                       "distance_km": r.distance_km, "intensity": r.intensity})
        if len(recent) >= 6:
            break
    weight = _latest_weight(db, user.id)
    return {"categories": wk.catalog(), "custom": [custom_to_dict(c) for c in mine], "recent": recent,
            "weight_kg": weight, "weight_assumed": not weight}


class WorkoutIn(BaseModel):
    day: Optional[date] = None
    activity: Optional[str] = None
    custom_id: Optional[int] = None
    minutes: float = 30
    distance_km: Optional[float] = None
    intensity: Optional[str] = None
    kcal: Optional[float] = None       # sent only when the person typed their own number
    notes: Optional[str] = None


@router.post("/workouts/estimate")
def estimate_workout(data: WorkoutIn, user: User = Depends(diary_user), db: Session = Depends(get_db)):
    return work_out(db, user.id, activity=data.activity, custom_id=data.custom_id, minutes=data.minutes,
                    distance_km=data.distance_km, intensity=data.intensity)


def _kcal_in(v: Optional[float]) -> Optional[float]:
    if v is None:
        return None
    if not (0 <= v <= 10000):
        raise HTTPException(status_code=400, detail="Calories should be between 0 and 10000")
    return round(v)


@router.post("/workouts", status_code=201)
def add_workout(data: WorkoutIn, user: User = Depends(diary_user), db: Session = Depends(get_db)):
    day = _check_day(data.day or _today())
    calc = work_out(db, user.id, activity=data.activity, custom_id=data.custom_id, minutes=data.minutes,
                    distance_km=data.distance_km, intensity=data.intensity)
    own = _kcal_in(data.kcal)
    w = WorkoutEntry(user_id=user.id, day=day, activity=calc["activity"], custom_id=calc["custom_id"], name=calc["name"],
                     minutes=data.minutes, distance_km=data.distance_km,
                     intensity=data.intensity if data.intensity in INTENSITIES else None, met=calc["met"],
                     kcal=own if own is not None else calc["kcal"], kcal_edited=own is not None and own != calc["kcal"],
                     source="custom" if calc["custom_id"] else "preset", notes=(data.notes or "").strip()[:300] or None)
    db.add(w)
    db.commit()
    db.refresh(w)
    return workout_to_dict(w)


class WorkoutPatch(BaseModel):
    minutes: Optional[float] = None
    distance_km: Optional[float] = None
    clear_distance: bool = False
    intensity: Optional[str] = None
    kcal: Optional[float] = None
    recalculate: bool = False          # drop a typed number and go back to the worked-out one
    day: Optional[date] = None
    notes: Optional[str] = None


def _own_workout(db: Session, user: User, workout_id: int) -> WorkoutEntry:
    w = db.query(WorkoutEntry).filter(WorkoutEntry.id == workout_id, WorkoutEntry.user_id == user.id).first()
    if not w:
        raise HTTPException(status_code=404, detail="Workout not found")
    return w


@router.patch("/workouts/{workout_id}")
def change_workout(workout_id: int, data: WorkoutPatch, user: User = Depends(diary_user), db: Session = Depends(get_db)):
    w = _own_workout(db, user, workout_id)
    if data.minutes is not None:
        w.minutes = data.minutes
    if data.clear_distance:
        w.distance_km = None
    elif data.distance_km is not None:
        w.distance_km = data.distance_km
    if data.intensity is not None:
        w.intensity = data.intensity if data.intensity in INTENSITIES else None
    if data.day is not None:
        w.day = _check_day(data.day)
    if data.notes is not None:
        w.notes = data.notes.strip()[:300] or None
    own = _kcal_in(data.kcal)
    if own is not None:
        w.kcal, w.kcal_edited = own, True
    if (w.activity or w.custom_id) and (data.recalculate or not w.kcal_edited):
        # minutes or distance changed: the worked-out number follows (a typed number stays unless asked)
        calc = work_out(db, user.id, activity=w.activity, custom_id=w.custom_id, minutes=w.minutes,
                        distance_km=w.distance_km, intensity=w.intensity)
        w.met = calc["met"]
        if own is None:
            w.kcal, w.kcal_edited = calc["kcal"], False
    db.commit()
    db.refresh(w)
    return workout_to_dict(w)


@router.delete("/workouts/{workout_id}", status_code=204)
def delete_workout(workout_id: int, user: User = Depends(diary_user), db: Session = Depends(get_db)):
    db.delete(_own_workout(db, user, workout_id))
    db.commit()


class CustomWorkoutIn(BaseModel):
    name: str
    met: Optional[float] = None
    kcal_per_hour: Optional[float] = None   # easier to know than a MET: turned into one with their weight
    minutes: float = 30
    emoji: Optional[str] = None


@router.get("/workouts/custom")
def list_custom(user: User = Depends(diary_user), db: Session = Depends(get_db)):
    return [custom_to_dict(c) for c in db.query(CustomWorkout).filter(CustomWorkout.user_id == user.id)
            .order_by(CustomWorkout.name).all()]


@router.post("/workouts/custom", status_code=201)
def add_custom(data: CustomWorkoutIn, user: User = Depends(diary_user), db: Session = Depends(get_db)):
    name = data.name.strip()[:200]
    if not name:
        raise HTTPException(status_code=400, detail="Give it a name")
    if data.met is not None:
        met = data.met
    elif data.kcal_per_hour is not None:
        weight = _latest_weight(db, user.id) or wk.DEFAULT_WEIGHT_KG
        met = data.kcal_per_hour / weight + 1.0   # the inverse of (MET - 1) x kg x hours
    else:
        raise HTTPException(status_code=400, detail="Say how hard it is, or how many calories an hour it burns")
    if not (1.0 <= met <= 25.0):
        raise HTTPException(status_code=400, detail="That's more than any workout burns. Check the number.")
    if not (1 <= data.minutes <= 1440):
        raise HTTPException(status_code=400, detail="Minutes should be between 1 and 1440")
    c = CustomWorkout(user_id=user.id, name=name, met=round(met, 2), minutes=data.minutes, emoji=(data.emoji or "")[:16] or None)
    db.add(c)
    db.commit()
    db.refresh(c)
    return custom_to_dict(c)


@router.delete("/workouts/custom/{custom_id}", status_code=204)
def delete_custom(custom_id: int, user: User = Depends(diary_user), db: Session = Depends(get_db)):
    c = db.query(CustomWorkout).filter(CustomWorkout.id == custom_id, CustomWorkout.user_id == user.id).first()
    if not c:
        raise HTTPException(status_code=404, detail="Not found")
    db.delete(c)   # logged workouts keep their name and calories (custom_id is set to null)
    db.commit()
