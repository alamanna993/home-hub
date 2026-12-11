from fastapi import FastAPI, Depends, Request
from fastapi.middleware.cors import CORSMiddleware
from database import engine, Base, settings as app_settings
from routers import items, locations, categories, chat, calendar, meals, chores, family, recipes, media, shopping, diary
from routers import msgraph_router, scripture, display, me, rewards, memory, notes, meds, assistant_diary, themes, leftovers
from routers import auth as auth_router
from routers import settings as settings_router
from models import Category, Location, User, Setting
from auth import get_current_user, hash_password
from sqlalchemy.orm import Session
import logging

logger = logging.getLogger("homehub")
_scheduler = None

app = FastAPI(title="HomeHub API", version="1.0.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.middleware("http")
async def cloudflare_gate(request, call_next):
    """Anything that came through the Cloudflare tunnel needs a valid Cloudflare sign-in, whatever the page. Fails
    closed: with Access not configured, nothing gets through the tunnel. The home network is not affected."""
    import cf_access
    from fastapi.responses import JSONResponse
    from starlette.concurrency import run_in_threadpool
    if cf_access.via_tunnel(request) and request.url.path not in cf_access.OPEN_PATHS:
        # Checking the token may fetch Cloudflare's keys; off the event loop so nobody else waits on it
        if not await run_in_threadpool(cf_access.email_from_request, request):
            return JSONResponse({"detail": "Sign in through Cloudflare first."}, status_code=401)
    return await call_next(request)

app.include_router(auth_router.router)
app.include_router(settings_router.router)
app.include_router(items.router, dependencies=[Depends(get_current_user)])
app.include_router(locations.router, dependencies=[Depends(get_current_user)])
app.include_router(categories.router, dependencies=[Depends(get_current_user)])
app.include_router(chat.router, dependencies=[Depends(get_current_user)])
app.include_router(calendar.feed_router)  # token-protected, used by Google/Outlook subscriptions
app.include_router(calendar.router, dependencies=[Depends(get_current_user)])
app.include_router(meals.router, dependencies=[Depends(get_current_user)])
app.include_router(chores.router, dependencies=[Depends(get_current_user)])
app.include_router(family.router, dependencies=[Depends(get_current_user)])
app.include_router(rewards.router, dependencies=[Depends(get_current_user)])   # the reward shop; grown-up steps guard themselves
app.include_router(memory.router, dependencies=[Depends(get_current_user)])   # memory verses
app.include_router(notes.router, dependencies=[Depends(get_current_user)])   # the family note board
app.include_router(meds.router, dependencies=[Depends(get_current_user)])   # each person's vitamins and medicine
app.include_router(recipes.router, dependencies=[Depends(get_current_user)])
app.include_router(shopping.router, dependencies=[Depends(get_current_user)])
app.include_router(diary.router)  # private per person; guards itself (the bot's key is refused)
app.include_router(assistant_diary.router)  # a person's own linked assistant (key + that person's token)
app.include_router(media.public_router)  # photos are read by <img> tags, which can't send a login
app.include_router(media.router, dependencies=[Depends(get_current_user)])
app.include_router(msgraph_router.router)
app.include_router(display.router, dependencies=[Depends(get_current_user)])   # the kitchen wall: weather, timers
app.include_router(display.countdown_router, dependencies=[Depends(get_current_user)])
app.include_router(me.router)   # each person's own space; guards itself (the bot's key is refused)
app.include_router(scripture.router)  # each route signs the person in (their own version)
app.include_router(themes.router)   # holiday and season designs: the family's and each person's own
app.include_router(leftovers.router)   # cooked food kept from a meal; guards itself (any login or the bot's key)


def seed_defaults(db: Session):
    default_categories = [
        {"name": "Groceries", "icon": "🛒", "color": "#22c55e"},
        {"name": "Electronics", "icon": "🔌", "color": "#3b82f6"},
        {"name": "Server / Network", "icon": "🖥️", "color": "#8b5cf6"},
        {"name": "Tools", "icon": "🔧", "color": "#f59e0b"},
        {"name": "Furniture", "icon": "🪑", "color": "#84cc16"},
        {"name": "Books / Media", "icon": "📚", "color": "#ec4899"},
        {"name": "Cleaning", "icon": "🧹", "color": "#06b6d4"},
        {"name": "Other", "icon": "📦", "color": "#6b7280"},
    ]
    default_locations = [
        {"name": "Kitchen", "sublocation": "Pantry"},
        {"name": "Kitchen", "sublocation": "Fridge"},
        {"name": "Kitchen", "sublocation": "Freezer"},
        {"name": "Garage", "sublocation": None},
        {"name": "Living Room", "sublocation": None},
        {"name": "Basement", "sublocation": None},
        {"name": "Bedroom", "sublocation": None},
    ]
    # Seed starter categories/locations ONCE (fresh install only) — re-seeding on
    # every boot resurrects defaults the user deliberately deleted.
    if not db.query(Setting).filter_by(key="defaults_seeded").first():
        is_fresh = db.query(Location).count() == 0 and db.query(Category).count() == 0
        if is_fresh:
            for cat_data in default_categories:
                db.add(Category(**cat_data))
            for loc_data in default_locations:
                db.add(Location(**loc_data))
        db.add(Setting(key="defaults_seeded", value="true"))

    if not db.query(User).first():       # a brand-new install only: a renamed 'admin' must not come back as admin/admin
        db.add(User(username="admin", hashed_password=hash_password(app_settings.default_admin_password)))
        logger.warning("Created default admin user — password: %s — change it in Settings!", app_settings.default_admin_password)

    import secrets as _secrets
    default_settings = [
        ("site_title", "HomeHub"),
        ("setup_complete", "false"),
        ("calendar_feed_token", _secrets.token_hex(16)),
        ("llm_provider", app_settings.llm_provider),
        ("ollama_host", app_settings.ollama_host),
        ("ollama_model", app_settings.ollama_model),
        ("lmstudio_host", app_settings.lmstudio_host),
        ("lmstudio_model", app_settings.lmstudio_model),
        ("openai_model", app_settings.openai_model),
        ("claude_model", app_settings.claude_model),
        ("briefing_enabled", "true"),    # sends only once Telegram is connected
        ("briefing_time", "07:00"),
    ]
    first_briefing_run = not db.query(Setting).filter_by(key="briefing_enabled").first()
    for key, value in default_settings:
        if not db.query(Setting).filter_by(key=key).first():
            db.add(Setting(key=key, value=value))
    if first_briefing_run and not db.query(Setting).filter_by(key="briefing_last_sent").first():
        # Deploying mid-morning must not message the family unasked: the first briefing is tomorrow's
        from datetime import date as _date
        db.add(Setting(key="briefing_last_sent", value=_date.today().isoformat()))
    db.flush()

    # Emerald v2 (once): Codex becomes the primary brain and whatever local model was
    # in use becomes the automatic backup. Until Codex is signed in, every message
    # simply goes to the backup.
    if not db.query(Setting).filter_by(key="brains_v2").first():
        current = db.query(Setting).filter_by(key="llm_provider").first()
        previous = (current.value if current else "") or "none"
        current.value = "codex"
        backup = previous if previous not in ("codex", "none", "") else "ollama"
        db.add(Setting(key="llm_fallback_provider", value=backup))
        db.add(Setting(key="codex_reasoning_effort", value="low"))
        db.add(Setting(key="brains_v2", value="true"))

    db.commit()


def run_migrations():
    """Lightweight column additions for existing installs (create_all won't alter tables)."""
    from sqlalchemy import text
    with engine.begin() as conn:
        # track_stock backfill must only run when the column is first created
        had_track_stock = conn.execute(text(
            "SELECT 1 FROM information_schema.columns WHERE table_name='items' AND column_name='track_stock'"
        )).first() is not None
        conn.execute(text("ALTER TABLE items ADD COLUMN IF NOT EXISTS track_stock BOOLEAN DEFAULT FALSE"))
        if not had_track_stock:
            conn.execute(text("""
                UPDATE items SET track_stock = TRUE
                WHERE low_stock_threshold IS NOT NULL
                   OR category_id IN (
                        SELECT id FROM categories
                        WHERE name ILIKE '%grocer%' OR name ILIKE '%food%' OR name ILIKE '%produce%'
                   )
            """))
        conn.execute(text("ALTER TABLE items ADD COLUMN IF NOT EXISTS track_off BOOLEAN DEFAULT FALSE"))
        conn.execute(text("ALTER TABLE items ADD COLUMN IF NOT EXISTS author VARCHAR(200)"))
        conn.execute(text("ALTER TABLE locations ADD COLUMN IF NOT EXISTS icon VARCHAR(50)"))
        conn.execute(text("ALTER TABLE chores ADD COLUMN IF NOT EXISTS icon VARCHAR(50)"))
        conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS role VARCHAR(20) DEFAULT 'admin'"))
        conn.execute(text("ALTER TABLE calendar_events ADD COLUMN IF NOT EXISTS ms_id VARCHAR(300)"))
        conn.execute(text("ALTER TABLE items ADD COLUMN IF NOT EXISTS expiration_date DATE"))
        conn.execute(text("ALTER TABLE chores ADD COLUMN IF NOT EXISTS override_assigned_to VARCHAR(100)"))
        conn.execute(text("ALTER TABLE chores ADD COLUMN IF NOT EXISTS override_until DATE"))
        conn.execute(text("ALTER TABLE locations ADD COLUMN IF NOT EXISTS parent_id INTEGER REFERENCES locations(id)"))
        conn.execute(text("ALTER TABLE family_members ADD COLUMN IF NOT EXISTS photo_url VARCHAR(500)"))
        conn.execute(text("ALTER TABLE items ADD COLUMN IF NOT EXISTS pack_size FLOAT"))
        conn.execute(text("ALTER TABLE items ADD COLUMN IF NOT EXISTS pack_unit VARCHAR(50)"))
        conn.execute(text("ALTER TABLE items ADD COLUMN IF NOT EXISTS open_amount FLOAT"))
        conn.execute(text("ALTER TABLE meal_plans ADD COLUMN IF NOT EXISTS recipe_id INTEGER REFERENCES recipes(id) ON DELETE SET NULL"))
        conn.execute(text("ALTER TABLE items ADD COLUMN IF NOT EXISTS canned BOOLEAN DEFAULT FALSE"))
        conn.execute(text("ALTER TABLE recipes ADD COLUMN IF NOT EXISTS image_source VARCHAR(20)"))
        conn.execute(text("ALTER TABLE recipes ADD COLUMN IF NOT EXISTS card_image_url VARCHAR(1000)"))
        conn.execute(text("ALTER TABLE recipes ADD COLUMN IF NOT EXISTS image_credit_url VARCHAR(1000)"))
        conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS bible_version VARCHAR(10)"))
        conn.execute(text("ALTER TABLE diary_entries ADD COLUMN IF NOT EXISTS servings FLOAT DEFAULT 1"))
        # Cloudflare email, 2FA, admin password reset
        conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS email VARCHAR(200)"))
        conn.execute(text("CREATE UNIQUE INDEX IF NOT EXISTS users_email_key ON users (lower(email))"))
        conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_secret VARCHAR(300)"))
        conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_enabled_at TIMESTAMP"))
        conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN DEFAULT FALSE"))
        # Family meals in each person's food diary
        conn.execute(text("ALTER TABLE recipes ADD COLUMN IF NOT EXISTS nutrition JSON"))
        conn.execute(text("ALTER TABLE family_members ADD COLUMN IF NOT EXISTS birthday DATE"))
        conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS family_member_id INTEGER "
                          "REFERENCES family_members(id) ON DELETE SET NULL"))
        conn.execute(text("CREATE UNIQUE INDEX IF NOT EXISTS users_family_member_key ON users (family_member_id)"))
        conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS account_kind VARCHAR(10) DEFAULT 'person'"))
        conn.execute(text("ALTER TABLE users ADD COLUMN IF NOT EXISTS theme_choice VARCHAR(60)"))
        conn.execute(text("ALTER TABLE calendar_events ADD COLUMN IF NOT EXISTS people JSON"))
        conn.execute(text("ALTER TABLE family_members ADD COLUMN IF NOT EXISTS earns_coins BOOLEAN DEFAULT FALSE"))
        conn.execute(text("ALTER TABLE chores ADD COLUMN IF NOT EXISTS part VARCHAR(20) DEFAULT 'anytime'"))
        conn.execute(text("ALTER TABLE chores ADD COLUMN IF NOT EXISTS steps JSON"))
        conn.execute(text("ALTER TABLE chores ADD COLUMN IF NOT EXISTS steps_done JSON"))
        conn.execute(text("ALTER TABLE chores ADD COLUMN IF NOT EXISTS rotation JSON"))
        conn.execute(text("ALTER TABLE chores ADD COLUMN IF NOT EXISTS coins INTEGER DEFAULT 0"))
        conn.execute(text("ALTER TABLE chores ADD COLUMN IF NOT EXISTS habit BOOLEAN DEFAULT FALSE"))
        conn.execute(text("ALTER TABLE chore_completions ADD COLUMN IF NOT EXISTS coins INTEGER DEFAULT 0"))
        conn.execute(text("ALTER TABLE meal_plans ADD COLUMN IF NOT EXISTS nutrition JSON"))
        conn.execute(text("ALTER TABLE diary_profiles ADD COLUMN IF NOT EXISTS family_meals BOOLEAN DEFAULT TRUE"))
        conn.execute(text("ALTER TABLE diary_profiles ADD COLUMN IF NOT EXISTS family_meals_since DATE"))
        conn.execute(text("ALTER TABLE diary_entries ADD COLUMN IF NOT EXISTS meal_plan_id INTEGER "
                          "REFERENCES meal_plans(id) ON DELETE SET NULL"))


@app.on_event("startup")
def startup():
    Base.metadata.create_all(bind=engine)
    run_migrations()
    db = Session(bind=engine)
    try:
        seed_defaults(db)
        from location_tree import migrate_to_tree
        migrate_to_tree(db)  # once: flat "Kitchen + spot" rows become a room with spots inside
        recipes.purge_expired(db)  # Recently deleted keeps recipes for 30 days
    finally:
        db.close()
    # Bring recipe photos that are still remote links onto this server (once, in the
    # background so a slow site can't hold up startup)
    import threading

    def _localize():
        s = Session(bind=engine)
        try:
            n = media.localize_existing(s)
            if n:
                logger.info("Saved %s recipe photos to this server", n)
            swept = media.sweep_orphans(s)
            if swept:
                logger.info("Removed %s unused photo files", swept)
        except Exception:  # noqa: BLE001
            logger.exception("Photo localize pass failed")
        finally:
            s.close()
    threading.Thread(target=_localize, daemon=True).start()

    # The morning briefing: one check a minute; briefing.tick decides whether it's time
    import asyncio
    from apscheduler.schedulers.background import BackgroundScheduler
    import briefing

    def _briefing_tick():
        s = Session(bind=engine)
        try:
            asyncio.run(briefing.tick(s))
        except Exception:  # noqa: BLE001
            logger.exception("Briefing tick failed")
        finally:
            s.close()
    global _scheduler
    if _scheduler is None:   # a reload must not leave two schedulers (two briefings)
        _scheduler = BackgroundScheduler()
        _scheduler.add_job(_briefing_tick, "interval", minutes=1, id="briefing", max_instances=1, coalesce=True)
        _scheduler.start()


_CLIENT_ERRORS: dict[str, list[float]] = {}


@app.post("/client-error")
async def client_error(request: Request):
    """A page in someone's browser failed to draw (see PageErrorBoundary): log it, so it can be fixed. No sign-in
    needed (a broken page may not have one); small, and at most 10 a minute per address."""
    import json as _json
    import time as _time
    ip = request.client.host if request.client else "?"
    now = _time.time()
    recent = [t for t in _CLIENT_ERRORS.get(ip, []) if now - t < 60]
    if len(recent) >= 10:
        return {"ok": False}
    _CLIENT_ERRORS[ip] = recent + [now]
    try:
        body = _json.loads((await request.body())[:4000] or b"{}")
    except ValueError:
        body = {}
    logger.warning("page error on %s: %s | %s | %s", str(body.get("path", ""))[:100], str(body.get("message", ""))[:500],
                   str(body.get("ua", ""))[:200], str(body.get("stack", ""))[:1500].replace("\n", " < "))
    return {"ok": True}


@app.get("/health")
def health():
    return {"status": "ok"}


@app.get("/.well-known/assetlinks.json")
def assetlinks():
    """Lets the Android app open HomeHub full-screen (a Trusted Web Activity). The package name and the signing
    key's fingerprint come from the environment, so nothing private is in the code."""
    import os
    pkg = os.environ.get("ANDROID_PACKAGE", "").strip()
    shas = [s.strip() for s in os.environ.get("ANDROID_CERT_SHA256", "").split(",") if s.strip()]
    if not pkg or not shas:
        return []
    return [{"relation": ["delegate_permission/common.handle_all_urls"],
             "target": {"namespace": "android_app", "package_name": pkg, "sha256_cert_fingerprints": shas}}]
