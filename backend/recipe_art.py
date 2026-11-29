"""Pictures for recipes that have no photo, always on request, never automatically:

- Find one online: Codex searches the web for recipe pages of the dish; HomeHub opens
  those pages itself and keeps a copy of the photo each page publishes for the dish
  (its recipe data or its share picture), with a credit link back to the page.
  image_source='web'.
- Draw one: Codex's image tool draws a realistic food picture. image_source='ai'.

Both run on the family's ChatGPT plan through the Codex CLI."""
import asyncio
import io
import json
import logging
import re
import time
from urllib.parse import urljoin, urlparse

logger = logging.getLogger("homehub-recipe-art")

DRINK_RE = re.compile(r"\b(latte|cappuccino|espresso|americano|cold brew|coffee|tea|fog|refresher|smoothie|cocktail|"
                      r"mocktail|lemonade|tonic|chai|mocha|macchiato|milkshake|shake|punch|cider|juice|drink|"
                      r"cocoa|hot chocolate|spritz|sangria|frappe)\b", re.I)

MODES = ("ai", "web", "web_then_ai")
# Progress of the "fill in the missing photos" job. One uvicorn worker, so memory is enough.
JOB: dict = {"running": False, "mode": "ai", "total": 0, "done": 0, "found": 0, "drawn": 0, "not_found": 0,
             "failed": 0, "current": None, "error": None, "started_at": None, "finished_at": None}
_task: asyncio.Task | None = None


class NotFound(Exception):
    """No usable photo online; the message is safe to show."""


def _what(r) -> tuple[str, bool, list[str]]:
    from routers.recipes import is_heading
    ingredients = [l for l in (r.ingredients or []) if l.strip() and not is_heading(l)][:8]
    what = " ".join(filter(None, [r.title, r.description or "", " ".join(r.tags or [])]))
    return what, bool(DRINK_RE.search(what)), ingredients


# ---------------------------------------------------------------------------
# Drawing
# ---------------------------------------------------------------------------
def picture_prompt(r) -> str:
    _, drink, ingredients = _what(r)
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


async def draw_for(recipe, db, timeout: float | None = None) -> str:
    """Draw a picture for one recipe and store it; returns the /media/ path. Raises CodexError."""
    from codex_brain import DRAW_TIMEOUT, CodexError, codex_draw
    from llm import codex_options
    from routers import media
    opts = codex_options(db)
    data = await codex_draw(picture_prompt(recipe), model=opts["model"], effort=opts["effort"],
                            timeout=min(timeout or DRAW_TIMEOUT, DRAW_TIMEOUT))
    try:
        return media.save_image(data)
    except media.MediaError as e:
        raise CodexError(f"Codex's picture couldn't be read ({e})")


# ---------------------------------------------------------------------------
# Finding online
# ---------------------------------------------------------------------------
SEARCH_SCHEMA = {
    "type": "object", "additionalProperties": False, "required": ["pages"],
    "properties": {"pages": {"type": "array", "items": {
        "type": "object", "additionalProperties": False, "required": ["page_url", "image_url", "site"],
        "properties": {"page_url": {"type": "string"}, "image_url": {"type": ["string", "null"]},
                       "site": {"type": "string"}}}}},
}
MIN_W, MIN_H = 500, 330          # smaller than this looks poor on the recipe page and in print
MAX_PAGES = 6
FETCH_TIMEOUT = 12               # per page or photo download

# Overall time limits, so a slow site can't outlast whoever is waiting:
ROUTE_BUDGET = 160    # a tap in the app: under nginx's 180s proxy timeout
TOOL_BUDGET = 105     # Emerald's chat tool: under the 120s MCP tool timeout
JOB_BUDGET = 300      # the background job has no one waiting on a connection
DRAW_RESERVE = 50     # time kept back for drawing when finding comes first


def search_prompt(r) -> str:
    _, drink, ingredients = _what(r)
    lines = [
        "Search the web for recipe pages of this " + ("drink" if drink else "dish") +
        " that show a good photo of the finished " + ("drink" if drink else "food") + ".",
        f"Name: {r.title}",
    ]
    if r.description:
        lines.append(f"About it: {r.description.strip()[:300]}")
    if r.cuisine:
        lines.append(f"Cuisine: {r.cuisine}")
    if ingredients:
        lines.append("Main ingredients: " + "; ".join(i.strip()[:80] for i in ingredients))
    lines += [
        "",
        f"Return up to {MAX_PAGES} different pages, best match first: the page URL, the direct URL of the page's",
        "main photo of the dish if you saw it (else null), and the site's name. Prefer recipe sites and food blogs",
        "whose photo shows the same kind of dish. Skip videos, social media, stock-photo and shopping sites.",
        "Only give URLs that appeared in your search results; never make one up.",
    ]
    return "\n".join(lines)


def page_photos(page: str, base: str) -> list[str]:
    """The photo(s) a page publishes for itself: recipe data first, then its share picture."""
    from routers.recipes import LD_JSON_RE, _find_recipe_node, _image
    found: list[str] = []
    for block in LD_JSON_RE.findall(page):
        try:
            node = _find_recipe_node(json.loads(block.strip().replace("\n", " "), strict=False))
        except ValueError:
            continue
        if node:
            img = node.get("image")
            for value in (img if isinstance(img, list) else [img])[:3]:
                url = _image(value)
                if url:
                    found.append(url)
    for prop in ("og:image", "og:image:url", "og:image:secure_url", "twitter:image"):
        m = re.search(r'<meta[^>]+(?:property|name)=["\']' + re.escape(prop) + r'["\'][^>]*>', page, re.I)
        if m:
            c = re.search(r'content=["\']([^"\']+)["\']', m.group(0), re.I)
            if c:
                found.append(c.group(1))
    out = []
    for url in found:
        url = urljoin(base, url.replace("&amp;", "&").strip())
        if url.startswith(("http://", "https://")) and url not in out:
            out.append(url)
    return out


def _usable(data: bytes) -> bool:
    from PIL import Image
    try:
        with Image.open(io.BytesIO(data)) as im:
            w, h = im.size
    except Exception:  # noqa: BLE001
        return False
    return w >= MIN_W and h >= MIN_H and 0.4 <= w / h <= 2.6


def _try_pages(pages: list[dict], deadline: float) -> tuple[str, str]:
    """Open each page in turn and keep the first good photo, starting no download that could
    run past `deadline` (time.monotonic()). Blocking: run in a thread."""
    from routers import media
    tried: set[str] = set()

    def time_left() -> float:
        return deadline - time.monotonic()

    for p in pages[:MAX_PAGES]:
        if time_left() < FETCH_TIMEOUT:
            break
        page_url = (p.get("page_url") or "").strip()
        if not page_url.startswith(("http://", "https://")):
            continue
        candidates: list[str] = []
        final = page_url
        try:
            html, final = media.fetch_page(page_url, timeout=FETCH_TIMEOUT)
            candidates = page_photos(html, final)
        except media.MediaError as e:
            logger.info("Recipe page %s: %s", page_url[:80], e)
        except Exception as e:  # noqa: BLE001
            logger.info("Recipe page %s: %r", page_url[:80], e)
        if p.get("image_url"):
            candidates.append(p["image_url"].strip())   # Codex saw this one; checked like any other
        for img in candidates[:4]:
            if img in tried:
                continue
            if time_left() < FETCH_TIMEOUT:
                break
            tried.add(img)
            try:
                data = media.fetch_image_bytes(img, referer=final, timeout=FETCH_TIMEOUT)
            except Exception as e:  # noqa: BLE001
                logger.info("Photo %s: %s", img[:80], e)
                continue
            if _usable(data):
                return media.save_image(data), final
    raise NotFound("I couldn't find a photo online that the sites let apps download.")


async def find_for(recipe, db, deadline: float | None = None) -> tuple[str, str]:
    """Find a photo online for one recipe and store it; returns (/media/ path, page it came from).
    Raises CodexError (search failed) or NotFound."""
    from codex_brain import SEARCH_TIMEOUT, codex_search
    from llm import codex_options
    deadline = deadline or time.monotonic() + ROUTE_BUDGET
    opts = codex_options(db)
    # leave at least a couple of downloads' worth of time for opening the pages
    search_time = max(20.0, min(SEARCH_TIMEOUT, deadline - time.monotonic() - 2 * FETCH_TIMEOUT))
    result = await codex_search(search_prompt(recipe), SEARCH_SCHEMA, model=opts["model"], effort=opts["effort"],
                                timeout=search_time)
    pages = [p for p in (result.get("pages") or []) if isinstance(p, dict)]
    if not pages:
        raise NotFound("I couldn't find a recipe page with a photo of it online.")
    return await asyncio.to_thread(_try_pages, pages, deadline)


def site_of(url: str | None) -> str | None:
    host = urlparse(url or "").hostname or ""
    return host.removeprefix("www.") or None


async def fill(recipe, db, how: str, budget: float = ROUTE_BUDGET) -> dict:
    """Give one recipe a photo: 'web' finds one, 'ai' draws one, 'web_then_ai' draws when
    nothing usable is found. Returns {path, source, credit}. Raises CodexError / NotFound."""
    end = time.monotonic() + budget
    if how in ("web", "web_then_ai"):
        try:
            path, page = await find_for(recipe, db, end - (DRAW_RESERVE if how == "web_then_ai" else 0))
            return {"path": path, "source": "web", "credit": page}
        except NotFound:
            if how == "web":
                raise
    left = end - time.monotonic()
    if left < 25:
        raise NotFound("I ran out of time looking online. Try again, or have Emerald draw one.")
    return {"path": await draw_for(recipe, db, timeout=left), "source": "ai", "credit": None}


def put_photo(r, got: dict):
    r.image_url, r.image_source, r.image_credit_url = got["path"], got["source"], got["credit"]


# ---------------------------------------------------------------------------
# The background job
# ---------------------------------------------------------------------------
def status() -> dict:
    return dict(JOB)


def start_missing(db, mode: str = "ai") -> dict:
    """Give every recipe without a photo one, one recipe at a time, in the background."""
    global _task
    from routers.recipes import live_recipes
    from models import Recipe
    if JOB["running"]:
        return status()
    mode = mode if mode in MODES else "ai"
    ids = [r.id for r in live_recipes(db).filter((Recipe.image_url.is_(None)) | (Recipe.image_url == ""))
           .order_by(Recipe.title).all()]
    if ids:
        _task = asyncio.create_task(_run_missing(ids, mode))   # needs the running event loop (an async route)
    JOB.update(running=bool(ids), mode=mode, total=len(ids), done=0, found=0, drawn=0, not_found=0, failed=0,
               current=None, error=None, started_at=time.time(), finished_at=None if ids else time.time())
    return status()


async def _run_missing(ids: list[int], mode: str):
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
                try:
                    got = await fill(r, db, mode, budget=JOB_BUDGET)
                except NotFound:
                    JOB["not_found"] += 1
                    JOB["done"] += 1
                    in_a_row = 0
                    continue
                db.refresh(r)
                if not r.image_url and not r.deleted_at:
                    put_photo(r, got)
                    db.commit()
                JOB["found" if got["source"] == "web" else "drawn"] += 1
                JOB["done"] += 1
                in_a_row = 0
            except CodexError as e:
                logger.warning("Couldn't get a photo for recipe %s: %s", rid, e)
                JOB["failed"] += 1
                in_a_row += 1
                if is_quota_error(e) or in_a_row >= 3:
                    JOB["error"] = str(e)[:300]
                    break
            except Exception as e:  # noqa: BLE001 — one bad recipe mustn't stop the job silently
                logger.exception("Photo for recipe %s failed", rid)
                JOB["failed"] += 1
                in_a_row += 1
                if in_a_row >= 3:
                    JOB["error"] = f"{e.__class__.__name__}: {e}"[:300]
                    break
            finally:
                db.close()
    finally:
        JOB.update(running=False, current=None, finished_at=time.time())
