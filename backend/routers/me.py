"""Each person's own space: their day at a glance, their own calendars, and which chore-chart person they are.

Private to the signed-in person. The bots' key is refused, and a shared (service) login has no personal space."""
from datetime import date, datetime, timedelta
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy.orm import Session

import ical
from auth import get_current_user
from database import get_db
from models import CalendarEvent, Chore, DiaryProfile, FamilyMember, User, UserCalendar, WeightEntry

MAX_CALENDARS = 10
COLORS = ("#2563eb", "#db2777", "#16a34a", "#ea580c", "#7c3aed", "#0891b2")


def me_user(user: User = Depends(get_current_user)) -> User:
    if getattr(user, "via_key", False):
        raise HTTPException(status_code=403, detail="This is private to each person")
    return user


router = APIRouter(prefix="/me", tags=["me"], dependencies=[Depends(me_user)])


def _seal(url: str) -> str:
    import mfa
    return mfa._seal(url)


def _open(sealed: str) -> str | None:
    import mfa
    return mfa._open(sealed)


def _member(db: Session, user: User) -> FamilyMember | None:
    return db.get(FamilyMember, user.family_member_id) if user.family_member_id else None


# ------------------------------------------------------------------ who am I on the chore chart
class LinkIn(BaseModel):
    member_id: int


@router.get("/people")
def people_to_pick(db: Session = Depends(get_db), user: User = Depends(me_user)):
    """The chore-chart people, and whether each is free to pick."""
    taken = {u.family_member_id: u.username for u in db.query(User).filter(User.family_member_id.isnot(None)).all()}
    return [{"id": m.id, "name": m.name, "icon": m.icon, "photo_url": m.photo_url,
             "free": m.id not in taken or taken[m.id] == user.username}
            for m in db.query(FamilyMember).order_by(FamilyMember.name).all()]


@router.post("/link")
def link_me(data: LinkIn, db: Session = Depends(get_db), user: User = Depends(me_user)):
    """A person says which one they are, once. After that an admin changes it (Settings, Logins)."""
    from routers.auth import _member_out, link_member
    if user.family_member_id and user.family_member_id != data.member_id and (user.role or "admin") != "admin":
        raise HTTPException(status_code=400, detail="You're already linked. Ask an admin to change it.")
    link_member(db, user, data.member_id)
    db.commit()
    return _member_out(db, user)


class NameIn(BaseModel):
    display_name: Optional[str] = None
    username: Optional[str] = None


@router.put("/name")
def rename_me(data: NameIn, db: Session = Depends(get_db), user: User = Depends(me_user)):
    """Change my own name (what HomeHub shows) and/or my login name."""
    from routers.auth import _member_out, rename_login, set_display_name
    row = db.get(User, user.id)
    if data.username is not None:
        rename_login(db, row, data.username)
    if data.display_name is not None:
        set_display_name(db, row, data.display_name)
    db.commit()
    return {"username": row.username, "member": _member_out(db, row)}


# ------------------------------------------------------------------ my calendars
class CalendarIn(BaseModel):
    name: str
    url: str
    color: Optional[str] = None
    share_with_family: bool = False


class CalendarPatch(BaseModel):
    name: Optional[str] = None
    url: Optional[str] = None
    color: Optional[str] = None
    share_with_family: Optional[bool] = None


def _cal_dict(c: UserCalendar) -> dict:
    return {"id": c.id, "name": c.name, "color": c.color, "share_with_family": bool(c.share_with_family),
            "link_ends": c.url_tail, "last_ok_at": c.last_ok_at.isoformat() + "Z" if c.last_ok_at else None,
            "last_error": c.last_error}


def _check_url(url: str) -> str:
    url = ical.clean_url(url)
    from urllib.parse import urlparse
    import ipaddress
    host = urlparse(url).hostname or ""
    try:
        home = host == "localhost" or ipaddress.ip_address(host).is_private
    except ValueError:
        home = False
    if not (url.lower().startswith("https://") or (url.lower().startswith("http://") and home)):
        raise HTTPException(400, "Paste the calendar's secret iCal link (it starts with https:// or webcal://)")
    return url


def _mine(db: Session, user: User, cal_id: int) -> UserCalendar:
    c = db.get(UserCalendar, cal_id)
    if not c or c.user_id != user.id:
        raise HTTPException(404, "Calendar not found")
    return c


async def _try(db: Session, c: UserCalendar, fresh: bool = False) -> tuple[bytes | None, str | None]:
    url = _open(c.url_sealed)
    if not url:
        c.last_error = "The saved link can't be read (the server's key changed). Add it again."
        db.commit()
        return None, c.last_error
    raw, err = await ical.fetch(url, fresh=fresh)
    if raw and not err:
        c.last_ok_at, c.last_error = datetime.utcnow(), None
    elif err:
        c.last_error = err
    db.commit()
    return raw, err


@router.get("/calendars")
def list_calendars(db: Session = Depends(get_db), user: User = Depends(me_user)):
    return [_cal_dict(c) for c in db.query(UserCalendar).filter(UserCalendar.user_id == user.id).order_by(UserCalendar.id)]


@router.post("/calendars", status_code=201)
async def add_calendar(data: CalendarIn, db: Session = Depends(get_db), user: User = Depends(me_user)):
    name = data.name.strip()[:80]
    if not name:
        raise HTTPException(400, "Give the calendar a name")
    url = _check_url(data.url)
    count = db.query(UserCalendar).filter(UserCalendar.user_id == user.id).count()
    if count >= MAX_CALENDARS:
        raise HTTPException(400, f"Up to {MAX_CALENDARS} calendars each")
    raw, err = await ical.fetch(url, fresh=True)
    if not raw:
        raise HTTPException(400, err or "Couldn't read that calendar")
    c = UserCalendar(user_id=user.id, name=name, url_sealed=_seal(url), url_tail=url[-6:],
                     color=data.color or COLORS[count % len(COLORS)], share_with_family=data.share_with_family,
                     last_ok_at=datetime.utcnow())
    db.add(c)
    db.commit()
    db.refresh(c)
    return {**_cal_dict(c), "events_ahead": ical.count_ahead(raw)}


@router.patch("/calendars/{cal_id}")
async def edit_calendar(cal_id: int, data: CalendarPatch, db: Session = Depends(get_db), user: User = Depends(me_user)):
    c = _mine(db, user, cal_id)
    if data.name is not None:
        if not data.name.strip():
            raise HTTPException(400, "Give the calendar a name")
        c.name = data.name.strip()[:80]
    if data.color is not None:
        c.color = data.color[:20] or None
    if data.share_with_family is not None:
        c.share_with_family = data.share_with_family
    if data.url:
        url = _check_url(data.url)
        raw, err = await ical.fetch(url, fresh=True)
        if not raw:
            raise HTTPException(400, err or "Couldn't read that calendar")
        old = _open(c.url_sealed)
        if old:
            ical.forget(old)
        c.url_sealed, c.url_tail, c.last_ok_at, c.last_error = _seal(url), url[-6:], datetime.utcnow(), None
    db.commit()
    return _cal_dict(c)


@router.post("/calendars/{cal_id}/test")
async def test_calendar(cal_id: int, db: Session = Depends(get_db), user: User = Depends(me_user)):
    c = _mine(db, user, cal_id)
    raw, err = await _try(db, c, fresh=True)
    return {**_cal_dict(c), "events_ahead": ical.count_ahead(raw) if raw else 0, "error": err}


@router.delete("/calendars/{cal_id}")
def remove_calendar(cal_id: int, db: Session = Depends(get_db), user: User = Depends(me_user)):
    c = _mine(db, user, cal_id)
    url = _open(c.url_sealed)
    if url:
        ical.forget(url)
    db.delete(c)
    db.commit()
    return {"ok": True}


async def personal_events(db: Session, user_id: int, start: datetime, end: datetime, only_shared: bool = False) -> list[dict]:
    """Events from one person's calendars (or only the ones they share with the family)."""
    q = db.query(UserCalendar).filter(UserCalendar.user_id == user_id)
    if only_shared:
        q = q.filter(UserCalendar.share_with_family.is_(True))
    out = []
    for c in q.order_by(UserCalendar.id).all():
        raw, _err = await _try(db, c)
        if raw:
            for ev in ical.parse(raw, start, end):
                out.append({**ev, "description": None, "color": c.color, "created_by": "personal", "read_only": True,
                            "calendar": c.name, "calendar_id": c.id})
    return out


async def shared_events(db: Session, start: Optional[datetime], end: Optional[datetime]) -> list[dict]:
    """Everyone's calendars they chose to show on the family calendar (read-only, in their colour)."""
    start = start or datetime.now()
    end = end or start + timedelta(days=60)
    out = []
    owners = {u.id: u for u in db.query(User).join(UserCalendar, UserCalendar.user_id == User.id)
              .filter(UserCalendar.share_with_family.is_(True)).all()}
    for uid, u in owners.items():
        m = _member(db, u)
        for ev in await personal_events(db, uid, start, end, only_shared=True):
            ev["people"] = [m.name] if m else []
            ev["owner"] = m.name if m else u.username
            out.append(ev)
    return out


@router.get("/events")
async def my_events(start: Optional[datetime] = None, end: Optional[datetime] = None,
                    db: Session = Depends(get_db), user: User = Depends(me_user)):
    """My own calendars over a range (for the calendar page's "My calendars")."""
    start = (start or datetime.now()).replace(tzinfo=None)
    end = (end or start + timedelta(days=42)).replace(tzinfo=None)
    evs = await personal_events(db, user.id, start, end)
    for n, ev in enumerate(evs, 1):
        ev["id"] = -100000 - n
    return evs


# ------------------------------------------------------------------ my day
def _chores_today(db: Session, name: str, today: date) -> list[dict]:
    from routers.chores import chore_to_dict
    weekday = today.weekday()
    out = []
    for c in db.query(Chore).all():
        d = chore_to_dict(c, db)
        if d["assigned_to"] != name:
            continue
        f = d["frequency"]
        due = (f == "daily" or (f in ("weekly", "biweekly") and (d["day_of_week"] is None or d["day_of_week"] == weekday))
               or (f == "monthly" and today.day == 1) or (f == "once" and not d["done_this_period"]))
        if due:
            out.append(d)
    return out


def family_events_for(db: Session, name: Optional[str], start: datetime, end: datetime) -> list[dict]:
    """Family-calendar events this person is in, plus the ones for everyone."""
    from routers.calendar import event_to_dict
    rows = (db.query(CalendarEvent).filter(CalendarEvent.start >= start - timedelta(days=1), CalendarEvent.start < end)
            .order_by(CalendarEvent.start).all())
    out = []
    for e in rows:
        stop = e.end or e.start
        if stop < start and not e.all_day:
            continue
        if e.all_day and e.start.date() < start.date() and (e.end or e.start).date() < start.date():
            continue
        if e.people and (not name or name not in e.people):
            continue
        out.append({**event_to_dict(e), "read_only": False})
    return out


@router.get("/today")
async def my_today(db: Session = Depends(get_db), user: User = Depends(me_user)):
    kind = user.account_kind or "person"
    m = _member(db, user)
    out = {"account_kind": kind, "username": user.username,
           "member": {"id": m.id, "name": m.name, "icon": m.icon, "color": m.color, "photo_url": m.photo_url} if m else None}
    if kind == "service":
        out["family_view"] = True       # a shared screen: show the family page instead
        return out
    from models import RewardRequest
    out["rewards_waiting"] = db.query(RewardRequest).filter(RewardRequest.status == "waiting").count()
    if m:
        from models import MemoryVerse
        out["verses_due"] = db.query(MemoryVerse).filter(MemoryVerse.member_id == m.id, MemoryVerse.due <= date.today()).count()
    today = date.today()
    start = datetime(today.year, today.month, today.day)
    end = start + timedelta(days=7)

    # food, workouts, water, weight, fasting (the diary's own numbers)
    p = db.query(DiaryProfile).filter(DiaryProfile.user_id == user.id).first()
    if p:
        from routers import diary
        import family_meals
        try:
            await family_meals.sync_person(db, p, work_out=False)
        except Exception:  # noqa: BLE001 — the page must still open
            db.rollback()
        d = diary.day_summary(db, user, today)
        last = (db.query(WeightEntry).filter(WeightEntry.user_id == user.id).order_by(WeightEntry.day.desc()).first())
        active = diary._active_fast(db, user.id)
        out["diary"] = {
            "eaten": round(d["totals"]["kcal"]), "burned": d["burned_kcal"], "net": d["net_kcal"],
            "left": d["remaining_kcal"], "goal": d["target"]["kcal"], "water_ml": d["water_ml"],
            "water_goal_ml": d["target"]["water"], "units": d["units"], "workouts": len(d["workouts"]),
            "weight": {"kg": last.kg, "day": last.day.isoformat()} if last else None,
            "fast": diary.fast_to_dict(active, datetime.utcnow()) if active else None,
            "fast_plan": p.fasting_plan or "16:8",
        }
    else:
        out["diary"] = None
        out["needs_setup"] = True

    # my week: my calendars + the family events I'm in (or that are for everyone)
    events = [{**e, "source": "family"} for e in family_events_for(db, m.name if m else None, start, end)]
    events += [{**e, "source": "mine"} for e in await personal_events(db, user.id, start, end)]
    events.sort(key=lambda e: (e["start"][:10], not e["all_day"], e["start"]))
    for n, ev in enumerate(events, 1):
        if ev.get("source") == "mine":
            ev["id"] = -n
    out["events"] = events
    out["calendars"] = db.query(UserCalendar).filter(UserCalendar.user_id == user.id).count()
    out["chores"] = _chores_today(db, m.name, today) if m else []
    return out
