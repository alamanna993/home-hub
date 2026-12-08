"""Offline Bible lookup and search for Emerald, so it can quote scripture with no internet and on the local
backup brain. Reads the slim SQLite copy kept on the server (assistant-bots `bible-refresh.sh`); the parsing
and text cleaning follow the assistant-bots `scripts/bible` CLI.

Tables: translations(code, name, verses); books(id, osis_id, name, canon_order);
verses(id, code, book_id, chapter, verse, text); verses_fts (FTS5, content=verses)."""
import datetime
import os
import re
import sqlite3

DB = os.environ.get("BIBLE_DB", "/bible/bible-cli.db")
DEFAULT = os.environ.get("BIBLE_DEFAULT_VERSION", "ESV2")
MAX_VERSES = 60

ALIASES = {  # extra spellings -> canonical book name (the db has full names + OSIS ids)
    "gen": "Genesis", "ex": "Exodus", "exo": "Exodus", "lev": "Leviticus", "num": "Numbers",
    "deut": "Deuteronomy", "dt": "Deuteronomy", "josh": "Joshua", "judg": "Judges", "jdg": "Judges",
    "ruth": "Ruth", "sam": "Samuel", "kgs": "Kings", "ki": "Kings", "chr": "Chronicles", "chron": "Chronicles",
    "neh": "Nehemiah", "esth": "Esther", "est": "Esther", "ps": "Psalms", "psa": "Psalms", "psalm": "Psalms",
    "pss": "Psalms", "prov": "Proverbs", "pr": "Proverbs", "prv": "Proverbs", "eccl": "Ecclesiastes",
    "ecc": "Ecclesiastes", "qoh": "Ecclesiastes", "song": "Song of Solomon", "sos": "Song of Solomon",
    "song of songs": "Song of Solomon", "canticles": "Song of Solomon", "isa": "Isaiah", "is": "Isaiah",
    "jer": "Jeremiah", "lam": "Lamentations", "ezek": "Ezekiel", "eze": "Ezekiel", "dan": "Daniel",
    "hos": "Hosea", "joel": "Joel", "amos": "Amos", "obad": "Obadiah", "ob": "Obadiah", "jon": "Jonah",
    "mic": "Micah", "nah": "Nahum", "hab": "Habakkuk", "zeph": "Zephaniah", "zep": "Zephaniah",
    "hag": "Haggai", "zech": "Zechariah", "zec": "Zechariah", "mal": "Malachi", "matt": "Matthew",
    "mt": "Matthew", "mk": "Mark", "mrk": "Mark", "lk": "Luke", "luk": "Luke", "jn": "John", "jhn": "John",
    "acts": "Acts", "act": "Acts", "rom": "Romans", "ro": "Romans", "cor": "Corinthians", "gal": "Galatians",
    "eph": "Ephesians", "phil": "Philippians", "php": "Philippians", "col": "Colossians",
    "thess": "Thessalonians", "th": "Thessalonians", "tim": "Timothy", "tit": "Titus", "philem": "Philemon",
    "phm": "Philemon", "heb": "Hebrews", "jas": "James", "jam": "James", "pet": "Peter", "pt": "Peter",
    "jude": "Jude", "rev": "Revelation", "revelations": "Revelation", "apoc": "Revelation",
}
NUMBERED = {"1": "1", "2": "2", "3": "3", "i": "1", "ii": "2", "iii": "3", "first": "1", "second": "2", "third": "3"}
DAILY = [  # well-known passages for the daily scripture; cycles by day of the year (same list as the CLI)
    "Psalm 23:1-3", "John 3:16-17", "Romans 8:28", "Philippians 4:6-7", "Isaiah 40:31", "Proverbs 3:5-6",
    "Jeremiah 29:11", "Joshua 1:9", "Matthew 11:28-30", "Psalm 46:1-2", "2 Corinthians 5:17", "Romans 12:2",
    "Galatians 5:22-23", "Ephesians 2:8-9", "Hebrews 11:1", "1 Corinthians 13:4-7", "Psalm 119:105",
    "Isaiah 41:10", "Matthew 6:33-34", "Romans 5:8", "Lamentations 3:22-23", "Psalm 121:1-2",
    "John 14:27", "1 Peter 5:7", "James 1:2-4", "Micah 6:8", "Colossians 3:23", "Psalm 37:4-5",
    "2 Timothy 1:7", "Hebrews 12:1-2", "Romans 15:13", "Psalm 27:1", "John 15:5", "Matthew 5:14-16",
    "Deuteronomy 31:8", "Psalm 34:18", "Isaiah 26:3", "1 John 4:18-19", "Philippians 4:13", "Psalm 91:1-2",
    "Romans 8:38-39", "Ephesians 3:20-21", "John 11:25-26", "Psalm 139:13-14", "2 Corinthians 12:9",
    "Proverbs 16:3", "Zephaniah 3:17", "Matthew 28:19-20", "Psalm 51:10-12", "Hebrews 4:16", "James 1:5",
    "1 Thessalonians 5:16-18", "Psalm 16:8", "Isaiah 43:2", "John 10:10", "Romans 10:9", "Psalm 103:1-5",
    "Colossians 3:12-14", "Psalm 62:1-2", "Ephesians 6:10-11", "Galatians 2:20", "Psalm 145:18",
    "Matthew 5:3-10", "Nehemiah 8:10", "Psalm 118:24", "John 8:12", "Isaiah 53:5", "1 Corinthians 10:13",
    "Psalm 19:14", "Proverbs 18:10", "Romans 12:9-12", "Philippians 1:6", "Psalm 32:8", "Exodus 14:14",
    "Hebrews 13:5-6", "John 16:33", "Psalm 55:22", "Isaiah 55:8-9", "Matthew 22:37-39", "Ephesians 4:32",
    "1 John 1:9", "Psalm 90:12", "Romans 6:23", "Psalm 4:8", "2 Chronicles 7:14", "John 1:1-5",
    "Psalm 100:1-5", "Revelation 21:4", "Psalm 73:26", "1 Peter 2:9", "Colossians 3:2", "Psalm 30:5",
    "Proverbs 4:23", "Matthew 7:7-8", "Psalm 84:11", "Ecclesiastes 3:1", "Psalm 18:2", "John 13:34-35",
]

_SMALL = r"(?:of|the|and|to|in|for|a|an|with|on|by|from|at|as|is|his|her|my|your|our)"
_CAP = r"[A-Z][\w'’-]*"
_HEADING = re.compile(rf"([.?!;:,”’\"')\]])\s+({_CAP}(?:\s+(?:{_CAP}|{_SMALL}))+)\s*$")
REF = re.compile(r"^\s*(?P<book>(?:[123]|i{1,3})?\s*[A-Za-z][A-Za-z .]*?)\s*(?P<ch>\d+)"
                 r"(?::(?P<v1>\d+)(?:\s*[-–]\s*(?:(?P<ch2>\d+):)?(?P<v2>\d+))?)?\s*$")


_NAMES = sorted(set(ALIASES.values()) | {"Ezra", "Job", "Psalm"} |
                {"gen", "deut", "ps", "psa", "prov", "isa", "jer", "ezek", "matt", "mt", "mk", "lk", "jn", "rom", "cor",
                 "eph", "phil", "heb", "rev", "thess"}, key=len, reverse=True)
# "John 3:16", "1 Cor 13:4", "Psalm 23:1": a reference written in a message (not "at 6:30")
REF_IN_TEXT = re.compile(r"\b(?:[123]\s?)?(?:" + "|".join(re.escape(n) for n in _NAMES) + r")\.?\s\d{1,3}:\d{1,3}"
                         r"(?:\s?[-–]\s?\d{1,3}(?::\d{1,3})?)?", re.I)


class BibleError(Exception):
    """A message for the model to pass on (unknown book, not found, database missing)."""


def clean(text: str) -> str:
    """Backstop for import leftovers: footnote markers ([21], †) and a section heading glued to the end of a
    verse ("... living water. Jeremiah Prays for Deliverance"). The source copies were cleaned on 2026-12-01
    (including NKJV footnote letters glued to words), so this rarely has anything to do."""
    t = re.sub(r"\s*\[\d+\]", "", text)
    t = t.replace("†", "")
    t = _HEADING.sub(r"\1", t)
    return re.sub(r"\s{2,}", " ", t).strip()


def _db() -> sqlite3.Connection:
    if not os.path.exists(DB):
        raise BibleError("The offline Bible isn't installed on this server, so I can't look scripture up right now.")
    # immutable: the folder is mounted read-only, and the refresh script replaces the whole file
    return sqlite3.connect(f"file:{DB}?mode=ro&immutable=1", uri=True)


def _versions(c) -> dict:
    return {code: (name, n) for code, name, n in c.execute("SELECT code, name, verses FROM translations")}


def _version(c, v: str | None) -> str:
    v = (v or DEFAULT).upper().strip()
    have = _versions(c)
    if v not in have:   # "ESV" / "NKJV" -> the full owner-licensed copies
        v = v + "2" if v + "2" in have else v
    if v not in have:
        raise BibleError(f"Version {v} isn't stored here. Available: {', '.join(sorted(have))}.")
    return v


def _book(c, raw: str):
    s = re.sub(r"\s+", " ", raw.strip().lower().rstrip("."))
    num = ""
    # "1 John" / "1john", or "I John" / "first John". A Roman numeral or a word needs a space after it, or
    # "Isaiah" would read as "I saiah" (1 Saiah) and not be found.
    m = re.match(r"^(?:(1|2|3)\s*|(i{1,3}|first|second|third)\s+)(.+)$", s)
    if m and m.group(3) and not m.group(3)[0].isdigit():
        num, s = NUMBERED[m.group(1) or m.group(2)], m.group(3).strip()
    s = ALIASES.get(s, s)
    want = (num + " " + s).strip().lower() if num else s.lower()
    books = c.execute("SELECT id, name, osis_id FROM books ORDER BY canon_order").fetchall()
    for bid, name, osis in books:
        if want in (name.lower(), (osis or "").lower()):
            return bid, name
    for bid, name, osis in books:
        n = name.lower()
        if n.startswith(want) and (not num or n.startswith(num + " ")):
            return bid, name
    return None, None


def passage(reference: str, version: str | None = None) -> dict:
    """A passage as data: {"reference": "Psalms 23:1-3", "version": "ESV", "verses": [{"ref": "1", "text"}]}."""
    text = lookup(reference, version)
    head, body = (text.split("\n") + [""])[:2]
    m = re.match(r"^(.+) \((\w+)\)$", head)
    parts = re.split(r"\[([\d:]+)\] ", body)
    if len(parts) > 1:   # "[16] Rejoice always, [17] pray ..."
        verses = [{"ref": parts[i], "text": parts[i + 1].strip()} for i in range(1, len(parts) - 1, 2)]
    else:
        verses = [{"ref": head.rsplit(":", 1)[-1].split(" ")[0] if m else "", "text": body.strip()}]
    return {"reference": m.group(1) if m else head, "version": m.group(2) if m else "", "verses": verses}


# December 1 to 25: the Christmas story, one passage a day, from the prophets to the manger
CHRISTMAS = [
    "Isaiah 9:2", "Isaiah 7:14", "Micah 5:2", "Isaiah 9:6-7", "Isaiah 11:1-2", "Jeremiah 23:5-6",
    "Isaiah 40:3-5", "Luke 1:30-33", "Luke 1:46-49", "Luke 1:76-79", "Matthew 1:20-21", "Matthew 1:22-23",
    "Galatians 4:4-5", "John 1:1-5", "John 1:9-12", "John 1:14", "Philippians 2:5-8", "Colossians 1:15-17",
    "Hebrews 1:1-3", "1 John 4:9-10", "Luke 2:1-5", "Luke 2:6-7", "Luke 2:8-9", "Luke 2:13-14", "Luke 2:10-11",
]


def daily_reference(day: datetime.date | None = None) -> str:
    day = day or datetime.date.today()
    if day.month == 12 and day.day <= len(CHRISTMAS):
        return CHRISTMAS[day.day - 1]
    return DAILY[day.toordinal() % len(DAILY)]


def lookup(reference: str, version: str | None = None) -> str:
    """A verse, a range ("Rom 8:28-39", "John 3:16-4:2") or a whole chapter ("Psalm 23")."""
    with _db() as c:
        code = _version(c, version)
        m = REF.match(reference or "")
        if not m:
            raise BibleError(f"I couldn't read the reference {reference!r}. Examples: 'John 3:16', 'Rom 8:28-39', 'Psalm 23'.")
        bid, name = _book(c, m.group("book"))
        if not bid:
            raise BibleError(f"There's no book called {m.group('book').strip()!r}.")
        ch = int(m.group("ch"))
        v1 = int(m.group("v1")) if m.group("v1") else None
        ch2 = int(m.group("ch2")) if m.group("ch2") else ch
        v2 = int(m.group("v2")) if m.group("v2") else v1
        if v1 is None:
            rows = c.execute("SELECT chapter, verse, text FROM verses WHERE code=? AND book_id=? AND chapter=? ORDER BY verse",
                             (code, bid, ch)).fetchall()
        else:
            rows = c.execute("SELECT chapter, verse, text FROM verses WHERE code=? AND book_id=? AND "
                             "(chapter*1000+verse) BETWEEN ? AND ? ORDER BY chapter, verse",
                             (code, bid, ch * 1000 + v1, ch2 * 1000 + v2)).fetchall()
    if not rows:
        raise BibleError(f"{reference} isn't in {code}.")
    more = len(rows) > MAX_VERSES
    rows = rows[:MAX_VERSES]
    last = rows[-1]
    span = f"{ch}:{rows[0][1]}" + (f"-{last[1]}" if len(rows) > 1 and last[0] == ch else
                                    f"-{last[0]}:{last[1]}" if last[0] != ch else "")
    multi = rows[0][0] != last[0]
    body = (" ".join(f"[{f'{r[0]}:' if multi else ''}{r[1]}] {clean(r[2])}" for r in rows) if len(rows) > 1
            else clean(rows[0][2]))
    out = f"{name} {span} ({label(code)})\n{body}"
    return out + (f"\n(first {MAX_VERSES} verses shown; ask for a smaller range)" if more else "")


def _fts(words: str) -> str:
    phrases = re.findall(r"'([^']+)'|\"([^\"]+)\"", words or "")
    rest = re.sub(r"'[^']*'|\"[^\"]*\"", " ", words or "")
    terms = [f'"{(a or b).strip()}"' for a, b in phrases if (a or b).strip()]
    terms += [f'"{w}"' for w in re.findall(r"[A-Za-z0-9]+", rest)]
    if not terms:
        raise BibleError("Give some words to search for.")
    return " AND ".join(terms)


def search(words: str, version: str | None = None, book: str | None = None, limit: int = 8) -> str:
    """Verses containing all the words (a phrase in quotes must appear as written)."""
    limit = min(max(int(limit or 8), 1), 25)
    with _db() as c:
        code = _version(c, version)
        sql = ("SELECT b.name, v.chapter, v.verse, v.text FROM verses_fts f JOIN verses v ON v.id=f.rowid "
               "JOIN books b ON b.id=v.book_id WHERE verses_fts MATCH ? AND v.code=?")
        args = [_fts(words), code]
        if book:
            bid, _ = _book(c, book)
            if not bid:
                raise BibleError(f"There's no book called {book!r}.")
            sql += " AND v.book_id=?"
            args.append(bid)
        total = c.execute(f"SELECT COUNT(*) FROM ({sql})", args).fetchone()[0]
        rows = c.execute(sql + " ORDER BY b.canon_order, v.chapter, v.verse LIMIT ?", args + [limit]).fetchall()
    if not rows:
        raise BibleError(f"No verses in {code} contain: {words}")
    head = f"{total} verse(s) in {label(code)} contain: {words}" + (f" (first {limit})" if total > limit else "")
    return head + "\n" + "\n".join(f"- {n} {ch}:{v}: {clean(t)}" for n, ch, v, t in rows)


def daily(version: str | None = None) -> str:
    day = datetime.date.today()
    return f"Scripture for {day:%A, %B %d}:\n" + lookup(daily_reference(day), version)


import contextvars  # noqa: E402

# What the Bible tools returned this turn, so a small local model's reply can be checked for the actual text
RESULTS: contextvars.ContextVar[list | None] = contextvars.ContextVar("bible_results", default=None)


def begin_turn() -> None:
    RESULTS.set([])


def record(text: str) -> None:
    out = RESULTS.get()
    if out is not None:
        out.append(text)


def quoted(reply: str, result: str) -> bool:
    """Whether a reply carries a result's scripture (its first verse, roughly), or the result was only an error."""
    header = re.compile(r"^.+ \d+:\d+\S* \([A-Z0-9]+\)$")   # "John 3:16 (ESV)" (the daily verse has two headings)
    lines = [ln for ln in result.split("\n")[1:] if ln.strip() and not header.match(ln)]
    if not lines:
        return True
    first = re.sub(r"^(- [^:]+:\d+: |\[[\d:]+\] )", "", lines[0]).strip()   # "- Psalms 37:7: " / "[4] "
    words = re.findall(r"[a-z]+", first.lower())[:8]
    return " ".join(words) in " ".join(re.findall(r"[a-z]+", (reply or "").lower()))


def label(code: str) -> str:
    """ESV2 / NKJV2 are just the database's names for the full copies; people know them as ESV and NKJV."""
    return code[:-1] if code in ("ESV2", "NKJV2") else code


def versions_list() -> list[dict]:
    """[{"code": "ESV", "name": "English Standard Version"}, ...] in the order people expect them."""
    order = ["ESV", "NKJV", "KJV", "BSB", "ASV"]
    full = {"ESV": "English Standard Version", "NKJV": "New King James Version"}   # stored as "ESV2" / "NKJV2"
    with _db() as c:
        rows = [{"code": label(code), "name": full.get(label(code), name)} for code, (name, _n) in _versions(c).items()]
    return sorted(rows, key=lambda r: (order.index(r["code"]) if r["code"] in order else 99, r["code"]))


def normalize(version: str | None) -> str | None:
    """A version people can pick, as they know it ("esv" -> "ESV"), or None when it isn't stored here."""
    if not version:
        return None
    try:
        with _db() as c:
            return label(_version(c, version))
    except BibleError:
        return None


def available() -> bool:
    return os.path.exists(DB)
