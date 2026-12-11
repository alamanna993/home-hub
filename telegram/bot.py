import os
import logging
import httpx
from dotenv import load_dotenv
from telegram import Update, InlineKeyboardButton, InlineKeyboardMarkup
from telegram.constants import ParseMode, ChatAction
from telegram.ext import (Application, CallbackQueryHandler, CommandHandler, MessageHandler,
                          ContextTypes, filters)

load_dotenv()
logging.basicConfig(level=logging.INFO)
# httpx logs the full request URL at INFO, which writes the bot token in plaintext
# on every 10s poll (75MB of log and a leaked secret). Warnings and errors still show.
logging.getLogger("httpx").setLevel(logging.WARNING)
logger = logging.getLogger("homehub-telegram")

TELEGRAM_BOT_TOKEN = os.getenv("TELEGRAM_BOT_TOKEN", "")
BACKEND_URL = os.getenv("BACKEND_URL", "http://backend:8000")
INTERNAL_API_KEY = os.getenv("INTERNAL_API_KEY", "")
ALLOWED_CHAT_IDS: set[int] = set()


def parse_chat_ids(raw: str) -> set[int]:
    ids = set()
    for part in raw.split(","):
        part = part.strip()
        if part.lstrip("-").isdigit():
            ids.add(int(part))
    return ids


def fetch_runtime_settings() -> dict:
    """Fetch bot config saved via the web UI (setup wizard / Settings page)."""
    r = httpx.get(
        f"{BACKEND_URL}/settings/runtime",
        headers={"X-API-Key": INTERNAL_API_KEY} if INTERNAL_API_KEY else {},
        timeout=10.0,
    )
    r.raise_for_status()
    return r.json()


async def call_backend(path: str, method: str = "GET", json: dict = None, files: dict = None, data: dict = None) -> dict:
    headers = {"X-API-Key": INTERNAL_API_KEY} if INTERNAL_API_KEY else {}
    async with httpx.AsyncClient(timeout=300.0, headers=headers) as client:
        if method == "PATCH":
            r = await client.patch(f"{BACKEND_URL}{path}", json=json)
        elif method == "POST":
            if files is not None:
                r = await client.post(f"{BACKEND_URL}{path}", files=files, data=data)
            else:
                r = await client.post(f"{BACKEND_URL}{path}", json=json)
        else:
            r = await client.get(f"{BACKEND_URL}{path}")
        r.raise_for_status()
        return r.json()


def authorized(update: Update) -> bool:
    if not ALLOWED_CHAT_IDS:
        return True
    return update.effective_chat is not None and update.effective_chat.id in ALLOWED_CHAT_IDS


def item_text(item: dict) -> str:
    loc = item.get("location")
    loc_str = "Unknown"
    if loc:
        loc_str = loc["name"]
        if loc.get("sublocation"):
            loc_str += f" — {loc['sublocation']}"
    cat = item.get("category")
    icon = cat["icon"] if cat and cat.get("icon") else "📦"
    qty = f"{item.get('quantity', '—')} {item.get('unit') or ''}".strip()
    lines = [f"{icon} *{item['name']}*", f"📍 {loc_str}", f"📦 Qty: {qty}"]
    if item.get("notes"):
        lines.append(f"💬 {item['notes']}")
    if item.get("is_low_stock"):
        lines.append("⚠️ Running low!")
    return "\n".join(lines)


async def start_cmd(update: Update, context: ContextTypes.DEFAULT_TYPE):
    if not authorized(update):
        return
    await update.message.reply_text(
        "💎 *Emerald* — your HomeHub assistant\n"
        "Ask me about your home in plain language:\n\n"
        "• where is my drill?\n"
        "• added 2 boxes of pasta to pantry\n"
        "• we're out of milk\n"
        "• what can I make for dinner tonight?\n"
        "• put eggs on the shopping list\n"
        "• save this recipe: … (or just send a recipe link)\n"
        "• send a photo of a recipe card, a receipt or a shelf\n\n"
        "After I change something there's an ↩️ Undo button.\n"
        "Commands: /stats /lowstock /find <name> /help\n\n"
        f"(This chat ID: `{update.effective_chat.id}`)",
        parse_mode=ParseMode.MARKDOWN,
    )


async def stats_cmd(update: Update, context: ContextTypes.DEFAULT_TYPE):
    if not authorized(update):
        return
    try:
        data = await call_backend("/items/stats")
        lines = [
            "📊 *Inventory Stats*",
            f"📦 Total items: {data['total_items']}",
            f"⚠️ Low stock: {data['low_stock_count']}",
        ]
        cats = [c for c in data["by_category"] if c["count"] > 0]
        if cats:
            lines.append("")
            lines += [f"{c['icon'] or '•'} {c['name']}: {c['count']}" for c in cats]
        await update.message.reply_text("\n".join(lines), parse_mode=ParseMode.MARKDOWN)
    except Exception as e:
        await update.message.reply_text(f"❌ Error: {e}")


async def lowstock_cmd(update: Update, context: ContextTypes.DEFAULT_TYPE):
    if not authorized(update):
        return
    try:
        items = await call_backend("/items/?low_stock_only=true")
        if not items:
            await update.message.reply_text("✅ Nothing is running low right now.")
            return
        lines = ["⚠️ *Running Low*"]
        for item in items:
            qty = f"{item.get('quantity', 0)} {item.get('unit') or ''}".strip()
            loc = item.get("location")
            lines.append(f"• {item['name']} — {qty} left ({loc['name'] if loc else '?'})")
        await update.message.reply_text("\n".join(lines), parse_mode=ParseMode.MARKDOWN)
    except Exception as e:
        await update.message.reply_text(f"❌ Error: {e}")


async def find_cmd(update: Update, context: ContextTypes.DEFAULT_TYPE):
    if not authorized(update):
        return
    name = " ".join(context.args) if context.args else ""
    if not name:
        await update.message.reply_text("Usage: /find <item name>")
        return
    try:
        items = await call_backend(f"/items/?search={name}")
        if not items:
            await update.message.reply_text(f"❌ Couldn't find *{name}* in the inventory.", parse_mode=ParseMode.MARKDOWN)
        else:
            await update.message.reply_text(item_text(items[0]), parse_mode=ParseMode.MARKDOWN)
    except Exception as e:
        await update.message.reply_text(f"❌ Error: {e}")


def chat_source(update: Update) -> str:
    return f"telegram:{update.effective_user.first_name if update.effective_user else 'unknown'}"


def pending_keyboard(pending: dict | None, changes: dict | None = None) -> InlineKeyboardMarkup | None:
    """Tappable buttons: location choices for a 'where should I put that?' question, and Undo for a change."""
    rows = []
    options = (pending or {}).get("options") or []
    if options:
        # callback_data is capped at 64 bytes — send the option index, not the name
        buttons = [InlineKeyboardButton(opt, callback_data=f"clarify|{pending['id']}|{i}")
                   for i, opt in enumerate(options)]
        rows = [buttons[i:i + 2] for i in range(0, len(buttons), 2)]
    if changes and changes.get("id") and not changes.get("undone"):
        rows.append([InlineKeyboardButton("↩️ Undo", callback_data=f"undo|{changes['id']}")])
    return InlineKeyboardMarkup(rows) if rows else None


async def send_result(message, result: dict) -> None:
    """Send Emerald's reply (with its buttons), falling back to plain text if Markdown trips."""
    reply = (result.get("reply") or "Sorry, I didn't understand that.").replace("**", "*")  # Telegram bold is *x*
    keyboard = pending_keyboard(result.get("pending"), result.get("changes"))
    try:
        await message.reply_text(reply, parse_mode=ParseMode.MARKDOWN, reply_markup=keyboard)
    except Exception:
        await message.reply_text(reply, reply_markup=keyboard)


async def on_message(update: Update, context: ContextTypes.DEFAULT_TYPE):
    if not authorized(update) or not update.message or not update.message.text:
        return
    await update.effective_chat.send_action(ChatAction.TYPING)
    try:
        result = await call_backend("/chat/", "POST", {
            "message": update.message.text,
            "source": chat_source(update),
            "chat_id": update.effective_chat.id,   # lets Emerald find your private food diary once you have linked this chat
        })
        await send_result(update.message, result)
    except Exception as e:
        await update.message.reply_text(f"❌ Something went wrong: {e}")


async def on_photo(update: Update, context: ContextTypes.DEFAULT_TYPE):
    """A photo of a recipe card, a receipt or a shelf: Emerald reads it."""
    if not authorized(update) or not update.message or not update.message.photo:
        return
    await update.effective_chat.send_action(ChatAction.TYPING)
    try:
        tg_file = await update.message.photo[-1].get_file()   # the largest size
        blob = bytes(await tg_file.download_as_bytearray())
        result = await call_backend("/chat/photo", "POST",
                                    files={"file": ("photo.jpg", blob, "image/jpeg")},
                                    data={"message": update.message.caption or "", "source": chat_source(update),
                                          "chat_id": str(update.effective_chat.id)})
        await send_result(update.message, result)
    except Exception as e:
        await update.message.reply_text(f"❌ I couldn't read that photo: {e}")


async def on_clarify_button(update: Update, context: ContextTypes.DEFAULT_TYPE):
    if not authorized(update):
        return
    query = update.callback_query
    await query.answer()
    try:
        _, pending_id, index = query.data.split("|", 2)
        result = await call_backend("/chat/clarify", "POST", {
            "source": chat_source(update),
            "pending_id": pending_id,
            "choice_index": int(index),
        })
        reply = result.get("reply", "Done.").replace("**", "*")
        # A "No" can come back with a fresh question (location buttons), and a change can be undone — show both
        keyboard = pending_keyboard(result.get("pending"), result.get("changes"))
        # Keep the original summary, append the outcome, swap the buttons
        original = query.message.text if query.message else ""
        combined = f"{original}\n{reply}" if original else reply
        try:
            await query.edit_message_text(combined, parse_mode=ParseMode.MARKDOWN, reply_markup=keyboard)
        except Exception:
            await query.edit_message_text(combined, reply_markup=keyboard)
    except Exception as e:
        try:
            await query.edit_message_text(f"❌ Something went wrong: {e}")
        except Exception:
            pass


async def on_undo_button(update: Update, context: ContextTypes.DEFAULT_TYPE):
    if not authorized(update):
        return
    query = update.callback_query
    await query.answer()
    try:
        change_id = int(query.data.split("|", 1)[1])
        result = await call_backend(f"/chat/undo/{change_id}?chat_id={update.effective_chat.id}", "POST", json={})
        original = query.message.text if query.message else ""
        combined = f"{original}\n\n{result.get('reply', '↩️ Undone.')}".replace("**", "*")
        try:
            await query.edit_message_text(combined, parse_mode=ParseMode.MARKDOWN)
        except Exception:
            await query.edit_message_text(combined)
    except httpx.HTTPStatusError as e:
        detail = ""
        try:
            detail = e.response.json().get("detail", "")
        except Exception:
            pass
        await query.message.reply_text(f"❌ {detail or 'I could not undo that.'}")
    except Exception as e:
        await query.message.reply_text(f"❌ Something went wrong: {e}")


async def on_leftover_button(update: Update, context: ContextTypes.DEFAULT_TYPE):
    """'✓ Ate the chili' / '🗑 Tossed it' under the morning message: mark it, then take that row off the buttons."""
    if not authorized(update):
        return
    query = update.callback_query
    try:
        _, lid, status = query.data.split("|", 2)
        if status not in ("eaten", "tossed"):
            raise ValueError(status)
        who = update.effective_user.first_name if update.effective_user else None
        left = await call_backend(f"/leftovers/{int(lid)}", "PATCH", json={"status": status, "by": who})
        title = left.get("title", "that")
        if left.get("status") == status and left.get("finished_by") not in (None, who):
            note = f"{left['finished_by']} already marked the {title.lower()} {status}."
        else:
            note = f"Marked the {title.lower()} {status}." + (f" Thanks, {who}!" if who and status == "eaten" else "")
        await query.answer(note)
    except httpx.HTTPStatusError as e:
        await query.answer("That leftover isn't on the list anymore." if e.response.status_code == 404
                           else "I couldn't mark that. Try the app.")
    except Exception:  # noqa: BLE001
        await query.answer("I couldn't mark that. Try the app.")
        return
    # Take this leftover's row off the buttons; the rest stay for the others
    markup = query.message.reply_markup if query.message else None
    if markup:
        rows = [row for row in markup.inline_keyboard
                if not any((b.callback_data or "").startswith(f"left|{lid}|") for b in row)]
        try:
            await query.edit_message_reply_markup(InlineKeyboardMarkup(rows) if rows else None)
        except Exception:  # noqa: BLE001 — an unchanged keyboard or an old message: the mark still counted
            pass


def main():
    import time

    token = TELEGRAM_BOT_TOKEN
    ALLOWED_CHAT_IDS.update(parse_chat_ids(os.getenv("TELEGRAM_ALLOWED_CHAT_IDS", "")))

    # No token in env? Wait for one to be saved via the web setup wizard / Settings page.
    while not token:
        try:
            runtime = fetch_runtime_settings()
            token = runtime.get("telegram_bot_token", "")
            if not ALLOWED_CHAT_IDS:
                ALLOWED_CHAT_IDS.update(parse_chat_ids(runtime.get("telegram_allowed_chat_ids", "")))
        except Exception as e:
            logger.info(f"Backend not ready yet ({e})")
        if not token:
            logger.info("No Telegram token yet — set one in the web UI (Settings or setup wizard). Checking again in 30s.")
            time.sleep(30)

    if not ALLOWED_CHAT_IDS:
        try:
            ALLOWED_CHAT_IDS.update(parse_chat_ids(fetch_runtime_settings().get("telegram_allowed_chat_ids", "")))
        except Exception:
            pass
    if not ALLOWED_CHAT_IDS:
        logger.warning("No allowed chat IDs configured — the bot will answer ANY chat. "
                       "Send /start to the bot to see your chat ID, then save it in Settings.")

    app = Application.builder().token(token).build()
    app.add_handler(CommandHandler(["start", "help"], start_cmd))
    app.add_handler(CommandHandler("stats", stats_cmd))
    app.add_handler(CommandHandler("lowstock", lowstock_cmd))
    app.add_handler(CommandHandler("find", find_cmd))
    app.add_handler(CallbackQueryHandler(on_clarify_button, pattern=r"^clarify\|"))
    app.add_handler(CallbackQueryHandler(on_undo_button, pattern=r"^undo\|"))
    app.add_handler(CallbackQueryHandler(on_leftover_button, pattern=r"^left\|"))
    app.add_handler(MessageHandler(filters.PHOTO, on_photo))
    app.add_handler(MessageHandler(filters.TEXT & ~filters.COMMAND, on_message))
    logger.info("HomeHub Telegram bot starting (polling)...")
    app.run_polling(allowed_updates=Update.ALL_TYPES)


if __name__ == "__main__":
    main()
