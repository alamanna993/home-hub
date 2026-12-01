"""Food diary: estimate a meal's calories and macros from a photo or a few words, and look foods
up in Open Food Facts. Estimates only ever become a draft the person reviews and edits."""
import logging
import re

import httpx

import nutrition as nu
from codex_brain import codex_vision
from llm import brain_chain, codex_options, structured_json, _set_brain

logger = logging.getLogger("homehub-diary")

NUM = {"type": "number"}
NUMN = {"type": ["number", "null"]}
MEAL_SCHEMA = {
    "type": "object", "additionalProperties": False, "required": ["is_food", "foods", "note"],
    "properties": {
        "is_food": {"type": "boolean"},
        "note": {"type": "string"},
        "foods": {"type": "array", "items": {
            "type": "object", "additionalProperties": False,
            "required": ["name", "amount", "kcal", "protein", "carbs", "fat", "fiber", "sugar", "confidence"],
            "properties": {
                "name": {"type": "string"}, "amount": {"type": "string"},
                "kcal": NUM, "protein": NUM, "carbs": NUM, "fat": NUM, "fiber": NUMN, "sugar": NUMN,
                "confidence": {"type": "string", "enum": ["high", "medium", "low"]}}}},
    },
}

MEAL_SYSTEM = """You are Emerald, a family's home assistant, estimating the nutrition of a meal for a food diary.
You get a photo of food or drink, a short description, or both. List each distinct food or drink as its own item.
- "name": a plain name ("Scrambled eggs", "Buttered toast", "Latte").
- "amount": the portion you estimated, in everyday units ("2 large eggs", "1 slice", "12 oz", "about 1 cup"). In a photo,
  judge portion size from the plate, cutlery, hands and packaging; if the person gave amounts, use theirs.
- "kcal", "protein", "carbs", "fat" (grams) and optionally "fiber" and "sugar" (grams, or null) for that whole portion.
  Make kcal roughly agree with the macros (4 per gram of protein and carbs, 9 per gram of fat). Count cooking oil, butter,
  sauces and dressings you can reasonably see or infer. Be realistic, neither flattering nor alarming.
- "confidence": high when the food and portion are clear, low when you are mostly guessing.
- "note": one short, friendly sentence on what you saw or assumed ("Assumed one tablespoon of dressing."). Never preachy.
If several identical servings are shown ("two bowls"), list them once with the total ("2 bowls") rather than repeating the item.
If the photo or text is not food or drink, set "is_food" false, leave "foods" empty, and say what you see in "note".
If the description names a brand or restaurant item, use what you know about that product."""


class DiaryAIError(Exception):
    pass


def _f(v, hi=20000.0):
    try:
        x = float(v)
    except (TypeError, ValueError):
        return 0.0
    return round(min(max(x, 0.0), hi), 1)


def _clean(result: dict) -> dict:
    foods = []
    for f in (result.get("foods") or [])[:30]:
        if isinstance(f, str):   # a small model sometimes lists bare names
            f = {"name": f}
        if not isinstance(f, dict):
            continue
        name =str(f.get("name") or "").strip()[:200]
        if not name:
            continue
        p, c, fat = _f(f.get("protein"), 5000), _f(f.get("carbs"), 5000), _f(f.get("fat"), 5000)
        kcal = nu.reconcile_kcal(name, _f(f.get("kcal"), 5000), p, c, fat)
        fiber, sugar = f.get("fiber"), f.get("sugar")
        foods.append({"name": name, "amount": str(f.get("amount") or "").strip()[:100], "kcal": kcal, "protein": p,
                      "carbs": c, "fat": fat, "fiber": None if fiber is None else _f(fiber, 5000),
                      "sugar": None if sugar is None else _f(sugar, 5000),
                      "confidence": f.get("confidence") if f.get("confidence") in ("high", "medium", "low") else "medium"})
    return {"is_food": bool(result.get("is_food")) and bool(foods), "foods": foods,
            "note": str(result.get("note") or "")[:300]}


async def analyze(db, text: str, image_path: str | None) -> dict:
    """A draft list of foods from a photo and/or a description. Raises DiaryAIError with words for the person."""
    text = (text or "").strip()
    if not image_path and not text:
        raise DiaryAIError("Describe what you ate, or add a photo.")
    chain = brain_chain(db)
    if not chain:
        raise DiaryAIError("Emerald isn't set up with an AI brain yet (Settings → Emerald).")
    try:
        if image_path:
            if "codex" not in chain:
                raise DiaryAIError("Reading photos needs Codex, and it isn't Emerald's brain right now. Describe the meal in words instead.")
            raw = await codex_vision(MEAL_SYSTEM, text or "Estimate this meal.", image_path, MEAL_SCHEMA, **codex_options(db))
            _set_brain("codex", db, fallback=False)
        else:
            import health_skills
            refs = health_skills.references(text)
            # Reference numbers for the foods named keep a small local model's estimate honest
            system = MEAL_SYSTEM + ("\nReference values (USDA) for foods mentioned; scale them to the portions eaten and "
                                    "add cooking fat:\n" + refs if refs else "")
            raw = await structured_json(db, system, text, MEAL_SCHEMA)
    except DiaryAIError:
        raise
    except Exception as e:  # noqa: BLE001 — codex and provider errors come in several types
        logger.warning("meal analysis failed: %s", e)
        msg = str(e)
        if re.search(r"limit|quota|429|usage", msg, re.I):
            raise DiaryAIError("Emerald has used up its allowance for now. Try again later, or type the food in by hand.")
        if re.search(r"unauthor|sign(ed)? ?in|expired", msg, re.I):
            raise DiaryAIError("Emerald's AI account is signed out. An admin can reconnect it in Settings → Emerald.")
        raise DiaryAIError("Emerald couldn't work that one out just now. Try again, or type the food in by hand.")
    return _clean(raw if isinstance(raw, dict) else {})


# ---------------------------------------------------------------------------
# Open Food Facts (free, no key): search by name, or look up a barcode
OFF_SEARCH = "https://search.openfoodfacts.org/search"
OFF_PRODUCT = "https://world.openfoodfacts.org/api/v2/product/{code}.json"
OFF_FIELDS = "code,product_name,brands,serving_size,serving_quantity,nutriments"
UA = {"User-Agent": "HomeHub-FamilyApp/1.0"}


class FoodLookupError(Exception):
    pass


def _brand(b) -> str:
    if isinstance(b, list):
        b = ", ".join(str(x) for x in b[:2])
    return re.sub(r"\b[a-z]{2}:", "", str(b or "")).strip()[:80]


def _normalize(p: dict) -> dict | None:
    n = p.get("nutriments") or {}
    kcal = n.get("energy-kcal_100g")
    if kcal is None and n.get("energy_100g") is not None:     # only kilojoules given
        kcal = float(n["energy_100g"]) / 4.184
    name = str(p.get("product_name") or "").strip()
    if kcal is None or not name:
        return None

    def g(k):
        try:
            return round(float(n.get(k) or 0), 1)
        except (TypeError, ValueError):
            return 0.0
    serving = p.get("serving_quantity")
    try:
        serving = float(serving) if serving else None
    except (TypeError, ValueError):
        serving = None
    return {"code": p.get("code"), "name": name[:200], "brand": _brand(p.get("brands")),
            "serving_g": serving if serving and 0 < serving <= 2000 else None,
            "serving_label": (str(p.get("serving_size") or "")[:60] or None),
            "per100": {"kcal": round(float(kcal), 1), "protein": g("proteins_100g"), "carbs": g("carbohydrates_100g"),
                       "fat": g("fat_100g"), "fiber": g("fiber_100g"), "sugar": g("sugars_100g")}}


async def search_foods(q: str) -> list[dict]:
    q = q.strip()
    if len(q) < 2:
        return []
    try:
        async with httpx.AsyncClient(timeout=10, headers=UA) as c:
            r = await c.get(OFF_SEARCH, params={"q": q[:100], "page_size": 60, "fields": OFF_FIELDS, "langs": "en"})
            r.raise_for_status()
            hits = r.json().get("hits") or []
    except (httpx.HTTPError, ValueError) as e:
        logger.warning("food search failed: %s", e)
        raise FoodLookupError("The food database didn't answer. Try again in a moment.")
    out, seen = [], set()
    for h in hits:
        p = _normalize(h)
        key = (p["name"].lower(), p["brand"].lower()) if p else None
        if p and key not in seen:
            seen.add(key)
            out.append(p)
    return out[:15]


async def barcode_food(code: str) -> dict | None:
    if not re.fullmatch(r"\d{6,14}", code):
        raise FoodLookupError("A barcode is 8 to 13 digits.")
    try:
        async with httpx.AsyncClient(timeout=10, headers=UA) as c:
            r = await c.get(OFF_PRODUCT.format(code=code), params={"fields": OFF_FIELDS})
            if r.status_code == 404:
                return None
            r.raise_for_status()
            data = r.json()
    except (httpx.HTTPError, ValueError) as e:
        logger.warning("barcode lookup failed: %s", e)
        raise FoodLookupError("The food database didn't answer. Try again in a moment.")
    return _normalize(data.get("product") or {}) if data.get("status") == 1 else None
