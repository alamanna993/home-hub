"""Memory verses: each person learns verses at their own pace, from the offline Bible.

Reviews are spaced out (spaced repetition): after each try the person says how it went, and the verse comes back
sooner (didn't know it) or later (easy). A verse counts as learned once its gap reaches LEARNED_DAYS.
The family can also have a verse of the week, shown on the kitchen wall."""
import json
import re
from datetime import date, datetime, timedelta
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy.orm import Session

import bible
import weather
from auth import get_current_user
from database import get_db
from models import FamilyMember, MemoryVerse, User
from routers.rewards import grown_up

router = APIRouter(prefix="/memory", tags=["memory"])

LEARNED_DAYS = 21
MAX_VERSES_IN_ONE = 6        # a memory verse is a few verses at most, not a chapter
MAX_PER_PERSON = 200
RATINGS = ("again", "almost", "good", "easy")
WEEK_KEY = "memory_week"


def next_gap(interval: int, rating: str) -> int:
    """Days until the next review after this rating (0 = again today)."""
    if rating == "again":
        return 0
    if rating == "almost":
        return 1 if interval < 1 else max(1, round(interval * 1.2))
    if rating == "good":
        return 4 if interval < 1 else max(interval + 1, round(interval * 2.5))
    return 9 if interval < 1 else max(interval + 2, round(interval * 3.5))   # easy


def _gaps(interval: int) -> dict:
    return {r: min(365, next_gap(interval, r)) for r in RATINGS}


def _dict(v: MemoryVerse, today: date) -> dict:
    return {"id": v.id, "member_id": v.member_id, "reference": v.reference, "version": v.version, "text": v.text,
            "interval_days": v.interval_days or 0, "due": v.due.isoformat(), "is_due": v.due <= today,
            "reviews": v.reviews or 0, "learned": (v.interval_days or 0) >= LEARNED_DAYS,
            "last_rating": v.last_rating, "gaps": _gaps(v.interval_days or 0)}


ACROSTIC = re.compile("^[֐-׿]+\\s+[A-Z]+\\.\\s*")   # KJV Psalm 119's "נ NUN." headings


def _text(p: dict) -> str:
    return " ".join(ACROSTIC.sub("", x["text"]).strip() for x in p["verses"])


def _version_for(db: Session, m: FamilyMember, asked: Optional[str]) -> str:
    """The version asked for, else the one this person reads (if they have a login), else the default."""
    code = bible.normalize(asked)
    if asked and not code:
        raise HTTPException(status_code=400, detail=f"{asked} isn't one of the stored versions")
    if not code:
        u = db.query(User).filter(User.family_member_id == m.id).first()
        code = bible.normalize(u.bible_version) if u and u.bible_version else None
    return code or bible.label(bible.DEFAULT)


def _look_up(reference: str, version: str) -> dict:
    if not bible.available():
        raise HTTPException(status_code=400, detail="This server doesn't have the offline Bible")
    try:
        p = bible.passage(reference.strip(), version)
    except bible.BibleError as e:
        raise HTTPException(status_code=400, detail=str(e))
    if len(p["verses"]) > MAX_VERSES_IN_ONE:
        raise HTTPException(status_code=400, detail=f"That's {len(p['verses'])} verses. Pick up to {MAX_VERSES_IN_ONE} to learn at once")
    return p


def _member(db: Session, member_id: int) -> FamilyMember:
    m = db.get(FamilyMember, member_id)
    if not m:
        raise HTTPException(status_code=404, detail="Person not found")
    return m


def week(db: Session) -> Optional[dict]:
    try:
        w = json.loads(weather.get(db, WEEK_KEY, "") or "null")
    except ValueError:
        return None
    return w if isinstance(w, dict) and w.get("reference") else None


@router.get("/")
def family(db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    """Everyone's verses and progress, and the verse of the week (with who has it learned)."""
    today = date.today()
    rows = db.query(MemoryVerse).order_by(MemoryVerse.due, MemoryVerse.id).all()
    members = db.query(FamilyMember).order_by(FamilyMember.name).all()
    w = week(db)
    people = []
    for m in members:
        mine = [v for v in rows if v.member_id == m.id]
        people.append({"member_id": m.id, "name": m.name, "icon": m.icon, "photo_url": m.photo_url, "color": m.color,
                       "verses": [_dict(v, today) for v in mine],
                       "due": sum(1 for v in mine if v.due <= today),
                       "learned": sum(1 for v in mine if (v.interval_days or 0) >= LEARNED_DAYS)})
    if w:
        key = w["reference"].lower()
        have = [v for v in rows if v.reference.lower() == key]
        w = {**w, "learning": len({v.member_id for v in have}),
             "learned": len({v.member_id for v in have if (v.interval_days or 0) >= LEARNED_DAYS})}
    me = user.family_member_id if not getattr(user, "via_key", False) else None
    return {"people": people, "week": w, "me": me, "available": bible.available(),
            "can_set_week": not getattr(user, "via_key", False) and (user.account_kind or "person") != "service"}


class WeekIn(BaseModel):
    reference: str
    version: Optional[str] = None
    add_for: list[int] = []        # people to start learning it


@router.put("/week")
def set_week(data: WeekIn, db: Session = Depends(get_db), _: User = Depends(grown_up)):
    """Choose the family's verse of the week (shown on the kitchen wall), and add it for whoever's learning it."""
    code = bible.normalize(data.version) or bible.label(bible.DEFAULT)
    p = _look_up(data.reference, code)
    text = _text(p)
    weather.put(db, WEEK_KEY, json.dumps({"reference": p["reference"], "version": p["version"] or code, "text": text,
                                          "since": date.today().isoformat()}))
    added = []
    for mid in dict.fromkeys(data.add_for):
        m = _member(db, mid)
        if not db.query(MemoryVerse).filter(MemoryVerse.member_id == m.id, MemoryVerse.reference.ilike(p["reference"])).first():
            add_verse(db, m, p["reference"], data.version)
            added.append(m.name)
    db.commit()
    return {"week": week(db), "added_for": added}


@router.delete("/week")
def clear_week(db: Session = Depends(get_db), _: User = Depends(grown_up)):
    weather.put(db, WEEK_KEY, None)
    return {"ok": True}


class AddIn(BaseModel):
    member_id: int
    reference: str
    version: Optional[str] = None


def add_verse(db: Session, m: FamilyMember, reference: str, version: Optional[str]) -> MemoryVerse:
    code = _version_for(db, m, version)
    p = _look_up(reference, code)
    if db.query(MemoryVerse).filter(MemoryVerse.member_id == m.id, MemoryVerse.reference.ilike(p["reference"])).first():
        raise HTTPException(status_code=400, detail=f"{m.name} already has {p['reference']}")
    if db.query(MemoryVerse).filter(MemoryVerse.member_id == m.id).count() >= MAX_PER_PERSON:
        raise HTTPException(status_code=400, detail=f"Up to {MAX_PER_PERSON} verses each")
    v = MemoryVerse(member_id=m.id, reference=p["reference"], version=p["version"] or code,
                    text=_text(p), interval_days=0, due=date.today())
    db.add(v)
    return v


@router.post("/", status_code=201)
def add(data: AddIn, db: Session = Depends(get_db)):
    """Start learning a verse (or a short passage like Philippians 4:6-7). It's due straight away."""
    v = add_verse(db, _member(db, data.member_id), data.reference, data.version)
    db.commit()
    db.refresh(v)
    return _dict(v, date.today())


@router.delete("/{verse_id}")
def remove(verse_id: int, db: Session = Depends(get_db)):
    v = db.get(MemoryVerse, verse_id)
    if not v:
        raise HTTPException(status_code=404, detail="Verse not found")
    db.delete(v)
    db.commit()
    return {"ok": True}


class ReviewIn(BaseModel):
    rating: str


@router.post("/{verse_id}/review")
def review(verse_id: int, data: ReviewIn, db: Session = Depends(get_db)):
    """How it went: again | almost | good | easy. Sets when the verse comes back."""
    if data.rating not in RATINGS:
        raise HTTPException(status_code=400, detail=f"rating must be one of {RATINGS}")
    v = db.get(MemoryVerse, verse_id)
    if not v:
        raise HTTPException(status_code=404, detail="Verse not found")
    gap = min(365, next_gap(v.interval_days or 0, data.rating))
    v.interval_days = gap
    v.due = date.today() + timedelta(days=gap)
    v.reviews = (v.reviews or 0) + 1
    v.last_rating = data.rating
    v.last_reviewed_at = datetime.utcnow()
    db.commit()
    return _dict(v, date.today())
