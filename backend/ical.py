"""Reading calendars by their iCal (ICS) link: the family's feeds and each person's own Google, iCloud or Outlook.

Fetched read-only and kept 10 minutes per link. Times in a zone (Google and Outlook often send UTC) are moved to
this server's local time, which is how HomeHub stores its own events; times with no zone are kept as written."""
import logging
import time
from datetime import date, datetime, timedelta

import httpx

logger = logging.getLogger("homehub")

KEEP = 600                 # seconds a fetched feed is reused
TIMEOUT = 15.0
MAX_BYTES = 8_000_000      # a calendar link that returns more than this is not a calendar
_cache: dict[str, tuple[float, bytes | None, str | None]] = {}


def clean_url(url: str) -> str:
    url = (url or "").strip()
    if url.lower().startswith("webcal://"):
        url = "https://" + url[len("webcal://"):]
    return url


def forget(url: str | None = None) -> None:
    if url is None:
        _cache.clear()
    else:
        _cache.pop(clean_url(url), None)


async def fetch(url: str, fresh: bool = False) -> tuple[bytes | None, str | None]:
    """The feed's bytes, or (None, a short reason it failed). Failures are kept briefly too, so a dead link
    can't slow every page down."""
    url = clean_url(url)
    hit = _cache.get(url)
    if hit and not fresh and time.time() - hit[0] < KEEP:
        return hit[1], hit[2]
    raw, err = None, None
    try:
        async with httpx.AsyncClient(timeout=TIMEOUT, follow_redirects=True) as client:
            r = await client.get(url, headers={"User-Agent": "HomeHub calendar reader"})
        if r.status_code in (401, 403, 404):
            err = "The calendar link was refused. It may have been reset; copy it again."
        elif r.status_code >= 400:
            err = f"The calendar site answered {r.status_code}."
        elif len(r.content) > MAX_BYTES:
            err = "That link returned far too much to be a calendar."
        elif b"BEGIN:VCALENDAR" not in r.content[:4096].upper():
            err = "That link isn't a calendar (iCal) link."
        else:
            raw = r.content
    except httpx.HTTPError as e:
        err = "Couldn't reach the calendar (no internet?)." if isinstance(e, (httpx.ConnectError, httpx.TimeoutException)) \
            else "Couldn't read that link."
    if err:
        logger.info("Calendar feed failed (%s…): %s", url[:40], err)
        if hit and hit[1]:       # keep showing the last good copy while the link is down
            _cache[url] = (time.time(), hit[1], err)
            return hit[1], err
    _cache[url] = (time.time(), raw, err)
    return raw, err


def _local(value) -> tuple[datetime, bool]:
    """(local wall-clock time, all_day) for a DTSTART/DTEND value."""
    if isinstance(value, datetime):
        if value.tzinfo is not None:
            value = value.astimezone().replace(tzinfo=None)   # into this server's timezone
        return value, False
    return datetime(value.year, value.month, value.day), True


def parse(raw: bytes, start: datetime | None, end: datetime | None) -> list[dict]:
    """Events (one per occurrence) between start and end, as plain dicts without ids."""
    import icalendar
    import recurring_ical_events

    window_start = (start or datetime.now()).date() - timedelta(days=1)
    window_end = (end or datetime.now() + timedelta(days=60)).date() + timedelta(days=1)
    out = []
    try:
        cal = icalendar.Calendar.from_ical(raw)
        for occ in recurring_ical_events.of(cal).between(window_start, window_end):
            ds = occ.get("DTSTART")
            if ds is None:
                continue
            s, all_day = _local(ds.dt)
            de = occ.get("DTEND")
            e = _local(de.dt)[0] if de is not None else None
            if all_day and e is not None:
                e = e - timedelta(minutes=1)           # all-day ends are exclusive (the next day)
            if start and (e or s) < start.replace(tzinfo=None):     # already over before the window opens
                continue
            if end and s >= end.replace(tzinfo=None):
                continue
            out.append({"title": str(occ.get("SUMMARY") or "Busy"), "start": s.isoformat(),
                        "end": e.isoformat() if e else None, "all_day": all_day,
                        "location": str(occ.get("LOCATION")) if occ.get("LOCATION") else None})
    except Exception as e:  # noqa: BLE001 — one broken feed must never break the calendar
        logger.warning("Could not parse a calendar feed: %s", e)
    out.sort(key=lambda x: (x["start"], x["title"]))
    return out


def count_ahead(raw: bytes, days: int = 60) -> int:
    now = datetime.now()
    return len(parse(raw, now, now + timedelta(days=days)))


def day_of(event: dict) -> date:
    return date.fromisoformat(event["start"][:10])
