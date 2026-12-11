"""Leftovers: save a meal's leftovers, list what's in the fridge, mark them eaten or tossed, plan them as a meal."""
from datetime import date, datetime, timedelta
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy.orm import Session

import leftovers as lo
from auth import get_current_user
from database import get_db
from models import Leftover, MealPlan, Recipe, User
from routers.meals import MEAL_TYPES, meal_to_dict

router = APIRouter(prefix="/leftovers", tags=["leftovers"], dependencies=[Depends(get_current_user)])


class LeftoverIn(BaseModel):
    meal_plan_id: Optional[int] = None    # from a planned meal: its title, recipe and day
    title: Optional[str] = None           # or by name (takeout, something not on the plan)
    made_on: Optional[date] = None
    days: Optional[int] = None            # good for this many days (default: the family's setting)
    frozen: bool = False
    servings: Optional[int] = None
    note: Optional[str] = None


class LeftoverPatch(BaseModel):
    title: Optional[str] = None
    days: Optional[int] = None            # good for this many days from the day it was made
    good_until: Optional[date] = None
    servings: Optional[int] = None
    note: Optional[str] = None
    frozen: Optional[bool] = None         # true: into the freezer today (about 3 months)
    status: Optional[str] = None          # eaten | tossed | in (back in the fridge after a mistaken tap)
    ate_some: Optional[bool] = None       # one serving eaten; the last one finishes it
    by: Optional[str] = None              # who did it, when a chat button reports for someone


class PlanIn(BaseModel):
    date: date
    meal_type: str = "lunch"


def _get(db: Session, lid: int) -> Leftover:
    l = db.get(Leftover, lid)
    if not l:
        raise HTTPException(status_code=404, detail="That leftover isn't on the list anymore")
    return l


@router.get("/")
def list_leftovers(all: bool = False, db: Session = Depends(get_db)):
    """What's in the fridge and freezer, the soonest to go first; with all=1 also the last 30 days' finished ones."""
    rows = db.query(Leftover).filter(Leftover.status == "in").order_by(Leftover.good_until, Leftover.id).all()
    out = {"leftovers": [lo.to_dict(l) for l in rows], "default_days": lo.default_days(db)}
    if all:
        since = datetime.utcnow() - timedelta(days=30)
        done = (db.query(Leftover).filter(Leftover.status != "in", Leftover.finished_at >= since)
                .order_by(Leftover.finished_at.desc()).all())
        out["finished"] = [lo.to_dict(l) for l in done]
    return out


@router.post("/", status_code=201)
def save_leftovers(data: LeftoverIn, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    title, recipe_id, meal_type, made_on = (data.title or "").strip(), None, None, data.made_on or date.today()
    if data.meal_plan_id:
        meal = db.get(MealPlan, data.meal_plan_id)
        if not meal:
            raise HTTPException(status_code=404, detail="That meal isn't on the plan anymore")
        title = title or meal.title
        recipe_id, meal_type = meal.recipe_id, meal.meal_type
        made_on = data.made_on or meal.date
    if not title:
        raise HTTPException(status_code=400, detail="Say what the leftovers are, like \"chili\"")
    if made_on > date.today():
        raise HTTPException(status_code=400, detail="Leftovers can't be from a meal that hasn't happened yet")
    days = data.days if data.days is not None else lo.default_days(db)
    if not 0 <= days <= 30:
        raise HTTPException(status_code=400, detail="Leftovers keep between 0 and 30 days; use the freezer for longer")
    l = Leftover(title=title[:200], meal_plan_id=data.meal_plan_id, recipe_id=recipe_id, meal_type=meal_type,
                 made_on=made_on, good_until=made_on + timedelta(days=days), servings=data.servings,
                 note=(data.note or "").strip()[:300] or None, created_by=lo.who(db, user))
    if data.frozen:
        lo.freeze(l)
    db.add(l)
    db.commit()
    db.refresh(l)
    return lo.to_dict(l)


@router.patch("/{lid}")
def update_leftover(lid: int, data: LeftoverPatch, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    l = _get(db, lid)
    by = (data.by or "").strip()[:100] or lo.who(db, user)
    if data.title is not None:
        if not data.title.strip():
            raise HTTPException(status_code=400, detail="A leftover needs a name")
        l.title = data.title.strip()[:200]
    if data.note is not None:
        l.note = data.note.strip()[:300] or None
    if data.servings is not None:
        l.servings = max(data.servings, 0) or None
    if data.days is not None:
        if not 0 <= data.days <= 30:
            raise HTTPException(status_code=400, detail="Leftovers keep between 0 and 30 days; use the freezer for longer")
        l.good_until, l.frozen = l.made_on + timedelta(days=data.days), False
    if data.good_until is not None:
        l.good_until = data.good_until
    if data.frozen is True and not l.frozen:
        lo.freeze(l)
    elif data.frozen is False and l.frozen:
        l.frozen = False
        l.good_until = date.today() + timedelta(days=lo.default_days(db))   # thawed: counts again from today
    if data.ate_some:
        if l.status != "in":
            raise HTTPException(status_code=400, detail="That one's already finished")
        if l.servings and l.servings > 1:
            l.servings -= 1
        else:
            l.servings = None
            lo.finish(l, "eaten", by)
    if data.status is not None:
        if data.status not in ("in", "eaten", "tossed"):
            raise HTTPException(status_code=400, detail="status must be eaten, tossed or in")
        if data.status == "in":
            l.status, l.finished_at, l.finished_by = "in", None, None
        elif l.status == "in":                     # a second tap from another phone changes nothing
            lo.finish(l, data.status, by)
    db.commit()
    db.refresh(l)
    return lo.to_dict(l)


@router.delete("/{lid}")
def delete_leftover(lid: int, db: Session = Depends(get_db)):
    db.delete(_get(db, lid))
    db.commit()
    return {"ok": True}


@router.post("/{lid}/plan", status_code=201)
def plan_leftover(lid: int, data: PlanIn, db: Session = Depends(get_db)):
    """Put it on the meal plan as "Leftover chili": with its recipe, so the food diaries count it."""
    l = _get(db, lid)
    if data.meal_type not in MEAL_TYPES:
        raise HTTPException(status_code=400, detail=f"meal_type must be one of {MEAL_TYPES}")
    recipe = db.get(Recipe, l.recipe_id) if l.recipe_id else None
    title = l.title if l.title.lower().startswith("leftover") else f"Leftover {l.title[:1].lower()}{l.title[1:]}"
    meal = MealPlan(date=data.date, meal_type=data.meal_type, title=title[:200], recipe_id=recipe.id if recipe else None,
                    notes=f"Leftovers from {l.made_on.strftime('%A, %B %d').replace(' 0', ' ')}")
    db.add(meal)
    db.commit()
    db.refresh(meal)
    return {"meal": meal_to_dict(meal), "leftover": lo.to_dict(l)}
