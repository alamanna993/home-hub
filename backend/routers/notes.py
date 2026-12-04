"""The family note board: a note drawn with a finger, on the kitchen wall or a phone.

The newest note is the one on the wall. Older ones are kept for a while so a wiped note can come back."""
import re
from datetime import datetime
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy.orm import Session

from auth import get_current_user
from database import get_db
from models import FamilyMember, FamilyNote, User

router = APIRouter(prefix="/notes", tags=["notes"])

WIDTH, HEIGHT = 1600, 900
MAX_STROKES = 600
MAX_POINTS = 40_000
KEEP = 30                     # older notes beyond this are removed
COLOR = re.compile(r"^#[0-9a-fA-F]{6}$")


class Stroke(BaseModel):
    c: str
    w: float
    p: list[list[float]]


class NoteIn(BaseModel):
    strokes: list[Stroke]


def _clean(strokes: list[Stroke]) -> list[dict]:
    if not strokes:
        raise HTTPException(status_code=400, detail="The note is empty")
    if len(strokes) > MAX_STROKES or sum(len(s.p) for s in strokes) > MAX_POINTS:
        raise HTTPException(status_code=400, detail="That note is too big. Clear some of it and try again")
    out = []
    for s in strokes:
        if not COLOR.match(s.c):
            raise HTTPException(status_code=400, detail="Unknown pen colour")
        pts = [[round(min(max(x, 0), WIDTH), 1), round(min(max(y, 0), HEIGHT), 1)] for x, y, *_ in s.p]
        if pts:
            out.append({"c": s.c, "w": round(min(max(s.w, 1), 80), 1), "p": pts})
    if not out:
        raise HTTPException(status_code=400, detail="The note is empty")
    return out


def _who(db: Session, user: User) -> str:
    if (user.account_kind or "person") == "service":
        return "Kitchen"
    m = db.get(FamilyMember, user.family_member_id) if user.family_member_id else None
    return m.name if m else user.username


def _dict(n: FamilyNote, strokes: bool = True) -> dict:
    out = {"id": n.id, "created_by": n.created_by, "created_at": n.created_at.isoformat() if n.created_at else None,
           "width": WIDTH, "height": HEIGHT}
    if strokes:
        out["strokes"] = n.strokes
    return out


@router.get("/current")
def current(db: Session = Depends(get_db)):
    n = db.query(FamilyNote).order_by(FamilyNote.id.desc()).first()
    return {"note": _dict(n) if n else None}


@router.get("/")
def recent(db: Session = Depends(get_db)):
    return [_dict(n) for n in db.query(FamilyNote).order_by(FamilyNote.id.desc()).limit(10).all()]


@router.post("/", status_code=201)
def post(data: NoteIn, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    """Put up a new note (it replaces the one on the wall; the old one is kept in the recent list)."""
    if getattr(user, "via_key", False):
        raise HTTPException(status_code=403, detail="Notes are drawn in the app")
    n = FamilyNote(strokes=_clean(data.strokes), created_by=_who(db, user), created_at=datetime.utcnow())
    db.add(n)
    db.flush()
    for old in db.query(FamilyNote).order_by(FamilyNote.id.desc()).offset(KEEP).all():
        db.delete(old)
    db.commit()
    db.refresh(n)
    return _dict(n)


@router.post("/{note_id}/again", status_code=201)
def put_back(note_id: int, db: Session = Depends(get_db)):
    """Put an older note back on the wall."""
    old = db.get(FamilyNote, note_id)
    if not old:
        raise HTTPException(status_code=404, detail="Note not found")
    n = FamilyNote(strokes=old.strokes, created_by=old.created_by, created_at=datetime.utcnow())
    db.add(n)
    db.commit()
    db.refresh(n)
    return _dict(n)


@router.delete("/{note_id}")
def remove(note_id: int, db: Session = Depends(get_db)):
    n = db.get(FamilyNote, note_id)
    if not n:
        raise HTTPException(status_code=404, detail="Note not found")
    db.delete(n)
    db.commit()
    return {"ok": True}
