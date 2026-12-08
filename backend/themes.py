"""Themes: the holiday and season designs the app wears (see GLOSSARY.md).

Which theme shows is worked out here, offline, from the date and the family's choices:
  the wall:   a 10-minute trial > a pinned theme > a holiday in its window > the plain look
  a person:   their own pick (a theme or the plain look), or the family's theme without the trial
Light or dark (the appearance) is separate: every theme has both, chosen on each device.
"""
import json
from datetime import date, datetime, timedelta

from sqlalchemy.orm import Session

from models import Setting, User

SETTINGS_KEY = "themes"
FAMILY_NAME_KEY = "family_name"
TRIAL_MINUTES = 10


def _christmas_window(y: int) -> tuple[date, date]:
    return date(y, 12, 1), date(y, 12, 30)


# Every theme: kind, its variants (the first is the default), its window for a year, and whether it starts
# approved. A draft can be previewed and tried on the wall but never comes on by date.
CATALOG: dict[str, dict] = {
    "christmas": {
        "name": "Christmas", "kind": "holiday", "approved": True,
        "variants": [("traditional", "Traditional"), ("nativity", "Nativity")],
        "window": _christmas_window, "when": "December 1 to 30",
        "greeting": "Merry Christmas",
        "countdown": ("Christmas", lambda y: date(y, 12, 25)),
    },
}


# ------------------------------------------------------------------ stored choices
def _get(db: Session, key: str) -> str | None:
    row = db.get(Setting, key)
    return row.value if row else None


def _put(db: Session, key: str, value: str | None) -> None:
    row = db.get(Setting, key)
    if row:
        row.value = value
    else:
        db.add(Setting(key=key, value=value))
    db.commit()


def family_settings(db: Session) -> dict:
    try:
        s = json.loads(_get(db, SETTINGS_KEY) or "{}")
    except ValueError:
        s = {}
    return {
        "pinned": s.get("pinned"),                 # {"id", "variant"} or None (automatic by date)
        "variants": s.get("variants") or {},      # theme id -> the family's variant
        "approved": s.get("approved") or {},      # theme id -> True/False, over the catalog's default
        "seasons": s.get("seasons", True),        # season themes between holidays
        "motion": s.get("motion", True),          # snow, stars and the like on the wall
        "trial": s.get("trial"),                  # {"id", "variant", "until"}: tried on the wall for a while
    }


def save_family_settings(db: Session, s: dict) -> None:
    _put(db, SETTINGS_KEY, json.dumps(s))


def family_name(db: Session) -> str:
    return (_get(db, FAMILY_NAME_KEY) or "").strip()


def is_approved(theme_id: str, s: dict) -> bool:
    t = CATALOG.get(theme_id)
    if not t:
        return False
    return bool(s["approved"].get(theme_id, t["approved"]))


def variant_of(theme_id: str, wanted: str | None, s: dict) -> str:
    """A variant of the theme: the one asked for if it exists, else the family's, else the first."""
    names = [v for v, _ in CATALOG[theme_id]["variants"]]
    for v in (wanted, s["variants"].get(theme_id)):
        if v in names:
            return v
    return names[0]


# ------------------------------------------------------------------ the calendar
def window_today(theme_id: str, today: date) -> tuple[date, date] | None:
    """The theme's window that today falls in (a window may run across New Year), or None."""
    rule = CATALOG[theme_id].get("window")
    if not rule:
        return None
    for y in (today.year - 1, today.year):
        start, end = rule(y)
        if start <= today <= end:
            return start, end
    return None


def holiday_today(today: date, s: dict) -> str | None:
    """The approved holiday theme in its window today. Overlaps: the shorter window wins on its own days."""
    best = None
    for tid, t in CATALOG.items():
        if t["kind"] != "holiday" or not is_approved(tid, s):
            continue
        w = window_today(tid, today)
        if w and (best is None or (w[1] - w[0]) < best[1]):
            best = (tid, w[1] - w[0])
    return best[0] if best else None


def advent_candles(today: date) -> int | None:
    """Candles lit on the Advent wreath: one more each Sunday of Advent, all five (the centre one too) from
    Christmas Day. None outside Advent and Christmas."""
    christmas = date(today.year, 12, 25)
    back = (christmas.weekday() + 1) % 7 or 7          # to the last Sunday before Christmas
    first = christmas - timedelta(days=back + 21)       # the first Sunday of Advent
    if today < first or today > date(today.year, 12, 31):
        return None
    if today >= christmas:
        return 5
    return min(4, (today - first).days // 7 + 1)


# ------------------------------------------------------------------ what shows
def _describe(theme_id: str | None, variant: str | None, source: str, today: date, db: Session, s: dict) -> dict:
    out = {"id": None, "variant": None, "name": "Plain", "variant_name": None, "class": "", "source": source,
           "greeting": None, "family_name": family_name(db) or None, "countdown": None, "advent": None,
           "motion": bool(s["motion"])}
    if not theme_id:
        return out
    t = CATALOG[theme_id]
    out.update(id=theme_id, variant=variant, name=t["name"], variant_name=dict(t["variants"])[variant],
               **{"class": f"theme-{theme_id}-{variant}"}, greeting=t.get("greeting"))
    if t.get("countdown"):
        title, rule = t["countdown"]
        day = rule(today.year)
        if day < today:
            day = rule(today.year + 1)
        left = (day - today).days
        if left <= 60:
            out["countdown"] = {"title": title, "day": day.isoformat(), "days": left}
    if theme_id == "christmas":
        out["advent"] = advent_candles(today)
    return out


def resolve_family(db: Session, today: date | None = None, with_trial: bool = False) -> dict:
    """The family theme: what the wall shows (with_trial) and what anyone following the family sees."""
    today = today or date.today()
    s = family_settings(db)
    trial = s["trial"]
    if with_trial and trial and trial.get("id") in CATALOG:
        try:
            if datetime.fromisoformat(trial["until"]) > datetime.utcnow():
                d = _describe(trial["id"], variant_of(trial["id"], trial.get("variant"), s), "trial", today, db, s)
                d["trial_until"] = trial["until"]
                return d
        except (KeyError, ValueError):
            pass
    pin = s["pinned"]
    if pin and is_approved(pin.get("id"), s):
        return _describe(pin["id"], variant_of(pin["id"], pin.get("variant"), s), "pinned", today, db, s)
    tid = holiday_today(today, s)
    if tid:
        return _describe(tid, variant_of(tid, None, s), "holiday", today, db, s)
    return _describe(None, None, "plain", today, db, s)


def parse_choice(choice: str | None) -> tuple[str, str | None]:
    """A person's stored choice: ("family", None), ("plain", None) or (theme id, variant)."""
    if not choice or choice == "family":
        return "family", None
    if choice == "plain":
        return "plain", None
    tid, _, var = choice.partition(":")
    return (tid, var or None) if tid in CATALOG else ("family", None)


def resolve_person(db: Session, user: User | None, today: date | None = None) -> dict:
    """What one person sees in the app. Shared logins and the bot always follow the family."""
    today = today or date.today()
    if user is None or (user.account_kind or "person") == "service" or getattr(user, "via_key", False):
        return resolve_family(db, today)
    kind, var = parse_choice(user.theme_choice)
    s = family_settings(db)
    if kind == "family":
        return resolve_family(db, today)
    if kind == "plain":
        return _describe(None, None, "personal", today, db, s)
    if not is_approved(kind, s):          # their pick went back to draft: follow the family
        return resolve_family(db, today)
    return _describe(kind, variant_of(kind, var, s), "personal", today, db, s)


def catalog(db: Session, today: date | None = None) -> list[dict]:
    today = today or date.today()
    s = family_settings(db)
    return [{
        "id": tid, "name": t["name"], "kind": t["kind"], "when": t.get("when"),
        "variants": [{"id": v, "name": n, "class": f"theme-{tid}-{v}"} for v, n in t["variants"]],
        "family_variant": variant_of(tid, None, s), "approved": is_approved(tid, s),
        "in_window": window_today(tid, today) is not None,
    } for tid, t in CATALOG.items()]
