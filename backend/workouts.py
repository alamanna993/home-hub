"""Workouts for the food diary: a built-in list of activities and the calories they burn.

Calories are worked out here, in code, never by a language model, so the numbers are the same on every brain
and with no internet. Active calories = (MET - 1) x body weight (kg) x hours. One MET is what the body burns at
rest, which the daily calorie goal already covers; leaving it out means normal metabolism isn't counted twice.
MET values come from the 2011/2024 Compendium of Physical Activities (rounded)."""
import re

DEFAULT_WEIGHT_KG = 70.0
KM_PER_MI = 1.609344

CATEGORIES = [
    ("walk_run", "Running & walking"), ("cycling", "Cycling"), ("gym", "Gym & strength"),
    ("classes", "Classes"), ("sports", "Sports"), ("water", "Water & outdoors"), ("home", "Home & family"),
]

# Speed tables for distance activities: (speed in km/h from which this MET applies, MET), slowest first.
# The Compendium lists METs at set speeds (3 mph walking, 6 mph running...); a pace at or above a listed speed
# gets that MET.
SPEED = {
    "walk": [(0, 2.0), (3.2, 2.8), (4.0, 3.0), (4.8, 3.5), (5.6, 4.3), (6.4, 5.0), (7.2, 7.0), (8.0, 8.3)],
    "run": [(0, 6.0), (8.0, 8.3), (8.4, 9.0), (9.7, 9.8), (10.8, 10.5), (11.3, 11.0), (12.1, 11.5), (12.9, 11.8),
            (13.8, 12.3), (14.5, 12.8), (16.1, 14.5), (17.7, 16.0), (19.3, 19.0), (22.5, 23.0)],
    "bike": [(0, 4.0), (16.1, 6.8), (19.3, 8.0), (22.5, 10.0), (25.7, 12.0), (30.6, 15.8)],
    "swim": [(0, 5.8), (2.0, 8.3), (2.8, 9.8), (3.5, 10.0)],
    "row": [(0, 4.8), (6.0, 7.0), (8.0, 8.5), (10.0, 12.0)],
}
SPEED_SLACK = 0.1   # km/h: a 9-minute mile (10.73 km/h) is "6.7 mph" (10.78), a 20-minute mile is "3 mph"


def _a(key, name, cat, emoji, met, *, aliases=(), speed=None, levels=None, distance=None):
    """levels: {"easy": MET, "moderate": MET, "hard": MET}; met is the default (moderate) value."""
    return {"key": key, "name": name, "category": cat, "emoji": emoji, "met": met, "aliases": list(aliases),
            "speed": speed, "distance": bool(speed) if distance is None else distance,
            "levels": levels or None}


ACTIVITIES = [
    # --- running & walking ---
    _a("walk", "Walking", "walk_run", "🚶", 3.5, aliases=("walk", "walked", "walking", "stroll", "steps"), speed="walk",
       levels={"easy": 2.8, "moderate": 3.5, "hard": 5.0}),
    _a("walk_brisk", "Brisk walking", "walk_run", "🚶", 4.3, aliases=("brisk walk", "power walk", "fast walk"), speed="walk"),
    _a("walk_dog", "Walking the dog", "walk_run", "🐕", 3.0, aliases=("dog walk", "walked the dog"), speed="walk"),
    _a("hike", "Hiking", "walk_run", "🥾", 6.0, aliases=("hike", "hiked", "hiking", "trail"), levels={"easy": 5.3, "moderate": 6.0, "hard": 7.8}, distance=True),
    _a("run", "Running", "walk_run", "🏃", 9.8, aliases=("run", "ran", "running", "jog", "jogged", "jogging", "mile", "miles", "5k", "10k", "marathon"),
       speed="run", levels={"easy": 8.3, "moderate": 9.8, "hard": 11.8}),
    _a("jog", "Jogging (easy)", "walk_run", "🏃", 7.0, aliases=("light jog",), speed="run"),
    _a("treadmill_walk", "Treadmill walking", "walk_run", "🚶", 3.8, aliases=("treadmill walk", "incline walk"), speed="walk"),
    _a("treadmill_run", "Treadmill running", "walk_run", "🏃", 9.8, aliases=("treadmill", "treadmill run"), speed="run"),
    _a("stairs", "Climbing stairs", "walk_run", "🪜", 8.0, aliases=("stairs", "stair climbing", "steps up")),
    _a("sprints", "Sprint intervals", "walk_run", "⚡", 12.0, aliases=("sprints", "intervals")),
    # --- cycling ---
    _a("bike", "Cycling (outdoors)", "cycling", "🚴", 8.0, aliases=("bike", "biked", "biking", "cycling", "cycled", "cycle", "bike ride", "rode"),
       speed="bike", levels={"easy": 6.8, "moderate": 8.0, "hard": 10.0}),
    _a("bike_leisure", "Bike ride (leisurely)", "cycling", "🚲", 4.0, aliases=("leisure ride", "ride around"), speed="bike"),
    _a("mtb", "Mountain biking", "cycling", "🚵", 8.5, aliases=("mountain bike", "mtb", "trail ride"), levels={"easy": 6.8, "moderate": 8.5, "hard": 14.0}, distance=True),
    _a("stationary_bike", "Stationary bike", "cycling", "🚴", 6.8, aliases=("exercise bike", "stationary", "peloton", "bike machine"),
       levels={"easy": 3.5, "moderate": 6.8, "hard": 8.8}),
    _a("spin", "Spin class", "cycling", "🚴", 8.5, aliases=("spin", "spinning", "cycle class")),
    _a("ebike", "E-bike ride", "cycling", "🚲", 4.0, aliases=("e-bike", "ebike", "electric bike"), distance=True),
    # --- gym & strength ---
    _a("weights", "Weightlifting", "gym", "🏋️", 3.5, aliases=("weights", "lifting", "lifted", "lift", "strength", "resistance", "gym"),
       levels={"easy": 3.5, "moderate": 5.0, "hard": 6.0}),
    _a("circuit", "Circuit training", "gym", "🔁", 8.0, aliases=("circuit",)),
    _a("elliptical", "Elliptical", "gym", "🏃", 5.0, aliases=("elliptical", "cross trainer"), levels={"easy": 4.6, "moderate": 5.0, "hard": 6.8}),
    _a("rower", "Rowing machine", "gym", "🚣", 7.0, aliases=("rowing machine", "rower", "erg", "rowing"), speed="row",
       levels={"easy": 4.8, "moderate": 7.0, "hard": 8.5}),
    _a("stair_climber", "Stair climber", "gym", "🪜", 9.0, aliases=("stairmaster", "stair machine", "stepmill")),
    _a("hiit", "HIIT workout", "gym", "🔥", 8.0, aliases=("hiit", "tabata", "bootcamp", "boot camp")),
    _a("crossfit", "CrossFit-style workout", "gym", "🏋️", 8.0, aliases=("crossfit", "wod")),
    _a("kettlebell", "Kettlebells", "gym", "🏋️", 9.8, aliases=("kettlebell", "kettlebells")),
    _a("calisthenics", "Calisthenics", "gym", "🤸", 3.8, aliases=("push ups", "pushups", "pull ups", "sit ups", "bodyweight", "calisthenics", "burpees"),
       levels={"easy": 2.8, "moderate": 3.8, "hard": 8.0}),
    _a("core", "Core / abs workout", "gym", "💪", 3.8, aliases=("abs", "core", "plank", "crunches")),
    _a("stretching", "Stretching", "gym", "🧘", 2.3, aliases=("stretch", "stretching", "mobility", "foam roll")),
    _a("jump_rope", "Jump rope", "gym", "🪢", 11.8, aliases=("jump rope", "skipping rope", "skip rope"), levels={"easy": 8.8, "moderate": 11.8, "hard": 12.3}),
    # --- classes ---
    _a("yoga", "Yoga", "classes", "🧘", 2.5, aliases=("yoga", "hatha"), levels={"easy": 2.3, "moderate": 2.5, "hard": 4.0}),
    _a("power_yoga", "Power / vinyasa yoga", "classes", "🧘", 4.0, aliases=("power yoga", "vinyasa", "hot yoga")),
    _a("pilates", "Pilates", "classes", "🤸", 3.0, aliases=("pilates", "reformer")),
    _a("zumba", "Zumba / dance fitness", "classes", "💃", 6.5, aliases=("zumba", "dance class", "dance fitness")),
    _a("dance", "Dancing", "classes", "💃", 5.0, aliases=("dance", "dancing", "ballroom", "line dancing")),
    _a("aerobics", "Aerobics", "classes", "🤸", 7.3, aliases=("aerobics", "step aerobics", "step class")),
    _a("barre", "Barre", "classes", "🩰", 3.5, aliases=("barre",)),
    _a("kickboxing", "Kickboxing", "classes", "🥊", 7.3, aliases=("kickboxing", "cardio kickboxing")),
    _a("martial_arts", "Martial arts", "classes", "🥋", 10.3, aliases=("karate", "taekwondo", "judo", "jiu jitsu", "bjj", "martial arts")),
    _a("boxing_bag", "Boxing (punching bag)", "classes", "🥊", 5.5, aliases=("boxing", "punching bag", "heavy bag")),
    _a("tai_chi", "Tai chi", "classes", "🧘", 3.0, aliases=("tai chi", "qigong")),
    # --- sports ---
    _a("basketball", "Basketball", "sports", "🏀", 6.5, aliases=("basketball", "hoops"), levels={"easy": 4.5, "moderate": 6.5, "hard": 8.0}),
    _a("soccer", "Soccer", "sports", "⚽", 7.0, aliases=("soccer", "futbol"), levels={"easy": 7.0, "moderate": 7.0, "hard": 10.0}),
    _a("tennis", "Tennis", "sports", "🎾", 7.3, aliases=("tennis",), levels={"easy": 4.5, "moderate": 7.3, "hard": 8.0}),
    _a("pickleball", "Pickleball", "sports", "🏓", 4.5, aliases=("pickleball",)),
    _a("volleyball", "Volleyball", "sports", "🏐", 4.0, aliases=("volleyball", "beach volleyball"), levels={"easy": 3.0, "moderate": 4.0, "hard": 8.0}),
    _a("baseball", "Baseball / softball", "sports", "⚾", 5.0, aliases=("baseball", "softball", "t-ball")),
    _a("football", "Football (flag / touch)", "sports", "🏈", 8.0, aliases=("football", "flag football", "touch football")),
    _a("golf_walk", "Golf (walking)", "sports", "⛳", 4.8, aliases=("golf", "golfing")),
    _a("golf_cart", "Golf (with a cart)", "sports", "⛳", 3.5, aliases=("golf cart",)),
    _a("bowling", "Bowling", "sports", "🎳", 3.8, aliases=("bowling",)),
    _a("frisbee", "Ultimate frisbee", "sports", "🥏", 8.0, aliases=("frisbee", "ultimate")),
    _a("hockey", "Hockey", "sports", "🏒", 8.0, aliases=("hockey", "ice hockey", "field hockey")),
    _a("racquetball", "Racquetball", "sports", "🎾", 7.0, aliases=("racquetball", "squash")),
    _a("badminton", "Badminton", "sports", "🏸", 5.5, aliases=("badminton",)),
    _a("table_tennis", "Table tennis", "sports", "🏓", 4.0, aliases=("ping pong", "table tennis")),
    _a("lacrosse", "Lacrosse", "sports", "🥍", 8.0, aliases=("lacrosse",)),
    _a("wrestling", "Wrestling", "sports", "🤼", 6.0, aliases=("wrestling",)),
    _a("gymnastics", "Gymnastics", "sports", "🤸", 3.8, aliases=("gymnastics", "tumbling")),
    _a("cheer", "Cheerleading", "sports", "📣", 6.0, aliases=("cheer", "cheerleading")),
    # --- water & outdoors ---
    _a("swim", "Swimming laps", "water", "🏊", 8.3, aliases=("swim", "swimming", "laps", "swam"), speed="swim",
       levels={"easy": 5.8, "moderate": 8.3, "hard": 9.8}),
    _a("swim_leisure", "Swimming (leisurely)", "water", "🏊", 6.0, aliases=("pool", "swim for fun")),
    _a("water_aerobics", "Water aerobics", "water", "🏊", 5.5, aliases=("water aerobics", "aqua aerobics", "aqua fit")),
    _a("kayak", "Kayaking / canoeing", "water", "🛶", 5.0, aliases=("kayak", "kayaking", "canoe", "canoeing", "paddling"), distance=True),
    _a("sup", "Stand-up paddleboarding", "water", "🏄", 6.0, aliases=("paddleboard", "paddle board", "sup")),
    _a("surf", "Surfing", "water", "🏄", 3.0, aliases=("surf", "surfing")),
    _a("ski", "Downhill skiing", "water", "⛷️", 5.3, aliases=("ski", "skiing"), levels={"easy": 4.3, "moderate": 5.3, "hard": 8.0}),
    _a("xc_ski", "Cross-country skiing", "water", "⛷️", 9.0, aliases=("cross country ski", "nordic ski"), distance=True),
    _a("snowboard", "Snowboarding", "water", "🏂", 5.3, aliases=("snowboard", "snowboarding")),
    _a("skate", "Ice skating", "water", "⛸️", 7.0, aliases=("ice skating", "skating")),
    _a("rollerblade", "Rollerblading / roller skating", "water", "🛼", 7.5, aliases=("rollerblade", "rollerblading", "roller skating", "inline skating")),
    _a("climb", "Rock climbing / bouldering", "water", "🧗", 7.5, aliases=("climbing", "bouldering", "rock climbing", "climbing gym")),
    _a("sledding", "Sledding", "water", "🛷", 7.0, aliases=("sledding", "sled")),
    _a("horseback", "Horseback riding", "water", "🐎", 5.5, aliases=("horse riding", "horseback")),
    # --- home & family ---
    _a("yard", "Yard work", "home", "🌳", 4.0, aliases=("yard work", "raking", "leaves", "yardwork")),
    _a("mow", "Mowing the lawn (push mower)", "home", "🌱", 5.5, aliases=("mowing", "mow", "lawn")),
    _a("garden", "Gardening", "home", "🌻", 3.8, aliases=("gardening", "weeding", "planting")),
    _a("shovel", "Shoveling snow", "home", "❄️", 5.3, aliases=("shoveling", "shovel snow", "snow shoveling"), levels={"easy": 5.3, "moderate": 5.3, "hard": 7.5}),
    _a("cleaning", "House cleaning", "home", "🧹", 3.5, aliases=("cleaning", "vacuuming", "mopping", "chores")),
    _a("moving", "Moving furniture / boxes", "home", "📦", 5.8, aliases=("moving", "carrying boxes", "moving furniture")),
    _a("play_kids", "Playing with kids", "home", "🧒", 4.0, aliases=("playing with kids", "play with the kids", "playground", "tag")),
    _a("trampoline", "Trampoline", "home", "🤸", 4.5, aliases=("trampoline",)),
    _a("car_wash", "Washing the car", "home", "🚗", 3.0, aliases=("wash the car", "washing the car")),
    _a("diy", "Home projects / DIY", "home", "🔨", 3.5, aliases=("diy", "home project", "carpentry", "painting the house")),
]
BY_KEY = {a["key"]: a for a in ACTIVITIES}
LEVELS = ("easy", "moderate", "hard")


def kcal(met: float, weight_kg: float | None, minutes: float) -> int:
    """Active calories: what the workout adds on top of resting."""
    w = weight_kg if weight_kg and weight_kg > 0 else DEFAULT_WEIGHT_KG
    return max(0, round((max(met, 1.0) - 1.0) * w * (max(minutes, 0) / 60.0)))


def _from_speed(table: list, speed_kmh: float) -> float:
    met = table[0][1]
    for start, m in table:
        if speed_kmh + SPEED_SLACK >= start:
            met = m
    return met


def met_for(activity: dict, intensity: str | None = None, minutes: float | None = None,
            distance_km: float | None = None) -> float:
    """The MET for this activity: from the pace when distance and time are both known, else the intensity."""
    if activity.get("speed") and distance_km and minutes and minutes > 0:
        speed = distance_km / (minutes / 60.0)
        return _from_speed(SPEED[activity["speed"]], speed)
    levels = activity.get("levels")
    if levels and intensity in levels:
        return levels[intensity]
    return activity["met"]


def estimate(activity_key: str, minutes: float, weight_kg: float | None, *, intensity: str | None = None,
             distance_km: float | None = None) -> dict:
    a = BY_KEY.get(activity_key)
    if not a:
        raise KeyError(activity_key)
    met = met_for(a, intensity, minutes, distance_km)
    out = {"activity": a["key"], "name": a["name"], "met": met, "kcal": kcal(met, weight_kg, minutes),
           "minutes": minutes, "weight_kg": weight_kg or DEFAULT_WEIGHT_KG, "weight_assumed": not weight_kg}
    if distance_km and minutes:
        out["speed_kmh"] = round(distance_km / (minutes / 60.0), 1)
    return out


def _words(s: str) -> str:
    return " " + re.sub(r"[^a-z0-9]+", " ", (s or "").lower()).strip() + " "


def search(q: str, limit: int = 8) -> list[dict]:
    """Activities matching some words ("bike", "ran a mile", "pickleball"), best first."""
    text = _words(q)
    if not text.strip():
        return []
    scored = []
    for a in ACTIVITIES:
        names = [a["name"].lower()] + [x.lower() for x in a["aliases"]]
        best = 0
        for n in names:
            nw = _words(n)
            if nw in text:                          # the whole name/alias appears in what was said
                best = max(best, 100 + len(n))
            elif text.strip() in n and len(text.strip()) >= 3:   # typing part of a name: "pick" -> Pickleball
                best = max(best, 50 + len(text.strip()))
        if best:
            scored.append((best, a))
    scored.sort(key=lambda s: -s[0])
    return [a for _, a in scored[:limit]]


def catalog() -> list[dict]:
    """The presets grouped by category, for the workout sheet."""
    out = []
    for key, label in CATEGORIES:
        items = [{k: a[k] for k in ("key", "name", "emoji", "met", "distance", "levels", "aliases")} for a in ACTIVITIES if a["category"] == key]
        out.append({"key": key, "label": label, "activities": items})
    return out
