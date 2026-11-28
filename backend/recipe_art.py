"""Pictures for recipes that have no photo: Emerald (Codex's image tool, on the family's
ChatGPT plan) draws a realistic food picture from the recipe. Always on request, never
automatically, and marked image_source='ai' so the app and the cookbook can say so."""
import asyncio
import logging
import re
import time

logger = logging.getLogger("homehub-recipe-art")

DRINK_RE = re.compile(r"\b(latte|cappuccino|espresso|americano|cold brew|coffee|tea|fog|refresher|smoothie|cocktail|"
                      r"mocktail|lemonade|tonic|chai|mocha|macchiato|milkshake|shake|punch|cider|juice|drink|"
                      r"cocoa|hot chocolate|spritz|sangria|frappe)\b", re.I)

# Progress of the "draw the missing ones" job. One uvicorn worker, so memory is enough.
JOB: dict = {"running": False, "total": 0, "done": 0, "failed": 0, "current": None,
             "error": None, "started_at": None, "finished_at": None}
_task: asyncio.Task | None = None


def picture_prompt(r) -> str:
    from routers.recipes import is_heading
    ingredients = [l for l in (r.ingredients or []) if l.strip() and not is_heading(l)][:8]
    what = " ".join(filter(None, [r.title, r.description or "", " ".join(r.tags or [])]))
    drink = bool(DRINK_RE.search(what))
    kind = ("drink, served in a mug, cup or glass that suits it" if drink
            else "dish, served on a plate, in a bowl or in its baking dish, whichever suits it")
    lines = [
        "Use your image generation tool to create exactly ONE picture, then reply with only the word DONE.",
        "",
        f'The picture: a realistic, appetizing photograph of a home-made {kind}, called "{r.title}".',
    ]
    if r.description:
        lines.append(f"About it: {r.description.strip()[:300]}")
    if r.cuisine:
        lines.append(f"Cuisine: {r.cuisine}")
    if ingredients:
        lines.append("Made with: " + "; ".join(i.strip()[:80] for i in ingredients))
    lines += [
        "Style: natural window light, a 45-degree angle or overhead view, on a simple wooden or stone kitchen "
        "table, shallow depth of field, warm and homely, landscape orientation. Show the finished food so it "
        "looks like what the recipe makes.",
        "Do not include any text, words, labels, logos, watermarks, people or hands.",
    ]
    return "\n".join(lines)


async def draw_for(recipe, db) -> str:
    """Draw a picture for one recipe and store it; returns the /media/ path. Raises CodexError."""
    from codex_brain import codex_draw
    from llm import codex_options
    from routers import media
    opts = codex_options(db)
    data = await codex_draw(picture_prompt(recipe), model=opts["model"], effort=opts["effort"])
    try:
        return media.save_image(data)
    except media.MediaError as e:
        from codex_brain import CodexError
        raise CodexError(f"Codex's picture couldn't be read ({e})")


def status() -> dict:
    return dict(JOB)


def start_missing(db) -> dict:
    """Start drawing pictures, one recipe at a time, for every recipe without a photo."""
    global _task
    from routers.recipes import live_recipes
    from models import Recipe
    if JOB["running"]:
        return status()
    ids = [r.id for r in live_recipes(db).filter((Recipe.image_url.is_(None)) | (Recipe.image_url == ""))
           .order_by(Recipe.title).all()]
    if ids:
        _task = asyncio.create_task(_run_missing(ids))   # needs the running event loop (an async route)
    JOB.update(running=bool(ids), total=len(ids), done=0, failed=0, current=None, error=None,
               started_at=time.time(), finished_at=None if ids else time.time())
    return status()


async def _run_missing(ids: list[int]):
    from codex_brain import CodexError, is_quota_error
    from database import SessionLocal
    from models import Recipe
    in_a_row = 0
    try:
        for rid in ids:
            db = SessionLocal()
            try:
                r = db.query(Recipe).filter(Recipe.id == rid, Recipe.deleted_at.is_(None)).first()
                if not r or r.image_url:          # deleted, or someone added a photo meanwhile
                    JOB["done"] += 1
                    continue
                JOB["current"] = r.title
                path = await draw_for(r, db)
                db.refresh(r)
                if not r.image_url and not r.deleted_at:
                    r.image_url, r.image_source = path, "ai"
                    db.commit()
                JOB["done"] += 1
                in_a_row = 0
            except CodexError as e:
                logger.warning("Couldn't draw recipe %s: %s", rid, e)
                JOB["failed"] += 1
                in_a_row += 1
                if is_quota_error(e) or in_a_row >= 3:
                    JOB["error"] = str(e)[:300]
                    break
            except Exception as e:  # noqa: BLE001 — one bad recipe mustn't stop the job silently
                logger.exception("Drawing recipe %s failed", rid)
                JOB["failed"] += 1
                in_a_row += 1
                if in_a_row >= 3:
                    JOB["error"] = f"{e.__class__.__name__}: {e}"[:300]
                    break
            finally:
                db.close()
    finally:
        JOB.update(running=False, current=None, finished_at=time.time())
