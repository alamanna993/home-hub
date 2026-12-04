from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session
from pydantic import BaseModel
from typing import Optional
from datetime import datetime, date, timedelta
from database import get_db
from models import Chore, ChoreCompletion, FamilyMember

router = APIRouter(prefix="/chores", tags=["chores"])

FREQUENCIES = ("once", "daily", "weekly", "biweekly", "monthly")
PARTS = ("morning", "after_school", "evening", "anytime")
MAX_STEPS = 10
MAX_COINS = 100

# Keyword → emoji for chores created from chat, where nobody picks an icon by hand.
CHORE_ICONS = (
    (("trash", "garbage",), "🗑️"),
    (("recycl",), "♻️"),
    (("dish", "dishwasher",), "🍽️"),
    (("laundry", "clothes", "fold",), "🧺"),
    (("dog", "puppy", "walk",), "🐕"),
    (("cat", "litter",), "🐈"),
    (("fish", "aquarium",), "🐠"),
    (("chicken", "coop",), "🐔"),
    (("plant", "flower", "garden", "weed",), "🪴"),
    (("lawn", "mow", "grass", "yard", "leaves", "rake",), "🌱"),
    (("bed", "sheets",), "🛏️"),
    (("toilet", "bathroom",), "🚽"),
    (("shower", "tub", "bath",), "🛁"),
    (("car", "truck",), "🚗"),
    (("homework", "study", "read",), "📚"),
    (("piano", "guitar", "practice", "music",), "🎵"),
    (("cook", "dinner", "breakfast", "lunch", "meal",), "🍳"),
    (("grocer", "shopping",), "🛒"),
    (("window",), "🪟"),
    (("dust",), "🪶"),
    (("mop", "scrub", "sink", "counter", "wipe",), "🧽"),
    (("snow", "shovel",), "❄️"),
    (("fix", "repair",), "🔧"),
    (("mail", "package",), "📬"),
    (("toy", "playroom", "tidy",), "🧸"),
    (("water",), "💧"),
    (("teeth", "toothbrush", "floss"), "🪥"),
    (("backpack", "lunchbox"), "🎒"),
    (("dressed", "pajama", "pyjama"), "👕"),
    (("shoe",), "👟"),
)


def pick_chore_icon(title: str) -> str:
    text = (title or "").lower()
    for keywords, icon in CHORE_ICONS:
        if any(k in text for k in keywords):
            return icon
    return "🧹"


class ChoreCreate(BaseModel):
    title: str
    description: Optional[str] = None
    icon: Optional[str] = None
    assigned_to: Optional[str] = None
    frequency: str = "weekly"
    day_of_week: Optional[int] = None
    part: Optional[str] = None
    steps: Optional[list[str]] = None
    rotation: Optional[list[str]] = None     # take turns, in this order
    coins: Optional[int] = None
    habit: Optional[bool] = None


class ChoreUpdate(BaseModel):
    title: Optional[str] = None
    description: Optional[str] = None
    icon: Optional[str] = None
    assigned_to: Optional[str] = None
    frequency: Optional[str] = None
    day_of_week: Optional[int] = None
    part: Optional[str] = None
    steps: Optional[list[str]] = None
    rotation: Optional[list[str]] = None     # [] or null = stop taking turns
    coins: Optional[int] = None
    habit: Optional[bool] = None


def _clean(updates: dict) -> dict:
    """Check and tidy the new chore options."""
    if "frequency" in updates and updates["frequency"] not in FREQUENCIES:
        raise HTTPException(status_code=400, detail=f"frequency must be one of {FREQUENCIES}")
    if "part" in updates:
        updates["part"] = updates["part"] or "anytime"
        if updates["part"] not in PARTS:
            raise HTTPException(status_code=400, detail=f"part must be one of {PARTS}")
    if "steps" in updates:
        steps = [str(x).strip()[:80] for x in (updates["steps"] or []) if str(x).strip()]
        if len(steps) > MAX_STEPS:
            raise HTTPException(status_code=400, detail=f"Up to {MAX_STEPS} steps")
        updates["steps"] = steps or None
        updates["steps_done"] = None          # the old ticks may not match the new steps
    if "rotation" in updates:
        names = []
        for n in updates["rotation"] or []:
            n = str(n).strip()
            if n and n not in names:
                names.append(n)
        updates["rotation"] = names if len(names) >= 2 else None
    if "coins" in updates:
        c = updates["coins"] or 0
        if c < 0 or c > MAX_COINS:
            raise HTTPException(status_code=400, detail=f"Coins must be 0 to {MAX_COINS}")
        updates["coins"] = c
    if "habit" in updates:
        updates["habit"] = bool(updates["habit"])
    return updates


class CompleteRequest(BaseModel):
    completed_by: Optional[str] = None


def _utc(local_naive: datetime) -> datetime:
    """A local wall-clock moment as naive UTC, the way completions are stored.
    (The server runs in the family's timezone; completed_at is naive UTC.)"""
    if local_naive <= datetime(1971, 1, 1):
        return local_naive          # datetime.min = "any time ever"
    from datetime import timezone
    return local_naive.astimezone(timezone.utc).replace(tzinfo=None)


def _period_start(chore: Chore, today: date) -> datetime:
    """Start of the current period a completion counts toward (local midnight)."""
    if chore.frequency == "daily":
        return datetime(today.year, today.month, today.day)
    if chore.frequency == "weekly":
        monday = today - timedelta(days=today.weekday())
        return datetime(monday.year, monday.month, monday.day)
    if chore.frequency == "biweekly":
        # 14-day periods anchored to the Monday of the week the chore was created
        monday = today - timedelta(days=today.weekday())
        anchor = (chore.created_at or datetime.min).date()
        anchor_monday = anchor - timedelta(days=anchor.weekday())
        start = monday - timedelta(days=((monday - anchor_monday).days // 7 % 2) * 7)
        return datetime(start.year, start.month, start.day)
    if chore.frequency == "monthly":
        return datetime(today.year, today.month, 1)
    return datetime.min  # "once": any completion ever counts


def _next_period_start(chore: Chore, today: date) -> date | None:
    """First day of the NEXT period — when a temporary reassignment expires."""
    start = _period_start(chore, today).date()
    if chore.frequency == "daily":
        return start + timedelta(days=1)
    if chore.frequency == "weekly":
        return start + timedelta(days=7)
    if chore.frequency == "biweekly":
        return start + timedelta(days=14)
    if chore.frequency == "monthly":
        return date(start.year + 1, 1, 1) if start.month == 12 else date(start.year, start.month + 1, 1)
    return None  # "once" has no next period


def _local_day(utc_naive: datetime) -> date:
    from datetime import timezone
    return utc_naive.replace(tzinfo=timezone.utc).astimezone().date()


def _period_index(chore: Chore, today: date) -> int:
    """How many periods since the chore was made: whose turn it is goes round by this."""
    anchor = (chore.created_at or datetime(2024, 1, 1)).date()
    if chore.frequency == "daily":
        return max(0, (today - anchor).days)
    if chore.frequency in ("weekly", "biweekly"):
        a = anchor - timedelta(days=anchor.weekday())
        weeks = max(0, (today - timedelta(days=today.weekday()) - a).days // 7)
        return weeks // 2 if chore.frequency == "biweekly" else weeks
    if chore.frequency == "monthly":
        return max(0, (today.year - anchor.year) * 12 + today.month - anchor.month)
    return 0


def whose_turn(chore: Chore, today: date | None = None) -> str | None:
    """The person this chore belongs to right now: a stand-in, else whose turn it is, else its owner."""
    today = today or date.today()
    if chore.override_assigned_to and chore.override_until and today < chore.override_until:
        return chore.override_assigned_to
    if chore.rotation:
        return chore.rotation[_period_index(chore, today) % len(chore.rotation)]
    return chore.assigned_to


def _streak(chore: Chore, db: Session, today: date, done_now: bool) -> int:
    """Periods in a row with a check-off, counting back from now (or from last period, if now isn't done yet)."""
    if chore.frequency == "once":
        return 0
    days = {_local_day(r[0]) for r in
            db.query(ChoreCompletion.completed_at).filter(ChoreCompletion.chore_id == chore.id).all()}
    if not days:
        return 0
    starts = sorted(days)
    n, cur = 0, _period_start(chore, today).date()
    if not done_now:
        cur = _period_start(chore, cur - timedelta(days=1)).date()
    while n < 1000:
        nxt = _next_period_start(chore, cur)
        if not any(cur <= d < nxt for d in starts):
            break
        n += 1
        cur = _period_start(chore, cur - timedelta(days=1)).date()
    return n


def steps_done(chore: Chore, today: date | None = None) -> list[int]:
    """Which steps are ticked this period (old ticks from earlier periods don't count)."""
    st = chore.steps_done or {}
    since = _period_start(chore, today or date.today()).isoformat()
    return [i for i in st.get("done", []) if isinstance(i, int)] if st.get("since") == since else []


def coins_for(db: Session, chore: Chore, who: str | None) -> int:
    """What a check-off pays: the chore's coins, if the person who did it earns coins."""
    if not chore.coins or not who:
        return 0
    m = db.query(FamilyMember).filter(FamilyMember.name == who).first()
    return chore.coins if m and m.earns_coins else 0


def record_completion(db: Session, chore: Chore, who: str | None) -> ChoreCompletion:
    """Check a chore off (the caller commits). Everything that checks chores off comes through here, so coins are paid."""
    who = who or whose_turn(chore)
    comp = ChoreCompletion(chore_id=chore.id, completed_by=who, coins=coins_for(db, chore, who))
    db.add(comp)
    return comp


def keep_coins(db: Session, comps: list, why: str) -> None:
    """Coins already earned stay earned when old check-offs are cleared away or a chore is deleted:
    they move into each person's coin book."""
    from models import CoinEntry
    totals: dict[str, int] = {}
    for c in comps:
        if c.coins and c.completed_by:
            totals[c.completed_by] = totals.get(c.completed_by, 0) + c.coins
    for name, amount in totals.items():
        m = db.query(FamilyMember).filter(FamilyMember.name == name).first()
        if m:
            db.add(CoinEntry(member_id=m.id, amount=amount, reason=why, created_by="chores"))


def chore_to_dict(chore: Chore, db: Session) -> dict:
    today = date.today()
    since = _utc(_period_start(chore, today))
    done = (
        db.query(ChoreCompletion)
        .filter(ChoreCompletion.chore_id == chore.id, ChoreCompletion.completed_at >= since)
        .order_by(ChoreCompletion.completed_at.desc())
        .first()
    )
    last = (
        db.query(ChoreCompletion)
        .filter(ChoreCompletion.chore_id == chore.id)
        .order_by(ChoreCompletion.completed_at.desc())
        .first()
    )
    override_active = bool(chore.override_assigned_to and chore.override_until and today < chore.override_until)
    owner = whose_turn(chore, today)
    return {
        "id": chore.id,
        "title": chore.title,
        "description": chore.description,
        "icon": chore.icon,
        # while a temporary handoff is active, the chore *belongs* to the stand-in; when taking turns, to whoever's turn it is
        "assigned_to": owner,
        "original_assigned_to": (whose_turn_base(chore, today)) if override_active else None,
        "override_active": override_active,
        "frequency": chore.frequency,
        "day_of_week": chore.day_of_week,
        "part": chore.part or "anytime",
        "steps": chore.steps or [],
        "steps_done": list(range(len(chore.steps or []))) if done else steps_done(chore, today),
        "rotation": chore.rotation or [],
        "coins": chore.coins or 0,
        "habit": bool(chore.habit),
        "streak": _streak(chore, db, today, done is not None) if chore.habit else 0,
        "done_this_period": done is not None,
        "last_completed_at": last.completed_at.isoformat() if last else None,
        "last_completed_by": last.completed_by if last else None,
    }


def whose_turn_base(chore: Chore, today: date) -> str | None:
    """Who it would be without the stand-in."""
    if chore.rotation:
        return chore.rotation[_period_index(chore, today) % len(chore.rotation)]
    return chore.assigned_to


@router.get("/")
def list_chores(assigned_to: Optional[str] = None, db: Session = Depends(get_db)):
    query = db.query(Chore)
    if assigned_to:
        query = query.filter(Chore.assigned_to.ilike(f"%{assigned_to}%"))
    chores = query.order_by(Chore.assigned_to, Chore.title).all()
    # A finished one-time chore is done forever — it belongs in /past, not on the chart
    return [d for d in (chore_to_dict(c, db) for c in chores)
            if not (d["frequency"] == "once" and d["done_this_period"])]


@router.get("/past")
def past_chores(limit: int = 100, db: Session = Depends(get_db)):
    """Completion history, newest first — every check-off with who and when."""
    rows = (db.query(ChoreCompletion, Chore)
            .join(Chore, ChoreCompletion.chore_id == Chore.id)
            .order_by(ChoreCompletion.completed_at.desc())
            .limit(limit).all())
    return [{
        "id": comp.id,
        "chore_id": chore.id,
        "title": chore.title,
        "icon": chore.icon,
        "frequency": chore.frequency,
        "completed_at": comp.completed_at.isoformat(),
        "completed_by": comp.completed_by,
        "coins": comp.coins or 0,
    } for comp, chore in rows]


@router.delete("/past")
def clear_past_chores(db: Session = Depends(get_db)):
    """Clear the history: drop completions from earlier periods, and remove
    finished one-time chores entirely (their record is what keeps them 'done')."""
    today = date.today()
    removed = 0
    for chore in db.query(Chore).all():
        since = _utc(_period_start(chore, today))
        if chore.frequency == "once":
            comps = db.query(ChoreCompletion).filter(ChoreCompletion.chore_id == chore.id).all()
            if comps:
                keep_coins(db, comps, f"Chores up to {today.isoformat()}")
                db.delete(chore)  # cascade removes its completions
                removed += 1
            continue
        old = (db.query(ChoreCompletion)
               .filter(ChoreCompletion.chore_id == chore.id, ChoreCompletion.completed_at < since).all())
        keep_coins(db, old, f"Chores up to {today.isoformat()}")
        for c in old:
            db.delete(c)
        removed += len(old)
    db.commit()
    return {"ok": True, "removed": removed}


class ReassignRequest(BaseModel):
    person: Optional[str] = None   # None/empty = "Anyone"
    permanent: bool = False


@router.post("/{chore_id}/reassign")
def reassign_chore(chore_id: int, data: ReassignRequest, db: Session = Depends(get_db)):
    """Hand a chore to someone else — permanently, or only until the current
    period rolls over (the override then expires on its own)."""
    chore = db.query(Chore).filter(Chore.id == chore_id).first()
    if not chore:
        raise HTTPException(status_code=404, detail="Chore not found")
    person = (data.person or "").strip() or None
    until = _next_period_start(chore, date.today())
    if data.permanent or until is None:  # a one-time chore has no period to revert after
        chore.assigned_to = person
        chore.override_assigned_to = None
        chore.override_until = None
    else:
        chore.override_assigned_to = person
        chore.override_until = until
    db.commit()
    db.refresh(chore)
    return chore_to_dict(chore, db)


@router.delete("/completions/{completion_id}")
def delete_completion(completion_id: int, db: Session = Depends(get_db)):
    """Undo one recorded check-off ("turns out it wasn't done") — a finished
    one-time chore returns to the chart when its completion goes away."""
    comp = db.query(ChoreCompletion).filter(ChoreCompletion.id == completion_id).first()
    if not comp:
        raise HTTPException(status_code=404, detail="Completion not found")
    db.delete(comp)
    db.commit()
    return {"ok": True}


@router.post("/", status_code=201)
def create_chore(data: ChoreCreate, db: Session = Depends(get_db)):
    fields = _clean({k: v for k, v in data.model_dump().items() if v is not None or k in ("assigned_to",)})
    chore = Chore(**fields)
    if not chore.icon:
        chore.icon = pick_chore_icon(chore.title)
    db.add(chore)
    db.commit()
    db.refresh(chore)
    return chore_to_dict(chore, db)


@router.patch("/{chore_id}")
def update_chore(chore_id: int, data: ChoreUpdate, db: Session = Depends(get_db)):
    chore = db.query(Chore).filter(Chore.id == chore_id).first()
    if not chore:
        raise HTTPException(status_code=404, detail="Chore not found")
    updates = _clean(data.model_dump(exclude_unset=True))
    for field, value in updates.items():
        setattr(chore, field, value)
    db.commit()
    db.refresh(chore)
    return chore_to_dict(chore, db)


@router.post("/{chore_id}/complete")
def complete_chore(chore_id: int, data: CompleteRequest, db: Session = Depends(get_db)):
    chore = db.query(Chore).filter(Chore.id == chore_id).first()
    if not chore:
        raise HTTPException(status_code=404, detail="Chore not found")
    if chore_to_dict(chore, db)["done_this_period"]:
        return chore_to_dict(chore, db)     # already done (two screens tapped at once): don't pay twice
    record_completion(db, chore, data.completed_by)
    db.commit()
    return chore_to_dict(chore, db)


class StepRequest(BaseModel):
    index: int
    done: bool = True
    completed_by: Optional[str] = None


@router.post("/{chore_id}/step")
def tick_step(chore_id: int, data: StepRequest, db: Session = Depends(get_db)):
    """Tick one step of a chore's checklist. The last step checks the chore off; unticking a step undoes that."""
    chore = db.query(Chore).filter(Chore.id == chore_id).first()
    if not chore:
        raise HTTPException(status_code=404, detail="Chore not found")
    steps = chore.steps or []
    if not 0 <= data.index < len(steps):
        raise HTTPException(status_code=400, detail="No such step")
    today = date.today()
    now = chore_to_dict(chore, db)
    ticked = set(now["steps_done"])
    (ticked.add if data.done else ticked.discard)(data.index)
    chore.steps_done = {"since": _period_start(chore, today).isoformat(), "done": sorted(ticked)}
    all_done = len(ticked) == len(steps)
    if all_done and not now["done_this_period"]:
        record_completion(db, chore, data.completed_by)
    elif not all_done and now["done_this_period"]:
        _undo_this_period(db, chore, today)
    db.commit()
    return chore_to_dict(chore, db)


def _undo_this_period(db: Session, chore: Chore, today: date) -> None:
    since = _utc(_period_start(chore, today))
    for comp in (db.query(ChoreCompletion)
                 .filter(ChoreCompletion.chore_id == chore.id, ChoreCompletion.completed_at >= since).all()):
        db.delete(comp)   # its coins go with it


@router.post("/{chore_id}/uncomplete")
def uncomplete_chore(chore_id: int, db: Session = Depends(get_db)):
    chore = db.query(Chore).filter(Chore.id == chore_id).first()
    if not chore:
        raise HTTPException(status_code=404, detail="Chore not found")
    # undo this period's check-off (its coins go with it) and untick the steps
    _undo_this_period(db, chore, date.today())
    chore.steps_done = None
    db.commit()
    return chore_to_dict(chore, db)


@router.delete("/{chore_id}")
def delete_chore(chore_id: int, db: Session = Depends(get_db)):
    chore = db.query(Chore).filter(Chore.id == chore_id).first()
    if not chore:
        raise HTTPException(status_code=404, detail="Chore not found")
    keep_coins(db, list(chore.completions), f"{chore.title} (deleted chore)")
    db.delete(chore)
    db.commit()
    return {"ok": True}
