"""More of the app for Emerald: chores, recipe edits, the shopping list, meal planning,
moving and merging locations, expiry, photos and the daily summary.

Every tool works on ORM objects (never Query.update/delete), so each change is seen by
the Undo recorder in changes.py. agent.py adds EXTRA_TOOLS to its tool list and sends
these names here; the MCP bridge hands them to Codex automatically."""
from datetime import date, datetime, timedelta

from sqlalchemy import func

from location_tree import tidy

from diary_chat import DIARY_NAMES, DIARY_TOOLS
from models import (CalendarEvent, Category, Chore, ChoreCompletion, FamilyMember, Item, Location, MealPlan,
                    Recipe, ShoppingItem, User)


def _tool(name, description, params, required=None):
    return {"type": "function", "function": {
        "name": name, "description": description,
        "parameters": {"type": "object", "properties": params, "required": required or []}}}


_S = lambda d: {"type": "string", "description": d}  # noqa: E731
_A = lambda d: {"type": "array", "items": {"type": "string"}, "description": d}  # noqa: E731
_B = lambda d: {"type": "boolean", "description": d}  # noqa: E731
_I = lambda d: {"type": "integer", "description": d}  # noqa: E731

EXTRA_TOOLS = [
    # --- chores ---
    _tool("create_chore", "Add a chore to the chart.",
          {"title": _S("what needs doing, e.g. 'Water the plants'"), "person": _S("family member, blank = anyone"),
           "frequency": _S("once|daily|weekly|biweekly|monthly (default weekly)"),
           "day_of_week": _I("0=Monday .. 6=Sunday, for weekly chores")}, ["title"]),
    _tool("complete_chore", "Check a chore off as done.",
          {"title": _S("chore title or part of it"), "person": _S("who did it, if said")}, ["title"]),
    # --- recipes ---
    _tool("update_recipe", "Edit a saved recipe. Only pass what changes; ingredients and steps replace the whole list.",
          {"title": _S("current recipe title or part of it"), "new_title": _S("new title"),
           "ingredients": _A("the full ingredient list, one line each"), "steps": _A("the full method, one step each"),
           "tags": _A("tags"), "servings": _S("servings"), "notes": _S("family notes"),
           "favorite": _B("mark or unmark as a favorite"),
           "photo_url": _S("link to a photo for the recipe")}, ["title"]),
    _tool("get_recipe_photo", "Give a saved recipe a photo: search the internet for a real photo of the dish, or draw one. "
          "Use when someone asks for a picture/photo for a recipe, e.g. 'find a photo for the lamb stew online'. "
          "Takes about a minute. Replaces the recipe's current photo only when replace is true.",
          {"title": _S("recipe title or part of it"),
           "how": _S("'find' = search the internet (default), 'draw' = Emerald draws one, "
                     "'find_or_draw' = search, and draw one if nothing usable is found"),
           "replace": _B("true to replace a photo the recipe already has")}, ["title"]),
    _tool("restore_recipe", "Bring back a recipe from Recently deleted (kept for 30 days).",
          {"title": _S("deleted recipe title or part of it")}, ["title"]),
    # --- shopping list ---
    _tool("list_shopping", "Show the shopping list: what's still to buy and what's in the cart.", {}),
    _tool("add_to_shopping_list", "Put things on the shopping list. Items already on it are skipped.",
          {"items": _A("one entry per thing to buy, e.g. ['milk', '2 lb chicken thighs']"),
           "note": _S("why, e.g. the recipe it's for")}, ["items"]),
    _tool("check_off_shopping", "Tick something off the shopping list (it's in the cart).",
          {"name": _S("the item as it appears on the list")}, ["name"]),
    _tool("remove_from_shopping_list", "Take something off the shopping list.",
          {"name": _S("the item as it appears on the list")}, ["name"]),
    _tool("add_recipe_to_shopping_list", "Add the ingredients you don't have yet for a saved recipe to the shopping list.",
          {"title": _S("recipe title or part of it")}, ["title"]),
    # --- meals ---
    _tool("update_meal", "Change a planned meal: move it to another day or meal, or rename it.",
          {"title": _S("planned meal title or part of it"), "date": _S("its current date YYYY-MM-DD, if several match"),
           "new_title": _S("new title"), "new_date": _S("YYYY-MM-DD"),
           "new_meal_type": _S("breakfast|lunch|dinner|snack")}, ["title"]),
    _tool("plan_week", "Fill the meal plan with saved recipes for the next several days, favoring ones you can mostly make "
          "from what's in the house. Days that already have that meal are left alone.",
          {"days": _I("how many days, default 7"), "start_date": _S("YYYY-MM-DD, default today"),
           "meal_type": _S("breakfast|lunch|dinner|snack, default dinner")}),
    # --- inventory and locations ---
    _tool("move_items", "Move everything stored in one location (and the spots inside it) to another location.",
          {"from_location": _S("path or name, e.g. 'Kitchen > Bottom Turnstyle'"),
           "to_location": _S("path or name; created if it doesn't exist")}, ["from_location", "to_location"]),
    _tool("merge_locations", "Merge one location into another: its items and spots move over, then it is deleted.",
          {"from_location": _S("the location to fold away"), "into_location": _S("the location to keep")},
          ["from_location", "into_location"]),
    _tool("list_expiring", "Food that has expired or expires soon. Canned food is included from 3 months ahead.",
          {"days": _I("look-ahead in days for ordinary food, default 7")}),
    _tool("list_canned", "All the canned food (cans and jars) with its best-by date and how long is left; "
          "also says which cans have no date yet.", {}),
    _tool("set_item_photo", "Give an inventory item a photo from a link.",
          {"name": _S("item name"), "photo_url": _S("link to the photo")}, ["name", "photo_url"]),
    # --- people and categories ---
    _tool("update_family_member", "Rename a family member or change their emoji or photo.",
          {"name": _S("current name"), "new_name": _S("new name"), "icon": _S("emoji"),
           "photo_url": _S("link to a photo")}, ["name"]),
    _tool("update_category", "Rename a category or change its emoji.",
          {"name": _S("current name"), "new_name": _S("new name"), "icon": _S("emoji")}, ["name"]),
    # --- summary ---
    _tool("today_summary", "Today at a glance: events, dinner, chores, what's expiring, what's low, the shopping list.", {}),
]
VERSIONS = "ESV, NKJV, KJV, BSB or ASV; leave out to use the person's own chosen version"
BIBLE_TOOLS = [   # offline: a SQLite copy on the server, so these work with no internet and on the local brain
    _tool("bible_lookup", "Look up Bible text by reference, offline. ALWAYS use this before quoting scripture; never "
          "quote from memory. Handles one verse, a range or a whole chapter ('John 3:16', '1 Cor 13:4-7', 'Psalm 23', "
          "'John 3:36-4:2'), or 'daily' for today's scripture. Quote the text as returned and name the version.",
          {"reference": _S("e.g. 'Romans 8:28' or 'daily'"), "version": _S(VERSIONS)}, ["reference"]),
    _tool("bible_search", "Find Bible verses containing words, offline: for 'where does it say...', 'verses about...'. "
          "All words must appear; put an exact phrase in single quotes, e.g. \"'be still'\".",
          {"words": _S("words to find"), "version": _S(VERSIONS), "book": _S("limit to one book, e.g. 'Psalms'"),
           "limit": _I("how many verses (default 8, max 25)")}, ["words"]),
]
_N = lambda d: {"type": "number", "description": d}  # noqa: E731
WALL_TOOLS = [   # the kitchen wall: timers, countdowns and the weather it shows
    _tool("start_timer", "Start a kitchen timer; it shows and chimes on the kitchen wall. 'set a 10 minute pasta "
          "timer' -> minutes 10, label 'Pasta'.",
          {"minutes": _N("how long, in minutes (0.5 = 30 seconds)"), "label": _S("what it's for, e.g. 'Pasta'")}, ["minutes"]),
    _tool("list_timers", "The kitchen timers running now and how long each has left.", {}),
    _tool("stop_timer", "Stop or cancel a kitchen timer.", {"label": _S("which timer, e.g. 'pasta'; leave out if only one")}),
    _tool("add_countdown", "Add a countdown to the kitchen wall ('14 days until the road trip').",
          {"title": _S("what it's for"), "date": _S("the day, YYYY-MM-DD")}, ["title", "date"]),
    _tool("countdowns", "How many days until something: the family's countdowns, birthdays and holidays. Give 'what' to "
          "ask about one thing ('Christmas', 'Leo's birthday'); leave it out for what's coming up in the next 60 days.",
          {"what": _S("the thing to count down to")}),
    _tool("my_calendar", "The person's own calendar (their Google, iCloud and Outlook calendars, plus the family events "
          "they're in) for a day or a few days. Private: only for the person you're talking with.",
          {"date": _S("first day, YYYY-MM-DD (default today)"), "days": _I("how many days (default 1, max 14)")}),
    _tool("weather_now", "The weather at home right now and today's high and low (what the kitchen wall shows).", {}),
    _tool("chore_coins", "Chore coins and the family reward shop: how many coins each person has, the rewards and "
          "what they cost, and requests waiting for a grown-up. Give 'person' to ask about one person.",
          {"person": _S("a family member's name")}),
    _tool("memory_verses", "The family's memory verses: the verse of the week, and who has verses to practise today "
          "and how many they've learned. Give 'person' to ask about one person.", {"person": _S("a family member's name")}),
]
WALL_NAMES = {t["function"]["name"] for t in WALL_TOOLS}
MEDS_TOOLS = [   # the person's own vitamins and medicine: private, like the food diary
    _tool("my_medicines", "The person's own vitamins and medicine today: what they've taken, what's due, as-needed ones "
          "and when they last had one, and what's running low. Private: only for the person you're talking with.", {}),
    _tool("took_medicine", "Mark the person's vitamins or medicine as taken (or skipped). 'took them' / 'took my vitamins' "
          "-> leave name out or 'vitamins'; 'took my Vitamin D' -> name 'Vitamin D'; an as-needed one (like ibuprofen) "
          "needs its name. Marks what's due now. Private: only for the person you're talking with.",
          {"name": _S("which one, as they said it; leave out for everything due now"),
           "skipped": _B("true when they skipped it instead")}),
]
MEDS_NAMES = {t["function"]["name"] for t in MEDS_TOOLS}
LEFTOVER_TOOLS = [   # cooked food kept from a meal: not inventory items (see GLOSSARY.md)
    _tool("save_leftovers", "Save leftovers: cooked food kept from a meal. 'we have leftover chili' -> title 'chili'; "
          "'save tonight's dinner as leftovers' -> leave title out (uses today's planned dinner, or meal 'lunch'). "
          "They keep 4 days unless told otherwise; 'put it in the freezer' -> frozen true. Not for groceries.",
          {"title": _S("what the leftovers are; leave out for a planned meal"),
           "meal": _S("which planned meal today they came from: breakfast, lunch, dinner (default dinner)"),
           "days": _I("good for this many days, only if they said"), "frozen": _B("true when it went in the freezer"),
           "servings": _I("about how many servings are left, if they said")}),
    _tool("list_leftovers", "The leftovers in the fridge and freezer and how long each is good for, soonest first.", {}),
    _tool("finish_leftover", "Mark leftovers eaten or thrown out: 'I ate the chili', 'we tossed the soup'. 'Ate some' "
          "-> some true (takes one serving off).",
          {"name": _S("which leftovers, as they said it"), "status": _S("eaten or tossed"),
           "some": _B("true when only some was eaten")}, ["name"]),
]
LEFTOVER_NAMES = {t["function"]["name"] for t in LEFTOVER_TOOLS}
EXTRA_TOOLS = EXTRA_TOOLS + DIARY_TOOLS + BIBLE_TOOLS + WALL_TOOLS + MEDS_TOOLS + LEFTOVER_TOOLS
EXTRA_NAMES = {t["function"]["name"] for t in EXTRA_TOOLS}
READ_ONLY = {"list_shopping", "list_expiring", "list_canned", "today_summary", "diary_summary",
             "diary_health_calc", "diary_food_lookup", "bible_lookup", "bible_search",
             "list_timers", "countdowns", "weather_now", "my_calendar", "memory_verses", "chore_coins",
             "my_medicines", "list_leftovers"}


def _as_list(value) -> list[str]:
    if isinstance(value, str):
        import re
        return [v.strip(" -•") for v in re.split(r"\n|;", value) if v.strip(" -•")]
    return [str(v).strip() for v in (value or []) if str(v).strip()]


def _day(text: str | None) -> date | None:
    try:
        return date.fromisoformat((text or "")[:10])
    except ValueError:
        return None


async def run(name: str, args: dict, db, source: str):
    if name in DIARY_NAMES:   # the person's private diary: who they are comes from the chat, never from a name
        import diary_chat
        out = await diary_chat.run(name, args, db)
        import health_skills
        health_skills.record_result(name, out)   # for the local-model check in agent.py
        return out
    if name in ("bible_lookup", "bible_search"):
        import bible
        import health_skills
        health_skills.note_call(name)   # the local-model check in agent.py looks for this
        version = args.get("version")
        if not version:   # the person's own version, when we know who's asking (web, or their linked Telegram chat)
            from diary_chat import current_uid
            uid = current_uid()
            me = db.get(User, uid) if uid else None
            version = me.bible_version if me else None
        try:
            ref = (args.get("reference") or "").strip()
            if name == "bible_search":
                out = bible.search(args.get("words") or "", version, args.get("book"), args.get("limit") or 8)
            elif ref.lower() in ("daily", "today", "today's verse", "verse of the day", "daily verse"):
                out = bible.daily(version)
            else:
                out = bible.lookup(ref, version)
        except bible.BibleError as e:
            return str(e)
        bible.record(out)
        return out
    if name in WALL_NAMES:
        return await wall_tool(name, args, db, source)
    if name in LEFTOVER_NAMES:
        return leftover_tool(name, args, db, source)
    if name in MEDS_NAMES:   # who they are comes from the chat (web login or their linked Telegram), never a name
        from diary_chat import current_uid
        from routers import meds
        uid = current_uid()
        user = db.get(User, uid) if uid else None
        if not user or (user.account_kind or "person") == "service":
            return ("I can only use someone's own vitamin and medicine list when I know who's asking: in HomeHub, "
                    "or from their own Telegram chat once it's linked (Food diary, Goals and settings, Telegram).")
        if name == "my_medicines":
            return meds.summary_tool(db, uid)
        return await meds.took_tool(db, uid, args.get("name"), bool(args.get("skipped")))
    from routers import recipes as rx
    from routers import shopping as sh

    # ---------------------------------------------------------------- chores
    if name == "create_chore":
        from routers.chores import FREQUENCIES, pick_chore_icon
        title = args["title"].strip()
        title = title[:1].upper() + title[1:]
        if db.query(Chore).filter(Chore.title.ilike(title)).first():
            return f"There's already a chore called '{title}'."
        freq = (args.get("frequency") or "weekly").lower()
        if freq not in FREQUENCIES:
            freq = "weekly"
        person = (args.get("person") or "").strip() or None
        if person:
            m = db.query(FamilyMember).filter(FamilyMember.name.ilike(f"%{person}%")).first()
            person = m.name if m else tidy(person)
        day = args.get("day_of_week")
        chore = Chore(title=title, assigned_to=person, frequency=freq, icon=pick_chore_icon(title),
                      day_of_week=day if freq in ("weekly", "biweekly") and isinstance(day, int) else None)
        db.add(chore)
        db.commit()
        return f"Added chore '{title}' ({freq}{', ' + person if person else ''})."

    if name == "complete_chore":
        from routers.chat import credited_person
        word = args["title"].strip()
        chore = db.query(Chore).filter(Chore.title.ilike(f"%{word}%")).first()
        if not chore:
            for w in word.split():
                if len(w) > 3 and (chore := db.query(Chore).filter(Chore.title.ilike(f"%{w}%")).first()):
                    break
        if not chore:
            return f"No chore matching '{word}'."
        who = (args.get("person") or "").strip()
        m = db.query(FamilyMember).filter(FamilyMember.name.ilike(f"%{who}%")).first() if who else None
        who = m.name if m else (tidy(who) if who else credited_person(db, source) or chore.assigned_to)
        from routers.chores import chore_to_dict, record_completion
        if chore_to_dict(chore, db)["done_this_period"]:
            return f"'{chore.title}' is already checked off."
        comp = record_completion(db, chore, who)
        db.commit()
        paid = f" (+{comp.coins} coins)" if comp.coins else ""
        return f"Checked off '{chore.title}'" + (f" for {comp.completed_by}" if comp.completed_by else "") + paid + "."

    # --------------------------------------------------------------- recipes
    if name == "update_recipe":
        matches = rx.find_by_title(db, args["title"])
        if not matches:
            return f"No saved recipe matching '{args['title']}'."
        if len(matches) > 1:
            return {"multiple_matches": [m.title for m in matches]}
        r = matches[0]
        data = {}
        if args.get("new_title"):
            data["title"] = args["new_title"]
        for key in ("ingredients", "steps", "tags"):
            if args.get(key) is not None:
                data[key] = _as_list(args[key])
        for key in ("servings", "notes", "photo_url"):
            if args.get(key):
                data["image_url" if key == "photo_url" else key] = args[key]
        if args.get("favorite") is not None:
            data["favorite"] = bool(args["favorite"])
        if not data:
            return "Nothing to change was given."
        rx._apply(r, data)
        db.commit()
        return f"Updated '{r.title}': {', '.join(k.replace('image_url', 'photo') for k in data)}."

    if name == "get_recipe_photo":
        import recipe_art
        from codex_brain import CodexError
        matches = rx.find_by_title(db, args["title"])
        if not matches:
            return f"No saved recipe matching '{args['title']}'."
        if len(matches) > 1:
            return {"multiple_matches": [m.title for m in matches]}
        r = matches[0]
        if r.image_url and not args.get("replace"):
            return (f"'{r.title}' already has a photo. Ask whether to replace it, then call again with replace=true.")
        how = {"draw": "ai", "find_or_draw": "web_then_ai"}.get((args.get("how") or "find").strip().lower(), "web")
        try:
            got = await recipe_art.fill(r, db, how, budget=recipe_art.TOOL_BUDGET)
        except recipe_art.NotFound as e:
            return f"No photo for '{r.title}': {e} Offer to draw one instead."
        except CodexError as e:
            return f"Couldn't get a photo for '{r.title}': {e}"
        recipe_art.put_photo(r, got)
        db.commit()
        if got["source"] == "web":
            return f"Added a photo to '{r.title}' from {recipe_art.site_of(got['credit'])} ({got['credit']})."
        return f"Drew a picture for '{r.title}' (it's marked 'Drawn by Emerald')."

    if name == "restore_recipe":
        t = args["title"].strip()
        r = (db.query(Recipe).filter(Recipe.deleted_at.isnot(None), Recipe.title.ilike(f"%{t}%"))
             .order_by(Recipe.deleted_at.desc()).first())
        if not r:
            return f"No deleted recipe matching '{t}' (they're kept for 30 days)."
        r.deleted_at = None
        db.commit()
        return f"Restored '{r.title}'."

    # -------------------------------------------------------------- shopping
    if name == "list_shopping":
        rows = db.query(ShoppingItem).order_by(ShoppingItem.checked_at.isnot(None), ShoppingItem.created_at).all()
        if not rows:
            return "The shopping list is empty."
        return {"to_buy": [(s.name + (f" ({s.amount})" if s.amount else "")) for s in rows if not s.checked_at],
                "in_cart": [s.name for s in rows if s.checked_at]}

    if name == "add_to_shopping_list":
        who = source.split(":", 1)[-1] if ":" in source else source
        added, had = [], []
        for text in _as_list(args["items"]):
            row, created = sh.add_line(db, text, note=args.get("note"), source="emerald", added_by=who)
            (added if created else had).append(row.name)
        db.commit()
        out = f"Added to the list: {', '.join(added)}." if added else ""
        if had:
            out += f" Already on it: {', '.join(had)}."
        return out.strip() or "Nothing to add."

    if name in ("check_off_shopping", "remove_from_shopping_list"):
        word = args["name"].strip()
        rows = (db.query(ShoppingItem).filter(ShoppingItem.name.ilike(f"%{word}%"))
                .order_by(ShoppingItem.checked_at.isnot(None)).all())
        if not rows:
            return f"'{word}' isn't on the shopping list."
        exact = [s for s in rows if s.name.lower() == word.lower()]
        row = (exact or rows)[0]
        if name == "check_off_shopping":
            row.checked_at = datetime.utcnow()
            db.commit()
            return f"Ticked off {row.name}."
        label = row.name
        db.delete(row)
        db.commit()
        return f"Removed {label} from the list."

    if name == "add_recipe_to_shopping_list":
        matches = rx.find_by_title(db, args["title"])
        if not matches:
            return f"No saved recipe matching '{args['title']}'."
        if len(matches) > 1:
            return {"multiple_matches": [m.title for m in matches]}
        who = source.split(":", 1)[-1] if ":" in source else source
        res = sh.add_recipe_missing(db, matches[0], who, source="emerald")
        if not res["added"] and not res["already_on_list"]:
            return f"You have everything for '{matches[0].title}'."
        return (f"Added for '{matches[0].title}': {', '.join(res['added']) or 'nothing new'}."
                + (f" {res['already_on_list']} already on the list." if res["already_on_list"] else ""))

    # ----------------------------------------------------------------- meals
    if name == "update_meal":
        q = db.query(MealPlan).filter(MealPlan.title.ilike(f"%{args['title']}%"), MealPlan.date >= date.today() - timedelta(days=1))
        if _day(args.get("date")):
            q = q.filter(MealPlan.date == _day(args["date"]))
        meals = q.order_by(MealPlan.date).limit(5).all()
        if not meals:
            return f"No planned meal matching '{args['title']}'."
        if len(meals) > 1:
            return {"multiple_matches": [{"title": m.title, "date": m.date.isoformat(), "meal": m.meal_type} for m in meals]}
        m = meals[0]
        if args.get("new_title"):
            m.title = args["new_title"]
        if _day(args.get("new_date")):
            m.date = _day(args["new_date"])
        nt = (args.get("new_meal_type") or "").lower()
        if nt in ("breakfast", "lunch", "dinner", "snack"):
            m.meal_type = nt
        db.commit()
        return f"'{m.title}' is now {m.meal_type} on {m.date.strftime('%A %b %d')}."

    if name == "plan_week":
        days = max(1, min(int(args.get("days") or 7), 31))
        start = _day(args.get("start_date")) or date.today()
        mt = (args.get("meal_type") or "dinner").lower()
        if mt not in ("breakfast", "lunch", "dinner", "snack"):
            mt = "dinner"
        recipes = rx.live_recipes(db).all()
        if not recipes:
            return "There are no saved recipes to plan from yet."
        food = rx._food(db)

        def score(r):
            s = rx.pantry_summary(rx.pantry_match(r.ingredients or [], food))
            return (s["have"] / s["total"]) if s["total"] else 0
        pool = sorted(recipes, key=lambda r: (-score(r), r.title.lower()))
        end = start + timedelta(days=days - 1)
        have = {m.date for m in db.query(MealPlan).filter(MealPlan.date >= start, MealPlan.date <= end, MealPlan.meal_type == mt)}
        recent = {m.recipe_id for m in db.query(MealPlan).filter(
            MealPlan.date >= start - timedelta(days=5), MealPlan.date < start, MealPlan.recipe_id.isnot(None))}
        planned = {m.recipe_id for m in db.query(MealPlan).filter(MealPlan.date >= start, MealPlan.date <= end,
                                                                  MealPlan.recipe_id.isnot(None))}
        queue = [r for r in pool if r.id not in recent and r.id not in planned] or pool
        out, i = [], 0
        for k in range(days):
            d = start + timedelta(days=k)
            if d in have:
                continue
            if i >= len(queue):
                break
            r = queue[i]; i += 1
            db.add(MealPlan(date=d, meal_type=mt, title=r.title, recipe_id=r.id))
            out.append(f"{d.strftime('%a %b %d')}: {r.title}")
        db.commit()
        if not out:
            return "Every day in that range already has a meal planned."
        note = "" if i >= 1 and len(recipes) >= len(out) else " (some recipes repeat; save more to add variety)"
        return {"planned": out, "note": note.strip()}

    # ------------------------------------------------- locations and inventory
    if name in ("move_items", "merge_locations"):
        from agent import _find_location
        from location_tree import descendant_ids, path_str, resolve_path, split_path, children_map
        src_text = args["from_location"]
        src = _find_location(db, src_text)
        if not src:
            return f"No location matching '{src_text}'."
        if name == "move_items":
            dst = resolve_path(db, split_path(args["to_location"]))
            db.flush()
            if dst.id in {src.id}:
                return "Those are the same location."
            ids = descendant_ids(db, src.id)
            items = db.query(Item).filter(Item.location_id.in_(ids)).all()
            for it in items:
                it.location_id = dst.id
            db.commit()
            return f"Moved {len(items)} item(s) from {path_str(src)} to {path_str(dst)}."
        dst = _find_location(db, args["into_location"])
        if not dst:
            return f"No location matching '{args['into_location']}'."
        if dst.id in descendant_ids(db, src.id):
            return "A location can't be merged into something inside itself."
        if dst.id == src.id:
            return "Those are the same location."
        moved = {"items": 0, "spots": 0}

        def merge(a: Location, b: Location):
            for it in db.query(Item).filter(Item.location_id == a.id).all():
                it.location_id = b.id
                moved["items"] += 1
            for c in db.query(Location).filter(Location.parent_id == a.id).all():
                twin = (db.query(Location).filter(Location.parent_id == b.id, func.lower(Location.name) == c.name.lower())
                        .first())
                if twin and twin.id != c.id:
                    merge(c, twin)
                else:
                    c.parent_id = b.id
                    moved["spots"] += 1
            db.flush()          # everything out of `a` before it goes
            db.delete(a)
            db.flush()
        label = path_str(src)
        merge(src, dst)
        db.commit()
        return f"Merged {label} into {path_str(dst)} ({moved['items']} item(s) and {moved['spots']} spot(s) moved)."

    if name == "list_expiring":
        from location_tree import path_str
        from routers.items import CANNED_WARNING_DAYS, days_left
        days = int(args.get("days") or 7)
        items = [i for i in db.query(Item).filter(Item.expiration_date.isnot(None),
                                                  (Item.quantity.is_(None)) | (Item.quantity > 0))
                 .order_by(Item.expiration_date).all()
                 if days_left(i) <= (max(days, CANNED_WARNING_DAYS) if i.canned else days)]
        return [{"name": i.name, "expires": i.expiration_date.isoformat(), "days_left": days_left(i),
                 "canned": bool(i.canned),
                 "status": "expired" if i.expiration_date < date.today() else "expiring",
                 "where": path_str(i.location) if i.location else None} for i in items] or "Nothing is expiring soon."

    if name == "list_canned":
        from location_tree import path_str
        from routers.items import days_left
        cans = db.query(Item).filter(Item.canned.is_(True)).order_by(Item.name).all()
        if not cans:
            return "No items are marked as canned yet."
        rows = [{"name": i.name, "quantity": i.quantity, "best_by": i.expiration_date.isoformat() if i.expiration_date else None,
                 "days_left": days_left(i), "where": path_str(i.location) if i.location else None} for i in cans]
        rows.sort(key=lambda r: (r["best_by"] is None, r["best_by"] or ""))
        return {"cans": rows, "without_a_date": sum(1 for r in rows if not r["best_by"])}

    if name == "set_item_photo":
        from routers.media import localize_url
        item = db.query(Item).filter(Item.name.ilike(f"%{args['name']}%")).first()
        if not item:
            return f"No item matching '{args['name']}'."
        local = localize_url(args["photo_url"])
        if not local or local.startswith("http"):
            return "I couldn't download that photo. Try another link."
        item.image_url = local
        db.commit()
        return f"Set a photo for {item.name}."

    # ---------------------------------------------------- people & categories
    if name == "update_family_member":
        m = db.query(FamilyMember).filter(FamilyMember.name.ilike(f"%{args['name']}%")).first()
        if not m:
            return f"No family member matching '{args['name']}'."
        old = m.name
        if args.get("new_name"):
            from fastapi import HTTPException
            from routers.family import rename_member
            try:
                rename_member(db, m, tidy(args["new_name"]))   # chores, check-offs and calendar "Who" follow
            except HTTPException as e:
                return str(e.detail)
        if args.get("icon"):
            m.icon = args["icon"]
        if args.get("photo_url"):
            from routers.media import localize_url
            local = localize_url(args["photo_url"])
            if local and not local.startswith("http"):
                m.photo_url = local
        db.commit()
        return f"Updated {old}" + (f" → {m.name}." if m.name != old else ".")

    if name == "update_category":
        c = db.query(Category).filter(Category.name.ilike(f"%{args['name']}%")).first()
        if not c:
            return f"No category matching '{args['name']}'."
        if args.get("new_name"):
            c.name = tidy(args["new_name"])
        if args.get("icon"):
            c.icon = args["icon"]
        db.commit()
        return f"Updated category {c.name}."

    if name == "today_summary":
        from briefing import build_briefing
        return await build_briefing(db)

    return f"Unknown tool: {name}"


def _mins(seconds: int) -> str:
    m, s = divmod(int(seconds), 60)
    if m and s:
        return f"{m} min {s} s"
    return f"{m} minute{'s' if m != 1 else ''}" if m else f"{s} seconds"


async def my_calendar(args: dict, db) -> str:
    from diary_chat import current_uid
    from routers.me import family_events_for, personal_events
    uid = current_uid()
    user = db.get(User, uid) if uid else None
    if not user:
        return ("I can only read someone's own calendar when I know who's asking: in HomeHub, or from their "
                "Telegram chat once it's linked to them.")
    first = _day(args.get("date")) or date.today()
    try:
        days = max(1, min(14, int(args.get("days") or 1)))
    except (TypeError, ValueError):
        days = 1
    start = datetime(first.year, first.month, first.day)
    end = start + timedelta(days=days)
    m = db.get(FamilyMember, user.family_member_id) if user.family_member_id else None
    evs = [(e, "family") for e in family_events_for(db, m.name if m else None, start, end)]
    evs += [(e, e.get("calendar") or "own") for e in await personal_events(db, user.id, start, end)]
    if not evs:
        span = first.strftime("%A %B ") + str(first.day) + (f" and the {days - 1} days after" if days > 1 else "")
        return f"Nothing on their calendar for {span}."
    evs.sort(key=lambda x: (x[0]["start"][:10], not x[0]["all_day"], x[0]["start"]))
    lines = []
    for e, src in evs:
        d = datetime.fromisoformat(e["start"])
        when = d.strftime("%a %b ") + str(d.day) + (" all day" if e["all_day"] else d.strftime(" %I:%M %p").replace(" 0", " "))
        lines.append(f"{when}: {e['title']} ({src})")
    return "; ".join(lines)


def leftover_tool(name: str, args: dict, db, source: str) -> str:
    import leftovers as lo
    from diary_chat import current_uid
    from models import Leftover, MealPlan
    from routers.chat import credited_person
    uid = current_uid()   # the person chatting (web login or their linked Telegram), else the chat's name
    asker = lo.who(db, db.get(User, uid)) if uid else credited_person(db, source)
    if name == "list_leftovers":
        rows = db.query(Leftover).filter(Leftover.status == "in").order_by(Leftover.good_until).all()
        if not rows:
            return "No leftovers in the fridge or freezer."
        return "\n".join(lo.line(l) + (f" (about {l.servings} servings)" if l.servings else "") for l in rows)
    if name == "save_leftovers":
        title, meal = (args.get("title") or "").strip(), None
        if not title:
            kind = (args.get("meal") or "dinner").strip().lower()
            meal = (db.query(MealPlan).filter(MealPlan.date == date.today(), MealPlan.meal_type == kind).first()
                    or db.query(MealPlan).filter(MealPlan.date == date.today() - timedelta(days=1),
                                                 MealPlan.meal_type == kind).first())
            if not meal:
                return f"There's no {kind} on the meal plan today. What are the leftovers?"
            title = meal.title
        try:
            days = int(args["days"]) if args.get("days") not in (None, "") else lo.default_days(db)
        except (TypeError, ValueError):
            days = lo.default_days(db)
        days = min(max(days, 0), 30)
        made_on = meal.date if meal else date.today()
        servings = args.get("servings")
        l = Leftover(title=title[:1].upper() + title[1:200], meal_plan_id=meal.id if meal else None,
                     recipe_id=meal.recipe_id if meal else None, meal_type=meal.meal_type if meal else None,
                     made_on=made_on, good_until=made_on + timedelta(days=days),
                     servings=int(servings) if str(servings or "").isdigit() and int(servings) > 0 else None,
                     created_by=asker or "Emerald")
        if args.get("frozen") in (True, "true", "True"):
            lo.freeze(l)
        db.add(l); db.commit()
        until = l.good_until.strftime("%A, %B %d").replace(" 0", " ")
        return (f"Saved the {l.title.lower()} as leftovers" + (", in the freezer" if l.frozen else "")
                + f": good until {until}. " + ("I'll remind the family in its last week." if l.frozen
                                               else "I'll remind the family each morning until it's eaten."))
    if name == "finish_leftover":
        what = (args.get("name") or "").strip().lower().removeprefix("the ").removeprefix("leftover ")
        rows = db.query(Leftover).filter(Leftover.status == "in").order_by(Leftover.good_until).all()
        hits = [l for l in rows if what and (what in l.title.lower() or l.title.lower() in what)]
        if not hits:
            return f"There are no leftovers called '{args.get('name')}'. " + (
                "In the fridge: " + ", ".join(l.title for l in rows) + "." if rows else "The fridge has no leftovers.")
        if len(hits) > 1 and len({h.title.lower() for h in hits}) > 1:
            return "Which one: " + ", ".join(h.title for h in hits) + "?"
        l, who = hits[0], asker or "Emerald"
        if args.get("some") in (True, "true", "True"):
            if l.servings and l.servings > 1:
                l.servings -= 1
                db.commit()
                return f"Took one serving off the {l.title.lower()}: about {l.servings} left."
            lo.finish(l, "eaten", who)
            db.commit()
            return f"That was the last of the {l.title.lower()}. Marked it eaten."
        status = (args.get("status") or "eaten").strip().lower()
        status = "tossed" if status.startswith(("toss", "thr", "bin", "trash", "discard")) else "eaten"
        lo.finish(l, status, who)
        db.commit()
        return f"Marked the {l.title.lower()} {status}."
    return f"Unknown tool: {name}"


async def wall_tool(name: str, args: dict, db, source: str) -> str:
    from routers import display
    from routers.chat import credited_person
    if name == "start_timer":
        try:
            minutes = float(args.get("minutes") or 0)
        except (TypeError, ValueError):
            return "How many minutes?"
        label = (args.get("label") or "").strip().capitalize() or "Timer"
        try:
            t = display.start_timer(db, label, int(round(minutes * 60)), credited_person(db, source) or "Emerald")
        except ValueError as e:
            return str(e)
        return f"Started a {_mins(t.seconds).replace('minutes', 'minute')} timer for {t.label}. It will chime on the kitchen wall."
    if name in ("list_timers", "stop_timer"):
        timers = display.active_timers(db)
        if name == "list_timers":
            if not timers:
                return "No kitchen timers are running."
            out = []
            for t in timers:
                d = display.timer_dict(t)
                out.append(f"{t.label}: " + ("done, waiting for someone to stop it" if d["done"] else
                                              f"{_mins(d['left'])} left" + (" (paused)" if d["paused"] else "")))
            return "; ".join(out)
        if not timers:
            return "No kitchen timers are running."
        word = (args.get("label") or "").strip().lower()
        pick = [t for t in timers if word and word in t.label.lower()] if word else timers
        if len(pick) != 1:
            names = ", ".join(t.label for t in timers)
            return f"Which timer? Running: {names}." if word or len(timers) > 1 else "No timer like that."
        db.delete(pick[0])
        db.commit()
        return f"Stopped the {pick[0].label} timer."
    if name == "add_countdown":
        day = _day(args.get("date"))
        if not day:
            return "Which day? Give the date as YYYY-MM-DD."
        try:
            c = display.add_countdown(db, args.get("title") or "", day, None, credited_person(db, source) or "Emerald")
        except ValueError as e:
            return str(e)
        return f"Added '{c.title}' to the wall: {(c.day - date.today()).days} days to go."
    if name == "chore_coins":
        from models import Reward, RewardRequest
        from routers.rewards import balance
        who = (args.get("person") or "").strip().lower()
        earners = [m for m in db.query(FamilyMember).order_by(FamilyMember.name).all()
                   if m.earns_coins and (not who or who in m.name.lower())]
        if who and not earners:
            m = next((m for m in db.query(FamilyMember).all() if who in m.name.lower()), None)
            return f"{m.name} doesn't collect coins." if m else f"There's nobody called {args.get('person')} on the chore chart."
        if not earners:
            return "Nobody collects coins yet. Turn on 'Collects coins' for a person on the Chores page."
        rewards = db.query(Reward).order_by(Reward.cost).all()
        names = {m.id: m.name for m in db.query(FamilyMember).all()}
        lines = []
        asked = {(q.member_id, q.reward_id) for q in db.query(RewardRequest).filter(RewardRequest.status == "waiting").all()}
        for m in earners:
            have = balance(db, m)
            line = f"{m.name}: {have} coin{'' if have == 1 else 's'}"
            mine = [r for r in rewards if (m.id, r.id) not in asked]
            if mine:
                can = [r.title for r in mine if r.cost <= have]
                nxt = next((r for r in mine if r.cost > have), None)
                if can:
                    line += f"; can afford: {', '.join(can)}"
                if nxt:
                    line += f"; {nxt.cost - have} more for {nxt.title}"
            lines.append(line)
        waiting = db.query(RewardRequest).filter(RewardRequest.status == "waiting").order_by(RewardRequest.created_at).all()
        waiting = [q for q in waiting if not who or who in (names.get(q.member_id) or "").lower()]
        if waiting:
            lines.append("Waiting for a grown-up (answer on the Chores page): "
                         + "; ".join(f"{names.get(q.member_id)} asked for {q.title} ({q.cost} coins)" for q in waiting))
        if not who:
            lines.append("Shop: " + ("; ".join(f"{r.title} {r.cost}" for r in rewards) if rewards else "empty"))
        return "\n".join(lines)

    if name == "memory_verses":
        from datetime import date as _date
        from models import MemoryVerse
        from routers.memory import LEARNED_DAYS, week
        who = (args.get("person") or "").strip().lower()
        today = _date.today()
        lines = []
        w = week(db)
        if w and not who:
            lines.append(f"Verse of the week: {w['reference']} ({w['version']}): {w['text']}")
        for m in db.query(FamilyMember).order_by(FamilyMember.name).all():
            if who and who not in m.name.lower():
                continue
            vs = db.query(MemoryVerse).filter(MemoryVerse.member_id == m.id).all()
            if not vs:
                if who:
                    lines.append(f"{m.name} isn't learning any verses yet.")
                continue
            due = [v.reference for v in vs if v.due <= today]
            learned = sum(1 for v in vs if (v.interval_days or 0) >= LEARNED_DAYS)
            lines.append(f"{m.name}: {len(vs)} verse{'' if len(vs) == 1 else 's'}, {learned} learned, "
                         + (f"to practise today: {', '.join(due)}" if due else "nothing due today"))
        return "\n".join(lines) or "Nobody is learning memory verses yet. They're added on the Verses page."

    if name == "countdowns":
        import countdowns as cd
        what = (args.get("what") or "").strip().lower()
        if not what:
            items = cd.upcoming(db, holidays=display.config(db)["holidays"])
            return "; ".join(cd.say(i) for i in items[:12]) or "Nothing in the next 60 days."
        items = cd.upcoming(db, holidays=True, window=400)
        words = [w for w in what.replace("'s", "").split() if len(w) > 2 and w not in ("birthday", "until", "the", "day")]
        hits = [i for i in items if what in i["title"].lower()
                or (words and all(w in (i["title"] + " " + i.get("member", "")).lower() for w in words))]
        if not hits and "birthday" in what:
            hits = [i for i in items if i["kind"] == "birthday" and any(w in i["title"].lower() for w in words)]
        if not hits:
            return f"I don't have '{args.get('what')}' as a countdown, birthday or holiday. Today is {date.today().isoformat()}."
        return "; ".join(cd.say(i) for i in hits[:3])
    if name == "my_calendar":
        return await my_calendar(args, db)
    if name == "weather_now":
        import weather
        w = weather.for_wall(db)
        if not w["configured"]:
            return "The weather isn't set up yet (Settings, Kitchen display)."
        r = w["reading"]
        if not r:
            return "No weather reading yet; the internet may be down."
        deg = "°F" if w["units"] == "f" else "°C"
        cur, today = r["current"], r["today"]
        out = f"{cur['temp']}{deg} and {cur['label'].lower()} now; today {today['label'].lower()}, high {today['high']}{deg}, low {today['low']}{deg}"
        if today.get("rain_chance") is not None:
            out += f", {today['rain_chance']}% chance of rain"
        if w["stale"]:
            out += f" (last reading at {r['fetched_at'][:16]} UTC; the internet may be down)"
        return out + "."
    return "Unknown tool"
