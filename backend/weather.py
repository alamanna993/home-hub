"""Weather for the kitchen wall, from Open-Meteo (free, no key).

The scheduler fetches it every 30 minutes into a settings row, so the wall always has the last reading,
including when the internet is down (it then says how old it is). The home's location lives only in the
database settings, never in this public code."""
import json
import logging
from datetime import datetime, timedelta

import httpx
from sqlalchemy.orm import Session

from models import Setting

logger = logging.getLogger(__name__)

FORECAST = "https://api.open-meteo.com/v1/forecast"
GEOCODE = "https://geocoding-api.open-meteo.com/v1/search"
EVERY = timedelta(minutes=30)
RETRY = timedelta(minutes=10)      # after a failed fetch (internet down)
STALE = timedelta(hours=2)
TIMEOUT = 8

# WMO weather codes -> (words, icon name the wall draws)
CODES = {
    0: ("Clear", "clear"), 1: ("Mostly clear", "clear"), 2: ("Partly cloudy", "partly"), 3: ("Cloudy", "cloudy"),
    45: ("Fog", "fog"), 48: ("Freezing fog", "fog"),
    51: ("Light drizzle", "rain"), 53: ("Drizzle", "rain"), 55: ("Heavy drizzle", "rain"),
    56: ("Freezing drizzle", "rain"), 57: ("Freezing drizzle", "rain"),
    61: ("Light rain", "rain"), 63: ("Rain", "rain"), 65: ("Heavy rain", "rain"),
    66: ("Freezing rain", "rain"), 67: ("Freezing rain", "rain"),
    71: ("Light snow", "snow"), 73: ("Snow", "snow"), 75: ("Heavy snow", "snow"), 77: ("Snow grains", "snow"),
    80: ("Showers", "rain"), 81: ("Showers", "rain"), 82: ("Heavy showers", "rain"),
    85: ("Snow showers", "snow"), 86: ("Snow showers", "snow"),
    95: ("Thunderstorm", "storm"), 96: ("Thunderstorm with hail", "storm"), 99: ("Thunderstorm with hail", "storm"),
}


def describe(code) -> tuple[str, str]:
    try:
        return CODES.get(int(code), ("", "cloudy"))
    except (TypeError, ValueError):
        return ("", "cloudy")


def get(db: Session, key: str, default: str = "") -> str:
    row = db.get(Setting, key)
    return row.value if row and row.value is not None else default


def put(db: Session, key: str, value: str | None) -> None:
    row = db.get(Setting, key)
    if row:
        row.value = value
    else:
        db.add(Setting(key=key, value=value))
    db.commit()


def location(db: Session) -> tuple[float, float] | None:
    try:
        return float(get(db, "weather_lat")), float(get(db, "weather_lon"))
    except ValueError:
        return None


def units(db: Session) -> str:
    return "c" if get(db, "weather_units", "f") == "c" else "f"


def _parse(data: dict) -> dict:
    cur, daily = data.get("current") or {}, data.get("daily") or {}
    words, icon = describe(cur.get("weather_code"))
    day = lambda k: (daily.get(k) or [None])[0]  # noqa: E731
    today_words, today_icon = describe(day("weather_code"))
    return {
        "current": {"temp": round(cur["temperature_2m"]) if cur.get("temperature_2m") is not None else None,
                    "code": cur.get("weather_code"), "label": words, "icon": icon, "is_day": bool(cur.get("is_day", 1))},
        "today": {"high": round(day("temperature_2m_max")) if day("temperature_2m_max") is not None else None,
                  "low": round(day("temperature_2m_min")) if day("temperature_2m_min") is not None else None,
                  "label": today_words, "icon": today_icon, "rain_chance": day("precipitation_probability_max")},
    }


async def fetch(db: Session) -> dict | None:
    """Fetch now and keep it. Returns the stored reading, or None when there's no location or no internet."""
    where = location(db)
    if not where:
        return None
    params = {
        "latitude": where[0], "longitude": where[1], "timezone": "auto", "forecast_days": 1,
        "current": "temperature_2m,weather_code,is_day",
        "daily": "temperature_2m_max,temperature_2m_min,weather_code,precipitation_probability_max",
        "temperature_unit": "celsius" if units(db) == "c" else "fahrenheit",
    }
    put(db, "weather_tried_at", datetime.utcnow().isoformat())
    try:
        async with httpx.AsyncClient(timeout=TIMEOUT) as client:
            r = await client.get(FORECAST, params=params)
            r.raise_for_status()
            reading = _parse(r.json())
    except Exception as e:  # noqa: BLE001 — no internet is normal here; the wall keeps the last reading
        logger.info("Weather fetch failed: %s", e)
        return None
    reading["fetched_at"] = datetime.utcnow().isoformat()
    reading["units"] = units(db)
    put(db, "weather_cache", json.dumps(reading))
    return reading


def _when(db: Session, key: str) -> datetime | None:
    try:
        return datetime.fromisoformat(get(db, key))
    except ValueError:
        return None


async def tick(db: Session) -> None:
    """Every minute from the scheduler: refresh when due (every 30 min, or 10 min after a failure)."""
    if not location(db):
        return
    now = datetime.utcnow()
    tried = _when(db, "weather_tried_at")
    cached = read(db)
    last_ok = datetime.fromisoformat(cached["fetched_at"]) if cached and cached.get("fetched_at") else None
    if last_ok and now - last_ok < EVERY:
        return
    if tried and now - tried < RETRY:   # the last try failed (or is too recent): wait a bit
        return
    await fetch(db)


def read(db: Session) -> dict | None:
    try:
        reading = json.loads(get(db, "weather_cache") or "null")
    except ValueError:
        return None
    if not reading or reading.get("units") != units(db):
        return None     # units changed: the old numbers would be wrong
    return reading


def for_wall(db: Session) -> dict:
    reading = read(db)
    out = {"configured": location(db) is not None, "place": get(db, "weather_place"), "units": units(db), "reading": reading,
           "stale": False}
    if reading and reading.get("fetched_at"):
        out["stale"] = datetime.utcnow() - datetime.fromisoformat(reading["fetched_at"]) > STALE
    return out


async def places(name: str) -> list[dict]:
    """Town lookup for Settings (once, when you pick the place)."""
    async with httpx.AsyncClient(timeout=TIMEOUT) as client:
        r = await client.get(GEOCODE, params={"name": name, "count": 6, "language": "en", "format": "json"})
        r.raise_for_status()
    out = []
    for p in r.json().get("results") or []:
        label = ", ".join(x for x in (p.get("name"), p.get("admin1"), p.get("country_code")) if x)
        out.append({"label": label, "lat": round(p["latitude"], 4), "lon": round(p["longitude"], 4)})
    return out
