"""The kitchen wall: weather, kitchen timers, the wall's own settings, and countdowns."""
from datetime import date, datetime, timedelta
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy.orm import Session

import countdowns as cd
import weather
from auth import get_current_user, require_admin
from database import get_db
from models import Countdown, KitchenTimer, User

router = APIRouter(prefix="/display", tags=["display"])
countdown_router = APIRouter(prefix="/countdowns", tags=["countdowns"])

MAX_TIMERS = 10
MAX_SECONDS = 24 * 3600
KEEP_DONE = timedelta(hours=1)     # a finished timer nobody dismissed drops off after this


# ------------------------------------------------------------------ wall settings
def config(db: Session) -> dict:
    try:
        idle = max(0, min(120, int(weather.get(db, "display_idle_minutes", "5"))))
    except ValueError:
        idle = 5
    return {
        "idle_minutes": idle,
        "holidays": weather.get(db, "display_holidays", "true") != "false",
        "weather_place": weather.get(db, "weather_place"),
        "weather_set": weather.location(db) is not None,
        "weather_units": weather.units(db),
    }


class ConfigIn(BaseModel):
    idle_minutes: Optional[int] = None
    holidays: Optional[bool] = None
    weather_units: Optional[str] = None
    weather_place: Optional[str] = None        # with lat/lon from /display/places; "" clears the location
    weather_lat: Optional[float] = None
    weather_lon: Optional[float] = None


@router.get("/config")
def get_config(db: Session = Depends(get_db)):
    return config(db)


@router.put("/config")
async def put_config(data: ConfigIn, db: Session = Depends(get_db), _: User = Depends(require_admin)):
    refetch = False
    if data.idle_minutes is not None:
        weather.put(db, "display_idle_minutes", str(max(0, min(120, data.idle_minutes))))
    if data.holidays is not None:
        weather.put(db, "display_holidays", "true" if data.holidays else "false")
    if data.weather_units is not None:
        if data.weather_units not in ("f", "c"):
            raise HTTPException(400, "Units are f or c")
        refetch = data.weather_units != weather.units(db)
        weather.put(db, "weather_units", data.weather_units)
    if data.weather_place is not None:
        if not data.weather_place.strip():
            for k in ("weather_place", "weather_lat", "weather_lon", "weather_cache"):
                weather.put(db, k, None)
        else:
            if data.weather_lat is None or data.weather_lon is None \
                    or not (-90 <= data.weather_lat <= 90 and -180 <= data.weather_lon <= 180):
                raise HTTPException(400, "Pick the place from the list")
            weather.put(db, "weather_place", data.weather_place.strip()[:120])
            weather.put(db, "weather_lat", str(round(data.weather_lat, 4)))
            weather.put(db, "weather_lon", str(round(data.weather_lon, 4)))
            weather.put(db, "weather_cache", None)
            refetch = True
    if refetch:
        weather.put(db, "weather_tried_at", None)
        await weather.fetch(db)
    return config(db)


@router.get("/places")
async def find_places(q: str, _: User = Depends(require_admin)):
    if len(q.strip()) < 2:
        return []
    try:
        return await weather.places(q.strip())
    except Exception:  # noqa: BLE001
        raise HTTPException(502, "Couldn't look that up. The town search needs the internet.")


# ------------------------------------------------------------------ weather
@router.get("/weather")
async def get_weather(db: Session = Depends(get_db)):
    out = weather.for_wall(db)
    if out["configured"] and not out["reading"]:      # first time after setting the place: try once now
        tried = weather._when(db, "weather_tried_at")
        if not tried or datetime.utcnow() - tried > weather.RETRY:
            await weather.fetch(db)
            out = weather.for_wall(db)
    return out


# ------------------------------------------------------------------ timers
def _left(t: KitchenTimer, now: datetime) -> int:
    if t.ends_at is None:
        return max(0, t.paused_left or 0)
    return max(0, int(round((t.ends_at - now).total_seconds())))


def timer_dict(t: KitchenTimer, now: datetime | None = None) -> dict:
    now = now or datetime.utcnow()
    left = _left(t, now)
    return {"id": t.id, "label": t.label, "seconds": t.seconds, "left": left, "paused": t.ends_at is None,
            "done": t.ends_at is not None and left == 0, "created_by": t.created_by}


def active_timers(db: Session) -> list[KitchenTimer]:
    now = datetime.utcnow()
    for t in db.query(KitchenTimer).filter(KitchenTimer.ends_at < now - KEEP_DONE).all():
        db.delete(t)
    db.commit()
    return db.query(KitchenTimer).order_by(KitchenTimer.created_at).all()


def start_timer(db: Session, label: str, seconds: int, by: str | None) -> KitchenTimer:
    label = (label or "").strip()[:60] or "Timer"
    if not 1 <= seconds <= MAX_SECONDS:
        raise ValueError("A timer can run from 1 second to 24 hours.")
    if len(active_timers(db)) >= MAX_TIMERS:
        raise ValueError(f"There are already {MAX_TIMERS} timers. Stop one first.")
    t = KitchenTimer(label=label, seconds=seconds, ends_at=datetime.utcnow() + timedelta(seconds=seconds), created_by=by)
    db.add(t)
    db.commit()
    db.refresh(t)
    return t


class TimerIn(BaseModel):
    label: str = "Timer"
    seconds: int


class TimerAdd(BaseModel):
    seconds: int = 60


def _timer(db: Session, timer_id: int) -> KitchenTimer:
    t = db.get(KitchenTimer, timer_id)
    if not t:
        raise HTTPException(404, "That timer is gone")
    return t


def _all(db: Session) -> dict:
    now = datetime.utcnow()
    return {"timers": [timer_dict(t, now) for t in active_timers(db)], "server_time": now.isoformat() + "Z"}


@router.get("/timers")
def list_timers(db: Session = Depends(get_db)):
    return _all(db)


@router.post("/timers", status_code=201)
def new_timer(data: TimerIn, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    try:
        start_timer(db, data.label, data.seconds, user.username)
    except ValueError as e:
        raise HTTPException(400, str(e))
    return _all(db)


@router.post("/timers/{timer_id}/pause")
def pause_timer(timer_id: int, db: Session = Depends(get_db)):
    t = _timer(db, timer_id)
    if t.ends_at is not None and _left(t, datetime.utcnow()) > 0:
        t.paused_left, t.ends_at = _left(t, datetime.utcnow()), None
        db.commit()
    return _all(db)


@router.post("/timers/{timer_id}/resume")
def resume_timer(timer_id: int, db: Session = Depends(get_db)):
    t = _timer(db, timer_id)
    if t.ends_at is None:
        t.ends_at, t.paused_left = datetime.utcnow() + timedelta(seconds=t.paused_left or 0), None
        db.commit()
    return _all(db)


@router.post("/timers/{timer_id}/add")
def add_time(timer_id: int, data: TimerAdd, db: Session = Depends(get_db)):
    t = _timer(db, timer_id)
    if not 1 <= data.seconds <= 3600:
        raise HTTPException(400, "Add between 1 second and an hour")
    now = datetime.utcnow()
    if t.ends_at is None:
        t.paused_left = (t.paused_left or 0) + data.seconds
    else:   # a finished timer restarts from now
        t.ends_at = max(t.ends_at, now) + timedelta(seconds=data.seconds)
    t.seconds += data.seconds
    db.commit()
    return _all(db)


@router.delete("/timers/{timer_id}")
def stop_timer(timer_id: int, db: Session = Depends(get_db)):
    t = db.get(KitchenTimer, timer_id)
    if t:
        db.delete(t)
        db.commit()
    return _all(db)


# ------------------------------------------------------------------ countdowns
class CountdownIn(BaseModel):
    title: str
    day: date
    icon: Optional[str] = None


class CountdownPatch(BaseModel):
    title: Optional[str] = None
    day: Optional[date] = None
    icon: Optional[str] = None


def countdown_dict(c: Countdown) -> dict:
    return {"id": c.id, "title": c.title, "day": c.day.isoformat(), "icon": c.icon,
            "days_left": (c.day - date.today()).days}


def add_countdown(db: Session, title: str, day: date, icon: str | None, by: str | None) -> Countdown:
    title = (title or "").strip()[:120]
    if not title:
        raise ValueError("Give the countdown a name.")
    if day < date.today():
        raise ValueError("That day has already passed.")
    c = Countdown(title=title, day=day, icon=(icon or "").strip()[:16] or None, created_by=by)
    db.add(c)
    db.commit()
    db.refresh(c)
    return c


@countdown_router.get("/")
def list_countdowns(db: Session = Depends(get_db)):
    rows = db.query(Countdown).filter(Countdown.day >= date.today()).order_by(Countdown.day).all()
    return [countdown_dict(c) for c in rows]


@countdown_router.get("/upcoming")
def upcoming(db: Session = Depends(get_db)):
    return cd.upcoming(db, holidays=config(db)["holidays"])


@countdown_router.post("/", status_code=201)
def create_countdown(data: CountdownIn, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    try:
        return countdown_dict(add_countdown(db, data.title, data.day, data.icon, user.username))
    except ValueError as e:
        raise HTTPException(400, str(e))


@countdown_router.patch("/{countdown_id}")
def update_countdown(countdown_id: int, data: CountdownPatch, db: Session = Depends(get_db)):
    c = db.get(Countdown, countdown_id)
    if not c:
        raise HTTPException(404, "Countdown not found")
    if data.title is not None:
        if not data.title.strip():
            raise HTTPException(400, "Give the countdown a name.")
        c.title = data.title.strip()[:120]
    if data.day is not None:
        c.day = data.day
    if data.icon is not None:
        c.icon = data.icon.strip()[:16] or None
    db.commit()
    return countdown_dict(c)


@countdown_router.delete("/{countdown_id}")
def delete_countdown(countdown_id: int, db: Session = Depends(get_db)):
    c = db.get(Countdown, countdown_id)
    if c:
        db.delete(c)
        db.commit()
    return {"ok": True}
