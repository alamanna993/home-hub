"""Themes: what the wall and each person show today, the family's theme settings, and each person's own pick."""
from datetime import datetime, timedelta
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy.orm import Session

import themes as th
from auth import get_current_user, require_admin
from database import get_db
from models import User

router = APIRouter(prefix="/themes", tags=["themes"], dependencies=[Depends(get_current_user)])


def _family_out(db: Session) -> dict:
    s = th.family_settings(db)
    trial = s["trial"]
    if trial:
        try:
            if datetime.fromisoformat(trial["until"]) <= datetime.utcnow():
                trial = None
        except (KeyError, ValueError):
            trial = None
    return {"pinned": s["pinned"], "seasons": s["seasons"], "motion": s["motion"], "trial": trial,
            "family_name": th.family_name(db)}


@router.get("/current")
def current(db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    """wall: the kitchen wall (a trial included). mine: this login in the app."""
    return {"wall": th.resolve_family(db, with_trial=True), "mine": th.resolve_person(db, user)}


@router.get("/catalog")
def get_catalog(db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    kind, var = th.parse_choice(user.theme_choice)
    return {"themes": th.catalog(db), "family": _family_out(db),
            "mine": {"choice": user.theme_choice or "family", "kind": kind, "variant": var}}


class Pick(BaseModel):
    id: str
    variant: Optional[str] = None


class FamilyIn(BaseModel):
    pinned: Optional[Pick] = None
    unpin: Optional[bool] = None
    variants: Optional[dict[str, str]] = None     # theme id -> variant the family uses
    approved: Optional[dict[str, bool]] = None    # approve or send back to draft
    seasons: Optional[bool] = None
    motion: Optional[bool] = None
    family_name: Optional[str] = None


def _check(theme_id: str, variant: Optional[str]) -> None:
    t = th.CATALOG.get(theme_id)
    if not t:
        raise HTTPException(status_code=400, detail="There's no theme by that name")
    if variant and variant not in dict(t["variants"]):
        raise HTTPException(status_code=400, detail=f"{t['name']} has no design called {variant}")


@router.put("/family")
def put_family(data: FamilyIn, db: Session = Depends(get_db), _: User = Depends(require_admin)):
    s = th.family_settings(db)
    if data.approved:
        for tid, ok in data.approved.items():
            _check(tid, None)
            s["approved"][tid] = bool(ok)
    if data.variants:
        for tid, v in data.variants.items():
            _check(tid, v)
            s["variants"][tid] = v
    if data.unpin:
        s["pinned"] = None
    if data.pinned:
        _check(data.pinned.id, data.pinned.variant)
        if not th.is_approved(data.pinned.id, s):
            raise HTTPException(status_code=400, detail="Approve this theme before pinning it. You can try it on the wall first")
        s["pinned"] = {"id": data.pinned.id, "variant": data.pinned.variant}
    if data.seasons is not None:
        s["seasons"] = data.seasons
    if data.motion is not None:
        s["motion"] = data.motion
    th.save_family_settings(db, s)
    if data.family_name is not None:
        th._put(db, th.FAMILY_NAME_KEY, data.family_name.strip()[:60] or None)
    return {"themes": th.catalog(db), "family": _family_out(db), "wall": th.resolve_family(db, with_trial=True)}


@router.post("/trial")
def start_trial(data: Pick, db: Session = Depends(get_db), _: User = Depends(require_admin)):
    """Show a theme (a draft too) on the wall for ten minutes."""
    _check(data.id, data.variant)
    s = th.family_settings(db)
    until = (datetime.utcnow() + timedelta(minutes=th.TRIAL_MINUTES)).isoformat(timespec="seconds")
    s["trial"] = {"id": data.id, "variant": data.variant, "until": until}
    th.save_family_settings(db, s)
    return {"family": _family_out(db), "wall": th.resolve_family(db, with_trial=True)}


@router.delete("/trial")
def stop_trial(db: Session = Depends(get_db), _: User = Depends(require_admin)):
    s = th.family_settings(db)
    s["trial"] = None
    th.save_family_settings(db, s)
    return {"family": _family_out(db), "wall": th.resolve_family(db, with_trial=True)}


class MineIn(BaseModel):
    choice: str          # "family", "plain" or "<theme>:<variant>"


@router.put("/mine")
def put_mine(data: MineIn, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    """This person's own theme, kept with their login so it's the same on every device."""
    if getattr(user, "via_key", False) or (user.account_kind or "person") == "service":
        raise HTTPException(status_code=400, detail="A shared screen always shows the family's theme")
    choice = data.choice.strip()
    if choice not in ("family", "plain"):
        tid, _, var = choice.partition(":")
        _check(tid, var or None)
        if not th.is_approved(tid, th.family_settings(db)):
            raise HTTPException(status_code=400, detail="That theme is still a draft")
    row = db.get(User, user.id)
    row.theme_choice = None if choice == "family" else choice
    db.commit()
    return {"choice": choice, "mine": th.resolve_person(db, row)}
