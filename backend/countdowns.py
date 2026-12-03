"""Countdowns for the kitchen wall: the family's own ('Road trip'), birthdays, and the main holidays.

All worked out here, offline."""
from datetime import date, timedelta

from sqlalchemy.orm import Session

from models import Countdown, FamilyMember

WINDOW = 60   # birthdays and holidays show this many days ahead


def easter(year: int) -> date:
    """Western Easter (the anonymous Gregorian computus)."""
    a, b, c = year % 19, year // 100, year % 100
    d, e = b // 4, b % 4
    f = (b + 8) // 25
    g = (b - f + 1) // 3
    h = (19 * a + b - d - g + 15) % 30
    i, k = c // 4, c % 4
    l = (32 + 2 * e + 2 * i - h - k) % 7  # noqa: E741
    m = (a + 11 * h + 22 * l) // 451
    month = (h + l - 7 * m + 114) // 31
    day = (h + l - 7 * m + 114) % 31 + 1
    return date(year, month, day)


def nth_weekday(year: int, month: int, weekday: int, n: int) -> date:
    """n-th weekday (0=Monday) of a month, e.g. the 4th Thursday of November."""
    first = date(year, month, 1)
    return first + timedelta(days=(weekday - first.weekday()) % 7 + 7 * (n - 1))


HOLIDAYS = (   # (title, icon, rule)
    ("New Year's Day", "🎆", lambda y: date(y, 1, 1)),
    ("Valentine's Day", "💝", lambda y: date(y, 2, 14)),
    ("Easter", "✝️", easter),
    ("Mother's Day", "💐", lambda y: nth_weekday(y, 5, 6, 2)),
    ("Father's Day", "👔", lambda y: nth_weekday(y, 6, 6, 3)),
    ("Independence Day", "🎇", lambda y: date(y, 7, 4)),
    ("Halloween", "🎃", lambda y: date(y, 10, 31)),
    ("Thanksgiving", "🦃", lambda y: nth_weekday(y, 11, 3, 4)),
    ("Christmas", "🎄", lambda y: date(y, 12, 25)),
)


def next_birthday(born: date, today: date) -> date:
    def on(year):
        try:
            return date(year, born.month, born.day)
        except ValueError:          # 29 February outside a leap year
            return date(year, 2, 28)
    this = on(today.year)
    return this if this >= today else on(today.year + 1)


def upcoming(db: Session, today: date | None = None, holidays: bool = True, window: int = WINDOW) -> list[dict]:
    today = today or date.today()
    out = []
    for c in db.query(Countdown).filter(Countdown.day >= today).all():
        out.append({"kind": "countdown", "id": c.id, "title": c.title, "icon": c.icon or "📅",
                    "day": c.day.isoformat(), "days_left": (c.day - today).days})
    for m in db.query(FamilyMember).filter(FamilyMember.birthday.isnot(None)).all():
        when = next_birthday(m.birthday, today)
        left = (when - today).days
        if left > window:
            continue
        turns = when.year - m.birthday.year
        title = f"{m.name}'s birthday" if turns <= 0 or m.birthday.year < 1900 else f"{m.name} turns {turns}"
        out.append({"kind": "birthday", "title": title, "icon": "🎂", "member": m.name, "member_id": m.id,
                    "day": when.isoformat(), "days_left": left})
    if holidays:
        for title, icon, rule in HOLIDAYS:
            for year in (today.year, today.year + 1):
                when = rule(year)
                if 0 <= (when - today).days <= window:
                    out.append({"kind": "holiday", "title": title, "icon": icon,
                                "day": when.isoformat(), "days_left": (when - today).days})
                    break
    out.sort(key=lambda x: (x["days_left"], x["kind"] != "birthday", x["title"]))
    return out


def say(item: dict) -> str:
    n = item["days_left"]
    when = "today" if n == 0 else "tomorrow" if n == 1 else f"in {n} days"
    d = date.fromisoformat(item["day"])
    return f"{item['title']}: {when} ({d.strftime('%A, %B')} {d.day})"
