"""Leftovers: cooked food kept from a meal, and how long it stays good (see GLOSSARY.md).

The rule is the family's, not a printed date: good for 4 days in the fridge (Settings can change that, and
each leftover can be changed), or about 3 months once frozen. Every morning the briefing and the family chat
list the ones to eat until someone marks them eaten or tossed; frozen ones stay quiet until their last week.
"""
from datetime import date, datetime, timedelta

from sqlalchemy.orm import Session

from models import FamilyMember, Leftover, Setting, User

DEFAULT_DAYS = 4          # food-safety guidance for cooked food in the fridge is 3 to 4 days
FROZEN_DAYS = 90
FROZEN_QUIET_UNTIL = 7    # a frozen leftover joins the morning list inside its last week
SETTING_KEY = "leftover_days"


def default_days(db: Session) -> int:
    row = db.get(Setting, SETTING_KEY)
    try:
        n = int(row.value) if row and row.value else DEFAULT_DAYS
    except ValueError:
        n = DEFAULT_DAYS
    return min(max(n, 1), 14)


def who(db: Session, user: User | None) -> str | None:
    """The person's name on the chore chart if their login is linked, else their username."""
    if user is None:
        return None
    if getattr(user, "via_key", False):
        return "Emerald"
    if user.family_member_id:
        m = db.get(FamilyMember, user.family_member_id)
        if m:
            return m.name
    return user.username


def days_left(l: Leftover, today: date | None = None) -> int:
    return (l.good_until - (today or date.today())).days


def state(l: Leftover, today: date | None = None) -> str:
    """fresh | soon (one day left) | last_day | past — frozen ones are 'frozen' until their last week."""
    d = days_left(l, today)
    if d < 0:
        return "past"
    if d == 0:
        return "last_day"
    if l.frozen and d > FROZEN_QUIET_UNTIL:
        return "frozen"
    return "soon" if d == 1 else "fresh"


def needs_eating(db: Session, today: date | None = None) -> list[Leftover]:
    """Still in the fridge or freezer and worth a morning reminder, the soonest first."""
    today = today or date.today()
    rows = db.query(Leftover).filter(Leftover.status == "in").order_by(Leftover.good_until, Leftover.id).all()
    return [l for l in rows if state(l, today) != "frozen"]


def _from(l: Leftover) -> str:
    if not l.meal_type:
        return ""
    return f" (from {l.made_on.strftime('%A')}'s {l.meal_type})"


def line(l: Leftover, today: date | None = None) -> str:
    """'Chili (from Sunday's dinner): last day today'."""
    s, d = state(l, today), days_left(l, today)
    if s == "frozen":
        return f"{l.title}{_from(l)}: in the freezer until {l.good_until.strftime('%B %d').replace(' 0', ' ')}"
    when = {"past": "past its date, toss it", "last_day": "last day today", "soon": "good through tomorrow"}.get(
        s, f"good {d} more days")
    return f"{l.title}{_from(l)}{', frozen' if l.frozen else ''}: {when}"


def briefing_lines(db: Session, today: date | None = None) -> list[str]:
    return [line(l, today) for l in needs_eating(db, today)]


def to_dict(l: Leftover, today: date | None = None) -> dict:
    return {
        "id": l.id, "title": l.title, "meal_plan_id": l.meal_plan_id, "recipe_id": l.recipe_id, "meal_type": l.meal_type,
        "made_on": l.made_on.isoformat(), "good_until": l.good_until.isoformat(), "frozen": bool(l.frozen),
        "servings": l.servings, "note": l.note, "status": l.status or "in",
        "finished_at": l.finished_at.isoformat() + "Z" if l.finished_at else None, "finished_by": l.finished_by,
        "created_by": l.created_by, "days_left": days_left(l, today), "state": state(l, today), "line": line(l, today),
    }


def finish(l: Leftover, status: str, by: str | None) -> None:
    l.status = status
    l.finished_at = datetime.utcnow()
    l.finished_by = by


def freeze(l: Leftover, on: date | None = None) -> None:
    l.frozen = True
    l.good_until = (on or date.today()) + timedelta(days=FROZEN_DAYS)


# ---------------------------------------------------------------- Telegram buttons on the morning message
def keyboard(rows: list[Leftover]) -> dict | None:
    """One row per leftover: eaten / tossed. Callback data stays well under Telegram's 64 bytes."""
    if not rows:
        return None
    def short(t: str) -> str:
        return t if len(t) <= 18 else t[:17].rstrip() + "…"
    return {"inline_keyboard": [[
        {"text": f"✓ Ate the {short(l.title.lower())}", "callback_data": f"left|{l.id}|eaten"},
        {"text": "🗑 Tossed it", "callback_data": f"left|{l.id}|tossed"},
    ] for l in rows[:8]]}
