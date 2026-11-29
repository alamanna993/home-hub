"""Recipes: the family cookbook. Soft-deleted recipes stay restorable for 30 days;
each recipe is matched against the food in the inventory ("6 of 8 on hand")."""
import html
import json
import math
import re
from datetime import date, datetime, timedelta
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel
from sqlalchemy import String, cast, or_
from sqlalchemy.orm import Session

from database import get_db
from models import MealPlan, Recipe

router = APIRouter(prefix="/recipes", tags=["recipes"])

TRASH_DAYS = 30
MEAL_TYPES = ("breakfast", "lunch", "dinner", "snack")


class RecipeIn(BaseModel):
    title: str
    description: Optional[str] = None
    servings: Optional[str] = None
    prep_minutes: Optional[int] = None
    cook_minutes: Optional[int] = None
    ingredients: list[str] = []
    steps: list[str] = []
    tags: list[str] = []
    cuisine: Optional[str] = None
    source_url: Optional[str] = None
    image_url: Optional[str] = None
    notes: Optional[str] = None
    favorite: bool = False


class RecipeUpdate(BaseModel):
    title: Optional[str] = None
    description: Optional[str] = None
    servings: Optional[str] = None
    prep_minutes: Optional[int] = None
    cook_minutes: Optional[int] = None
    ingredients: Optional[list[str]] = None
    steps: Optional[list[str]] = None
    tags: Optional[list[str]] = None
    cuisine: Optional[str] = None
    source_url: Optional[str] = None
    image_url: Optional[str] = None
    card_image_url: Optional[str] = None   # can only be cleared or set to a stored /media/ picture
    notes: Optional[str] = None
    favorite: Optional[bool] = None


class ImportRequest(BaseModel):
    url: Optional[str] = None
    text: Optional[str] = None  # pasted recipe text, for sites that don't allow apps to read them


class PlanRequest(BaseModel):
    date: date
    meal_type: str = "dinner"


# ---------------------------------------------------------------------------
# Pantry match — which ingredient lines the house already has
# ---------------------------------------------------------------------------
STAPLES = ("salt", "pepper", "water", "ice", "cooking spray", "nonstick spray")
WORD_RE = re.compile(r"[a-z]+")


def _singular(word: str) -> str:
    if len(word) > 4 and word.endswith("ies"):
        return word[:-3] + "y"
    if len(word) > 4 and word.endswith(("oes", "ches", "shes", "sses")):
        return word[:-2]
    if len(word) > 3 and word.endswith("s") and not word.endswith("ss"):
        return word[:-1]
    return word


def _tokens(text: str) -> set[str]:
    return {_singular(w) for w in WORD_RE.findall(text.lower())}


def _clean(values) -> list[str]:
    return [v.strip() for v in (values or []) if isinstance(v, str) and v.strip()]


def is_heading(line: str) -> bool:
    """'For the sauce:' groups the lines under it — not an ingredient itself."""
    return line.rstrip().endswith(":") and len(line) < 60


def pantry_match(ingredients: list[str], food: list) -> list[dict]:
    keyed = []
    for item in food:
        tokens = _tokens(item.name) - {"fresh", "organic", "large", "small", "bag", "box", "can"}
        if tokens:
            keyed.append((tokens, item))
    keyed.sort(key=lambda pair: -len(pair[0]))  # "chicken breast" beats "chicken"

    lines = []
    for line in ingredients:
        if is_heading(line):
            lines.append({"text": line, "status": "heading"})
            continue
        words = _tokens(line)
        hit = next((item for tokens, item in keyed if tokens <= words), None)
        if hit:
            loc = hit.location
            from location_tree import path_str
            where = path_str(loc) if loc else None
            lines.append({"text": line, "status": "have", "item": hit.name, "location": where})
        elif any(re.search(rf"\b{s}\b", line.lower()) for s in STAPLES):
            lines.append({"text": line, "status": "staple"})
        else:
            lines.append({"text": line, "status": "missing"})
    return lines


def pantry_summary(lines: list[dict]) -> dict:
    counted = [l for l in lines if l["status"] in ("have", "missing")]
    have = sum(1 for l in counted if l["status"] == "have")
    return {"have": have, "total": len(counted),
            "missing": [l["text"] for l in counted if l["status"] == "missing"]}


def _food(db: Session) -> list:
    from routers.chat import get_food_inventory
    return get_food_inventory(db)


# ---------------------------------------------------------------------------
def recipe_to_dict(r: Recipe, pantry: list[dict] | None = None) -> dict:
    total = (r.prep_minutes or 0) + (r.cook_minutes or 0)
    out = {
        "id": r.id, "title": r.title, "description": r.description, "servings": r.servings,
        "prep_minutes": r.prep_minutes, "cook_minutes": r.cook_minutes, "total_minutes": total or None,
        "ingredients": r.ingredients or [], "steps": r.steps or [], "tags": r.tags or [],
        "cuisine": r.cuisine, "source_url": r.source_url, "image_url": r.image_url, "notes": r.notes,
        "image_source": r.image_source, "image_credit_url": r.image_credit_url, "card_image_url": r.card_image_url,
        "favorite": bool(r.favorite), "created_by": r.created_by,
        "created_at": r.created_at.isoformat() if r.created_at else None,
        "updated_at": r.updated_at.isoformat() if r.updated_at else None,
        "deleted_at": r.deleted_at.isoformat() if r.deleted_at else None,
    }
    if r.deleted_at:
        purge_on = r.deleted_at + timedelta(days=TRASH_DAYS)
        out["days_left"] = max(0, math.ceil((purge_on - datetime.utcnow()).total_seconds() / 86400))
    if pantry is not None:
        out["pantry"] = pantry_summary(pantry)
    return out


def purge_expired(db: Session) -> int:
    cutoff = datetime.utcnow() - timedelta(days=TRASH_DAYS)
    expired = db.query(Recipe).filter(Recipe.deleted_at.isnot(None), Recipe.deleted_at < cutoff).all()
    for r in expired:
        db.query(MealPlan).filter(MealPlan.recipe_id == r.id).update({MealPlan.recipe_id: None})
        db.delete(r)
    if expired:
        db.commit()
    return len(expired)


def live_recipes(db: Session):
    return db.query(Recipe).filter(Recipe.deleted_at.is_(None))


def search_recipes(db: Session, q: str | None = None, tag: str | None = None) -> list[Recipe]:
    query = live_recipes(db)
    if q:
        like = f"%{q.strip()}%"
        query = query.filter(or_(Recipe.title.ilike(like), Recipe.description.ilike(like),
                                 Recipe.cuisine.ilike(like), cast(Recipe.tags, String).ilike(like),
                                 cast(Recipe.ingredients, String).ilike(like)))
    recipes = query.all()
    if tag:
        recipes = [r for r in recipes if tag.lower() in (t.lower() for t in (r.tags or []))]
    return recipes


def get_live(db: Session, recipe_id: int) -> Recipe:
    r = live_recipes(db).filter(Recipe.id == recipe_id).first()
    if not r:
        raise HTTPException(status_code=404, detail="Recipe not found")
    return r


def _apply(r: Recipe, data: dict):
    for field, value in data.items():
        if field in ("ingredients", "steps", "tags"):
            value = _clean(value)
        elif isinstance(value, str):
            value = value.strip() or None
        if field == "image_url":
            is_link = bool(value) and value.startswith(("http://", "https://"))
            if value == r.image_url and not is_link:
                continue   # unchanged (the editor sends every field); keeps "drawn by Emerald" too
            link = value if is_link else None
            if is_link:   # a link from the web becomes a photo kept on this server
                from routers import media
                value = media.localize_url(value, data.get("source_url") or r.source_url)
            r.image_source = None if not value else ("web" if is_link else "photo")
            r.image_credit_url = link if value else None
        elif field == "card_image_url" and value and not value.startswith("/media/"):
            continue
        setattr(r, field, value)
    if not r.title:
        raise HTTPException(status_code=400, detail="A recipe needs a title")


# ---------------------------------------------------------------------------
@router.get("/")
def list_recipes(q: Optional[str] = None, tag: Optional[str] = None, sort: str = "recent",
                 db: Session = Depends(get_db)):
    food = _food(db)
    rows = [recipe_to_dict(r, pantry_match(r.ingredients or [], food)) for r in search_recipes(db, q, tag)]
    if sort == "title":
        rows.sort(key=lambda r: r["title"].lower())
    elif sort == "cookable":
        rows.sort(key=lambda r: (-(r["pantry"]["have"] / r["pantry"]["total"]) if r["pantry"]["total"] else 0,
                                 len(r["pantry"]["missing"])))
    elif sort == "quick":
        rows.sort(key=lambda r: r["total_minutes"] or 10_000)
    else:
        rows.sort(key=lambda r: r["updated_at"] or "", reverse=True)
    return rows


@router.get("/trash")
def list_trash(db: Session = Depends(get_db)):
    purge_expired(db)
    rows = (db.query(Recipe).filter(Recipe.deleted_at.isnot(None))
            .order_by(Recipe.deleted_at.desc()).all())
    return [recipe_to_dict(r) for r in rows]


@router.get("/photos/status")
def photo_job_status():
    """Progress of "draw pictures for the recipes without one"."""
    import recipe_art
    return recipe_art.status()


class FillRequest(BaseModel):
    mode: str = "web_then_ai"   # 'web' find online, 'ai' draw, 'web_then_ai' find, else draw


@router.post("/photos/fill-missing")
async def fill_missing_photos(data: FillRequest, db: Session = Depends(get_db)):   # async: the job runs on this loop
    """Start finding or drawing a photo for every recipe without one, one at a time, in the background."""
    import recipe_art
    if data.mode not in recipe_art.MODES:
        raise HTTPException(status_code=400, detail="mode is web, ai or web_then_ai")
    return recipe_art.start_missing(db, data.mode)


async def _fill_one(recipe_id: int, how: str, db: Session) -> dict:
    import recipe_art
    from codex_brain import CodexError
    r = get_live(db, recipe_id)
    try:
        got = await recipe_art.fill(r, db, how)
    except recipe_art.NotFound as e:
        raise HTTPException(status_code=404, detail=str(e))
    except CodexError as e:
        verb = "draw a picture" if how == "ai" else "search for a photo"
        raise HTTPException(status_code=502, detail=f"Emerald couldn't {verb}: {e}")
    db.refresh(r)
    recipe_art.put_photo(r, got)
    db.commit()
    db.refresh(r)
    return recipe_to_dict(r)


@router.post("/{recipe_id}/draw-photo")
async def draw_photo(recipe_id: int, db: Session = Depends(get_db)):
    """Have Emerald draw a picture for this recipe (replaces its current one). About 30 seconds."""
    return await _fill_one(recipe_id, "ai", db)


@router.post("/{recipe_id}/find-photo")
async def find_photo(recipe_id: int, db: Session = Depends(get_db)):
    """Have Emerald find a photo of this dish online (replaces its current one). About a minute."""
    return await _fill_one(recipe_id, "web", db)


@router.post("/import")
async def import_recipe(data: ImportRequest, db: Session = Depends(get_db)):
    """Read a recipe web page (or pasted text) into a draft — not saved — for the editor."""
    if data.text and data.text.strip():
        return await draft_from_text(data.text, db, source_url=(data.url or "").strip() or None)
    if not data.url:
        raise HTTPException(status_code=400, detail="Paste a recipe link or the recipe text")
    return await fetch_recipe_draft(data.url, db)


def _pdf_response(content: bytes, filename: str) -> Response:
    from urllib.parse import quote
    return Response(content=content, media_type="application/pdf", headers={
        "Content-Disposition": f"attachment; filename=\"{filename}\"; filename*=UTF-8''{quote(filename)}",
        "Cache-Control": "no-store",
    })


@router.get("/export.pdf")
def export_cookbook(ids: Optional[str] = None, title: str = "Our Family Cookbook", photos: bool = True,
                    db: Session = Depends(get_db)):
    """A cookbook PDF: the recipes in `ids` (comma-separated), or all of them, A to Z."""
    import recipe_pdf
    from routers.media import MEDIA_DIR
    q = live_recipes(db)
    if ids:
        wanted = [int(x) for x in ids.split(",") if x.strip().isdigit()]
        q = q.filter(Recipe.id.in_(wanted))
    recipes = sorted(q.all(), key=lambda r: r.title.lower())
    if not recipes:
        raise HTTPException(status_code=404, detail="No recipes to export")
    pdf = recipe_pdf.cookbook_pdf(recipes, MEDIA_DIR, title=title[:120], photos=photos)
    return _pdf_response(pdf, recipe_pdf.safe_filename(title, "cookbook"))


@router.get("/{recipe_id}/pdf")
def export_recipe(recipe_id: int, photos: bool = True, db: Session = Depends(get_db)):
    """One recipe as a PDF, to print, keep or send."""
    import recipe_pdf
    from routers.media import MEDIA_DIR
    r = get_live(db, recipe_id)
    return _pdf_response(recipe_pdf.recipe_pdf(r, MEDIA_DIR, photos=photos), recipe_pdf.safe_filename(r.title))


@router.get("/{recipe_id}")
def get_recipe(recipe_id: int, db: Session = Depends(get_db)):
    r = get_live(db, recipe_id)
    lines = pantry_match(r.ingredients or [], _food(db))
    out = recipe_to_dict(r, lines)
    out["pantry_lines"] = lines
    out["planned"] = [{"id": m.id, "date": m.date.isoformat(), "meal_type": m.meal_type}
                      for m in db.query(MealPlan).filter(MealPlan.recipe_id == r.id, MealPlan.date >= date.today())
                      .order_by(MealPlan.date).all()]
    return out


@router.post("/", status_code=201)
def create_recipe(data: RecipeIn, source: str = "dashboard", db: Session = Depends(get_db)):
    r = Recipe(created_by=source)
    _apply(r, data.model_dump())
    db.add(r)
    db.commit()
    db.refresh(r)
    return recipe_to_dict(r)


@router.patch("/{recipe_id}")
def update_recipe(recipe_id: int, data: RecipeUpdate, db: Session = Depends(get_db)):
    r = get_live(db, recipe_id)
    _apply(r, data.model_dump(exclude_unset=True))
    db.commit()
    db.refresh(r)
    return recipe_to_dict(r)


@router.delete("/{recipe_id}")
def delete_recipe(recipe_id: int, db: Session = Depends(get_db)):
    """Move to Recently deleted — restorable for 30 days, then purged."""
    r = get_live(db, recipe_id)
    r.deleted_at = datetime.utcnow()
    db.commit()
    return {"ok": True, "id": r.id, "restorable_days": TRASH_DAYS}


@router.post("/{recipe_id}/restore")
def restore_recipe(recipe_id: int, db: Session = Depends(get_db)):
    r = db.query(Recipe).filter(Recipe.id == recipe_id, Recipe.deleted_at.isnot(None)).first()
    if not r:
        raise HTTPException(status_code=404, detail="That recipe isn't in Recently deleted")
    r.deleted_at = None
    db.commit()
    db.refresh(r)
    return recipe_to_dict(r)


@router.post("/{recipe_id}/plan", status_code=201)
def plan_recipe(recipe_id: int, data: PlanRequest, db: Session = Depends(get_db)):
    r = get_live(db, recipe_id)
    if data.meal_type not in MEAL_TYPES:
        raise HTTPException(status_code=400, detail=f"meal_type must be one of {MEAL_TYPES}")
    meal = MealPlan(date=data.date, meal_type=data.meal_type, title=r.title, recipe_id=r.id)
    db.add(meal)
    db.commit()
    db.refresh(meal)
    from routers.meals import meal_to_dict
    return meal_to_dict(meal)


# ---------------------------------------------------------------------------
# Import from a web page: schema.org JSON-LD first (most recipe sites publish it),
# otherwise Emerald reads the page text.
# ---------------------------------------------------------------------------
LD_JSON_RE = re.compile(r"<script[^>]+application/ld\+json[^>]*>(.*?)</script>", re.S | re.I)
DURATION_RE = re.compile(r"P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?", re.I)
TAG_RE = re.compile(r"<[^>]+>")
UA = "HomeHub/1.0 (family recipe import; self-hosted)"
BLOCKED_HINT = ("That site doesn't let apps read its pages. Copy the recipe from the page and "
                "paste it under Paste text instead.")


def _text(value) -> str:
    return html.unescape(TAG_RE.sub("", str(value or ""))).replace("\xa0", " ").strip()


def _minutes(value) -> int | None:
    m = DURATION_RE.fullmatch(str(value or "").strip())
    if not m or not any(m.groups()):
        return None
    d, h, mins = (int(x or 0) for x in m.groups())
    return d * 1440 + h * 60 + mins or None


def _find_recipe_node(node):
    if isinstance(node, list):
        for child in node:
            found = _find_recipe_node(child)
            if found:
                return found
    elif isinstance(node, dict):
        kind = node.get("@type")
        if kind == "Recipe" or (isinstance(kind, list) and "Recipe" in kind):
            return node
        for key in ("@graph", "mainEntity", "itemListElement"):
            if key in node:
                found = _find_recipe_node(node[key])
                if found:
                    return found
    return None


def _instructions(value) -> list[str]:
    if isinstance(value, str):
        return [l for l in (_text(x) for x in re.split(r"\n+|(?<=\.)\s{2,}", value)) if l]
    steps = []
    for entry in value or []:
        if isinstance(entry, str):
            steps.append(_text(entry))
        elif isinstance(entry, dict):
            if entry.get("@type") == "HowToSection" or "itemListElement" in entry:
                if entry.get("name"):
                    steps.append(_text(entry["name"]).rstrip(":") + ":")
                steps.extend(_instructions(entry.get("itemListElement")))
            else:
                steps.append(_text(entry.get("text") or entry.get("name")))
    return [s for s in steps if s]


def _image(value) -> str | None:
    if isinstance(value, list):
        value = value[0] if value else None
    if isinstance(value, dict):
        value = value.get("url")
    return str(value) if value else None


def _listish(value) -> list[str]:
    if isinstance(value, str):
        return [v.strip() for v in value.split(",") if v.strip()]
    return [_text(v) for v in (value or []) if _text(v)]


def recipe_from_ld(node: dict, url: str) -> dict:
    prep, cook, total = (_minutes(node.get(k)) for k in ("prepTime", "cookTime", "totalTime"))
    if cook is None and total and prep:
        cook = max(total - prep, 0) or None
    if cook is None and prep is None and total:
        cook = total
    servings = node.get("recipeYield")
    if isinstance(servings, list):
        servings = next((s for s in servings if isinstance(s, str) and not s.isdigit()), servings[0] if servings else None)
    authors = node.get("author") or []
    authors = {(_text(a.get("name")) if isinstance(a, dict) else _text(a)).lower()
               for a in (authors if isinstance(authors, list) else [authors])}
    tags = []
    for key in ("recipeCategory", "keywords"):
        for t in _listish(node.get(key)):
            if t.lower() not in authors and t.lower() not in (x.lower() for x in tags):
                tags.append(t)
    cuisine = _listish(node.get("recipeCuisine"))
    return {
        "title": _text(node.get("name")) or "Untitled recipe",
        "description": _text(node.get("description")) or None,
        "servings": _text(servings) or None,
        "prep_minutes": prep, "cook_minutes": cook,
        "ingredients": [_text(i) for i in node.get("recipeIngredient") or [] if _text(i)],
        "steps": _instructions(node.get("recipeInstructions")),
        "tags": tags[:8], "cuisine": cuisine[0] if cuisine else None,
        "source_url": url, "image_url": _image(node.get("image")),
        "notes": None, "favorite": False,
    }


RECIPE_SCHEMA = {
    "type": "object", "additionalProperties": False,
    "required": ["title", "description", "servings", "prep_minutes", "cook_minutes",
                 "ingredients", "steps", "tags", "cuisine"],
    "properties": {
        "title": {"type": "string"}, "description": {"type": ["string", "null"]},
        "servings": {"type": ["string", "null"]},
        "prep_minutes": {"type": ["integer", "null"]}, "cook_minutes": {"type": ["integer", "null"]},
        "ingredients": {"type": "array", "items": {"type": "string"}},
        "steps": {"type": "array", "items": {"type": "string"}},
        "tags": {"type": "array", "items": {"type": "string"}},
        "cuisine": {"type": ["string", "null"]},
    },
}

STRUCTURE_PROMPT = """Extract the recipe from this text (a web page or something pasted) into JSON with keys: title, description,
servings, prep_minutes, cook_minutes, ingredients (one string per ingredient line, with amounts),
steps (one string per instruction, in order), tags (up to 6 short ones like "dinner", "vegetarian"),
cuisine. Use null when the page doesn't say. Copy ingredient amounts exactly; don't invent anything.
If the page holds no recipe, return title "" and empty lists."""


async def fetch_recipe_draft(url: str, db: Session) -> dict:
    import httpx
    url = url.strip()
    if not url.startswith(("http://", "https://")):
        raise HTTPException(status_code=400, detail="Paste a full link that starts with https://")
    try:
        async with httpx.AsyncClient(timeout=20.0, follow_redirects=True,
                                     headers={"User-Agent": UA, "Accept": "text/html"}) as client:
            r = await client.get(url)
            r.raise_for_status()
            page = r.text
    except httpx.HTTPStatusError as e:
        if e.response.status_code in (401, 403, 429):
            raise HTTPException(status_code=400, detail=BLOCKED_HINT)
        raise HTTPException(status_code=400, detail=f"Couldn't open that page (error {e.response.status_code}).")
    except Exception as e:
        raise HTTPException(status_code=400, detail=f"Couldn't open that page: {e}")

    for block in LD_JSON_RE.findall(page):
        try:
            data = json.loads(block.strip().replace("\n", " "), strict=False)
        except ValueError:
            continue
        node = _find_recipe_node(data)
        if node:
            draft = recipe_from_ld(node, str(r.url))
            if draft["ingredients"] or draft["steps"]:
                return {**draft, "imported_by": "page"}

    # No structured data — have Emerald read the page.
    from bs4 import BeautifulSoup
    soup = BeautifulSoup(page, "html.parser")
    for tag in soup(["script", "style", "nav", "header", "footer", "aside", "form"]):
        tag.decompose()
    main = soup.find("article") or soup.find("main") or soup.body or soup
    text = re.sub(r"\n{3,}", "\n\n", main.get_text("\n", strip=True))[:12000]
    if len(text) < 200:
        raise HTTPException(status_code=422, detail="That page doesn't seem to have a recipe on it.")
    og = soup.find("meta", property="og:image")
    return await draft_from_text(text, db, source_url=str(r.url), image_url=og.get("content") if og else None)


async def draft_from_text(text: str, db: Session, source_url: str | None = None,
                          image_url: str | None = None) -> dict:
    """Have Emerald structure free recipe text (pasted, or a page without recipe data)."""
    from llm import structured_json
    try:
        data = await structured_json(db, STRUCTURE_PROMPT, text[:12000], RECIPE_SCHEMA)
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"Emerald couldn't read that recipe: {e}")
    if not (data.get("title") and (data.get("ingredients") or data.get("steps"))):
        raise HTTPException(status_code=422, detail="Emerald didn't find a recipe in that text.")
    return {
        "title": data["title"], "description": data.get("description"), "servings": data.get("servings"),
        "prep_minutes": data.get("prep_minutes"), "cook_minutes": data.get("cook_minutes"),
        "ingredients": _clean(data.get("ingredients")), "steps": _clean(data.get("steps")),
        "tags": _clean(data.get("tags"))[:8], "cuisine": data.get("cuisine"),
        "source_url": source_url, "image_url": image_url,
        "notes": None, "favorite": False, "imported_by": "emerald",
    }


# ---------------------------------------------------------------------------
# Recipes pasted into chat ("add a recipe:" + title, Ingredients, Steps).
# When the text has section headings we split it ourselves so every line is
# kept exactly as typed — no model gets the chance to drop or rewrite one.
# ---------------------------------------------------------------------------
SECTION_KINDS = {
    "ingredient": "ingredients", "ingredients": "ingredients",
    "step": "steps", "steps": "steps", "direction": "steps", "directions": "steps",
    "instruction": "steps", "instructions": "steps", "method": "steps", "preparation": "steps",
    "procedure": "steps", "how to make it": "steps", "how to make": "steps", "cooking instructions": "steps",
    "note": "notes", "notes": "notes", "tip": "notes", "tips": "notes",
}
# A number only counts as list numbering when a space follows: "1. Mix" yes, "1.5 cups milk" no
LINE_BULLET_RE = re.compile(r"^\s*(?:[-•*+·▢□☐]\s*|\d{1,3}[.)]\s+|step\s+\d{1,3}\s*[:.)-]?\s*)", re.I)
# "Serves 4", "Prep: 15 min", "Cook 30 minutes" — but not a title like "Cookie dough bars"
# or "Cooking this always…": the word must stand alone, then a colon/dash or a number.
FIELD_RE = re.compile(r"^(title|name|serves|servings|yield|makes|prep(?:aration)?(?: time)?|cook(?:ing)?(?: time)?)"
                      r"\b\s*(?:[:\-]\s*|(?=\d))(.+)$", re.I)
HEADER_TITLE_RES = (
    re.compile(r"\brecipes?\s+(?:for|called|named)\s+(.+)$", re.I),       # "add a recipe for pancakes"
    re.compile(r"\brecipes?\s*:\s*(.+)$", re.I),                            # "save this recipe: Pancakes"
)
HEADER_LEAD_RE = re.compile(r"^(?:please\s+|can you\s+|could you\s+)*(?:add|save|store|keep|create|make|"
                            r"here'?s|here is)\s+(?:(?:a|an|the|this|my|our|new)\s+)*", re.I)


def _section_of(line: str) -> str | None:
    word = line.strip().strip("*#_ ").rstrip(":").strip().lower()
    return SECTION_KINDS.get(word)


def _duration(text: str) -> int | None:
    hours = re.search(r"(\d+(?:\.\d+)?)\s*(?:h|hr|hrs|hour|hours)\b", text, re.I)
    mins = re.search(r"(\d+)\s*(?:m|min|mins|minute|minutes)\b", text, re.I)
    total = (float(hours.group(1)) * 60 if hours else 0) + (int(mins.group(1)) if mins else 0)
    if not total and re.fullmatch(r"\s*\d+\s*", text):
        total = int(text)
    return int(total) or None


def title_from_header(header: str) -> str | None:
    """'add a recipe for pancakes' -> 'Pancakes'; "save grandma's lasagna recipe" -> "Grandma's lasagna"."""
    line = header.strip().rstrip(":.!").strip()
    for rx in HEADER_TITLE_RES:
        m = rx.search(line)
        if m and m.group(1).strip():
            title = m.group(1).strip(" :.")
            if title.lower() in ("me", "us", "you", "later", "the family", "my family"):
                return None  # "save this recipe for me:"
            return title[:1].upper() + title[1:] if len(title) <= 80 else None
    m = re.match(r"^(.*?)\s*\brecipes?\b", HEADER_LEAD_RE.sub("", line), re.I)
    # "add this to my recipes" names a destination, not the dish
    if m and m.group(1).strip(" :") and not re.match(r"(?:to|in|into|on|for|as|from|with|these|those|all)\b",
                                                     m.group(1).strip(), re.I):
        title = m.group(1).strip(" :")
        return title[:1].upper() + title[1:]
    return None


# "RECIPE 1: False Light Fog" starts a new recipe when several are pasted together
RECIPE_MARKER_RE = re.compile(r"^\W*recipe\s*#?\s*\d{1,2}\s*[:.)\-–—]\s*(.*)$", re.I)
# Lines that talk to Emerald rather than describe the food ("Save as an individual
# recipe. Do not add ingredients to my shopping list") — never part of the recipe.
COMMAND_RE = re.compile(r"^(?:please\s+|can you\s+|could you\s+)*(?:add|save|store|keep|create|make|file|put|treat|"
                        r"new|here'?s|here is|do not|don'?t)(?=\s)", re.I)  # "Make-Ahead Oats:" is a title
EMERALD_NOTE_RE = re.compile(r"\b(recipes?|shopping list|inventory|emerald|homehub)\b", re.I)


def is_note_to_emerald(line: str) -> bool:
    return bool(COMMAND_RE.match(line) and EMERALD_NOTE_RE.search(line))


def _tidy_caps(text: str) -> str:
    """'FALSE LIGHT FOG (HOT)' -> 'False Light Fog (Hot)'; mixed case is left as typed."""
    if sum(c.isalpha() for c in text) < 4 or text != text.upper():
        return text
    return re.sub(r"[A-Za-z][A-Za-z']*", lambda m: m.group(0)[0].upper() + m.group(0)[1:].lower(), text)


def split_chat_message(message: str) -> tuple[str | None, list[str]]:
    """Split a recipe message from chat into (command header, one text block per recipe).
    The header ("add these recipes:") and notes to Emerald are taken out of the recipe text."""
    lines = [l.strip() for l in message.splitlines() if l.strip()]
    header = None
    if lines and COMMAND_RE.match(lines[0]) and not RECIPE_MARKER_RE.match(lines[0]) \
            and (re.search(r"\brecipes?\b", lines[0], re.I) or lines[0].endswith(":")):
        header = lines.pop(0)
    if header and not lines:
        return header, [header.partition(":")[2].strip()]  # "save this recipe: pancakes — 2 cups flour…"
    lines = [l for l in lines if not is_note_to_emerald(l)]

    starts = [i for i, l in enumerate(lines) if RECIPE_MARKER_RE.match(l)]
    if starts:
        chunks = []
        for n, i in enumerate(starts):
            block = lines[i:starts[n + 1] if n + 1 < len(starts) else len(lines)]
            title = RECIPE_MARKER_RE.match(block[0]).group(1).strip()
            block = ([title] if title else []) + block[1:]
            if block:
                chunks.append(block)
        # Anything before "RECIPE 1:" belongs to no recipe unless it's a whole recipe itself
        before = lines[:starts[0]]
        if any(_section_of(l) == "ingredients" for l in before):
            chunks.insert(0, before)
        return header, ["\n".join(c) for c in chunks]

    # No markers: back-to-back recipes each with their own Ingredients heading.
    # A new recipe starts at the title line above each later Ingredients heading.
    heads = [i for i, l in enumerate(lines) if _section_of(l) == "ingredients"]
    cuts = [0]
    for k in heads[1:]:
        b = k - 1
        while b - 1 > cuts[-1] and FIELD_RE.match(lines[b]):
            b -= 1  # step back over "Serves 4" / "Prep: 10 min" to the title
        if b > cuts[-1]:
            cuts.append(b)
    cuts.append(len(lines))
    return header, ["\n".join(lines[a:b]) for a, b in zip(cuts, cuts[1:])]


def parse_recipe_text(text: str, header: str | None = None) -> dict | None:
    """Split recipe text with an Ingredients heading into a draft. Returns None when
    there's no Ingredients section (then Emerald structures the text instead)."""
    lines = [l.strip() for l in text.splitlines() if l.strip()]
    if not any(_section_of(l) == "ingredients" for l in lines):
        return None

    title = title_from_header(header) if header else None
    intro, buckets, section = [], {"ingredients": [], "steps": [], "notes": []}, "intro"
    servings = prep = cook = None
    for line in lines:
        kind = _section_of(line)
        if kind:
            section = kind
            continue
        if section == "intro":
            m = FIELD_RE.match(line)
            if m:
                key, value = m.group(1).lower(), m.group(2).strip()
                if key in ("title", "name"):
                    title = title or value
                elif key in ("serves", "servings", "yield", "makes"):
                    servings = value
                elif key.startswith("prep"):
                    prep = _duration(value)
                else:
                    cook = _duration(value)
                continue
            intro.append(line)
        else:
            cleaned = LINE_BULLET_RE.sub("", line).strip() if not is_heading(line) else _tidy_caps(line)
            if cleaned:
                buckets[section].append(cleaned)

    if not title and intro:
        title = intro.pop(0).strip("*#_ ")
    if not buckets["ingredients"]:
        return None
    return {
        "title": _tidy_caps(title or "New recipe")[:200], "description": " ".join(intro) or None, "servings": servings,
        "prep_minutes": prep, "cook_minutes": cook,
        "ingredients": buckets["ingredients"], "steps": buckets["steps"], "tags": [], "cuisine": None,
        "source_url": None, "image_url": None, "notes": "\n".join(buckets["notes"]) or None,
        "favorite": False, "imported_by": "text", "untitled": not title,
    }


def unique_title(db: Session, title: str) -> str:
    """'Pancakes' if it's free, else 'Pancakes (2)', 'Pancakes (3)'…"""
    title = title.strip()
    if not live_recipes(db).filter(Recipe.title.ilike(title)).first():
        return title
    n = 2
    while live_recipes(db).filter(Recipe.title.ilike(f"{title} ({n})")).first():
        n += 1
    return f"{title} ({n})"


def create_from_draft(draft: dict, db: Session, source: str) -> Recipe:
    """Save a draft (import, pasted text, or agent arguments) as a recipe."""
    r = Recipe(created_by=source)
    _apply(r, {k: v for k, v in draft.items() if k in RecipeIn.model_fields})
    db.add(r)
    db.commit()
    db.refresh(r)
    return r


# ---------------------------------------------------------------------------
# Chat (Emerald) helpers — the agent tools in agent.py call these.
# ---------------------------------------------------------------------------
def find_by_title(db: Session, title: str) -> list[Recipe]:
    exact = live_recipes(db).filter(Recipe.title.ilike(title.strip())).all()
    return exact or live_recipes(db).filter(Recipe.title.ilike(f"%{title.strip()}%")).limit(5).all()


def recipe_brief(r: Recipe, db: Session) -> dict:
    summary = pantry_summary(pantry_match(r.ingredients or [], _food(db)))
    return {"id": r.id, "title": r.title, "total_minutes": ((r.prep_minutes or 0) + (r.cook_minutes or 0)) or None,
            "tags": r.tags or [], "on_hand": f"{summary['have']} of {summary['total']}",
            "missing": summary["missing"][:8]}


def ranked_for_tonight(db: Session, limit: int = 3) -> list[dict]:
    """Saved recipes that use the most of what's in the house."""
    food = _food(db)
    scored = []
    for r in live_recipes(db).all():
        s = pantry_summary(pantry_match(r.ingredients or [], food))
        if s["total"] and s["have"]:
            scored.append((s["have"] / s["total"], -len(s["missing"]), r, s))
    scored.sort(key=lambda x: (x[0], x[1]), reverse=True)
    return [{"id": r.id, "title": r.title, "have": s["have"], "total": s["total"], "missing": s["missing"]}
            for _, _, r, s in scored[:limit]]
