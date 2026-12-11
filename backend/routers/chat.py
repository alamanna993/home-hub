import re
import time
import uuid

from typing import Optional

from fastapi import APIRouter, Depends, File, Form, Header, HTTPException, UploadFile
from sqlalchemy.orm import Session
from pydantic import BaseModel
import changes
from auth import get_current_user
from database import get_db
from models import ChatMessage, Item, Location, Category, User
from location_tree import path_str, resolve_path, split_path
from llm import parse_message, generate_response

router = APIRouter(prefix="/chat", tags=["chat"])


class ChatRequest(BaseModel):
    message: str
    source: str = "dashboard"
    # Where the person is in the app ({"path": "/recipes/4", "recipe_id": 4}), so "this recipe" works
    context: Optional[dict] = None
    # Filled in by the server from the stored conversation (never trusted from the client)
    history: Optional[list[dict]] = None
    # Telegram only: the private chat this came from (used to find that person's food diary once they've linked it)
    chat_id: Optional[int] = None


# ---------------------------------------------------------------------------
# Who is talking, and what was just said
# ---------------------------------------------------------------------------
def resolve_source(raw: str, user: User, x_api_key: Optional[str]) -> str:
    """The web app always speaks as the logged-in person. Bots (which send the internal
    API key) name who is talking themselves: 'telegram:Mom'."""
    from auth import INTERNAL_API_KEY
    if x_api_key and x_api_key == INTERNAL_API_KEY:
        return (raw or "bot")[:100]
    return f"dashboard:{user.username}"[:100]


def convo_key(source: str, chat_id: Optional[int]) -> str:
    """The key a conversation is stored and undone under. A Telegram first name is not an identity (anyone can pick
    any name), so a Telegram chat is told apart by its chat id too: nobody else's chat can read it back or undo it."""
    return f"{source}#{chat_id}" if source.startswith("telegram:") and chat_id else source


def _bind_diary(db: Session, user: User, x_api_key: Optional[str], chat_id: Optional[int]) -> None:
    """Whose private food diary this message may touch: the signed-in person on the web; on Telegram only a
    private chat that person linked themselves. Never a name."""
    import diary_chat
    from auth import INTERNAL_API_KEY
    via_key = bool(x_api_key and x_api_key == INTERNAL_API_KEY)
    diary_chat.bind(diary_chat.resolve_uid(db, user, via_key, chat_id))


def credited_person(db: Session, source: str) -> Optional[str]:
    """The family member behind a source, if there is one ('telegram:Mom' -> Mom).
    A login name that isn't a family member's name credits nobody."""
    from models import FamilyMember
    who = source.split(":", 1)[1].strip() if ":" in source else ""
    if not who:
        return None
    member = db.query(FamilyMember).filter(FamilyMember.name.ilike(who)).first()
    return member.name if member else None


HISTORY_WINDOW_HOURS = 48
HISTORY_TURNS = 16
WHERE = {"dashboard": "in HomeHub", "telegram": "on Telegram", "aistack": "in AI Stack on the PC",
         "family": "in the Assistants app"}


def person_keys(db: Session, key: str) -> tuple[list[str], str]:
    """Every conversation key that is the same person as `key` (exact keys, and a Telegram LIKE pattern or "").
    Only trusted links count: the signed-in login, a Telegram chat that person linked themselves (a first name
    is not an identity), and the names the bots send with the internal key (aistack:/family:, set by an admin)."""
    from models import DiaryProfile, FamilyMember, User
    from sqlalchemy import func
    kind, _, rest = key.partition(":")
    user = None
    if kind == "dashboard":
        user = db.query(User).filter(User.username == rest).first()
    elif kind == "telegram" and "#" in rest:
        cid = rest.rsplit("#", 1)[1]
        p = db.query(DiaryProfile).filter(DiaryProfile.telegram_chat_id == cid).first() if cid.isdigit() else None
        user = db.get(User, p.user_id) if p else None
    elif kind in ("aistack", "family") and rest.strip():
        n = rest.strip().lower()
        user = db.query(User).filter(func.lower(User.username) == n).first()
        if not user:
            fm = db.query(FamilyMember).filter(func.lower(FamilyMember.name) == n).first()
            user = db.query(User).filter(User.family_member_id == fm.id).first() if fm else None
    if not user or (user.account_kind or "person") == "service":
        return [key], ""
    names = {user.username}
    fm = db.get(FamilyMember, user.family_member_id) if user.family_member_id else None
    if fm:
        names.add(fm.name)
    keys = {key, f"dashboard:{user.username}"} | {f"{k}:{n}" for k in ("aistack", "family") for n in names}
    p = db.query(DiaryProfile).filter(DiaryProfile.user_id == user.id).first()
    cid = (p.telegram_chat_id or "") if p else ""
    return sorted(keys), (f"telegram:%#{cid}" if cid.isdigit() and int(cid) > 0 else "")


def recent_turns(db: Session, source: str) -> list[dict]:
    """The last few messages of this conversation, oldest first, for the model."""
    from datetime import datetime, timedelta
    since = datetime.utcnow() - timedelta(hours=HISTORY_WINDOW_HOURS)
    from sqlalchemy import func  # noqa: F401  (person_keys)
    keys, tg = person_keys(db, source)
    match = ChatMessage.source.in_(keys) | ChatMessage.source.like(tg) if tg else ChatMessage.source.in_(keys)
    rows = (db.query(ChatMessage).filter(match, ChatMessage.created_at >= since)
            .order_by(ChatMessage.id.desc()).limit(HISTORY_TURNS).all())
    out = []
    for r in reversed(rows):
        src = r.source or ""
        where = "" if src == source else WHERE.get(src.split(":", 1)[0], "")
        out.append({"role": r.role, "text": f"[{where}] {r.text}" if where else r.text})
    return out


def cross_off_shopping(db: Session, name: str) -> str | None:
    """An item that was on the shopping list was just bought: take it off the list."""
    from models import ShoppingItem
    low = name.strip().lower()
    for row in db.query(ShoppingItem).filter(ShoppingItem.checked_at.is_(None)).all():
        n = row.name.lower()
        if n == low or n in low or low in n:
            label = row.name
            db.delete(row)
            db.commit()
            return label
    return None


def history_text(history: list[dict] | None, limit: int = HISTORY_TURNS) -> str:
    lines = []
    for m in (history or [])[-limit:]:
        who = "Person" if m["role"] == "user" else "Emerald"
        lines.append(f"{who}: {m['text'][:300]}")
    return "\n".join(lines)


SHOPPING_RE = re.compile(
    r"\b(shopping|grocery|groceries|store)\s+list\b|\b(on|to|from|off|onto)\s+(the|our|my)\s+list\b|"
    r"\bwe\s+(need|have)\s+to\s+(buy|get|pick up)\b|\bneed\s+to\s+(buy|pick up)\b|\bto\s+buy\b", re.I)

# A short reply that leans on what was just said ("move it to the fridge", "actually Friday")
FOLLOWUP_RE = re.compile(
    r"^\s*(and|also|actually|no|nope|wait|then|instead|make that|change that|undo|same)\b|"
    r"\b(it|that|them|those|these|there|same one)\b", re.I)


def is_followup(message: str, history: list[dict] | None) -> bool:
    return bool(history) and len(message.split()) <= 10 and bool(FOLLOWUP_RE.search(message))


def page_context(db: Session, ctx: Optional[dict]) -> str:
    """One line about what the person is looking at, for the model."""
    if not ctx:
        return ""
    from models import Recipe
    bits = []
    if ctx.get("recipe_id"):
        r = db.query(Recipe).filter(Recipe.id == ctx["recipe_id"]).first()
        if r:
            bits.append(f"the recipe \"{r.title}\" (id {r.id})")
    if ctx.get("location_id"):
        loc = db.query(Location).filter(Location.id == ctx["location_id"]).first()
        if loc:
            bits.append(f"the location {path_str(loc)}")
    if not bits and ctx.get("path"):
        bits.append(f"the {str(ctx['path']).strip('/').split('/')[0] or 'Today'} page")
    return ("The person is looking at " + " and ".join(bits) + ". \"This\", \"here\" and \"this recipe\" mean that.") if bits else ""


def find_best_item_match(name: str, db: Session):
    return db.query(Item).filter(Item.name.ilike(f"%{name}%")).first()


FOOD_LOCATIONS = ("kitchen", "pantry", "fridge", "freezer")
FOOD_CATEGORIES = ("grocer", "food", "produce", "spice", "baking")


def get_food_inventory(db: Session) -> list[Item]:
    """Items likely to be edible: in a kitchen-ish location or a food-ish category."""
    items = db.query(Item).filter((Item.quantity.is_(None)) | (Item.quantity > 0)).all()
    food = []
    for item in items:
        loc = item.location
        loc_text = path_str(loc).lower() if loc else ""
        cat_text = item.category.name.lower() if item.category else ""
        if any(k in loc_text for k in FOOD_LOCATIONS) or any(k in cat_text for k in FOOD_CATEGORIES):
            food.append(item)
    return food


async def build_house_context(db: Session) -> str:
    """Compact snapshot of the whole household for conversational answers."""
    from datetime import date, datetime, timedelta
    from models import CalendarEvent, MealPlan, Chore
    from routers.chores import chore_to_dict
    from routers.calendar import get_external_events

    today = date.today()
    parts = [f"Today is {today.strftime('%A, %B %d, %Y')}."]

    total = db.query(Item).count()
    low = db.query(Item).filter(Item.low_stock_threshold.isnot(None), Item.quantity <= Item.low_stock_threshold).all()
    inv = f"Inventory: {total} items tracked."
    if low:
        inv += " Running low: " + ", ".join(i.name for i in low[:10])
    parts.append(inv)

    day_start = datetime.combine(today, datetime.min.time())
    week_end = datetime.combine(today + timedelta(days=7), datetime.min.time())
    events = (db.query(CalendarEvent)
              .filter(CalendarEvent.start >= day_start, CalendarEvent.start < week_end)
              .order_by(CalendarEvent.start).limit(15).all())
    lines = [f"- {e.start.strftime('%a %b %d %H:%M') if not e.all_day else e.start.strftime('%a %b %d')}: {e.title}" for e in events]
    try:
        for ev in await get_external_events(db, day_start, week_end):
            dt = datetime.fromisoformat(ev["start"])
            lines.append(f"- {dt.strftime('%a %b %d') if ev['all_day'] else dt.strftime('%a %b %d %H:%M')}: {ev['title']} (synced calendar)")
    except Exception:
        pass
    if lines:
        parts.append("Calendar (next 7 days):\n" + "\n".join(sorted(lines)))
    else:
        parts.append("Calendar: nothing scheduled in the next 7 days.")

    meals = db.query(MealPlan).filter(MealPlan.date >= today, MealPlan.date <= today + timedelta(days=2)).order_by(MealPlan.date).all()
    if meals:
        parts.append("Planned meals:\n" + "\n".join(f"- {m.date.strftime('%a')} {m.meal_type}: {m.title}" for m in meals))

    import leftovers as lo
    from models import Leftover
    left = db.query(Leftover).filter(Leftover.status == "in").order_by(Leftover.good_until).limit(12).all()
    if left:
        parts.append("Leftovers in the fridge and freezer (finish_leftover marks them eaten or tossed):\n"
                     + "\n".join(f"- {lo.line(l, today)}" for l in left))

    from models import Recipe
    recipes = db.query(Recipe).filter(Recipe.deleted_at.is_(None)).order_by(Recipe.title).all()
    if recipes:
        names = ", ".join(r.title for r in recipes[:25]) + (", …" if len(recipes) > 25 else "")
        parts.append(f"Saved recipes ({len(recipes)}): {names}")

    chores = db.query(Chore).all()
    if chores:
        lines = []
        for c in chores[:20]:
            d = chore_to_dict(c, db)
            status = "done" if d["done_this_period"] else "not done yet"
            lines.append(f"- {c.title} ({c.assigned_to or 'anyone'}, {c.frequency}): {status} this period")
        parts.append("Chores:\n" + "\n".join(lines))

    return "\n\n".join(parts)


def item_line(item: Item) -> str:
    qty = f"{item.quantity:g} {item.unit or ''}".strip() if item.quantity is not None else "some"
    loc = path_str(item.location) if item.location else ""
    from routers.items import open_label
    if open_label(item):
        qty += f", {open_label(item)} in the open one"
    line = f"- {item.name} ({qty})" + (f" — in {loc}" if loc else "")
    if item.expiration_date:
        line += f" — expires {item.expiration_date.isoformat()}"
    return line


def find_or_create_location(name: str, sublocation: str | None, db: Session) -> int | None:
    """Resolve 'office' + 'bookshelf > right side' (or one combined path) to a location,
    creating any levels that don't exist yet."""
    loc = resolve_path(db, split_path(name) + split_path(sublocation))
    if loc is None:
        return None
    db.commit()
    return loc.id


def find_or_create_category(name: str, db: Session) -> int | None:
    if not name:
        return None
    cat = db.query(Category).filter(Category.name.ilike(f"%{name}%")).first()
    if not cat:
        cat = Category(name=name.title())
        db.add(cat)
        db.commit()
        db.refresh(cat)
    return cat.id


# ---------------------------------------------------------------------------
# Deterministic bulk-list parsing: "Add these books to the office:" followed by
# one item per line. Long lists must not depend on a small LLM emitting 17
# perfect JSON actions in one go — parse the lines ourselves.
# ---------------------------------------------------------------------------
BULK_INTENT_RE = re.compile(r"\b(add|adding|bought|buying|got|put|putting|picked up|new)\b", re.I)
BULK_AUTHOR_SPLIT = re.compile(r"\s+(?:—|–|--|-)\s+")  # dash needs spaces around it, so "Modern-Day" survives
BULK_LOCATION_RE = re.compile(r"\b(?:to|in|into|on)\s+(?:the\s+|my\s+)?([A-Za-z][\w' ]{0,40}?)\s*$", re.I)
BULK_BULLET_RE = re.compile(r"^\s*(?:[-•*+·]|\d{1,3}[.)])\s+")

BULK_CATEGORY_HINTS = (
    (re.compile(r"\bbooks?\b", re.I), "Books / Media"),
    (re.compile(r"\b(movies?|dvds?|blu-?rays?|vinyls?|records?|cds?|games?)\b", re.I), "Books / Media"),
    (re.compile(r"\bgroceries\b", re.I), "Groceries"),
    (re.compile(r"\btools?\b", re.I), "Tools"),
)


def parse_bulk_list(message: str) -> list[dict] | None:
    """If the message is an add-intent header plus a multi-line list, build the
    add_item actions directly. Returns None when the shape doesn't match."""
    lines = [l.strip() for l in message.splitlines() if l.strip()]
    if len(lines) < 3:
        return None
    header, rows = lines[0], lines[1:]
    if not BULK_INTENT_RE.search(header) or RECIPE_WORD_RE.search(header):
        return None  # "add a recipe:" + lines is one recipe, not a list of items
    # Only clearly list-shaped messages: "add these to the office:" — a plain
    # multi-line sentence with an add-verb in it must still go to the LLM.
    if not (header.rstrip().endswith(":") or re.search(r"\b(below|following|these|this list)\b", header, re.I)):
        return None
    location = None
    m = BULK_LOCATION_RE.search(header.rstrip(" :.!"))
    if m:
        location = m.group(1).strip()
    category = next((cat for rx, cat in BULK_CATEGORY_HINTS if rx.search(header)), None)
    actions = []
    for row in rows:
        row = BULK_BULLET_RE.sub("", row).strip()
        if not row or not re.search(r"[A-Za-z0-9]", row):
            continue
        parts = BULK_AUTHOR_SPLIT.split(row, maxsplit=1)
        name = parts[0].strip(" .")
        author = parts[1].strip(" .") if len(parts) > 1 else None
        if not name:
            continue
        actions.append({"action": "add_item", "item": name, "location": location,
                        "sublocation": None, "category": category, "author": author,
                        "quantity": 1, "confidence": 1.0})
    if len(actions) < 2:
        return None
    # No category named, but the lines read "Title — Author": that's books/media
    if category is None and sum(1 for a in actions if a["author"]) >= len(actions) / 2:
        for a in actions:
            a["category"] = "Books / Media"
    return actions


# ---------------------------------------------------------------------------
# A recipe pasted into chat is saved as one recipe. It must never reach the
# bulk parser or the action parser, which would add every line to inventory.
# ---------------------------------------------------------------------------
RECIPE_WORD_RE = re.compile(r"\brecipes?\b", re.I)
RECIPE_INTENT_RE = re.compile(r"\b(add|adding|save|saving|store|keep|new|create|here'?s|here is)\b", re.I)
INGREDIENTS_LINE_RE = re.compile(r"^\W*ingredients?\W*$", re.I)
URL_RE = re.compile(r"https?://", re.I)
LINK_RE = re.compile(r"https?://\S+", re.I)
# Words that may surround a bare recipe link: "save this recipe https://…"
LINK_FILLER = {"save", "add", "import", "grab", "get", "this", "that", "recipe", "recipes", "to", "my", "the", "from",
               "please", "pls", "can", "you", "cookbook", "a", "it", "into", "link", "here", "is", "store", "keep",
               "new", "and", "for", "us", "our"}


# "3 cans of black beans", "canned tomatoes": the family said it's canned
CANNED_WORD_RE = re.compile(r"\b(canned|tinned|cans? of|tins? of)\b", re.I)
# Talk about cans that isn't simply adding some ("which cans expire soon?", "the beans are canned") belongs to
# the tool agent: the quick parser knows nothing about them. ("can" alone is also a verb, so only these forms.)
DIARY_RE = re.compile(
    r"\b(calories|kcal|macros|my (food )?diary|food diary|water intake|how am i doing|my weight|fasting|intermittent fast"
    r"|bmi|bmr|tdee|maintenance calories|calorie deficit|goal weight|ideal weight|healthy weight|body mass|how much protein|protein a day"
    r"|heart rate|(lose|gain|losing|gaining) \d+(\.\d+)? ?(lbs?|pounds?|kgs?|kilos?)|how much water)\b"
    # workouts go into the same private diary
    r"|^\s*(i|we)\s+(just\s+)?(ran|jogged|walked|biked|cycled|rode|swam|hiked|lifted|worked out|exercised|played|"
    r"went (for )?(a )?(run|jog|walk|swim|hike|bike ride|ride))\b"
    r"|\b(workout|work out|worked out|exercise|exercised|gym|jogging|yoga|pilates|hiit|treadmill|elliptical|peloton|"
    r"spin class|calories burned|burned calories|burn calories)\b"
    r"|\b\d+(\.\d+)?[\s-]*(mile|miles|km|k|minute|min)[\s-]+(run|jog|walk|hike|bike ride|ride|swim|workout)\b"
    r"|^\s*(i|we)\s+(just\s+)?(ate|had|drank|weigh(ed)?|am fasting)\b|\blog (my|a|the) (food|water|weight|breakfast|lunch|dinner|snack)\b", re.I)
MEDS_RE = re.compile(
    r"\b(vitamins?|supplements?|medicines?|medication|meds|pills?|multivitamin|my dose|doses?)\b"
    r"|^\s*(i\s+)?(just\s+)?(took|taken|skipped|skip)\s+(it|them|all of them|mine)\s*[.!]*\s*$|^\s*took\s*[.!]*\s*$", re.I)
BIBLE_RE = re.compile(
    r"\b(bible|scripture|scriptures|verse of the day|daily verse|psalm|psalms|gospel|esv|nkjv|kjv)\b"
    r"|\b(where does it say|what does the bible|bible verses?|verses? (about|on) )", re.I)


# Kitchen timers, countdowns and the weather belong to the tool agent ("pasta timer" is not pasta for the pantry)
WALL_RE = re.compile(
    r"\btimers?\b|\bcount ?downs?\b|\bdays? (?:until|till|til|to go)\b|\bhow (?:long|many days) (?:until|till|til|before)\b"
    r"|\bweather\b|\bforecast\b|\btemperature outside\b|\b(?:is it|will it) (?:going to )?(?:rain|snow)\b"
    r"|\bmy (?:own )?(?:calendar|schedule)\b|\bam i (?:free|busy)\b|\bmemory verses?\b|\bverse of the week\b|\bcoins?\b|\breward(?:s| shop)\b", re.I)


LEFTOVER_RE = re.compile(r"\bleft ?overs?\b", re.I)


def is_bible_request(text: str) -> bool:
    from bible import REF_IN_TEXT
    return bool(BIBLE_RE.search(text or "") or REF_IN_TEXT.search(text or ""))
DIARY_PHOTO_RE = re.compile(r"\b(log|ate|eating|eat|had|breakfast|lunch|dinner|snack|calories|kcal|macros|diary)\b", re.I)
CANNED_TOPIC_RE = re.compile(r"\b(canned|tinned|jarred|cans)\b", re.I)


def recipe_link_in(message: str) -> str | None:
    """The link, when the message is just a link (or 'save this recipe <link>')."""
    links = LINK_RE.findall(message)
    if len(links) != 1:
        return None
    words = re.findall(r"[a-z']+", LINK_RE.sub(" ", message).lower())
    if len(words) > 8 or any(w not in LINK_FILLER for w in words):
        return None
    return links[0].rstrip(".,);")


async def save_recipe_from_link(req: "ChatRequest", db: Session, url: str) -> dict:
    """A pasted link: fetch the page, read the recipe, save it with its photo. No model
    is needed when the page publishes its recipe data."""
    from models import Recipe
    from routers import recipes as rx
    prior = rx.live_recipes(db).filter(Recipe.source_url == url).first()
    if prior:
        return {"reply": f"📖 You already have **{prior.title}** saved from that link.", "action": "save_recipe",
                "recipes": [{"id": prior.id, "title": prior.title, "image_url": prior.image_url}],
                "recipe": {"id": prior.id, "title": prior.title, "image_url": prior.image_url}}
    try:
        draft = await rx.fetch_recipe_draft(url, db)
    except HTTPException as e:
        return {"reply": f"🤔 {e.detail}", "action": "recipe_unreadable"}
    wanted = draft["title"]
    draft["title"] = rx.unique_title(db, wanted)
    draft.pop("imported_by", None)
    recipe = rx.create_from_draft(draft, db, req.source)
    n_ing = sum(1 for l in recipe.ingredients or [] if not rx.is_heading(l))
    reply = f"✅ Saved **{recipe.title}** to Recipes: {n_ing} ingredients, {len(recipe.steps or [])} steps."
    if not recipe.image_url:
        reply += " I couldn't find a photo on that page; you can add one from the recipe."
    card = {"id": recipe.id, "title": recipe.title, "image_url": recipe.image_url}
    return {"reply": reply, "action": "save_recipe", "recipes": [card], "recipe": card}


def is_recipe_paste(message: str) -> bool:
    lines = [l.strip() for l in message.splitlines() if l.strip()]
    if not lines or URL_RE.search(message):
        return False  # links go to the agent's import_recipe_url
    header = lines[0]
    if RECIPE_WORD_RE.search(header) and RECIPE_INTENT_RE.search(header):
        if len(lines) >= 3:
            return True
        body = " ".join(lines[1:]) if len(lines) == 2 else header.partition(":")[2]
        return len(body.strip()) >= 20  # "save this recipe: pancakes — 2 cups flour, 2 eggs…"
    # No "recipe" in the header, but it's clearly laid out as one
    return len(lines) >= 4 and any(INGREDIENTS_LINE_RE.match(l) for l in lines)


async def save_recipe_from_chat(req: "ChatRequest", db: Session) -> dict:
    """Save every recipe in the message (one, or several pasted as "RECIPE 1: …")."""
    from routers import recipes as rx
    header, chunks = rx.split_chat_message(req.message)
    single = len(chunks) == 1
    saved, unreadable = [], []
    for chunk in chunks:
        draft = rx.parse_recipe_text(chunk, header if single else None)
        if not draft:
            # No Ingredients heading to split on — have Emerald structure it
            try:
                draft = await rx.draft_from_text("\n".join(filter(None, [header if single else None, chunk])), db)
            except Exception as e:
                unreadable.append((chunk.splitlines()[0][:60] if chunk else "", getattr(e, "detail", None) or str(e)))
                continue
        wanted = draft["title"]
        draft["title"] = rx.unique_title(db, wanted)
        recipe = rx.create_from_draft(draft, db, req.source)
        saved.append((recipe, wanted, draft.get("untitled")))

    def counts(r):
        n_ing = sum(1 for l in r.ingredients or [] if not rx.is_heading(l))
        n_steps = len(r.steps or [])
        return f"{n_ing} ingredient{'s' * (n_ing != 1)}, {n_steps} step{'s' * (n_steps != 1)}"

    if not saved:
        detail = f" ({unreadable[0][1]})" if unreadable else ""
        return {"reply": ("🤔 I couldn't read that as a recipe, so I didn't save anything. "
                          "Paste it with an **Ingredients** heading and a **Steps** heading, "
                          f"or add it under Recipes → New.{detail}"),
                "action": "recipe_unreadable"}

    if len(saved) == 1 and not unreadable:
        recipe, wanted, untitled = saved[0]
        reply = f"✅ Saved **{recipe.title}** to Recipes: {counts(recipe)}."
    else:
        reply = f"✅ Saved {len(saved)} recipe{'s' * (len(saved) != 1)} to Recipes:\n" + \
                "\n".join(f"• **{r.title}**: {counts(r)}" for r, _, _ in saved)
    for recipe, wanted, untitled in saved:
        if recipe.title != wanted:
            reply += f"\nYou already had a recipe called {wanted}, so I saved this one as **{recipe.title}**."
        elif untitled:
            reply += f"\nI couldn't tell one recipe's name, so it's saved as **{recipe.title}**; rename it in Recipes."
    for first_line, _ in unreadable:
        reply += f"\n⚠️ I couldn't read the recipe starting \"{first_line}\", so it wasn't saved."

    recipes = [{"id": r.id, "title": r.title, "image_url": r.image_url} for r, _, _ in saved]
    return {"reply": reply, "action": "save_recipe", "recipes": recipes,
            "recipe": recipes[0] if len(recipes) == 1 else None}


WEEKDAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]
MOVE_VERB_RE = re.compile(r"^\s*(?:please\s+)?(?:put|move|moved|stick|place|store|relocate)\s+(?:the|my|our)\b", re.I)


def resolve_datetime_from_text(message: str):
    """Fallback when the model returns an unusable datetime: pull 'friday at 5:30pm',
    'tomorrow', 'today 7pm' etc. straight out of the message."""
    import re
    from datetime import datetime, timedelta

    text = message.lower()
    now = datetime.now()
    day = None

    if "tomorrow" in text:
        day = now + timedelta(days=1)
    elif "today" in text or "tonight" in text:
        day = now
    else:
        for i, name in enumerate(WEEKDAYS):
            if name in text:
                ahead = (i - now.weekday()) % 7
                if ahead == 0 and "next" in text:
                    ahead = 7
                day = now + timedelta(days=ahead)
                break
    if day is None:
        return None

    hour, minute = 0, 0
    m = re.search(r"(\d{1,2})(?::(\d{2}))?\s*(am|pm)?", text)
    if m and (m.group(2) or m.group(3)):  # need a :mm or am/pm to be confident it's a time
        hour = int(m.group(1)) % 12 if m.group(3) else int(m.group(1))
        if m.group(3) == "pm":
            hour += 12
        minute = int(m.group(2) or 0)
    return day.replace(hour=hour, minute=minute, second=0, microsecond=0)


async def conversational_reply(req: "ChatRequest", db: Session, parsed: dict) -> dict:
    """Anything the fast parser can't handle: a tool-calling agent with access to the
    whole app (edit/delete/rename items, events, chores, meals, locations, people).
    Falls back to a plain contextual answer if the agent can't run."""
    context = await build_house_context(db)
    seen = page_context(db, req.context)
    if seen:
        context += "\n\n" + seen
    try:
        from agent import run_agent
        reply = await run_agent(req.message, db=db, source=req.source, context=context, history=req.history)
        if reply:
            return {"reply": reply, "action": "agent", "parsed": parsed}
    except Exception as e:
        import logging
        logging.getLogger("homehub-chat").exception(f"agent failed, falling back to chat: {e!r}")
    chat_context = context + ("\n\nRecent conversation:\n" + history_text(req.history) if req.history else "")
    reply = await generate_response(req.message, context=chat_context, db=db)
    return {"reply": reply, "action": "chat", "parsed": parsed}


# ---------------------------------------------------------------------------
# Pending clarifications ("where should I put that?") — one live question per
# chat source, kept in memory. A lost pending just leaves items location-less.
# ---------------------------------------------------------------------------
PENDING: dict[str, dict] = {}
PENDING_TTL_SECONDS = 600
MAX_ACTIONS_PER_MESSAGE = 40

INTENT_WORDS = re.compile(
    r"\b(add|added|bought|buy|remove|removed|delete|throw|move|moved|where|what|when|find|"
    r"out of|running low|used up|done|finished|calendar|schedule|appointment)\b", re.I)


def get_pending(source: str) -> dict | None:
    p = PENDING.get(source)
    if p and time.time() - p["created"] > PENDING_TTL_SECONDS:
        PENDING.pop(source, None)
        return None
    return p


def location_options(db: Session) -> list[str]:
    seen, options = set(), []
    for loc in db.query(Location).filter(Location.parent_id.is_(None)).order_by(Location.name).all():
        if loc.name.lower() not in seen:
            seen.add(loc.name.lower())
            options.append(loc.name)
        if len(options) >= 8:
            break
    return options


CONFIRM_OPTIONS = ["✅ Yes — file them", "❌ No — I'll say where"]


def make_pending(source: str, needs: list[dict], db: Session) -> tuple[str, dict]:
    """Store one clarification for all location-less items; return (question, pending payload).

    When the model proposed placements ("suggestion"), ask to verify them; otherwise
    ask an open where-should-I-put-it question with the household's locations."""
    names = [n["name"] for n in needs]
    pid = uuid.uuid4().hex[:12]

    if any(n.get("suggestion") for n in needs):
        placements = [{"id": n["id"], "name": n["name"], "location": n.get("suggestion")} for n in needs]
        lines = [f"**{p['name']}** → {p['location'] or '?'}" for p in placements]
        question = "📍 I'd put: " + ", ".join(lines) + ". Look right?"
        if any(not p["location"] for p in placements):
            question += " (For the ? ones, tell me where.)"
        options = list(CONFIRM_OPTIONS)
        PENDING[source] = {
            "id": pid, "type": "confirm", "placements": placements,
            "item_ids": [n["id"] for n in needs], "item_names": names,
            "options": options, "created": time.time(),
        }
        payload = {"id": pid, "type": "confirm", "question": question, "items": names,
                   "options": options, "placements": [{"item": p["name"], "location": p["location"]} for p in placements]}
        return question, payload

    options = location_options(db)
    question = f"📍 Where should I put **{', '.join(names)}**?"
    if options:
        question += " Tap a location or reply with one (you have: " + ", ".join(options) + ")."
    else:
        question += " Reply with a location and I'll create it."
    PENDING[source] = {
        "id": pid, "type": "location",
        "item_ids": [n["id"] for n in needs], "item_names": names,
        "options": options, "created": time.time(),
    }
    payload = {"id": pid, "type": "location", "question": question, "items": names, "options": options}
    return question, payload


def apply_location_to_pending(pending: dict, choice: str, source: str, db: Session) -> dict:
    loc_id = find_or_create_location(choice, None, db)
    names = []
    for item_id in pending["item_ids"]:
        item = db.query(Item).filter(Item.id == item_id).first()
        if item:
            item.location_id = loc_id
            names.append(item.name)
    db.commit()
    loc = db.query(Location).filter(Location.id == loc_id).first()
    loc_name = path_str(loc) if loc else choice.title()
    PENDING.pop(source, None)
    reply = f"✅ Filed **{', '.join(names) or 'the items'}** under **{loc_name}**."
    return {"reply": reply, "action": "clarified"}


def apply_placements(pending: dict, source: str, db: Session) -> dict:
    """User confirmed the proposed placements — file every item where the model suggested."""
    placed, unplaced = [], []
    for p in pending["placements"]:
        if not p.get("location"):
            unplaced.append(p["name"])
            continue
        item = db.query(Item).filter(Item.id == p["id"]).first()
        if item:
            item.location_id = find_or_create_location(p["location"], None, db)
            placed.append(f"**{p['name']}** → {p['location']}")
    db.commit()
    PENDING.pop(source, None)
    reply = ("✅ Filed: " + ", ".join(placed) + ".") if placed else "🤔 I had no locations to apply."
    if unplaced:
        reply += f"\n📍 Still unplaced: **{', '.join(unplaced)}** — say e.g. 'put {unplaced[0].lower()} in the pantry'."
    return {"reply": reply, "action": "clarified"}


def reject_placements(pending: dict, source: str, db: Session) -> dict:
    """User said the proposed placements are wrong."""
    PENDING.pop(source, None)
    if len(pending["item_ids"]) == 1:
        # One item — just ask the open question with location buttons
        needs = [{"id": pending["item_ids"][0], "name": pending["item_names"][0]}]
        question, payload = make_pending(source, needs, db)
        return {"reply": question, "action": "ask_location", "pending": payload}
    names = ", ".join(pending["item_names"])
    return {"reply": f"👍 OK — tell me where each goes, e.g. 'milk in the fridge, bread in the pantry'. ({names})",
            "action": "clarified"}


YES_RE = re.compile(r"^(y|yes|yep|yeah|ya|sure|ok|okay|correct|right|sounds good|looks good|perfect|👍)\b", re.I)
NO_RE = re.compile(r"^(n|no|nope|nah|wrong|incorrect)\b", re.I)


def try_resolve_pending_text(message: str, pending: dict, source: str, db: Session) -> dict | None:
    """Treat the next message as an answer to the open question when it looks like one."""
    text = message.strip().rstrip(".!")
    tl = text.lower()

    if pending.get("type") == "photo_recipe":
        ids, options = pending["recipe_ids"], pending["options"]
        if YES_RE.match(text) and len(ids) == 1:
            return resolve_photo_recipe(pending, options[0], source, db)
        if NO_RE.match(text):
            return resolve_photo_recipe(pending, options[-1], source, db)
        for opt in options[:-1]:
            if len(tl) >= 3 and tl in opt.lower():
                return resolve_photo_recipe(pending, opt, source, db)
        return None

    if pending.get("type") == "photo_items":
        if YES_RE.match(text):
            return apply_photo_items(pending, source, db)
        if NO_RE.match(text):
            PENDING.pop(source, None)
            return {"reply": "👍 OK, I didn't add anything.", "action": "clarified"}
        return None

    if pending.get("type") == "confirm":
        if YES_RE.match(text):
            return apply_placements(pending, source, db)
        if NO_RE.match(text):
            return reject_placements(pending, source, db)
        return None  # anything else ("put bread in the garage") parses as a normal command

    if INTENT_WORDS.search(tl):  # looks like a new command ("where is my garage key?"), not an answer
        return None
    choice = None
    for opt in pending.get("options", []):
        if opt.lower() == tl or opt.lower() in tl:
            choice = opt
            break
    if not choice:
        cleaned = re.sub(r"^(put (it|them|those) )?(in |into |on )?(the )?", "", tl).strip()
        if cleaned and len(cleaned.split()) <= 4 and not INTENT_WORDS.search(cleaned):
            choice = cleaned
    if not choice:
        return None
    return apply_location_to_pending(pending, choice, source, db)


async def handle_action(parsed: dict, req: ChatRequest, db: Session) -> dict:
    """Execute one parsed action and return its reply dict. An add_item without a
    location carries a `_needs_location` marker so the caller can ask once for the batch."""
    action = parsed.get("action", "unknown")
    item_name = parsed.get("item")

    if action == "find_item" and item_name:
        item = find_best_item_match(item_name, db)
        if item:
            loc_str = path_str(item.location) if item.location else ""
            from routers.items import open_label
            qty_str = f"{item.quantity:g} {item.unit or ''}".strip() if item.quantity is not None else "some"
            if open_label(item):
                qty_str += f" ({open_label(item)} in the open one)"
            reply = f"✅ **{item.name}** — {loc_str or 'location unknown'} | Qty: {qty_str}"
            if item.location:
                return {"reply": reply, "action": action, "parsed": parsed,
                        "open": [{"label": f"Open {loc_str}", "path": f"/inventory?loc={item.location.id}"}]}
        else:
            reply = f"❌ Couldn't find **{item_name}** in the inventory."
        return {"reply": reply, "action": action, "parsed": parsed}

    elif action == "add_item" and item_name and MOVE_VERB_RE.match(req.message) \
            and (parsed.get("location") or parsed.get("sublocation")) and find_best_item_match(item_name, db):
        # "put the paprika in the spice drawer" when paprika is already in the inventory:
        # that's a move, not a second paprika
        return await handle_action({**parsed, "action": "update_item", "quantity": None}, req, db)

    elif action == "add_item" and item_name:
        from datetime import date
        from routers.items import ItemCreate, create_item
        # Trust "location" only if the user actually said it — models like to guess.
        # An unstated location becomes a suggestion that needs the user's OK.
        loc_name = parsed.get("location")
        said_spot = any(seg.lower() in req.message.lower() for seg in split_path(parsed.get("sublocation")))
        if loc_name and loc_name.lower() not in req.message.lower() and not said_spot:
            if not parsed.get("suggested_location"):
                parsed["suggested_location"] = loc_name
            loc_name = None
        # ...and the reverse: a "suggestion" the user actually named is explicit
        suggested = parsed.get("suggested_location")
        if not loc_name and suggested and suggested.lower() in req.message.lower():
            loc_name = suggested
        # A spot only counts when the room was given or the spot itself was said
        loc_id = find_or_create_location(loc_name, parsed.get("sublocation") if (loc_name or said_spot) else None, db)
        cat_id = find_or_create_category(parsed.get("category"), db)
        expires = None
        if parsed.get("expires"):
            try:
                expires = date.fromisoformat(str(parsed["expires"])[:10])
            except ValueError:
                pass  # model produced a non-ISO date — skip rather than fail the add
        # Models like to invent stock tracking — only honor it when the user asked for it.
        wants_tracking = re.search(r"warn|alert|remind|notify|low|down to|running out|restock|track", req.message, re.I)
        threshold = parsed.get("low_stock_threshold") if wants_tracking else None
        data = ItemCreate(
            # .title() mangles typed titles ("Pursuit of God" → "Pursuit Of God") — only fix all-lowercase input
            name=item_name.title() if item_name == item_name.lower() else item_name,
            description=parsed.get("description"),
            quantity=parsed.get("quantity", 1),
            unit=parsed.get("unit"),
            author=parsed.get("author"),
            track_stock=True if threshold is not None else (parsed.get("track_stock") if wants_tracking else None),
            low_stock_threshold=threshold,
            location_id=loc_id,
            category_id=cat_id,
            notes=parsed.get("notes"),
            expiration_date=expires,
            canned=True if CANNED_WORD_RE.search(req.message) else None,
        )
        result = create_item(data, source=req.source, db=db)
        if any(parsed.get(k) is not None for k in ("open_amount", "pack_size", "pack_unit")):
            from routers.items import set_open_package, item_to_dict
            created = db.query(Item).filter(Item.id == result["id"]).first()
            set_open_package(created, parsed.get("open_amount"), parsed.get("pack_unit"), parsed.get("pack_size"))
            db.commit()
            result = item_to_dict(created)
        reply = f"✅ Added **{result['name']}**"
        if result.get("author"):
            reply += f" by {result['author']}"
        reply += f" (qty: {result['quantity'] or 1}) to {result['location']['name'] if result.get('location') else 'inventory'}."
        if result.get("category"):
            reply += f" {result['category'].get('icon') or '🏷️'} {result['category']['name']}."
        crossed = cross_off_shopping(db, result["name"])
        if crossed:
            reply += f" Crossed {crossed} off the shopping list."
        if result.get("open_label"):
            reply += f" Open one: {result['open_label']}."
        if expires:
            reply += f" Expires {expires.strftime('%b %d')}."
        if threshold is not None:
            reply += f" I'll warn you at ≤{threshold:g}."
        out = {"reply": reply, "action": action, "item": result}
        if not loc_id:
            suggestion = parsed.get("suggested_location")
            out["_needs_location"] = {"id": result["id"], "name": result["name"],
                                      "suggestion": suggestion.title() if suggestion else None}
        return out

    elif action == "update_item" and item_name:
        from models import AuditLog
        item = find_best_item_match(item_name, db)
        if item:
            changes = []
            if parsed.get("quantity") is not None:
                item.quantity = parsed["quantity"]
                changes.append(f"qty → {item.quantity:g}")
            if parsed.get("location"):
                loc_id = find_or_create_location(parsed["location"], parsed.get("sublocation"), db)
                if loc_id:
                    item.location_id = loc_id
                    loc = db.query(Location).filter(Location.id == loc_id).first()
                    loc_str = path_str(loc)
                    changes.append(f"moved to {loc_str}")
            if parsed.get("notes"):
                item.notes = parsed["notes"]
                changes.append("notes updated")
            if parsed.get("author"):
                item.author = parsed["author"]
                changes.append(f"author → {item.author}")
            if parsed.get("category"):
                cat_id = find_or_create_category(parsed["category"], db)
                if cat_id:
                    item.category_id = cat_id
                    changes.append(f"category → {parsed['category']}")
            if parsed.get("low_stock_threshold") is not None \
                    and re.search(r"warn|alert|remind|notify|low|down to|running out|restock|track", req.message, re.I):
                item.low_stock_threshold = parsed["low_stock_threshold"]
                item.track_stock = True
                item.track_off = False
                changes.append(f"low-stock alert ≤{item.low_stock_threshold:g}")
            if parsed.get("expires"):
                from datetime import date as _date
                try:
                    item.expiration_date = _date.fromisoformat(str(parsed["expires"])[:10])
                    changes.append(f"expires {item.expiration_date.isoformat()}")
                except ValueError:
                    pass
            if parsed.get("unit") and not item.unit:
                item.unit = parsed["unit"]
            if any(parsed.get(k) is not None for k in ("open_amount", "pack_size")):
                from routers.items import set_open_package
                changes += set_open_package(item, parsed.get("open_amount"), parsed.get("pack_unit"), parsed.get("pack_size"))
            db.add(AuditLog(action="updated", item_name=item.name, changed_by=req.source, details="; ".join(changes) or "no changes"))
            db.commit()
            if changes:
                reply = f"✅ Updated **{item.name}** — {', '.join(changes)}."
            else:
                reply = f"🤔 Found **{item.name}** but I'm not sure what to change about it."
        else:
            # No such inventory item — often a misfiled request about a location,
            # chore, event, etc.; the caller can hand it to the tool agent.
            return {"reply": f"❌ Couldn't find **{item_name}** to update.",
                    "action": action, "parsed": parsed, "_miss": True}
        return {"reply": reply, "action": action, "parsed": parsed}

    elif action == "use_item" and item_name:
        # "ate a bagel": take pieces out of the open package (or whole packages for
        # things that aren't counted by the piece)
        from models import AuditLog
        from routers.items import use_one
        item = find_best_item_match(item_name, db)
        if not item:
            return {"reply": f"❌ Couldn't find **{item_name}**.", "action": action, "parsed": parsed, "_miss": True}
        count = max(1, int(parsed.get("quantity") or 1))
        try:
            if item.pack_unit:
                for _ in range(count):
                    detail = use_one(item)
            else:
                item.quantity = max(0.0, (item.quantity or 0) - count)
                if item.quantity <= 0:
                    item.open_amount = None
                detail = f"used {count}; {item.quantity:g} left"
        except ValueError as e:
            return {"reply": f"🤔 {e}", "action": action, "parsed": parsed}
        db.add(AuditLog(action="updated", item_name=item.name, changed_by=req.source, details=detail))
        db.commit()
        from routers.items import stock_phrase
        reply = f"✅ **{item.name}**: {stock_phrase(item)}."
        return {"reply": reply, "action": action, "parsed": parsed}

    elif action == "remove_item" and item_name:
        # Soft remove: a misheard chat message must never destroy a record.
        from models import AuditLog
        item = find_best_item_match(item_name, db)
        if item:
            item.quantity = 0
            db.add(AuditLog(action="updated", item_name=item.name, changed_by=req.source, details="marked as gone (qty 0) via chat"))
            db.commit()
            reply = f"🗑️ Marked **{item.name}** as gone (qty 0) — it stays on the list so you remember to restock. Delete it for good from the Inventory page."
        else:
            return {"reply": f"❌ Couldn't find **{item_name}** to remove.",
                    "action": action, "parsed": parsed, "_miss": True}
        return {"reply": reply, "action": action, "parsed": parsed}

    elif action == "low_stock":
        from routers.items import is_low
        low_items = [i for i in db.query(Item).all() if is_low(i)]
        if low_items:
            from routers.items import open_label
            lines = [f"• {i.name}: {i.quantity:g} {i.unit or ''}".strip()
                     + (f" ({open_label(i)} in the open one)" if open_label(i) else " left") for i in low_items]
            reply = "⚠️ **Running low:**\n" + "\n".join(lines)
        else:
            reply = "✅ Nothing is critically low right now."
        return {"reply": reply, "action": action}

    elif action == "suggest_recipes":
        food = get_food_inventory(db)
        if not food:
            reply = "🍽️ I don't see any food in the inventory yet. Add items to Kitchen locations (Pantry, Fridge, Freezer) or a Groceries category and ask me again!"
            return {"reply": reply, "action": action}
        inventory_text = "\n".join(item_line(i) for i in food)
        # The family's own cookbook comes first, ranked by how much is on hand
        from routers.recipes import ranked_for_tonight
        saved = ranked_for_tonight(db)
        saved_text = ""
        if saved:
            lines = []
            for s in saved:
                line = f"📖 **{s['title']}** — {s['have']} of {s['total']} ingredients on hand"
                if s["missing"]:
                    line += f" (need: {', '.join(s['missing'][:4])}{'…' if len(s['missing']) > 4 else ''})"
                lines.append(line)
            saved_text = "From your recipes:\n" + "\n".join(lines) + "\n\n"
        prompt = (
            f"{req.message}\n\n"
            "Suggest 2-3 meals I could realistically make using mostly the ingredients listed in the context. "
            "For each meal: give a short name, the ingredients from my inventory it uses (with where each is stored), "
            "and note any common staples I might still need. Be concise."
        )
        if saved:
            prompt += " The family's saved recipes are already listed separately — suggest different ideas."
        reply = await generate_response(prompt, context=f"Food currently in the house:\n{inventory_text}", db=db)
        if saved:
            reply = saved_text + "Other ideas:\n" + reply
        return {"reply": reply, "action": action}

    elif action == "list_items":
        cat_name = parsed.get("category")
        loc_name = parsed.get("location")
        query = db.query(Item)
        if cat_name:
            query = query.join(Category).filter(Category.name.ilike(f"%{cat_name}%"))
        if loc_name:
            # The location and every spot inside it (Kitchen covers Kitchen › Fridge › Door)
            from location_tree import descendant_ids
            loc = resolve_path(db, split_path(loc_name) + split_path(parsed.get("sublocation")), create=False)
            query = query.filter(Item.location_id.in_(descendant_ids(db, loc.id) if loc else set()))
        items = query.limit(40).all()
        if items:
            lines = [f"• {i.name} ({i.quantity or '?'} {i.unit or ''})" for i in items]
            reply = "\n".join(lines)
        elif not parsed.get("no_ai") and re.search(r"calendar|schedule|event|appointment|chore|meal", req.message, re.I):
            # The model misfiled a calendar/chore question as an inventory list — just answer it.
            return await conversational_reply(req, db, parsed)
        else:
            reply = "No items found for that filter."
        return {"reply": reply, "action": action}

    elif action == "add_event" and item_name:
        from datetime import datetime
        from models import CalendarEvent
        raw_dt = parsed.get("datetime")
        try:
            start = datetime.fromisoformat(raw_dt) if raw_dt else None
        except (ValueError, TypeError):
            start = None
        # Models often miscount weekdays; when the user named one, trust our own resolver.
        from_text = resolve_datetime_from_text(req.message)
        if from_text and (not start or (any(w in req.message.lower() for w in WEEKDAYS) and start.date() != from_text.date())):
            if start and start.hour and not from_text.hour:
                from_text = from_text.replace(hour=start.hour, minute=start.minute)
            start = from_text
        if not start:
            reply = f"🗓️ I got the event (**{item_name}**) but not the date/time — try 'add {item_name} on Friday at 2pm'."
            return {"reply": reply, "action": action, "parsed": parsed}
        all_day = start.hour == 0 and start.minute == 0
        event = CalendarEvent(title=item_name, start=start, all_day=all_day, created_by=req.source)
        db.add(event)
        db.commit()
        db.refresh(event)
        import msgraph
        pushed = await msgraph.push_create(db, event)
        when = start.strftime("%A %b %d") + ("" if all_day else start.strftime(" at %H:%M"))
        reply = f"🗓️ Added **{item_name}** to the calendar for {when}." + (" (synced to Outlook ✓)" if pushed else "")
        return {"reply": reply, "action": action, "parsed": parsed}

    elif action == "add_chore" and item_name:
        from models import Chore, FamilyMember
        from routers.chores import FREQUENCIES, pick_chore_icon
        title = item_name.strip()
        title = title[0].upper() + title[1:] if title else title
        existing = db.query(Chore).filter(Chore.title.ilike(title)).first()
        if existing:
            reply = f"👀 There's already a chore called **{existing.title}** on the chart."
            return {"reply": reply, "action": action, "parsed": parsed}
        freq = (parsed.get("frequency") or "weekly").lower()
        if freq not in FREQUENCIES:
            freq = "weekly"
        person = (parsed.get("person") or "").strip() or None
        if person:  # canonicalize to a known family member's spelling when possible
            member = db.query(FamilyMember).filter(FamilyMember.name.ilike(f"%{person}%")).first()
            if member:
                person = member.name
        # Keyword lookup first (deterministic); the model's emoji only covers
        # chores the map doesn't know — small models pick oddly ("🧴" for litter box)
        icon = pick_chore_icon(title)
        if icon == "🧹":
            proposed = (parsed.get("icon") or "").strip()
            if proposed and len(proposed) <= 4 and not proposed.isascii():
                icon = proposed
        chore = Chore(title=title, assigned_to=person, frequency=freq, icon=icon)
        db.add(chore)
        db.commit()
        reply = f"{icon} Added chore **{title}** ({freq}" + (f", assigned to {person}" if person else "") + ")."
        return {"reply": reply, "action": action, "parsed": parsed}

    elif action == "complete_chore" and item_name:
        from models import Chore, ChoreCompletion
        from routers.chores import chore_to_dict
        chore = db.query(Chore).filter(Chore.title.ilike(f"%{item_name}%")).first()
        if not chore:
            # try word-by-word ("I took out the trash" → chore "Take out trash")
            for word in item_name.split():
                if len(word) > 3:
                    chore = db.query(Chore).filter(Chore.title.ilike(f"%{word}%")).first()
                    if chore:
                        break
        if chore:
            person = parsed.get("person") or credited_person(db, req.source)
            db.add(ChoreCompletion(chore_id=chore.id, completed_by=person or chore.assigned_to))
            db.commit()
            who = person or chore.assigned_to
            reply = f"🎉 Nice work! Checked off **{chore.title}**" + (f" for {who}." if who else ".")
        else:
            reply = f"🤔 I couldn't find a chore matching **{item_name}** on the chart."
        return {"reply": reply, "action": action, "parsed": parsed}

    else:
        if parsed.get("no_ai"):
            from llm import NO_AI_NOTICE
            reply = f"🤖 {NO_AI_NOTICE}"
            return {"reply": reply, "action": "unknown", "parsed": parsed}
        # Not an inventory/calendar/chore command — just talk, with the household as context.
        return await conversational_reply(req, db, parsed)


@router.post("/")
async def chat(req: ChatRequest, db: Session = Depends(get_db), user: User = Depends(get_current_user),
               x_api_key: Optional[str] = Header(None)):
    from llm import current_brain
    source = resolve_source(req.source, user, x_api_key)
    _bind_diary(db, user, x_api_key, req.chat_id)
    key = convo_key(source, req.chat_id)
    history = recent_turns(db, key)
    req = req.model_copy(update={"source": source, "history": history})
    with changes.recording(key, req.message) as cs_id:
        result = await _chat(req, db)
    result["brain"] = current_brain()  # which of Emerald's brains answered, if any
    card = changes.finish(db, cs_id)
    if card:
        result["changes"] = card
    store_turn(db, key, req.message, result)
    return result


def store_turn(db: Session, source: str, user_text: str, result: dict, user_meta: dict | None = None) -> None:
    """Remember both sides of the exchange (the web chat reloads from this)."""
    meta = {k: result[k] for k in ("brain", "pending", "recipe", "recipes", "changes", "cards", "open")
            if result.get(k)}
    db.add(ChatMessage(source=source, role="user", text=user_text, meta=user_meta))
    db.add(ChatMessage(source=source, role="emerald", text=result.get("reply") or "", meta=meta or None))
    db.commit()


@router.get("/history")
def get_history(limit: int = 60, db: Session = Depends(get_db), user: User = Depends(get_current_user),
                x_api_key: Optional[str] = Header(None), source: Optional[str] = None):
    src = resolve_source(source or "", user, x_api_key)
    rows = (db.query(ChatMessage).filter(ChatMessage.source == src)
            .order_by(ChatMessage.id.desc()).limit(min(limit, 200)).all())
    return [{"id": r.id, "role": r.role, "text": r.text, "meta": r.meta,
             "created_at": r.created_at.isoformat()} for r in reversed(rows)]


@router.delete("/history")
def clear_history(db: Session = Depends(get_db), user: User = Depends(get_current_user),
                  x_api_key: Optional[str] = Header(None), source: Optional[str] = None):
    """New conversation: forget what was said so far."""
    src = resolve_source(source or "", user, x_api_key)
    n = db.query(ChatMessage).filter(ChatMessage.source == src).delete()
    db.commit()
    PENDING.pop(src, None)
    return {"ok": True, "deleted": n}


@router.post("/undo/{changeset_id}")
async def undo_changes(changeset_id: int, chat_id: Optional[int] = None, db: Session = Depends(get_db),
                       user: User = Depends(get_current_user), x_api_key: Optional[str] = Header(None)):
    """Reverse everything one Emerald request changed."""
    from auth import INTERNAL_API_KEY
    from models import ChangeRow, ChangeSet
    cs = db.query(ChangeSet).filter(ChangeSet.id == changeset_id).first()
    if cs and db.query(ChangeRow).filter(ChangeRow.changeset_id == changeset_id, ChangeRow.table_name.like("diary_%")).first():
        # Household changes can be undone by anyone at home; a private diary entry only by the person it belongs to
        via_key = bool(x_api_key and x_api_key == INTERNAL_API_KEY)
        mine = (bool(chat_id) and (cs.source or "").startswith("telegram:") and (cs.source or "").endswith(f"#{chat_id}")) if via_key             else cs.source == f"dashboard:{user.username}"
        if not mine:
            raise HTTPException(status_code=400, detail="I can't find that change anymore.")
    try:
        res = changes.undo(db, changeset_id)
    except changes.UndoError as e:
        raise HTTPException(status_code=400, detail=str(e))
    await sync_outlook_after_undo(db, res["outlook"])
    # Remember it in the stored conversation too, so a reload doesn't offer Undo again
    for row in db.query(ChatMessage).filter(ChatMessage.role == "emerald").order_by(ChatMessage.id.desc()).limit(300):
        card = (row.meta or {}).get("changes")
        if card and card.get("id") == changeset_id:
            row.meta = {**row.meta, "changes": {**card, "undone": True}}
    db.commit()
    lines = res["summary"]["lines"]
    reply = "↩️ Undone: " + "; ".join(lines) + ("." if lines else "")
    if res["skipped"]:
        reply += f" ({res['skipped']} part{'s' if res['skipped'] != 1 else ''} couldn't be undone because something changed since.)"
    return {"ok": True, "reply": reply, "action": "undo", "changes": res["summary"]}


async def sync_outlook_after_undo(db: Session, outlook: dict) -> None:
    """Calendar events are mirrored to Outlook; bring Outlook back in line with the undo."""
    import logging
    import msgraph
    from models import CalendarEvent
    log = logging.getLogger("homehub-chat")
    try:
        for ms_id in outlook.get("delete_ms_ids", []):
            await msgraph.push_delete(db, ms_id)
        for pk in outlook.get("recreate", []):
            event = db.query(CalendarEvent).filter(CalendarEvent.id == pk).first()
            if event:
                event.ms_id = None   # the old Outlook copy is gone; make a new one
                db.commit()
                await msgraph.push_create(db, event)
        for pk in outlook.get("update", []):
            event = db.query(CalendarEvent).filter(CalendarEvent.id == pk).first()
            if event:
                await msgraph.push_update(db, event)
    except Exception as e:  # noqa: BLE001
        log.warning("Outlook follow-up after undo failed: %s", e)


async def _chat(req: ChatRequest, db: Session) -> dict:
    # An open "where should I put that?" question — try the message as its answer first.
    pending = get_pending(req.source)
    if pending:
        resolved = try_resolve_pending_text(req.message, pending, req.source, db)
        if resolved:
            return resolved
        PENDING.pop(req.source, None)  # not an answer — drop the question and process normally

    import diary_chat
    linked = diary_chat.try_link(db, req.message, req.chat_id, req.source)
    if linked:   # a Telegram chat being tied to one person's private food diary
        return {"reply": linked, "action": "diary_link"}

    link = recipe_link_in(req.message)
    if link:
        return await save_recipe_from_link(req, db, link)

    if is_recipe_paste(req.message):
        return await save_recipe_from_chat(req, db)

    # Food, water, weight and fasting talk belongs to the tool agent (the person's private diary)
    if diary_chat.current_uid() and DIARY_RE.search(req.message):
        return await conversational_reply(req, db, {"action": "unknown"})

    # Vitamins and medicine: the person's own private list ("took them" answers a reminder)
    if diary_chat.current_uid() and MEDS_RE.search(req.message):
        return await conversational_reply(req, db, {"action": "unknown"})

    if WALL_RE.search(req.message):
        return await conversational_reply(req, db, {"action": "unknown"})

    # Leftovers are cooked food kept from a meal, not pantry items: the tool agent has their own tools
    if LEFTOVER_RE.search(req.message):
        return await conversational_reply(req, db, {"action": "unknown"})

    # Scripture: the tool agent has the offline Bible
    if is_bible_request(req.message):
        return await conversational_reply(req, db, {"action": "unknown"})

    # The quick parser only knows inventory; anything about the shopping list belongs to the tool agent
    if SHOPPING_RE.search(req.message):
        return await conversational_reply(req, db, {"action": "unknown"})

    # "move it to the fridge": the tool agent has the conversation and can resolve "it"
    if is_followup(req.message, req.history):
        return await conversational_reply(req, db, {"action": "unknown"})

    actions =(parse_bulk_list(req.message) or await parse_message(req.message, db, history=req.history))[:MAX_ACTIONS_PER_MESSAGE]

    if len(actions) == 1:
        parsed = actions[0]
        # Models sometimes shove calendar/chore questions into inventory actions — reroute those.
        if parsed.get("action") == "list_items" and not parsed.get("category") and not parsed.get("location") \
                and re.search(r"calendar|schedule|event|appointment|chore|meal|dinner plan", req.message, re.I) \
                and not parsed.get("no_ai"):
            return await conversational_reply(req, db, parsed)
        if CANNED_TOPIC_RE.search(req.message) and parsed.get("action") != "add_item" and not parsed.get("no_ai"):
            return await conversational_reply(req, db, parsed)
        result = await handle_action(parsed, req, db)
        if result.pop("_miss", None) and not parsed.get("no_ai"):
            # The named thing isn't an inventory item — let the tool agent figure it out.
            return await conversational_reply(req, db, parsed)
        needs = result.pop("_needs_location", None)
        if needs:
            question, payload = make_pending(req.source, [needs], db)
            result["reply"] += "\n" + question
            result["pending"] = payload
        return result

    # Batch: execute every understood action, answer with one summary message.
    results, needs_location, skipped = [], [], 0
    for parsed in actions:
        if parsed.get("action", "unknown") == "unknown":
            skipped += 1
            continue
        result = await handle_action(parsed, req, db)
        result.pop("_miss", None)  # in a batch, keep the not-found line as-is
        needs = result.pop("_needs_location", None)
        if needs:
            needs_location.append(needs)
        results.append(result)

    if not results:  # nothing actionable — just talk, with the household as context
        return await conversational_reply(req, db, actions[0])

    lines = [r["reply"] for r in results]
    if skipped:
        lines.append(f"🤔 (I didn't understand {skipped} part{'s' if skipped > 1 else ''} of that.)")
    out = {"reply": "\n".join(lines), "action": "batch", "results": results}
    if needs_location:
        question, payload = make_pending(req.source, needs_location, db)
        out["reply"] += "\n" + question
        out["pending"] = payload
    return out


# ---------------------------------------------------------------------------
# Photos: a recipe card, a receipt, a shelf — Emerald reads it (Codex only)
# ---------------------------------------------------------------------------
def _nullable(*types):
    return {"type": list(types) + ["null"]}


VISION_SCHEMA = {
    "type": "object", "additionalProperties": False, "required": ["kind", "reply", "recipe", "items", "recipe_title"],
    "properties": {
        "kind": {"type": "string", "enum": ["recipe", "items", "dish", "other"]},
        "reply": {"type": "string"},
        "recipe_title": _nullable("string"),
        "recipe": {"anyOf": [{"type": "null"}, {
            "type": "object", "additionalProperties": False,
            "required": ["title", "description", "servings", "prep_minutes", "cook_minutes", "ingredients", "steps", "tags", "cuisine"],
            "properties": {
                "title": {"type": "string"}, "description": _nullable("string"), "servings": _nullable("string"),
                "prep_minutes": _nullable("integer"), "cook_minutes": _nullable("integer"),
                "ingredients": {"type": "array", "items": {"type": "string"}},
                "steps": {"type": "array", "items": {"type": "string"}},
                "tags": {"type": "array", "items": {"type": "string"}}, "cuisine": _nullable("string")}}]},
        "items": {"type": "array", "items": {
            "type": "object", "additionalProperties": False, "required": ["name", "quantity", "unit"],
            "properties": {"name": {"type": "string"}, "quantity": _nullable("number"), "unit": _nullable("string")}}},
    },
}

VISION_SYSTEM = """You are Emerald, a family's home assistant, looking at a photo they sent.
- If it shows a RECIPE (a recipe card, cookbook page, screenshot, handwritten): kind "recipe". Fill "recipe" with every
  ingredient line (with amounts) and every step exactly as written; "items" is an empty list.
- If it shows a grocery RECEIPT, or a fridge/pantry/shelf/haul of food and household goods: kind "items". List each distinct
  thing in "items" with a clean name (no brand codes or prices), quantity and unit when visible; "recipe" is null.
- If it shows FOOD OR A DRINK THAT HAS BEEN MADE (a plated meal, a bowl, a pan, a baked good, a drink in a cup or glass),
  not a written recipe: kind "dish". Set "recipe_title" to the title, copied exactly, of the family's saved recipe it is:
  go by the family member's message first ("this is the lamb stew"), then by what the food looks like. Use null when
  none of the saved recipes fits. "recipe" is null and "items" is empty.
- Anything else: kind "other", answer helpfully in "reply".
"recipe_title" is null unless kind is "dish".
"reply" is one or two friendly sentences saying what you found."""


def apply_photo_items(pending: dict, source: str, db: Session) -> dict:
    """The person confirmed the items Emerald read from a photo: add them (unfiled)."""
    PENDING.pop(source, None)
    added = []
    for it in pending["items"]:
        qty = it.get("quantity") if isinstance(it.get("quantity"), (int, float)) and it["quantity"] > 0 else 1
        item = Item(name=it["name"].strip()[:200], quantity=qty, unit=(it.get("unit") or None))
        db.add(item)
        added.append(item.name)
    db.commit()
    reply = f"✅ Added {len(added)} item{'s' if len(added) != 1 else ''}: " + ", ".join(added[:12]) + ("…" if len(added) > 12 else "")
    return {"reply": reply + "\nThey're under **No location** until you tell me where they go.", "action": "clarified"}


async def handle_photo(db: Session, source: str, disk_path: str, public_path: str, message: str) -> dict:
    from llm import brain_chain, codex_options, _set_brain
    from codex_brain import CodexError, codex_vision
    from models import Recipe
    from routers import recipes as rx
    if "codex" not in brain_chain(db):
        return {"reply": "📷 Reading photos needs Codex, and it isn't Emerald's brain right now. "
                         "Choose it in Settings → Emerald.", "action": "photo_unavailable"}
    titles = [t for (t,) in rx.live_recipes(db).with_entities(Recipe.title).order_by(Recipe.title).limit(400).all()]
    system = VISION_SYSTEM + ("\n\nThe family's saved recipes:\n" + "\n".join(f"- {t}" for t in titles)
                              if titles else "\n\nThe family has no saved recipes yet.")
    try:
        seen = await codex_vision(system, message, disk_path, VISION_SCHEMA, **codex_options(db))
    except CodexError as e:
        return {"reply": f"📷 I couldn't read that photo right now. Reading photos needs Codex to be signed in ({e}).",
                "action": "photo_unavailable"}
    _set_brain("codex", db, fallback=False)
    kind = seen.get("kind")
    if kind == "recipe" and seen.get("recipe") and (seen["recipe"]["ingredients"] or seen["recipe"]["steps"]):
        r = seen["recipe"]
        draft = {**r, "title": rx.unique_title(db, r["title"] or "Recipe from a photo"),
                 "source_url": None, "image_url": None, "notes": None, "favorite": False}
        recipe = rx.create_from_draft(draft, db, source)
        recipe.card_image_url = public_path       # keep the card itself: it shows in the app and the cookbook
        db.commit()
        card = {"id": recipe.id, "title": recipe.title, "image_url": recipe.image_url}
        n = len([l for l in recipe.ingredients if not rx.is_heading(l)])
        return {"reply": f"✅ Saved **{recipe.title}** from your photo: {n} ingredients, {len(recipe.steps)} steps. "
                         "Check it over, since handwriting and small print can trip me up.",
                "action": "save_recipe", "recipes": [card], "recipe": card}
    if kind == "items" and seen.get("items"):
        items = [i for i in seen["items"] if (i.get("name") or "").strip()][:60]
        if items:
            pid = uuid.uuid4().hex[:12]
            options = ["✅ Yes, add them", "❌ No, skip"]
            PENDING[source] = {"id": pid, "type": "photo_items", "items": items, "options": options, "created": time.time()}
            names = ", ".join(i["name"] for i in items[:15]) + ("…" if len(items) > 15 else "")
            question = f"📷 I can see {len(items)} item{'s' if len(items) != 1 else ''}: {names}. Add them to your inventory?"
            return {"reply": question, "action": "ask_photo_items",
                    "pending": {"id": pid, "type": "confirm", "question": question, "items": [i["name"] for i in items],
                                "options": options}}
    if kind == "dish":
        return dish_photo(db, source, public_path, message, seen)
    return {"reply": seen.get("reply") or "I couldn't make out much in that photo.", "action": "photo"}


CAPTION_FILLER_RE = re.compile(r"\b(this|is|it|its|it's|that|the|a|an|our|my|here|photo|picture|pic|of|for|add|to|"
                               r"recipe|made|we|i|just|look|at|tonight|today|some)\b", re.I)


def _attach_dish_photo(db: Session, recipe_id: int, public_path: str) -> dict:
    from models import Recipe
    from routers import recipes as rx
    r = rx.live_recipes(db).filter(Recipe.id == recipe_id).first()
    if not r:
        return {"reply": "🤔 That recipe isn't in Recipes any more, so I didn't add the photo.", "action": "clarified"}
    replaced = bool(r.image_url)
    r.image_url, r.image_source, r.image_credit_url = public_path, "photo", None
    db.commit()
    card = {"id": r.id, "title": r.title, "image_url": r.image_url}
    reply = f"📷 Added your photo to **{r.title}**" + (", in place of the old picture." if replaced else ".")
    return {"reply": reply, "action": "recipe_photo", "recipes": [card], "recipe": card}


def dish_photo(db: Session, source: str, public_path: str, message: str, seen: dict) -> dict:
    """A photo of food the family made: put it on the matching recipe, asking when unsure."""
    import difflib
    from routers import recipes as rx
    recipes = rx.live_recipes(db).all()
    by_title = {r.title.strip().lower(): r for r in recipes}
    guess = by_title.get((seen.get("recipe_title") or "").strip().lower())
    caption = " ".join(CAPTION_FILLER_RE.sub(" ", (message or "").lower()).split())
    named = []
    if caption:
        named = [by_title[t] for t in difflib.get_close_matches(caption, list(by_title), n=3, cutoff=0.45)]
        named += [r for r in recipes if caption in r.title.lower() and r not in named]
    if guess and caption and guess in named:
        return _attach_dish_photo(db, guess.id, public_path)   # the caption said which recipe
    candidates = (([guess] if guess else []) + [r for r in named if r is not guess])[:3]
    if not candidates:
        what = (seen.get("reply") or "").strip()
        return {"reply": (f"{what} " if what else "") + "📷 I couldn't tell which recipe that is. Send it again with "
                         "the recipe's name as the caption, like \"this is the lamb stew\".", "action": "photo"}
    pid = uuid.uuid4().hex[:12]
    options = [f"📷 {r.title}" for r in candidates] + ["❌ Don't add it"]
    PENDING[source] = {"id": pid, "type": "photo_recipe", "photo": public_path, "recipe_ids": [r.id for r in candidates],
                       "options": options, "created": time.time()}
    question = (f"📷 Is this **{candidates[0].title}**? I'll add the photo to it." if len(candidates) == 1
                else "📷 Which recipe is this? I'll add the photo to it.")
    return {"reply": question, "action": "ask_recipe_photo",
            "pending": {"id": pid, "type": "confirm", "question": question, "options": options}}


def resolve_photo_recipe(pending: dict, choice: str, source: str, db: Session) -> dict:
    PENDING.pop(source, None)
    options = pending["options"]
    if choice in options[:-1]:
        return _attach_dish_photo(db, pending["recipe_ids"][options.index(choice)], pending["photo"])
    return {"reply": "👍 OK, I didn't add the photo.", "action": "clarified"}


@router.post("/photo")
async def chat_photo(file: UploadFile = File(...), message: str = Form(""), source: str = Form(""),
                     chat_id: Optional[int] = Form(None), db: Session = Depends(get_db), user: User = Depends(get_current_user),
                     x_api_key: Optional[str] = Header(None)):
    import os
    from routers import media
    src = resolve_source(source, user, x_api_key)
    _bind_diary(db, user, x_api_key, chat_id)
    data = await file.read()
    if len(data) > media.MAX_BYTES:
        raise HTTPException(status_code=413, detail="That photo is larger than 15 MB.")
    try:
        public_path = media.save_image(data)
    except media.MediaError as e:
        raise HTTPException(status_code=400, detail=str(e))
    disk_path = os.path.join(media.MEDIA_DIR, public_path.removeprefix("/media/"))
    from llm import current_brain
    import diary_chat
    key = convo_key(src, chat_id)
    with changes.recording(key, f"Photo: {message[:60]}" if message else "Photo") as cs_id:
        result = None
        if diary_chat.current_uid() and DIARY_PHOTO_RE.search(message or ""):   # "log this" / "lunch": a meal photo for the diary
            reply = await diary_chat.log_photo(db, diary_chat.current_uid(), disk_path, public_path, message)
            result = {"reply": reply, "action": "diary"} if reply else None
        if result is None:
            result = await handle_photo(db, src, disk_path, public_path, message)
    result["brain"] = current_brain()
    card = changes.finish(db, cs_id)
    if card:
        result["changes"] = card
    store_turn(db, key, message or "Photo", result, user_meta={"image": public_path})
    return result


class ClarifyRequest(BaseModel):
    source: str
    pending_id: str
    choice: str | None = None
    choice_index: int | None = None


@router.post("/clarify")
async def clarify(req: ClarifyRequest, db: Session = Depends(get_db), user: User = Depends(get_current_user),
                  x_api_key: Optional[str] = Header(None)):
    """Answer a pending location question (the web chat's buttons, Telegram's inline buttons)."""
    req = req.model_copy(update={"source": resolve_source(req.source, user, x_api_key)})
    pending = get_pending(req.source)
    if not pending or pending["id"] != req.pending_id:
        return {"reply": "⌛ That question expired — the item is saved without a location; you can set one in the app.",
                "action": "expired"}
    choice = req.choice
    if choice is None and req.choice_index is not None and 0 <= req.choice_index < len(pending["options"]):
        choice = pending["options"][req.choice_index]
    if not choice:
        raise HTTPException(status_code=400, detail="No location choice provided")
    with changes.recording(req.source, f"Filed items: {choice}") as cs_id:
        if pending.get("type") == "photo_recipe":
            result = resolve_photo_recipe(pending, choice, req.source, db)
        elif pending.get("type") == "photo_items":
            if choice.startswith("✅") or YES_RE.match(choice):
                result = apply_photo_items(pending, req.source, db)
            else:
                PENDING.pop(req.source, None)
                result = {"reply": "👍 OK, I didn't add anything.", "action": "clarified"}
        elif pending.get("type") == "confirm":
            if choice.startswith("✅") or YES_RE.match(choice):
                result = apply_placements(pending, req.source, db)
            else:
                result = reject_placements(pending, req.source, db)
        else:
            result = apply_location_to_pending(pending, choice, req.source, db)
    card = changes.finish(db, cs_id)
    if card:
        result["changes"] = card
    return result
