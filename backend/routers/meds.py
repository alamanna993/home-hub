"""Vitamins and medicine: each person's own list, today's doses, and a Telegram reminder at each time until it's taken.

Private to the signed-in person, like the food diary: the bots' key and shared (service) logins are refused, and
nothing here shows on the kitchen wall or in the family briefing. Reminders go only to the person's own linked
private Telegram chat (the one linked from the food diary)."""
import logging
import re
from collections import defaultdict
from datetime import date, datetime, timedelta
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy.orm import Session

from auth import get_current_user
from database import get_db
from models import DiaryProfile, Medicine, MedicineDose, User

logger = logging.getLogger("homehub-meds")

KINDS = ("vitamin", "medicine")
MAX_MEDS = 40
MAX_TIMES = 6
REMIND_FOR_MIN = 120          # keep the reminder's window open this long after the time
HHMM = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")


def meds_user(user: User = Depends(get_current_user)) -> User:
    if getattr(user, "via_key", False):
        raise HTTPException(status_code=403, detail="Medicines are private to each person")
    if (user.account_kind or "person") == "service":
        raise HTTPException(status_code=403, detail="This is a shared account; it has no medicine list")
    return user


router = APIRouter(prefix="/meds", tags=["meds"], dependencies=[Depends(meds_user)])


# ------------------------------------------------------------------ the rules, shared with the reminders and Emerald
def slots(m: Medicine, d: date) -> list[str]:
    """The times this medicine is due on a day (none when paused, as-needed, or not one of its days)."""
    if m.paused or not m.times:
        return []
    if m.days and d.weekday() not in m.days:
        return []
    return sorted(m.times)


def low(m: Medicine) -> bool:
    return m.stock is not None and m.refill_at is not None and m.stock <= m.refill_at


def hm(slot: str) -> str:
    """'08:00' -> '8:00 AM'"""
    t = datetime.strptime(slot, "%H:%M")
    return t.strftime("%I:%M %p").lstrip("0")


def _iso(dt: datetime | None) -> str | None:
    return dt.isoformat() + "Z" if dt else None


def med_to_dict(db: Session, m: Medicine) -> dict:
    last = (db.query(MedicineDose).filter(MedicineDose.medicine_id == m.id, MedicineDose.status == "taken")
            .order_by(MedicineDose.at.desc()).first())
    return {"id": m.id, "name": m.name, "kind": m.kind or "vitamin", "dose": m.dose, "times": sorted(m.times or []),
            "days": sorted(m.days or []), "note": m.note, "remind": m.remind is not False, "stock": m.stock,
            "per_dose": m.per_dose or 1, "refill_at": m.refill_at, "paused": bool(m.paused), "low": low(m),
            "as_needed": not m.times, "last_taken": _iso(last.at) if last else None}


def today_list(db: Session, uid: int, now: datetime | None = None) -> list[dict]:
    """Today's scheduled doses, in time order, each with whether it's been taken or skipped."""
    now = now or datetime.now()
    day, clock = now.date(), now.strftime("%H:%M")
    meds = db.query(Medicine).filter(Medicine.user_id == uid).order_by(Medicine.name).all()
    done = {(d.medicine_id, d.slot): d for d in db.query(MedicineDose).filter(MedicineDose.user_id == uid, MedicineDose.day == day)}
    out = []
    for m in meds:
        for s in slots(m, day):
            d = done.get((m.id, s))
            out.append({"medicine_id": m.id, "name": m.name, "kind": m.kind or "vitamin", "dose": m.dose, "note": m.note,
                        "slot": s, "status": d.status if d else None, "at": _iso(d.at) if d else None,
                        "due": not d and s <= clock, "low": low(m)})
    out.sort(key=lambda x: (x["slot"], x["name"].lower()))
    return out


def mark(db: Session, m: Medicine, day: date, slot: str, status: str = "taken") -> MedicineDose:
    """Taken or skipped, once per medicine, day and time: a second tap changes nothing, and the count only moves once."""
    d = (db.query(MedicineDose).filter(MedicineDose.medicine_id == m.id, MedicineDose.day == day, MedicineDose.slot == slot)
         .first())
    if d and d.status == status:
        return d
    if not d:
        d = MedicineDose(medicine_id=m.id, user_id=m.user_id, day=day, slot=slot, status=status, counted=0)
        db.add(d)
    d.status, d.at = status, datetime.utcnow()
    if status == "taken" and m.stock is not None and not d.counted:
        n = min(m.per_dose or 1, m.stock)
        m.stock -= n
        d.counted = n
    elif status == "skipped" and d.counted:
        m.stock = (m.stock or 0) + d.counted
        d.counted = 0
    return d


def unmark(db: Session, m: Medicine, d: MedicineDose) -> None:
    if d.counted and m.stock is not None:
        m.stock += d.counted
    db.delete(d)


# ------------------------------------------------------------------ the list
class MedIn(BaseModel):
    name: Optional[str] = None
    kind: Optional[str] = None
    dose: Optional[str] = None
    times: Optional[list[str]] = None
    days: Optional[list[int]] = None
    note: Optional[str] = None
    remind: Optional[bool] = None
    stock: Optional[int] = None
    per_dose: Optional[int] = None
    refill_at: Optional[int] = None
    paused: Optional[bool] = None


def _apply(m: Medicine, data: MedIn) -> None:
    sent = data.model_dump(exclude_unset=True)
    if "name" in sent:
        name = (data.name or "").strip()
        if not name:
            raise HTTPException(status_code=400, detail="Give it a name")
        m.name = name[:80]
    if "kind" in sent:
        if data.kind not in KINDS:
            raise HTTPException(status_code=400, detail="Vitamin or medicine")
        m.kind = data.kind
    if "dose" in sent:
        m.dose = (data.dose or "").strip()[:60] or None
    if "note" in sent:
        m.note = (data.note or "").strip()[:200] or None
    if "times" in sent:
        times = sorted({t.strip() for t in (data.times or [])})
        if any(not HHMM.match(t) for t in times):
            raise HTTPException(status_code=400, detail="Times look like 08:00")
        if len(times) > MAX_TIMES:
            raise HTTPException(status_code=400, detail=f"At most {MAX_TIMES} times a day")
        m.times = times
    if "days" in sent:
        days = sorted({d for d in (data.days or []) if isinstance(d, int)})
        if any(d < 0 or d > 6 for d in days):
            raise HTTPException(status_code=400, detail="Days are 0 (Monday) to 6 (Sunday)")
        m.days = [] if len(days) == 7 else days
    if "remind" in sent:
        m.remind = bool(data.remind)
    if "paused" in sent:
        m.paused = bool(data.paused)
    for f, hi in (("stock", 10000), ("per_dose", 20), ("refill_at", 1000)):
        if f in sent:
            v = getattr(data, f)
            if v is not None and not (0 <= v <= hi) or (f == "per_dose" and v is not None and v < 1):
                raise HTTPException(status_code=400, detail=f"That {f.replace('_', ' ')} doesn't look right")
            setattr(m, f, v if f != "per_dose" else (v or 1))


def _mine(db: Session, user: User, med_id: int) -> Medicine:
    m = db.get(Medicine, med_id)
    if not m or m.user_id != user.id:
        raise HTTPException(status_code=404, detail="Not found")
    return m


def _linked(db: Session, user: User) -> dict:
    p = db.query(DiaryProfile).filter(DiaryProfile.user_id == user.id).first()
    return {"telegram_linked": bool(p and p.telegram_chat_id), "diary_set_up": bool(p)}


@router.get("/")
def list_meds(db: Session = Depends(get_db), user: User = Depends(meds_user)):
    meds = db.query(Medicine).filter(Medicine.user_id == user.id).order_by(Medicine.paused, Medicine.name).all()
    return {"medicines": [med_to_dict(db, m) for m in meds], "today": today_list(db, user.id), **_linked(db, user)}


@router.post("/", status_code=201)
def add_med(data: MedIn, db: Session = Depends(get_db), user: User = Depends(meds_user)):
    if db.query(Medicine).filter(Medicine.user_id == user.id).count() >= MAX_MEDS:
        raise HTTPException(status_code=400, detail=f"That's the most this list holds ({MAX_MEDS})")
    if not (data.name or "").strip():
        raise HTTPException(status_code=400, detail="Give it a name")
    m = Medicine(user_id=user.id, kind="vitamin", times=[], days=[], remind=True, per_dose=1, paused=False)
    _apply(m, data)
    db.add(m)
    db.commit()
    return med_to_dict(db, m)


@router.patch("/{med_id}")
def edit_med(med_id: int, data: MedIn, db: Session = Depends(get_db), user: User = Depends(meds_user)):
    m = _mine(db, user, med_id)
    _apply(m, data)
    db.commit()
    return med_to_dict(db, m)


@router.delete("/{med_id}", status_code=204)
def remove_med(med_id: int, db: Session = Depends(get_db), user: User = Depends(meds_user)):
    m = _mine(db, user, med_id)
    db.query(MedicineDose).filter(MedicineDose.medicine_id == m.id).delete()
    db.delete(m)
    db.commit()


# ------------------------------------------------------------------ taking a dose
class DoseIn(BaseModel):
    slot: Optional[str] = None        # a scheduled time; leave out for an as-needed dose (now)
    day: Optional[date] = None
    status: str = "taken"


def _check_day(d: date | None) -> date:
    today = date.today()
    d = d or today
    if not (today - timedelta(days=7) <= d <= today):
        raise HTTPException(status_code=400, detail="Only this past week can be changed")
    return d


@router.post("/{med_id}/dose")
def take_dose(med_id: int, data: DoseIn, db: Session = Depends(get_db), user: User = Depends(meds_user)):
    m = _mine(db, user, med_id)
    if data.status not in ("taken", "skipped"):
        raise HTTPException(status_code=400, detail="Taken or skipped")
    day = _check_day(data.day)
    if data.slot:
        if not HHMM.match(data.slot):
            raise HTTPException(status_code=400, detail="Times look like 08:00")
        slot = data.slot
    else:
        slot = datetime.now().strftime("%H:%M")   # as needed: one a minute at most, so a double tap counts once
    mark(db, m, day, slot, data.status)
    db.commit()
    return {"medicine": med_to_dict(db, m), "today": today_list(db, user.id)}


@router.delete("/{med_id}/dose")
def undo_dose(med_id: int, slot: str, day: Optional[date] = None, db: Session = Depends(get_db),
              user: User = Depends(meds_user)):
    m = _mine(db, user, med_id)
    d = (db.query(MedicineDose).filter(MedicineDose.medicine_id == m.id, MedicineDose.day == _check_day(day),
                                       MedicineDose.slot == slot).first())
    if d:
        unmark(db, m, d)
        db.commit()
    return {"medicine": med_to_dict(db, m), "today": today_list(db, user.id)}


@router.get("/history")
def history(days: int = 14, db: Session = Depends(get_db), user: User = Depends(meds_user)):
    """The last couple of weeks, a cell per day per medicine: how many were due and how many taken."""
    days = max(7, min(60, days))
    today = date.today()
    span = [today - timedelta(days=n) for n in range(days - 1, -1, -1)]
    meds = db.query(Medicine).filter(Medicine.user_id == user.id).order_by(Medicine.name).all()
    doses = defaultdict(list)
    for d in db.query(MedicineDose).filter(MedicineDose.user_id == user.id, MedicineDose.day >= span[0]).all():
        doses[(d.medicine_id, d.day)].append(d)
    out = []
    for m in meds:
        since = (m.created_at or datetime.utcnow()).date()
        cells = []
        for d in span:
            got = doses.get((m.id, d), [])
            cells.append({"day": d.isoformat(), "due": len(slots(m, d)) if d >= since else 0,
                          "taken": sum(1 for x in got if x.status == "taken"),
                          "skipped": sum(1 for x in got if x.status == "skipped")})
        out.append({"id": m.id, "name": m.name, "as_needed": not m.times, "cells": cells})
    return {"days": [d.isoformat() for d in span], "medicines": out}


# ------------------------------------------------------------------ Telegram reminders (the one-minute scheduler)
def _mins(slot: str) -> int:
    h, mi = slot.split(":")
    return int(h) * 60 + int(mi)


def reminder_text(meds: list[Medicine], slot: str) -> str:
    vit = all((m.kind or "vitamin") == "vitamin" for m in meds)
    names = ", ".join(m.name + (f" ({m.dose})" if m.dose else "") for m in meds)
    notes = {m.note for m in meds if m.note}
    line = f"💊 {hm(slot)}: time for your {'vitamins' if vit else 'medicine'}. {names}."
    if notes:
        n = "; ".join(sorted(notes))
        line += " " + n[0].upper() + n[1:] + "."
    line += f" Reply “took {'it' if len(meds) == 1 else 'them'}” when you have."
    for m in meds:
        if low(m):
            line += f"\n{m.name}: {m.stock} left, time to refill."
    return line


async def send_reminders(db: Session, now: datetime | None = None) -> int:
    """One message per person per time slot, while something at that time is still not taken or skipped."""
    from briefing import _set, _setting, send_to_chat
    now = now or datetime.now()
    today, minute = now.date(), now.hour * 60 + now.minute
    chats = {p.user_id: p.telegram_chat_id for p in db.query(DiaryProfile).filter(DiaryProfile.telegram_chat_id.isnot(None))}
    if not chats:
        return 0
    meds = (db.query(Medicine).filter(Medicine.user_id.in_(list(chats)), Medicine.paused.isnot(True),
                                      Medicine.remind.isnot(False)).order_by(Medicine.name).all())
    if not meds:
        return 0
    done = {(d.medicine_id, d.slot) for d in db.query(MedicineDose).filter(MedicineDose.day == today,
                                                                           MedicineDose.user_id.in_(list(chats)))}
    due: dict[tuple[int, str], list[Medicine]] = defaultdict(list)
    for m in meds:
        for s in slots(m, today):
            if (m.id, s) not in done and _mins(s) <= minute < _mins(s) + REMIND_FOR_MIN:
                due[(m.user_id, s)].append(m)
    sent = 0
    for (uid, s), group in sorted(due.items()):
        marker = f"meds_{uid}_{s}"
        if _setting(db, marker) == today.isoformat():
            continue
        _set(db, marker, today.isoformat())   # mark first: a crash must not mean a double send
        if await send_to_chat(db, chats[uid], reminder_text(group, s)):
            sent += 1
        else:
            _set(db, marker, "")              # couldn't send: try again next minute inside the window
    return sent


# ------------------------------------------------------------------ Emerald (private: who it is comes from the chat)
ANY_WORDS = {"", "them", "it", "all", "everything", "all of them"}
VITAMIN_WORDS = {"vitamin", "vitamins", "my vitamins", "supplements", "my supplements"}
MEDICINE_WORDS = {"medicine", "my medicine", "meds", "my meds", "pills", "my pills", "medication", "my medication"}


def ago(at: datetime, now_utc: datetime | None = None) -> str:
    mins = int(((now_utc or datetime.utcnow()) - at).total_seconds() // 60)
    if mins < 2:
        return "just now"
    if mins < 90:
        return f"{mins} min ago"
    if mins < 48 * 60:
        return f"{round(mins / 60)} h ago"
    return f"{mins // 1440} days ago"


async def took_tool(db: Session, uid: int, name: str | None, skipped: bool = False, now: datetime | None = None) -> str:
    now = now or datetime.now()
    today, minute = now.date(), now.hour * 60 + now.minute
    meds = db.query(Medicine).filter(Medicine.user_id == uid, Medicine.paused.isnot(True)).order_by(Medicine.name).all()
    if not meds:
        return "They have no vitamins or medicine on their list yet. They can add them in HomeHub: Me, then Vitamins and medicine."
    word = (name or "").strip().lower()
    if word in ANY_WORDS | VITAMIN_WORDS | MEDICINE_WORDS:
        pick, named = meds, False
        if word in VITAMIN_WORDS:
            pick = [m for m in meds if (m.kind or "vitamin") == "vitamin"] or meds
        elif word in MEDICINE_WORDS:
            pick = [m for m in meds if m.kind == "medicine"] or meds
    else:
        pick = [m for m in meds if word in m.name.lower() or m.name.lower() in word]
        if not pick:
            pick = [m for m in meds if any(w in m.name.lower() for w in word.split() if len(w) > 2)]
        if not pick:
            return f"Nothing called '{name}' on their list. Their list: {', '.join(m.name for m in meds)}."
        named = True
    done = {(d.medicine_id, d.slot) for d in db.query(MedicineDose).filter(MedicineDose.user_id == uid, MedicineDose.day == today)}
    status = "skipped" if skipped else "taken"
    marked = []
    # the earliest dose still open for each: "took them" means what's due by now (or within the hour);
    # naming one ("took my zinc") means its next dose today, even if early
    for m in pick:
        open_slots = [s for s in slots(m, today) if (m.id, s) not in done and (named or _mins(s) <= minute + 60)]
        if open_slots:
            s = open_slots[0]
            mark(db, m, today, s, status)
            marked.append(f"{m.name} ({hm(s)})")
        elif named and not m.times:
            mark(db, m, today, now.strftime("%H:%M"), status)
            marked.append(m.name)
    if not marked:
        nxt = sorted((s, m.name) for m in pick for s in slots(m, today) if (m.id, s) not in done)
        if nxt:
            return f"Nothing is due yet. Next: {nxt[0][1]} at {hm(nxt[0][0])}."
        return "Everything for today is already marked." if any(slots(m, today) for m in pick) else \
            "Nothing scheduled today for that. For an as-needed one, say its name."
    db.commit()
    out = f"Marked {'skipped' if skipped else 'taken'}: {', '.join(marked)}."
    lows = [m for m in pick if low(m)]
    if lows:
        out += " " + " ".join(f"{m.name}: {m.stock} left, time to refill." for m in lows)
    return out


def summary_tool(db: Session, uid: int, now: datetime | None = None) -> str:
    now = now or datetime.now()
    meds = db.query(Medicine).filter(Medicine.user_id == uid).order_by(Medicine.name).all()
    if not meds:
        return "No vitamins or medicine on their list yet (HomeHub: Me, then Vitamins and medicine)."
    rows = today_list(db, uid, now)
    parts = []
    for r in rows:
        state = "taken" if r["status"] == "taken" else "skipped" if r["status"] == "skipped" else "due now" if r["due"] else "later"
        parts.append(f"{r['name']} at {hm(r['slot'])}: {state}")
    out = ("Today: " + "; ".join(parts) + ".") if parts else "Nothing scheduled today."
    prn = [m for m in meds if not m.times and not m.paused]
    for m in prn:
        last = (db.query(MedicineDose).filter(MedicineDose.medicine_id == m.id, MedicineDose.status == "taken")
                .order_by(MedicineDose.at.desc()).first())
        out += f" {m.name} is as needed" + (f", last taken {ago(last.at)}" if last else ", not taken lately") + "."
    lows = [m for m in meds if low(m)]
    if lows:
        out += " Running low: " + ", ".join(f"{m.name} ({m.stock} left)" for m in lows) + "."
    paused = [m.name for m in meds if m.paused]
    if paused:
        out += " Paused: " + ", ".join(paused) + "."
    return out
