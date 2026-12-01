"""Emerald's health skills: tools that do the health maths and look up food values in code, so the answers don't
depend on which brain is running. A small local model is poor at arithmetic and at remembering calories; these
tools hand it finished numbers to pass on.

Personal answers use only the profile of the person at this chat (diary_chat.current_uid). "What if" questions
with every number given work for anyone."""
import contextvars
import re
from datetime import date

import nutrition as nu
from models import DiaryProfile, WeightEntry

NOT_ADVICE = "These are general estimates, not medical advice."


def _tool(name, description, params, required=None):
    return {"type": "function", "function": {
        "name": name, "description": description,
        "parameters": {"type": "object", "properties": params, "required": required or []}}}


_S = lambda d: {"type": "string", "description": d}  # noqa: E731
_N = lambda d: {"type": "number", "description": d}  # noqa: E731

HEALTH_TOOLS = [
    _tool("diary_health_calc",
          "Work out health and nutrition numbers EXACTLY. Never do this maths yourself; call this and pass the answer on. "
          "Uses the person's own diary profile (age, sex, height, latest weight, activity, goal) unless you give other "
          "values, so 'what's my BMI' needs no arguments, and 'what if I weighed 170 lb' just passes weight. "
          "what: bmi (with healthy weight range) | calories (resting burn, maintenance, and the daily target for a goal, "
          "with carbs/protein/fat) | water | protein | time_to_goal (weeks to a goal weight) | heart_rate (zones) | "
          "macros_to_kcal (calories in given grams of protein/carbs/fat) | convert (lb/kg, ft-in/cm, oz/ml, cups, kcal/kJ).",
          {"what": _S("bmi|calories|water|protein|time_to_goal|heart_rate|macros_to_kcal|convert"),
           "weight": _S("only if not the person's own: e.g. '170 lb' or '77 kg'"),
           "height": _S("only if not the person's own: e.g. \"5'10\", '5 ft 10 in', '70 in' or '178 cm'"),
           "age": _N("only if not the person's own"), "sex": _S("male|female (only if not the person's own)"),
           "activity": _S("sedentary|light|moderate|active|very"), "goal": _S("lose|maintain|gain"),
           "pace": _S("weekly pace for a goal, e.g. '1 lb' or '0.5 kg'"), "goal_weight": _S("e.g. '150 lb'"),
           "protein_g": _N("macros_to_kcal"), "carbs_g": _N("macros_to_kcal"), "fat_g": _N("macros_to_kcal"),
           "value": _N("convert: the number"), "from_unit": _S("convert: lb|kg|cm|in|ft|oz|ml|cup|l|kcal|kj")},
          ["what"]),
    _tool("diary_food_lookup",
          "Look up calories, protein, carbs and fat for a food, per typical portion, from a reference table and the Open "
          "Food Facts database. Use it before diary_log_food whenever you aren't sure of a food's numbers, or when "
          "someone asks how many calories something has. Scale to the amount they actually ate.",
          {"food": _S("the food, e.g. 'banana', 'cheddar cheese', 'Cheerios'")}, ["food"]),
]
HEALTH_NAMES = {t["function"]["name"] for t in HEALTH_TOOLS}

# ---------------------------------------------------------------------------
# Common foods per everyday portion: (names, portion, kcal, protein g, carbs g, fat g). USDA FoodData Central values,
# rounded. Small local models misremember these; a lookup keeps estimates honest.
FOODS = [
    (("egg", "eggs", "boiled egg", "fried egg"), "1 large egg", 72, 6.3, 0.4, 4.8),
    (("scrambled egg", "scrambled eggs"), "1 large egg, scrambled with butter", 100, 6.7, 1.0, 7.5),
    (("toast", "bread", "white bread"), "1 slice white bread", 75, 2.6, 14, 1.0),
    (("whole wheat bread", "wheat bread", "wholemeal"), "1 slice whole wheat", 80, 4.0, 14, 1.1),
    (("butter",), "1 tablespoon", 102, 0.1, 0, 11.5),
    (("peanut butter",), "2 tablespoons", 190, 7, 7, 16),
    (("banana",), "1 medium (118 g)", 105, 1.3, 27, 0.4),
    (("apple",), "1 medium (182 g)", 95, 0.5, 25, 0.3),
    (("orange",), "1 medium", 62, 1.2, 15, 0.2),
    (("grapes",), "1 cup", 104, 1.1, 27, 0.2),
    (("strawberries", "strawberry"), "1 cup", 49, 1.0, 12, 0.5),
    (("blueberries", "blueberry"), "1 cup", 84, 1.1, 21, 0.5),
    (("avocado",), "half an avocado", 120, 1.5, 6.4, 11),
    (("oatmeal", "porridge", "oats"), "1 cup cooked (made with water)", 166, 5.9, 28, 3.6),
    (("cheerios", "cereal"), "1 cup dry, no milk", 100, 3.5, 20, 2.0),
    (("milk", "whole milk"), "1 cup (8 oz) whole", 149, 7.7, 12, 7.9),
    (("skim milk", "fat free milk"), "1 cup (8 oz)", 83, 8.3, 12, 0.2),
    (("2% milk", "reduced fat milk"), "1 cup (8 oz)", 122, 8.1, 12, 4.8),
    (("greek yogurt",), "1 cup plain nonfat", 133, 23, 8, 0.7),
    (("yogurt",), "1 cup plain whole milk", 149, 8.5, 11, 8),
    (("cheddar", "cheese", "cheddar cheese"), "1 oz (28 g)", 115, 6.5, 0.4, 9.5),
    (("mozzarella",), "1 oz (28 g)", 85, 6.3, 0.6, 6.3),
    (("chicken breast", "chicken", "grilled chicken"), "4 oz cooked, skinless", 187, 35, 0, 4),
    (("chicken thigh",), "1 thigh cooked, skinless", 135, 17, 0, 7),
    (("ground beef", "hamburger patty", "beef"), "4 oz cooked, 85% lean", 280, 28, 0, 18),
    (("steak", "sirloin"), "4 oz cooked sirloin", 230, 34, 0, 9.5),
    (("salmon",), "4 oz cooked", 233, 25, 0, 14),
    (("tuna", "canned tuna"), "1 can (5 oz) in water, drained", 120, 26, 0, 1),
    (("shrimp",), "4 oz cooked", 112, 27, 0, 0.3),
    (("bacon",), "2 slices cooked", 86, 6, 0.2, 6.7),
    (("sausage",), "1 pork link", 88, 4.4, 0.5, 7.6),
    (("ham", "deli turkey", "turkey slices"), "2 oz deli slices", 60, 10, 1.5, 1.5),
    (("tofu",), "4 oz firm", 88, 10, 2, 5),
    (("rice", "white rice"), "1 cup cooked", 205, 4.3, 45, 0.4),
    (("brown rice",), "1 cup cooked", 218, 4.5, 46, 1.6),
    (("pasta", "spaghetti", "noodles"), "1 cup cooked", 220, 8, 43, 1.3),
    (("potato", "baked potato"), "1 medium baked", 160, 4.3, 37, 0.2),
    (("sweet potato",), "1 medium baked", 103, 2.3, 24, 0.2),
    (("french fries", "fries"), "medium fast-food serving", 365, 4, 48, 17),
    (("tortilla", "flour tortilla"), "1 medium (8 in)", 140, 3.7, 24, 3.5),
    (("bagel",), "1 medium plain", 270, 10.5, 53, 1.6),
    (("pizza",), "1 slice cheese, 14 in pie", 285, 12, 36, 10),
    (("hamburger", "burger"), "1 regular fast-food burger", 250, 12, 31, 9),
    (("cheeseburger",), "1 regular fast-food cheeseburger", 300, 15, 33, 12),
    (("broccoli",), "1 cup cooked", 55, 3.7, 11, 0.6),
    (("salad", "green salad", "lettuce"), "2 cups greens, no dressing", 15, 1.2, 3, 0.2),
    (("ranch", "salad dressing", "dressing"), "2 tablespoons ranch", 130, 0.4, 2, 13),
    (("olive oil", "oil", "cooking oil"), "1 tablespoon", 119, 0, 0, 13.5),
    (("carrot", "carrots"), "1 medium raw", 25, 0.6, 6, 0.1),
    (("beans", "black beans"), "1 cup cooked", 227, 15, 41, 0.9),
    (("almonds", "nuts"), "1 oz (23 almonds)", 164, 6, 6, 14),
    (("chips", "potato chips"), "1 oz bag", 152, 2, 15, 10),
    (("chocolate chip cookie", "cookie"), "1 medium", 78, 1, 10, 4),
    (("chocolate", "candy bar"), "1 regular milk chocolate bar (44 g)", 235, 3.4, 26, 13),
    (("ice cream",), "half a cup vanilla", 137, 2.3, 16, 7.3),
    (("donut", "doughnut"), "1 glazed", 260, 3, 31, 14),
    (("soda", "coke", "cola"), "1 can (12 oz)", 140, 0, 39, 0),
    (("orange juice", "juice"), "1 cup (8 oz)", 112, 1.7, 26, 0.5),
    (("coffee", "black coffee"), "1 cup black", 2, 0.3, 0, 0),
    (("latte",), "16 oz with 2% milk", 190, 13, 19, 7),
    (("beer",), "1 can (12 oz) regular", 153, 1.6, 13, 0),
    (("wine", "red wine", "white wine"), "1 glass (5 oz)", 123, 0.1, 4, 0),
    (("protein shake", "protein powder"), "1 scoop whey in water", 120, 24, 3, 1.5),
]


def _words(s: str) -> str:
    return " " + re.sub(r"[^a-z0-9% ]+", " ", (s or "").lower()).strip() + " "


def table_lookup(food: str) -> list[dict]:
    q = _words(food)
    hits = []
    for names, portion, kcal, p, c, f in FOODS:
        best = max((len(n) for n in names if f" {n} " in q or (len(q.strip()) >= 4 and q.strip() in n)), default=0)
        if best:
            hits.append((best, {"food": names[0], "portion": portion, "kcal": kcal, "protein_g": p, "carbs_g": c, "fat_g": f}))
    hits.sort(key=lambda h: -h[0])   # the longest name matched first: "chicken thigh" before "chicken"
    return [h for _, h in hits[:3]]


# ---------------------------------------------------------------------------
# Reading what a model or a person wrote: "5'10", "170 lb", "0.5 kg"
def parse_weight_kg(v, default_unit: str = "lb") -> float | None:
    if v is None or v == "":
        return None
    if isinstance(v, (int, float)):
        n, unit = float(v), default_unit
    else:
        m = re.search(r"(\d+(?:\.\d+)?)\s*(kg|kilo|lb|pound|stone|st)?", str(v).lower())
        if not m:
            return None
        n, unit = float(m.group(1)), (m.group(2) or default_unit)
    if unit.startswith("k"):
        return n
    if unit.startswith("st"):
        return n * 6.35029
    return n / nu.LB


def parse_height_cm(v, default_unit: str = "in") -> float | None:
    if v is None or v == "":
        return None
    if isinstance(v, (int, float)):
        n = float(v)
        return n if n > 100 or default_unit == "cm" else n * 2.54
    s = str(v).lower().replace("”", '"').replace("’", "'").replace("′", "'")
    m = re.search(r"(\d+(?:\.\d+)?)\s*(?:'|ft|feet|foot)\s*(?:(\d+(?:\.\d+)?)\s*(?:\"|in|inch|inches)?)?", s)
    if m:
        return (float(m.group(1)) * 12 + float(m.group(2) or 0)) * 2.54
    m = re.search(r"(\d+(?:\.\d+)?)\s*(cm|m\b|in|inch|inches|\")?", s)
    if not m:
        return None
    n, unit = float(m.group(1)), m.group(2) or ("cm" if float(m.group(1)) > 100 else default_unit)
    if unit == "cm":
        return n
    if unit.startswith("m"):
        return n * 100
    return n * 2.54


CONVERT = {   # unit -> (other unit, factor)
    "lb": ("kg", 1 / nu.LB), "lbs": ("kg", 1 / nu.LB), "pound": ("kg", 1 / nu.LB), "pounds": ("kg", 1 / nu.LB),
    "kg": ("lb", nu.LB), "cm": ("in", 1 / 2.54), "in": ("cm", 2.54), "inch": ("cm", 2.54), "inches": ("cm", 2.54),
    "ft": ("cm", 30.48), "feet": ("cm", 30.48), "oz": ("ml", 29.5735), "ml": ("oz", 1 / 29.5735),
    "cup": ("ml", 236.6), "cups": ("ml", 236.6), "l": ("oz", 33.814), "liter": ("oz", 33.814), "litre": ("oz", 33.814),
    "kcal": ("kJ", 4.184), "kj": ("kcal", 1 / 4.184), "g": ("oz", 1 / 28.3495), "gram": ("oz", 1 / 28.3495),
}


# ---------------------------------------------------------------------------
class _Person:
    """The numbers to calculate with: the person's profile, with anything the model passed taking precedence."""

    def __init__(self, db, uid: int | None, args: dict):
        p = db.query(DiaryProfile).filter(DiaryProfile.user_id == uid).first() if uid else None
        w = (db.query(WeightEntry).filter(WeightEntry.user_id == uid).order_by(WeightEntry.day.desc()).first()
             if uid else None)
        self.has_profile = bool(p)
        self.us = (p.units if p else "us") != "metric"
        du, dh = ("lb", "in") if self.us else ("kg", "cm")
        # A small model sometimes invents a weight or age instead of leaving it out. When the profile has the value,
        # a passed one only counts if the person actually said it this turn ("what if I weighed 170 lb").
        known = {"weight": w, "height": p and p.height_cm, "age": p and p.birth_year, "sex": p and p.sex,
                 "activity": p and p.activity, "goal_weight": p and p.goal_weight_kg}
        args = {k: v for k, v in args.items() if v not in (None, "") and not (known.get(k) and not said(v))}
        self.weight = parse_weight_kg(args.get("weight"), du) or (w.kg if w else None)
        self.height = parse_height_cm(args.get("height"), dh) or (p.height_cm if p else None)
        try:
            self.age = int(args["age"]) if args.get("age") else nu.age_of(p.birth_year if p else None)
        except (TypeError, ValueError):
            self.age = nu.age_of(p.birth_year if p else None)
        sex = str(args.get("sex") or "").lower()
        self.sex = sex if sex in ("male", "female") else (p.sex if p else None)
        act = str(args.get("activity") or "").lower()
        self.activity = act if act in nu.ACTIVITY else (p.activity if p else "light")
        goal = str(args.get("goal") or "").lower()
        self.goal = goal if goal in nu.SPLITS else (p.goal if p else "maintain")
        self.pace = parse_weight_kg(args.get("pace"), du) or (p.pace_kg_week if p else 0.5)
        self.goal_weight = parse_weight_kg(args.get("goal_weight"), du) or (p.goal_weight_kg if p else None)

    def kg(self, v: float) -> str:
        return f"{round(v * nu.LB, 1):g} lb" if self.us else f"{round(v, 1):g} kg"

    def cm(self, v: float) -> str:
        if not self.us:
            return f"{round(v)} cm"
        inches = round(v / 2.54)
        return f"{inches // 12} ft {inches % 12} in"

    def ml(self, v: float) -> str:
        return f"{round(v / 29.5735)} oz ({round(v / 236.6, 1):g} cups)" if self.us else f"{round(v)} ml"

    def missing(self, *fields) -> str | None:
        names = {"weight": "weight", "height": "height", "age": "age", "goal_weight": "goal weight"}
        gone = [names[f] for f in fields if not getattr(self, f)]
        if not gone:
            return None
        where = "" if self.has_profile else " (or set up the Food diary so I know them)"
        return f"I need their {', '.join(gone)} for that. Ask for it{where}, then call again with it."


NEEDS = {"bmi": ("weight", "height"), "calories": ("weight", "height", "age"), "water": ("weight",),
         "protein": ("weight",), "time_to_goal": ("weight", "goal_weight"), "heart_rate": ("age",)}


def calc(db, uid: int | None, args: dict, you: bool = False) -> str:
    """The answer as text. you=False: written for the model to pass on (it may carry a note to the model).
    you=True: shown to the person as it is, in the second person."""
    what = str(args.get("what") or "").lower().strip()
    they, their = ("you", "your") if you else ("they", "their")
    me = _Person(db, uid, args)

    if what == "convert":
        unit = str(args.get("from_unit") or "").lower().strip().rstrip(".")
        try:
            value = float(args.get("value"))
        except (TypeError, ValueError):
            return "Give a number in value and its unit in from_unit."
        if unit not in CONVERT:
            return f"I can't convert '{unit}'. Units: lb, kg, cm, in, ft, oz, ml, cup, l, g, kcal, kJ."
        to, k = CONVERT[unit]
        out = f"{value:g} {unit} = {round(value * k, 1):g} {to}"
        if to == "cm" and unit in ("ft", "feet"):
            out += f" ({value * 12:g} in)"
        return out + "."

    if what == "macros_to_kcal":
        p, c, f = (float(args.get(k) or 0) for k in ("protein_g", "carbs_g", "fat_g"))
        return (f"{p:g} g protein ({p * 4:g} kcal) + {c:g} g carbs ({c * 4:g} kcal) + {f:g} g fat ({f * 9:g} kcal) "
                f"= {nu.macro_kcal(p, c, f):g} kcal.")

    if what == "bmi":
        if (m := me.missing("weight", "height")):
            return m
        b = nu.bmi(me.weight, me.height)
        if me.age is not None and me.age < nu.ADULT_AGE:
            note = "" if you else " Don't suggest losing weight."
            return (f"{'Your BMI is' if you else 'BMI'} {b} (weight {me.kg(me.weight)}, height {me.cm(me.height)}). For "
                    f"someone under 18, BMI is judged on growth charts for age and sex, so the adult categories don't "
                    f"apply; a doctor or school nurse can say where that falls.{note} {NOT_ADVICE}")
        lo, hi = nu.healthy_weight_kg(me.height)
        return (f"{'Your BMI is' if you else 'BMI'} {b}, which is {nu.bmi_category(b)} (weight {me.kg(me.weight)}, height {me.cm(me.height)}). "
                f"At this height, a BMI of 18.5 to 24.9 is {me.kg(lo)} to {me.kg(hi)}. BMI doesn't tell muscle from fat, "
                f"so it's a rough guide. {NOT_ADVICE}")

    if what in ("calories", "tdee", "bmr", "targets", "maintenance"):
        if (m := me.missing("weight", "height", "age")):
            return m
        try:
            t = nu.suggest_targets(sex=me.sex, birth_year=date.today().year - me.age, height_cm=me.height,
                                   weight_kg=me.weight, activity=me.activity, goal=me.goal, pace_kg_week=me.pace)
        except ValueError as e:
            return str(e)
        rest = round(nu.bmr(me.sex, me.weight, me.height, me.age))
        lines = [f"Resting burn (Mifflin-St Jeor) about {rest} kcal a day; with '{me.activity}' activity, maintenance is about "
                 f"{t['maintenance_kcal']} kcal a day."]
        if t["goal"] == "lose":
            lines.append(f"To lose about {me.kg(me.pace)} a week: {t['kcal_target']} kcal a day.")
        elif t["goal"] == "gain":
            lines.append(f"To gain about {me.kg(me.pace)} a week: {t['kcal_target']} kcal a day.")
        else:
            lines.append(f"To stay where {they} are: {t['kcal_target']} kcal a day.")
        if me.goal != t["goal"]:
            lines.append("Under 18, plans are for staying healthy and growing, not losing or gaining weight.")
        if t["floored"]:
            lines.append(f"That pace would go below {nu.MIN_KCAL} kcal, so the target is held at {nu.MIN_KCAL}; a slower pace is safer.")
        lines.append(f"Split: protein {t['protein_g']} g, carbs {t['carbs_g']} g, fat {t['fat_g']} g; water about {me.ml(t['water_ml'])}.")
        lines.append(NOT_ADVICE)
        return " ".join(lines)

    if what == "water":
        if (m := me.missing("weight")):
            return m
        ml = int(round(min(max(me.weight * 35, 1500), 3500) / 50.0)) * 50
        return (f"About {me.ml(ml)} of water a day (35 ml per kg of body weight), more in hot weather or with exercise. "
                f"Food and other drinks count toward it too.")

    if what == "protein":
        if (m := me.missing("weight")):
            return m
        lo, hi = nu.protein_range_g(me.weight, me.activity)
        return (f"About {lo} to {hi} g of protein a day for {me.kg(me.weight)}: 0.8 g per kg is the baseline, and nearer the "
                f"top helps when active or losing weight. {NOT_ADVICE}")

    if what == "time_to_goal":
        if (m := me.missing("weight", "goal_weight")):
            return m
        if me.age is not None and me.age < nu.ADULT_AGE:
            return "Under 18, the diary doesn't plan weight loss or gain; a doctor is the right person to talk to about weight goals."
        weeks = nu.weeks_to_goal(me.weight, me.goal_weight, me.pace)
        if not weeks:
            return f"{they.capitalize()} are already at {their} goal weight ({me.kg(me.goal_weight)})."
        diff = abs(me.weight - me.goal_weight)
        months = round(weeks / 4.35, 1)
        return (f"From {me.kg(me.weight)} to {me.kg(me.goal_weight)} is {me.kg(diff)}. At {me.kg(min(max(me.pace, 0.1), 1.0))} a "
                f"week that's about {weeks:g} weeks (around {months:g} months). Real progress wobbles week to week.")

    if what == "heart_rate":
        if (m := me.missing("age")):
            return m
        z = nu.heart_rate_zones(me.age)
        return (f"Estimated max heart rate {z['max']} bpm (220 minus age). Moderate exercise: {z['moderate'][0]}-{z['moderate'][1]} bpm; "
                f"vigorous: {z['vigorous'][0]}-{z['vigorous'][1]} bpm. {NOT_ADVICE}")

    return "Use what = bmi, calories, water, protein, time_to_goal, heart_rate, macros_to_kcal or convert."


async def food_lookup(food: str) -> str | dict:
    food = (food or "").strip()[:100]
    if len(food) < 2:
        return "Say which food."
    hits = table_lookup(food)
    if hits:
        return {"source": "reference table (USDA values)", "matches": hits,
                "tip": "Numbers are for the portion shown; scale them to what was actually eaten."}
    import diary_ai
    try:
        found = await diary_ai.search_foods(food)
    except diary_ai.FoodLookupError:
        found = []
    out = []
    for f in found[:3]:
        p100 = f["per100"]
        serving = f.get("serving_g")
        k = (serving or 100) / 100
        out.append({"food": f["name"] + (f" ({f['brand']})" if f.get("brand") else ""),
                    "portion": f.get("serving_label") or (f"{serving:g} g" if serving else "100 g"),
                    "kcal": round(p100["kcal"] * k), "protein_g": round(p100["protein"] * k, 1),
                    "carbs_g": round(p100["carbs"] * k, 1), "fat_g": round(p100["fat"] * k, 1)})
    if not out:
        return f"No reference numbers found for '{food}'. Estimate it from similar foods and say it's a rough estimate."
    return {"source": "Open Food Facts", "matches": out,
            "tip": "Packaged products; pick the closest and scale to what was actually eaten."}


async def run(name: str, args: dict, db, uid: int | None):
    if name == "diary_health_calc":
        return calc(db, uid, args)
    if name == "diary_food_lookup":
        return await food_lookup(args.get("food") or "")
    return f"Unknown tool: {name}"


# ---------------------------------------------------------------------------
# A safety net for small local models. They sometimes answer a health question from memory, or say "logged!"
# without calling the tool. After a local model's turn, these check what actually happened and, when the tool
# wasn't used, answer from the code instead.
_MSG: contextvars.ContextVar[str | None] = contextvars.ContextVar("health_msg", default=None)
_CALLS: contextvars.ContextVar[list | None] = contextvars.ContextVar("health_calls", default=None)

# Only a plain "I ate / I had / I drank ..." or "log my ...": "plan tacos for dinner" is the family meal plan
FOOD_LOG_RE = re.compile(r"^\s*(i|we)\s+(just\s+)?(ate|had|drank)\b|\blog (my|a|the|this)\b", re.I)
NOT_FOOD_RE = re.compile(r"\b(water|weigh|weight|weigh-in|fast|fasting|meeting|appointment|call|workout|run|walk|"
                         r"ride|swim|hike|class|game|practice|session|minutes|miles)\b", re.I)
_PACE_RE = re.compile(r"(\d+(?:\.\d+)?|a|one|half a|half) ?(lbs?|pounds?|kgs?|kilos?)\b(?: a| per)? ?week", re.I)
_LEFT_RE = re.compile(r"\b(calories|kcal)\b.*\b(left|remaining|so far)\b|\b(left|remaining)\b.*\b(calories|kcal)\b|"
                      r"\bhow many (calories|kcal) have (i|we) (had|eaten|burned)\b|\bwhat'?s my net\b", re.I)
_ABOUT_A_FOOD = re.compile(r"\b(in|of) (a|an|the|one|this|that|\d)\b(?! (day|week|month))|\bcalories in\b", re.I)
_ASK = [   # (what, pattern) for a personal question about the person themselves; first match wins
    ("time_to_goal", re.compile(r"\b(how long|when will i|how many weeks)\b.*\b(goal|goal weight|lose|gain)\b", re.I)),
    ("bmi", re.compile(r"\b(my bmi|bmi am i|my body mass|healthy weight for me|my (ideal|healthy) weight|what'?s my bmi)\b", re.I)),
    ("protein", re.compile(r"\bhow much protein (should|do) i\b|\bprotein (should|do) i (eat|have|need)\b", re.I)),
    ("water", re.compile(r"\bhow much water (should|do) i\b", re.I)),
    ("heart_rate", re.compile(r"\bmy (target |max(imum)? )?heart rate\b|\bheart rate zones?\b", re.I)),
    ("calories", re.compile(r"\b(my tdee|my bmr|what'?s my (tdee|bmr)|my maintenance calories|"
                            r"how many calories (should|do) i|calories (should|do) i (eat|need|have)|"
                            r"calories to (lose|gain|maintain))\b", re.I)),
]


def begin_turn(message: str) -> None:
    _MSG.set(message or "")
    _CALLS.set([])
    _RESULTS.set([])


def note_call(name: str) -> None:
    calls = _CALLS.get()
    if calls is not None:
        calls.append(name)


def health_called() -> bool:
    return any(n in HEALTH_NAMES for n in (_CALLS.get() or []))


def _stem(w: str) -> str:
    w = w.lower()
    for suffix in ("ies", "es", "s", "ed"):
        if w.endswith(suffix) and len(w) - len(suffix) >= 3:
            return w[: -len(suffix)] + ("y" if suffix == "ies" else "")
    return w


def mentioned(food_name: str, message: str | None = None) -> bool:
    """Whether a food a model wants to log was actually in what the person said. An 8B model once turned
    "I had a banana" into egg salad, cherry Coke and a pepperoni pizza. True when there's no message to check."""
    msg = _MSG.get() if message is None else message
    if not msg:
        return True
    said_words = {_stem(w) for w in re.findall(r"[a-z]{3,}", msg.lower())}
    return any(_stem(w) in said_words for w in re.findall(r"[a-z]{3,}", (food_name or "").lower()))


_RESULTS: contextvars.ContextVar[list | None] = contextvars.ContextVar("diary_results", default=None)


def record_result(name: str, out) -> None:
    res = _RESULTS.get()
    if res is not None:
        res.append((name, out))


def unconfirmed_logs(reply: str) -> list[str]:
    """What the diary logged this turn that the model's reply doesn't actually say (an 8B model sometimes logs a run and
    then asks "Did you want me to log this workout?"). Checked by the calories number in each confirmation."""
    out = []
    for name, text in _RESULTS.get() or []:
        if name in ("diary_log_workout", "diary_log_food") and isinstance(text, str) and text.startswith("Logged"):
            m = re.search(r"(\d+) kcal", text)
            if m and m.group(1) not in (reply or "").replace(",", ""):
                out.append(text)
    return out


def ran(name: str) -> bool:
    return name in (_CALLS.get() or [])


def diary_written() -> bool:
    """Whether any diary tool that writes (food, water, weight, fasting) ran this turn."""
    return any(n.startswith("diary_") and n not in HEALTH_NAMES and n != "diary_summary" for n in (_CALLS.get() or []))


def food_net_applies(message: str) -> bool:
    return bool(FOOD_LOG_RE.search(message or "")) and not NOT_FOOD_RE.search(message or "") and not diary_written()


def said(value) -> bool:
    """Whether a number or word the model passed actually appears in what the person wrote this turn.
    True when there is no message to check against (Codex runs tools in its own process)."""
    msg = _MSG.get()
    if not msg:
        return True
    nums = re.findall(r"\d+(?:\.\d+)?", str(value))
    if nums:
        return all(n in msg for n in nums)
    return str(value).lower() in msg.lower()


def direct_answer(db, uid: int | None, message: str) -> str | None:
    """The answer, in the second person, to a personal health question the profile can answer on its own; None when
    it isn't one, or something the maths needs is missing (then the model asks for it)."""
    if _LEFT_RE.search(message or "") and uid:
        # "how many calories do I have left today?" is about today's diary, not the daily plan
        from datetime import date as _date
        import diary_chat
        return f"Today: {diary_chat._left_line(db, uid, _date.today())}."
    if _ABOUT_A_FOOD.search(message or "") and not re.search(r"\b(lose|gain|maintain)\b", message or "", re.I):
        return None   # "how much protein is in a chicken breast" is about the food, not the person
    for what, rx in _ASK:
        if rx.search(message or ""):
            args = {"what": what}
            low = (message or "").lower()
            if what == "calories":
                if re.search(r"\b(lose|losing|cut)\b", low):
                    args["goal"] = "lose"
                elif re.search(r"\b(gain|gaining|bulk)\b", low):
                    args["goal"] = "gain"
                elif re.search(r"\b(maintain|stay)\b", low):
                    args["goal"] = "maintain"
                m = _PACE_RE.search(message)
                if m:
                    n = {"a": "1", "one": "1", "half a": "0.5", "half": "0.5"}.get(m.group(1).lower(), m.group(1))
                    args["pace"] = f"{n} {m.group(2)}"
            me = _Person(db, uid, args)
            if not me.has_profile or any(not getattr(me, f) for f in NEEDS.get(what, ())):
                return None
            return calc(db, uid, args, you=True)
    return None


def references(text: str, limit: int = 8) -> str:
    """Reference lines for every common food named in a description, to ground a meal estimate."""
    q = _words(text)
    rows, used = [], set()
    for names, portion, kcal, p, c, f in sorted(FOODS, key=lambda r: -max(len(n) for n in r[0])):
        n = next((n for n in names if f" {n} " in q or f" {n}s " in q), None)
        if not n or any(n in u for u in used):   # "scrambled egg" already covers "egg"
            continue
        used.add(n)
        rows.append(f"- {names[0]}: {portion} = {kcal} kcal, protein {p:g} g, carbs {c:g} g, fat {f:g} g")
        if len(rows) >= limit:
            break
    return "\n".join(rows)


WATER_RE = re.compile(r"\b(?:drank|had|drink)\b.*?(\d+(?:\.\d+)?|a|one|two|three)\s*(oz|ounces?|ml|cups?|glass(?:es)?|liters?|litres?|l|bottles?)\s+(?:of\s+)?water\b", re.I)
WEIGH_RE = re.compile(r"\bi\s+weigh(?:ed)?\s+(\d+(?:\.\d+)?)\s*(lbs?|pounds?|kgs?|kilos?)?\b", re.I)
_WORDNUM = {"a": 1, "one": 1, "two": 2, "three": 3}


def water_weight_calls(message: str) -> list[tuple[str, dict]]:
    """Diary tool calls for 'I drank 16 oz of water' / 'I weigh 154 lb' that a local model left undone."""
    out = []
    m = WATER_RE.search(message or "")
    if m:
        n = _WORDNUM.get(m.group(1).lower(), None) or float(m.group(1))
        out.append(("diary_log_water", {"amount": n, "unit": m.group(2).lower()}))
    m = WEIGH_RE.search(message or "")
    if m:
        unit = (m.group(2) or "").lower()
        out.append(("diary_log_weight", {"weight": float(m.group(1)), **({"unit": "kg" if unit.startswith("k") else "lb"} if unit else {})}))
    return out


WORKOUT_SAID_RE = re.compile(
    r"^\s*(i|we)\s+(just\s+)?(ran|jogged|walked|biked|cycled|rode|swam|hiked|lifted|worked out|exercised|played|did|"
    r"went (for )?(a )?|had (a )?)", re.I)
_MIN_RE = re.compile(r"(\d+(?:\.\d+)?)[\s-]*(?:min|mins|minute|minutes)\b", re.I)
_HOUR_RE = re.compile(r"(\d+(?:\.\d+)?|an|a|one|half an|half a)\s*(?:h|hr|hrs|hour|hours)\b", re.I)
_DIST_RE = re.compile(r"(\d+(?:\.\d+)?)\s*(mi|mile|miles|km|k|kilometers?|kilometres?)\b", re.I)


def workout_call(message: str) -> tuple[str, dict] | None:
    """'I ran 2 miles in 20 minutes', 'we walked for an hour', 'I did 30 minutes of yoga': the diary_log_workout call a
    local model should have made. None unless it's clearly someone saying what they did, with a time or distance."""
    import workouts as wk
    msg = message or ""
    if not WORKOUT_SAID_RE.search(msg) or "?" in msg:
        return None
    minutes = None
    m = _MIN_RE.search(msg)
    if m:
        minutes = float(m.group(1))
    h = _HOUR_RE.search(msg)
    if h:
        n = {"an": 1, "a": 1, "one": 1, "half an": 0.5, "half a": 0.5}.get(h.group(1).lower())
        minutes = (minutes or 0) + 60 * (n if n is not None else float(h.group(1)))
        if re.search(r"\b(hours?|hr)\s+and\s+a\s+half\b", msg, re.I):   # "an hour and a half"
            minutes += 30
    d = _DIST_RE.search(msg)
    if not minutes and not d:
        return None
    if not wk.search(msg):
        return None
    args = {"activity": msg}
    if minutes:
        args["minutes"] = minutes
    if d:
        args["distance"] = float(d.group(1))
        args["distance_unit"] = "mi" if d.group(2).lower().startswith("mi") else "km"
    return "diary_log_workout", args


FAST_START_RE = re.compile(r"\b(start|started|begin|began|starting|beginning)\b.*\bfast(ing)?\b|\bfast(ing)?\b.*\b(start|begin)", re.I)
FAST_STOP_RE = re.compile(r"\b(end|ended|stop|stopped|break|broke|finish|finished|ending|stopping)\b.*\bfast(ing)?\b", re.I)
_PLAN_RE = re.compile(r"\b(12:12|14:10|16:8|18:6|20:4|24:0|omad)\b", re.I)
_AGO_RE = re.compile(r"(\d+(?:\.\d+)?|an|a|one|two|three|four|five|six)\s*(?:h|hr|hrs|hours?)\s+ago\b", re.I)
_WORDN = {"an": 1, "a": 1, "one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6}


def fasting_call(message: str) -> tuple[str, dict] | None:
    """'start a 16:8 fast, my last meal was 4 hours ago' / 'end my fast': the diary_fasting call, or None."""
    msg = message or ""
    if "?" in msg:
        return None
    if FAST_STOP_RE.search(msg):
        return "diary_fasting", {"action": "stop"}
    if not FAST_START_RE.search(msg):
        return None
    args: dict = {"action": "start"}
    p = _PLAN_RE.search(msg)
    if p:
        args["plan"] = "24:0" if p.group(1).lower() == "omad" else p.group(1)
    a = _AGO_RE.search(msg)
    if a:
        args["started_hours_ago"] = _WORDN.get(a.group(1).lower()) or float(a.group(1))
    return "diary_fasting", args


def result_of(name: str) -> str | None:
    for n, out in reversed(_RESULTS.get() or []):
        if n == name:
            return out if isinstance(out, str) else None
    return None


def plain_question(message: str) -> bool:
    """A personal health question with no numbers of its own (apart from a weekly pace), so the profile has
    everything needed. "What if I weighed 170 lb" has its own numbers and goes to the model."""
    rest = _PACE_RE.sub("", message or "")
    return not re.search(r"\d", rest) and any(rx.search(message or "") for _, rx in _ASK)
