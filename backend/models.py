from datetime import datetime
from sqlalchemy import Column, Integer, String, Float, DateTime, Date, ForeignKey, Text, Boolean, JSON
from sqlalchemy.orm import relationship
from database import Base


class Location(Base):
    __tablename__ = "locations"

    id = Column(Integer, primary_key=True)
    name = Column(String(100), nullable=False)          # this level only: "Office", "Bookshelf", "Third shelf up"
    # Locations nest to any depth: Office › Bookshelf › Right side › Third shelf up.
    # A location with no parent is a room.
    parent_id = Column(Integer, ForeignKey("locations.id"), nullable=True)
    sublocation = Column(String(100), nullable=True)    # legacy flat "spot" — folded into the tree on upgrade
    icon = Column(String(50), nullable=True)            # emoji shown on the Locations page
    description = Column(Text, nullable=True)
    created_at = Column(DateTime, default=datetime.utcnow)

    items = relationship("Item", back_populates="location")
    parent = relationship("Location", remote_side=[id], backref="children")


class Category(Base):
    __tablename__ = "categories"

    id = Column(Integer, primary_key=True)
    name = Column(String(100), nullable=False)          # e.g. "Groceries", "Electronics"
    icon = Column(String(50), nullable=True)            # emoji or icon name
    color = Column(String(20), nullable=True)           # hex color for dashboard

    items = relationship("Item", back_populates="category")


class Item(Base):
    __tablename__ = "items"

    id = Column(Integer, primary_key=True)
    name = Column(String(200), nullable=False)
    description = Column(Text, nullable=True)
    quantity = Column(Float, nullable=True, default=1)
    unit = Column(String(50), nullable=True)            # e.g. "bottles", "boxes", "lbs"
    author = Column(String(200), nullable=True)         # for books / media
    track_stock = Column(Boolean, default=False)        # groceries auto-track; others opt in
    track_off = Column(Boolean, default=False)          # family switched tracking off (even for a consumable)
    low_stock_threshold = Column(Float, nullable=True)  # alert when at/below this (default 0 = alert when out)
    location_id = Column(Integer, ForeignKey("locations.id"), nullable=True)
    category_id = Column(Integer, ForeignKey("categories.id"), nullable=True)
    image_url = Column(String(500), nullable=True)
    notes = Column(Text, nullable=True)
    expiration_date = Column(Date, nullable=True)       # for food — created_at is the entry date
    canned = Column(Boolean, default=False)             # cans and jars: warned about 3 months before the date
    # The opened package: "1 package of bagels, 1 bagel left" / "1 tub, a quarter left".
    # With pack_unit set, open_amount counts those units; without it, open_amount is a
    # fraction (0–1) of the package. NULL open_amount = nothing open (all packages full).
    pack_size = Column(Float, nullable=True)            # units in a full package, e.g. 6
    pack_unit = Column(String(50), nullable=True)       # e.g. "bagel"
    open_amount = Column(Float, nullable=True)
    created_at = Column(DateTime, default=datetime.utcnow)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)

    location = relationship("Location", back_populates="items")
    category = relationship("Category", back_populates="items")


class AuditLog(Base):
    __tablename__ = "audit_log"

    id = Column(Integer, primary_key=True)
    action = Column(String(50), nullable=False)         # "created", "updated", "deleted"
    item_name = Column(String(200))
    changed_by = Column(String(100), default="dashboard")  # "discord", "dashboard"
    details = Column(Text)
    created_at = Column(DateTime, default=datetime.utcnow)


class User(Base):
    __tablename__ = "users"

    id = Column(Integer, primary_key=True)
    username = Column(String(100), unique=True, nullable=False)
    hashed_password = Column(String(200), nullable=False)
    role = Column(String(20), default="admin")          # admin | member (member can't touch settings)
    bible_version = Column(String(10), nullable=True)   # this person's Bible version (verse of the day, Emerald)
    email = Column(String(200), nullable=True, unique=True)   # their Cloudflare sign-in email, linked by an admin
    totp_secret = Column(String(300), nullable=True)          # authenticator key, encrypted (see mfa.py)
    totp_enabled_at = Column(DateTime, nullable=True)         # 2FA is on once they've confirmed a code
    must_change_password = Column(Boolean, default=False)     # an admin set a temporary password
    family_member_id = Column(Integer, ForeignKey("family_members.id", ondelete="SET NULL"), nullable=True, unique=True)
    account_kind = Column(String(10), default="person")       # person | service (a shared screen: no diary)
    theme_choice = Column(String(60), nullable=True)          # their own theme: None = the family's, 'plain', 'christmas:nativity'
    created_at = Column(DateTime, default=datetime.utcnow)


class RecoveryCode(Base):
    """One-time codes for signing in when the phone with the authenticator app is lost."""
    __tablename__ = "user_recovery_codes"

    id = Column(Integer, primary_key=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    code_hash = Column(String(64), nullable=False)
    used_at = Column(DateTime, nullable=True)
    created_at = Column(DateTime, default=datetime.utcnow)


class CfPendingEmail(Base):
    """Someone got through the Cloudflare sign-in but their email isn't linked to a HomeHub login yet."""
    __tablename__ = "cf_pending_emails"

    id = Column(Integer, primary_key=True)
    email = Column(String(200), nullable=False, unique=True)
    first_seen = Column(DateTime, default=datetime.utcnow)
    last_seen = Column(DateTime, default=datetime.utcnow)
    visits = Column(Integer, default=1)


class LoginSession(Base):
    """One signed-in device. Tokens carry its id, so it can be signed out from Settings,
    and its expiry slides forward while the device keeps being used (all times UTC)."""
    __tablename__ = "login_sessions"

    id = Column(Integer, primary_key=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    secret_hash = Column(String(64), nullable=False)    # sha256 of the cookie secret
    device = Column(String(100))                         # "iPhone · Safari"
    created_at = Column(DateTime, default=datetime.utcnow)
    last_used_at = Column(DateTime, default=datetime.utcnow)
    expires_at = Column(DateTime, nullable=False)
    revoked_at = Column(DateTime, nullable=True)


class FamilyMember(Base):
    __tablename__ = "family_members"

    id = Column(Integer, primary_key=True)
    name = Column(String(100), unique=True, nullable=False)
    icon = Column(String(50), nullable=True)            # emoji avatar
    color = Column(String(20), nullable=True)
    photo_url = Column(String(500), nullable=True)      # '/media/<name>.jpg'
    birthday = Column(Date, nullable=True)              # for the wall's birthday countdowns
    earns_coins = Column(Boolean, default=False)        # chores pay this person coins for the reward shop
    created_at = Column(DateTime, default=datetime.utcnow)


class Setting(Base):
    __tablename__ = "settings"

    key = Column(String(100), primary_key=True)
    value = Column(Text, nullable=True)
    description = Column(String(300), nullable=True)


class CalendarEvent(Base):
    __tablename__ = "calendar_events"

    id = Column(Integer, primary_key=True)
    title = Column(String(200), nullable=False)
    description = Column(Text, nullable=True)
    start = Column(DateTime, nullable=False)
    end = Column(DateTime, nullable=True)
    all_day = Column(Boolean, default=False)
    color = Column(String(20), nullable=True)           # hex color for the dashboard
    created_by = Column(String(100), default="dashboard")
    ms_id = Column(String(300), nullable=True)          # Outlook event id when two-way synced
    people = Column(JSON, nullable=True)                # chore-chart names in it; empty = everyone
    created_at = Column(DateTime, default=datetime.utcnow)


class MealPlan(Base):
    __tablename__ = "meal_plans"

    id = Column(Integer, primary_key=True)
    date = Column(Date, nullable=False)
    meal_type = Column(String(20), nullable=False, default="dinner")  # breakfast | lunch | dinner | snack
    title = Column(String(200), nullable=False)
    notes = Column(Text, nullable=True)
    recipe_id = Column(Integer, ForeignKey("recipes.id", ondelete="SET NULL"), nullable=True)
    # One serving's estimate for a plan with no recipe: {"key", "kcal", "protein", "carbs", "fat"} or {"key", "skip": true}
    nutrition = Column(JSON, nullable=True)
    created_at = Column(DateTime, default=datetime.utcnow)


class Recipe(Base):
    __tablename__ = "recipes"

    id = Column(Integer, primary_key=True)
    title = Column(String(200), nullable=False)
    description = Column(Text, nullable=True)
    servings = Column(String(50), nullable=True)         # free text: "4", "6–8", "1 loaf"
    prep_minutes = Column(Integer, nullable=True)
    cook_minutes = Column(Integer, nullable=True)
    ingredients = Column(JSON, nullable=False, default=list)  # one line each: "2 cups flour"
    steps = Column(JSON, nullable=False, default=list)        # one instruction each, in order
    tags = Column(JSON, nullable=False, default=list)
    cuisine = Column(String(100), nullable=True)
    source_url = Column(String(1000), nullable=True)
    image_url = Column(String(1000), nullable=True)
    image_source = Column(String(20), nullable=True)     # 'photo' (family's own), 'web' (from a link), 'ai' (drawn by Emerald)
    image_credit_url = Column(String(1000), nullable=True)  # the web page a found photo came from
    card_image_url = Column(String(1000), nullable=True) # the recipe card / cookbook page it was read from
    notes = Column(Text, nullable=True)
    favorite = Column(Boolean, default=False)
    created_by = Column(String(100), default="dashboard")
    created_at = Column(DateTime, default=datetime.utcnow)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)
    deleted_at = Column(DateTime, nullable=True)         # soft delete — restorable for 30 days
    # One serving's estimate, for the food diaries: {"key" (what it was worked out from), "kcal", "protein", ...}
    nutrition = Column(JSON, nullable=True)


class Chore(Base):
    __tablename__ = "chores"

    id = Column(Integer, primary_key=True)
    title = Column(String(200), nullable=False)
    description = Column(Text, nullable=True)
    icon = Column(String(50), nullable=True)            # emoji shown on chore chart & calendar
    assigned_to = Column(String(100), nullable=True)    # family member name
    frequency = Column(String(20), default="weekly")    # once | daily | weekly | biweekly | monthly
    day_of_week = Column(Integer, nullable=True)        # 0=Monday .. 6=Sunday, for weekly chores
    override_assigned_to = Column(String(100), nullable=True)  # temp assignee ("just this week")
    override_until = Column(Date, nullable=True)        # exclusive end — start of the next period
    part = Column(String(20), default="anytime")        # morning | after_school | evening | anytime
    steps = Column(JSON, nullable=True)                 # optional checklist: ["Pillow on top", ...]
    steps_done = Column(JSON, nullable=True)            # {"since": period start ISO, "done": [step indexes]}
    rotation = Column(JSON, nullable=True)              # take turns: names, one per period in order
    coins = Column(Integer, default=0)                  # paid to whoever does it (if they earn coins)
    habit = Column(Boolean, default=False)              # keeps a streak
    created_at = Column(DateTime, default=datetime.utcnow)

    completions = relationship("ChoreCompletion", back_populates="chore", cascade="all, delete-orphan")


class ChoreCompletion(Base):
    __tablename__ = "chore_completions"

    id = Column(Integer, primary_key=True)
    chore_id = Column(Integer, ForeignKey("chores.id"), nullable=False)
    completed_by = Column(String(100), nullable=True)
    completed_at = Column(DateTime, default=datetime.utcnow)
    coins = Column(Integer, default=0)                  # paid for this check-off; undoing it takes them back

    chore = relationship("Chore", back_populates="completions")


class Reward(Base):
    """Something in the family reward shop, bought with chore coins."""
    __tablename__ = "rewards"

    id = Column(Integer, primary_key=True)
    title = Column(String(120), nullable=False)
    icon = Column(String(50), nullable=True)
    cost = Column(Integer, nullable=False)
    created_at = Column(DateTime, default=datetime.utcnow)


class RewardRequest(Base):
    """A kid asked for a reward. The coins are held until a grown-up says yes (kept) or no (given back)."""
    __tablename__ = "reward_requests"

    id = Column(Integer, primary_key=True)
    member_id = Column(Integer, ForeignKey("family_members.id", ondelete="CASCADE"), nullable=False)
    reward_id = Column(Integer, ForeignKey("rewards.id", ondelete="SET NULL"), nullable=True)
    title = Column(String(120), nullable=False)          # as it was when asked
    icon = Column(String(50), nullable=True)
    cost = Column(Integer, nullable=False)
    status = Column(String(10), default="waiting")       # waiting | yes | no
    decided_by = Column(String(100), nullable=True)
    decided_at = Column(DateTime, nullable=True)
    created_at = Column(DateTime, default=datetime.utcnow)


class CoinEntry(Base):
    """Coins that aren't from a chore: held for a reward request, or given/taken by a grown-up."""
    __tablename__ = "coin_entries"

    id = Column(Integer, primary_key=True)
    member_id = Column(Integer, ForeignKey("family_members.id", ondelete="CASCADE"), nullable=False)
    amount = Column(Integer, nullable=False)
    reason = Column(String(200), nullable=True)
    request_id = Column(Integer, ForeignKey("reward_requests.id", ondelete="CASCADE"), nullable=True)
    created_by = Column(String(100), nullable=True)
    created_at = Column(DateTime, default=datetime.utcnow)


class ShoppingItem(Base):
    """One line on the shared shopping list. Checked lines stay until 'Done shopping'."""
    __tablename__ = "shopping_items"

    id = Column(Integer, primary_key=True)
    name = Column(String(200), nullable=False)
    amount = Column(String(100), nullable=True)         # free text: "2", "1 gallon"
    note = Column(Text, nullable=True)
    source = Column(String(20), default="manual")       # manual | low_stock | recipe | emerald
    item_id = Column(Integer, ForeignKey("items.id", ondelete="SET NULL"), nullable=True)
    recipe_id = Column(Integer, ForeignKey("recipes.id", ondelete="SET NULL"), nullable=True)
    checked_at = Column(DateTime, nullable=True)        # in the cart
    added_by = Column(String(100), default="dashboard")
    created_at = Column(DateTime, default=datetime.utcnow)


class ChatMessage(Base):
    """Emerald's conversation memory: one thread per source ('dashboard:alex', 'telegram:Mom')."""
    __tablename__ = "chat_messages"

    id = Column(Integer, primary_key=True)
    source = Column(String(100), nullable=False, index=True)
    role = Column(String(10), nullable=False)            # user | emerald
    text = Column(Text, nullable=False)
    meta = Column(JSON, nullable=True)                   # brain, pending question, recipe/change cards
    created_at = Column(DateTime, default=datetime.utcnow, index=True)


class ChangeSet(Base):
    """Everything one Emerald request changed, so it can be undone as a unit."""
    __tablename__ = "changesets"

    id = Column(Integer, primary_key=True)
    source = Column(String(100))
    label = Column(String(200))                          # the request, shortened
    created_at = Column(DateTime, default=datetime.utcnow)
    undone_at = Column(DateTime, nullable=True)


class ChangeRow(Base):
    __tablename__ = "change_rows"

    id = Column(Integer, primary_key=True)               # order of changes within the set
    changeset_id = Column(Integer, ForeignKey("changesets.id", ondelete="CASCADE"), nullable=False, index=True)
    op = Column(String(10), nullable=False)              # create | update | delete
    table_name = Column(String(50), nullable=False)
    pk = Column(Integer, nullable=False)
    before = Column(JSON, nullable=True)                 # update: old values of what changed; delete: the whole row
    after = Column(JSON, nullable=True)                  # create: the whole row; update: new values of what changed


# ---------------------------------------------------------------------------
# Food diary: private to each person. Every row belongs to one user, and the
# routes never read across users (not even for admins).
class DiaryProfile(Base):
    __tablename__ = "diary_profiles"

    id = Column(Integer, primary_key=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, unique=True)
    sex = Column(String(10))                        # male | female | other
    birth_year = Column(Integer)
    height_cm = Column(Float)
    activity = Column(String(20), default="light")  # sedentary | light | moderate | active | very
    goal = Column(String(10), default="maintain")   # lose | maintain | gain
    goal_weight_kg = Column(Float, nullable=True)
    pace_kg_week = Column(Float, default=0.5)
    kcal_target = Column(Integer)
    protein_g = Column(Integer)
    carbs_g = Column(Integer)
    fat_g = Column(Integer)
    water_ml = Column(Integer, default=2000)
    units = Column(String(10), default="us")        # how amounts are shown: metric | us
    fasting_plan = Column(String(10), nullable=True)   # "16:8" and so on
    chat_name = Column(String(100), nullable=True)  # the name Emerald/Telegram knows this person by
    telegram_chat_id = Column(String(50), nullable=True)
    reminders = Column(Boolean, default=True)
    family_meals = Column(Boolean, default=True)    # the household meal plan's meals go into this diary
    family_meals_since = Column(Date, nullable=True)  # only plans from this day on (no backfilling history)
    created_at = Column(DateTime, default=datetime.utcnow)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)


class DiaryPlanSync(Base):
    """A household meal plan entry already handled for one person's diary: added, or skipped because they had
    logged that meal themselves. Removing the diary entry leaves this row, so the meal isn't added back."""
    __tablename__ = "diary_plan_sync"

    id = Column(Integer, primary_key=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    meal_plan_id = Column(Integer, ForeignKey("meal_plans.id", ondelete="CASCADE"), nullable=False, index=True)
    outcome = Column(String(10), default="added")   # added | skipped
    created_at = Column(DateTime, default=datetime.utcnow)


class FoodEntry(Base):
    __tablename__ = "diary_entries"

    id = Column(Integer, primary_key=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    day = Column(Date, nullable=False, index=True)
    meal = Column(String(12), default="snack")      # breakfast | lunch | dinner | snack
    name = Column(String(200), nullable=False)
    amount = Column(String(100), nullable=True)     # "1 cup", "2 slices": one serving
    servings = Column(Float, default=1.0)            # how many of that amount; kcal and macros are the totals
    kcal = Column(Float, default=0)
    protein = Column(Float, default=0)
    carbs = Column(Float, default=0)
    fat = Column(Float, default=0)
    fiber = Column(Float, nullable=True)
    sugar = Column(Float, nullable=True)
    source = Column(String(12), default="manual")   # manual | photo | ai | search | barcode | saved | plan
    photo_url = Column(String(500), nullable=True)
    meal_plan_id = Column(Integer, ForeignKey("meal_plans.id", ondelete="SET NULL"), nullable=True)  # source "plan"
    created_at = Column(DateTime, default=datetime.utcnow)


class WaterEntry(Base):
    __tablename__ = "diary_water"

    id = Column(Integer, primary_key=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    day = Column(Date, nullable=False, index=True)
    ml = Column(Integer, nullable=False)
    created_at = Column(DateTime, default=datetime.utcnow)


class WeightEntry(Base):
    __tablename__ = "diary_weights"

    id = Column(Integer, primary_key=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    day = Column(Date, nullable=False, index=True)
    kg = Column(Float, nullable=False)
    created_at = Column(DateTime, default=datetime.utcnow)


class FastingSession(Base):
    """One fast, from the last bite to the first (times UTC). ended_at is empty while it is running."""
    __tablename__ = "diary_fasts"

    id = Column(Integer, primary_key=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    started_at = Column(DateTime, nullable=False)
    ended_at = Column(DateTime, nullable=True)
    plan = Column(String(10), nullable=True)        # "16:8", or "custom"
    target_hours = Column(Float, nullable=False)


class WorkoutEntry(Base):
    """A workout in someone's private diary. Its calories count against what they ate that day."""
    __tablename__ = "diary_workouts"

    id = Column(Integer, primary_key=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    day = Column(Date, nullable=False, index=True)
    activity = Column(String(40), nullable=True)     # a key in workouts.ACTIVITIES; null for the person's own
    custom_id = Column(Integer, ForeignKey("diary_custom_workouts.id", ondelete="SET NULL"), nullable=True)
    name = Column(String(200), nullable=False)
    minutes = Column(Float, nullable=False, default=30)
    distance_km = Column(Float, nullable=True)
    intensity = Column(String(10), nullable=True)    # easy | moderate | hard
    met = Column(Float, nullable=True)
    kcal = Column(Float, default=0)                  # active calories burned
    kcal_edited = Column(Boolean, default=False)     # the person typed their own number
    source = Column(String(10), default="preset")    # preset | custom | ai
    notes = Column(String(300), nullable=True)
    created_at = Column(DateTime, default=datetime.utcnow)


class CustomWorkout(Base):
    """A workout the person made themselves (their gym class, a game the kids play), reusable like My foods."""
    __tablename__ = "diary_custom_workouts"

    id = Column(Integer, primary_key=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    name = Column(String(200), nullable=False)
    met = Column(Float, nullable=False)
    minutes = Column(Float, default=30)              # usual length
    emoji = Column(String(16), nullable=True)
    created_at = Column(DateTime, default=datetime.utcnow)


class SavedFood(Base):
    """A food the person keeps for quick logging (their own recipes, usual snacks, a scanned product)."""
    __tablename__ = "diary_saved_foods"

    id = Column(Integer, primary_key=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    name = Column(String(200), nullable=False)
    amount = Column(String(100), nullable=True)     # what the numbers are for: "1 cup", "1 serving (153 g)"
    kcal = Column(Float, default=0)
    protein = Column(Float, default=0)
    carbs = Column(Float, default=0)
    fat = Column(Float, default=0)
    fiber = Column(Float, nullable=True)
    sugar = Column(Float, nullable=True)
    barcode = Column(String(20), nullable=True)
    created_at = Column(DateTime, default=datetime.utcnow)


class SavedMeal(Base):
    """A named set of foods that is logged together: "my usual breakfast"."""
    __tablename__ = "diary_saved_meals"

    id = Column(Integer, primary_key=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    name = Column(String(200), nullable=False)
    items = Column(JSON, nullable=False)            # [{name, amount, kcal, protein, carbs, fat, fiber, sugar}]
    created_at = Column(DateTime, default=datetime.utcnow)


class KitchenTimer(Base):
    """A timer started from the kitchen wall or by Emerald; every screen sees the same ones."""
    __tablename__ = "kitchen_timers"

    id = Column(Integer, primary_key=True)
    label = Column(String(60), nullable=False)
    seconds = Column(Integer, nullable=False)          # how long it was set for
    ends_at = Column(DateTime, nullable=True)          # naive UTC; None while paused
    paused_left = Column(Integer, nullable=True)       # seconds left when paused
    created_by = Column(String(100), nullable=True)
    created_at = Column(DateTime, default=datetime.utcnow)


class Leftover(Base):
    """Cooked food kept from a meal (or brought home), with the last day it's good. Not an inventory item:
    the inventory's expiration date is a package's printed date; this is the family's own rule (4 days, or frozen)."""
    __tablename__ = "leftovers"

    id = Column(Integer, primary_key=True)
    title = Column(String(200), nullable=False)
    meal_plan_id = Column(Integer, ForeignKey("meal_plans.id", ondelete="SET NULL"), nullable=True)
    recipe_id = Column(Integer, ForeignKey("recipes.id", ondelete="SET NULL"), nullable=True)
    meal_type = Column(String(20), nullable=True)        # the meal it came from: dinner, lunch...
    made_on = Column(Date, nullable=False)
    good_until = Column(Date, nullable=False)            # the last day to eat it
    frozen = Column(Boolean, default=False)
    servings = Column(Integer, nullable=True)            # "about 3 servings", when someone said
    note = Column(String(300), nullable=True)
    status = Column(String(10), default="in")            # in | eaten | tossed
    finished_at = Column(DateTime, nullable=True)
    finished_by = Column(String(100), nullable=True)
    created_by = Column(String(100), nullable=True)
    created_at = Column(DateTime, default=datetime.utcnow)


class Countdown(Base):
    """'14 days until the road trip' on the wall."""
    __tablename__ = "countdowns"

    id = Column(Integer, primary_key=True)
    title = Column(String(120), nullable=False)
    day = Column(Date, nullable=False)
    icon = Column(String(16), nullable=True)
    created_by = Column(String(100), nullable=True)
    created_at = Column(DateTime, default=datetime.utcnow)


class UserCalendar(Base):
    """A person's own calendar (Google, iCloud, Outlook) by its secret iCal link. Private unless shared."""
    __tablename__ = "user_calendars"

    id = Column(Integer, primary_key=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    name = Column(String(80), nullable=False)
    url_sealed = Column(Text, nullable=False)          # encrypted: the link works like a password
    url_tail = Column(String(12), nullable=True)       # last few characters, to tell links apart
    color = Column(String(20), nullable=True)
    share_with_family = Column(Boolean, default=False)
    last_ok_at = Column(DateTime, nullable=True)
    last_error = Column(String(300), nullable=True)
    created_at = Column(DateTime, default=datetime.utcnow)


class MemoryVerse(Base):
    """A verse one person is learning by heart. Reviews space out as it sticks (spaced repetition)."""
    __tablename__ = "memory_verses"

    id = Column(Integer, primary_key=True)
    member_id = Column(Integer, ForeignKey("family_members.id", ondelete="CASCADE"), nullable=False)
    reference = Column(String(120), nullable=False)     # as the Bible gives it back: "Psalms 119:105"
    version = Column(String(20), nullable=False)
    text = Column(Text, nullable=False)                 # kept, so studying never needs the lookup again
    interval_days = Column(Integer, default=0)          # gap before the next review; 0 = still learning
    due = Column(Date, nullable=False)
    reviews = Column(Integer, default=0)
    last_rating = Column(String(10), nullable=True)     # again | almost | good | easy
    last_reviewed_at = Column(DateTime, nullable=True)
    created_at = Column(DateTime, default=datetime.utcnow)


class FamilyNote(Base):
    """A hand-drawn family note (the yellow slip on the kitchen wall). The newest one is the one showing."""
    __tablename__ = "family_notes"

    id = Column(Integer, primary_key=True)
    strokes = Column(JSON, nullable=False)              # [{"c": "#25282D", "w": 8, "p": [[x, y], ...]}] on a 1600x900 page
    created_by = Column(String(100), nullable=True)     # who wrote it ("Mom", or "Kitchen" from the wall)
    created_at = Column(DateTime, default=datetime.utcnow)


class Medicine(Base):
    """A vitamin or medicine one person takes. Private to that login: never on the kitchen wall or in the briefing."""
    __tablename__ = "medicines"

    id = Column(Integer, primary_key=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    name = Column(String(80), nullable=False)
    kind = Column(String(10), default="vitamin")        # vitamin | medicine
    dose = Column(String(60), nullable=True)            # "1 tablet", "500 mg", "2 gummies"
    times = Column(JSON, default=list)                  # ["08:00", "20:00"]; empty = only when needed
    days = Column(JSON, default=list)                   # weekdays 0 (Mon) to 6; empty = every day
    note = Column(String(200), nullable=True)           # "with food"
    remind = Column(Boolean, default=True)              # a Telegram reminder at each time, while not taken
    stock = Column(Integer, nullable=True)              # how many are left, when counted
    per_dose = Column(Integer, default=1)               # how many come off the count each time
    refill_at = Column(Integer, nullable=True)          # say "time to refill" at or below this
    paused = Column(Boolean, default=False)
    created_at = Column(DateTime, default=datetime.utcnow)


class MedicineDose(Base):
    """One dose taken or skipped: a scheduled time on a day, or an as-needed dose (slot = the time it was taken)."""
    __tablename__ = "medicine_doses"

    id = Column(Integer, primary_key=True)
    medicine_id = Column(Integer, ForeignKey("medicines.id", ondelete="CASCADE"), nullable=False, index=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    day = Column(Date, nullable=False)
    slot = Column(String(5), nullable=False)            # "08:00"
    status = Column(String(10), default="taken")        # taken | skipped
    counted = Column(Integer, default=0)                # how many came off the count (put back on undo)
    at = Column(DateTime, default=datetime.utcnow)


class AssistantLink(Base):
    """A person let their own assistant (John, Honey...) use their private diary. Made with a one-time code from
    their signed-in session; the assistant keeps a random token, only its hash is stored here."""
    __tablename__ = "assistant_links"

    id = Column(Integer, primary_key=True)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True)
    assistant = Column(String(40), nullable=False)          # "John"
    token_hash = Column(String(64), nullable=False, unique=True, index=True)
    created_at = Column(DateTime, default=datetime.utcnow)
    last_used_at = Column(DateTime, nullable=True)
