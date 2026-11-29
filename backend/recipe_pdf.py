"""Recipes as PDF: one recipe, or a whole cookbook with a cover, contents and bookmarks.

Set in the app's own typefaces (Source Serif 4 for reading, Atkinson Hyperlegible Next
for labels), bundled under assets/fonts as TrueType so every server renders the same.
"""
import io
import os
import re
import unicodedata
from datetime import date
from xml.sax.saxutils import escape

from PIL import Image as PILImage
from reportlab.lib import colors
from reportlab.lib.enums import TA_CENTER
from reportlab.lib.pagesizes import LETTER
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import inch
from reportlab.lib.utils import ImageReader
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import (
    BaseDocTemplate, Flowable, Frame, Image, KeepTogether, ListFlowable, ListItem, NextPageTemplate,
    PageBreak, PageTemplate, Paragraph, Spacer,
)
from reportlab.platypus.flowables import BalancedColumns
from reportlab.platypus.tableofcontents import TableOfContents

FONT_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "assets", "fonts")
SERIF, SERIF_BOLD, SERIF_ITALIC = "SourceSerif4", "SourceSerif4-Semibold", "SourceSerif4-Italic"
SANS, SANS_BOLD = "Atkinson", "Atkinson-Bold"

# The app's palette, on paper
INK = colors.HexColor("#25282D")
MUTED = colors.HexColor("#62666D")
LINE = colors.HexColor("#DCD8D1")
ACTION = colors.HexColor("#3D5A80")
HONEY = colors.HexColor("#A8701A")

PAGE_W, PAGE_H = LETTER
MARGIN = 0.75 * inch
BODY_W = PAGE_W - 2 * MARGIN

_registered = False
_glyphs: dict[str, set[int]] = {}


def _register() -> None:
    global _registered
    if _registered:
        return
    files = {
        SERIF: "SourceSerif4-Regular.ttf", SERIF_BOLD: "SourceSerif4-Semibold.ttf",
        SERIF_ITALIC: "SourceSerif4-Italic.ttf",
        SANS: "AtkinsonHyperlegibleNext-Regular.ttf", SANS_BOLD: "AtkinsonHyperlegibleNext-Bold.ttf",
    }
    for name, file in files.items():
        font = TTFont(name, os.path.join(FONT_DIR, file))
        pdfmetrics.registerFont(font)
        _glyphs[name] = set(font.face.charToGlyph.keys())
    pdfmetrics.registerFontFamily(SERIF, normal=SERIF, bold=SERIF_BOLD, italic=SERIF_ITALIC, boldItalic=SERIF_BOLD)
    pdfmetrics.registerFontFamily(SANS, normal=SANS, bold=SANS_BOLD, italic=SANS, boldItalic=SANS_BOLD)
    _registered = True


# ---------------------------------------------------------------------------
# Text: keep every character printable in the bundled (Latin) fonts
# ---------------------------------------------------------------------------
_SWAPS = {"⁄": "/", " ": " ", " ": " ", "​": "", "﻿": "",
          "Ł": "L", "ł": "l", "Đ": "D", "đ": "d", "Ø": "O", "ø": "o", "Œ": "OE", "œ": "oe", "ß": "ss"}


def _printable(text: str) -> str:
    """'⅓ cup' -> '1/3 cup'; accents the fonts lack lose the accent; anything else is dropped."""
    have = _glyphs[SERIF] & _glyphs[SANS]
    out = []
    for ch in text:
        if ord(ch) in have or ch in "\n\t":
            out.append(ch)
            continue
        if ch in _SWAPS:
            out.append(_SWAPS[ch])
            continue
        decomposed = unicodedata.normalize("NFKD", ch)
        kept = "".join(_SWAPS.get(c, c) for c in decomposed if ord(c) in have or c in _SWAPS)
        if re.fullmatch(r"\d+/\d+", kept) and out and out[-1][-1:].isdigit():
            kept = " " + kept          # '1⅓' -> '1 1/3', not '11/3'
        out.append(kept)
    return "".join(out)


def _p(text: str | None) -> str:
    """Plain text -> safe Paragraph markup"""
    return escape(_printable(text or "")).replace("\n", "<br/>")


# ---------------------------------------------------------------------------
# Styles
# ---------------------------------------------------------------------------
def _styles() -> dict[str, ParagraphStyle]:
    return {
        "title": ParagraphStyle("RecipeTitle", fontName=SERIF_BOLD, fontSize=26, leading=31, textColor=INK, spaceAfter=6),
        "desc": ParagraphStyle("Desc", fontName=SERIF_ITALIC, fontSize=12.5, leading=18, textColor=INK, spaceAfter=8),
        "facts": ParagraphStyle("Facts", fontName=SANS, fontSize=10, leading=14, textColor=MUTED, spaceAfter=4),
        "h2": ParagraphStyle("H2", fontName=SANS_BOLD, fontSize=11, leading=14, textColor=HONEY, spaceBefore=14, keepWithNext=1,
                             spaceAfter=6),
        "group": ParagraphStyle("Group", fontName=SERIF_BOLD, fontSize=12, leading=16, textColor=INK, spaceBefore=6, keepWithNext=1,
                                spaceAfter=2),
        "ing": ParagraphStyle("Ing", fontName=SERIF, fontSize=11.5, leading=16, textColor=INK, leftIndent=11, firstLineIndent=-11),
        "step": ParagraphStyle("Step", fontName=SERIF, fontSize=12, leading=18, textColor=INK, spaceAfter=7),
        "note": ParagraphStyle("Note", fontName=SERIF_ITALIC, fontSize=11.5, leading=17, textColor=INK),
        "small": ParagraphStyle("Small", fontName=SANS, fontSize=9, leading=12, textColor=MUTED),
        "caption": ParagraphStyle("Caption", fontName=SERIF_ITALIC, fontSize=8.5, leading=11, textColor=MUTED),
        "cover": ParagraphStyle("Cover", fontName=SERIF_BOLD, fontSize=40, leading=46, textColor=INK, alignment=TA_CENTER),
        "coversub": ParagraphStyle("CoverSub", fontName=SANS, fontSize=13, leading=18, textColor=MUTED, alignment=TA_CENTER),
        "toch": ParagraphStyle("TocH", fontName=SERIF_BOLD, fontSize=22, leading=28, textColor=INK, spaceAfter=14),
        "toc": ParagraphStyle("Toc", fontName=SERIF, fontSize=12, leading=20, textColor=INK),
    }


class Rule(Flowable):
    """A thin honey line under the title, like the app's accent"""
    def __init__(self, width: float, color=HONEY, thickness: float = 1.2):
        super().__init__()
        self.width, self.color, self.thickness = width, color, thickness

    def wrap(self, *_):
        return self.width, self.thickness + 8

    def draw(self):
        self.canv.setStrokeColor(self.color)
        self.canv.setLineWidth(self.thickness)
        self.canv.line(0, 4, self.width, 4)


def _photo(image_url: str | None, media_dir: str, max_w: float, max_h: float, align: str = "LEFT") -> Image | None:
    """Only photos stored in HomeHub's media folder; nothing is fetched from the internet."""
    if not image_url or not image_url.startswith("/media/"):
        return None
    path = os.path.join(media_dir, os.path.basename(image_url))
    if not os.path.isfile(path):
        return None
    try:
        with PILImage.open(path) as im:
            im = im.convert("RGB")
            im.thumbnail((1400, 1400))       # sharp in print, small in the file
            buf = io.BytesIO()
            im.save(buf, "JPEG", quality=82, optimize=True)
        buf.seek(0)
        w, h = ImageReader(buf).getSize()
        scale = min(max_w / w, max_h / h)
        buf.seek(0)
        return Image(buf, width=w * scale, height=h * scale, hAlign=align)
    except Exception:  # noqa: BLE001 — a broken photo shouldn't stop the export
        return None


def _minutes(m: int | None) -> str | None:
    if not m:
        return None
    h, mins = divmod(int(m), 60)
    return f"{h} hr {mins} min" if h and mins else f"{h} hr" if h else f"{mins} min"


def _is_heading(line: str) -> bool:
    s = line.strip()
    return s.endswith(":") and len(s) < 60


def recipe_story(r, st: dict, media_dir: str, photos: bool = True) -> list:
    """The flowables for one recipe, starting with its title (each recipe starts a page)."""
    head = [Paragraph(_p(r.title), st["title"]), Rule(BODY_W * 0.18)]
    if r.description:
        head.append(Paragraph(_p(r.description), st["desc"]))
    total = (r.prep_minutes or 0) + (r.cook_minutes or 0)
    facts = [f"<b>{k}</b>&nbsp;&nbsp;{escape(v)}" for k, v in (
        ("Prep", _minutes(r.prep_minutes)), ("Cook", _minutes(r.cook_minutes)),
        ("Total", _minutes(total)), ("Serves", _printable(r.servings or "") or None)) if v]
    if facts:
        head.append(Paragraph("&nbsp;&nbsp;&nbsp;·&nbsp;&nbsp;&nbsp;".join(facts), st["facts"]))
    tags = [t for t in ([r.cuisine] if r.cuisine else []) + list(r.tags or []) if t]
    if tags:
        head.append(Paragraph(_p("  ·  ".join(tags)), st["small"]))
    pic = _photo(r.image_url, media_dir, BODY_W, 2.7 * inch) if photos else None
    if pic:
        head += [Spacer(1, 10), pic]
        if getattr(r, "image_source", None) == "ai":
            head += [Spacer(1, 3), Paragraph("Picture drawn by Emerald", st["caption"])]
        elif getattr(r, "image_credit_url", None):
            from urllib.parse import urlparse
            site = (urlparse(r.image_credit_url).hostname or "").removeprefix("www.")
            if site:
                head += [Spacer(1, 3), Paragraph(f"Photo: {escape(site)}", st["caption"])]
    story: list = head

    # Ingredients, in two balanced columns when the list is long
    lines = [l for l in (r.ingredients or []) if l and l.strip()]
    if lines:
        items = []
        for line in lines:
            if _is_heading(line):
                items.append(Paragraph(_p(line.strip().rstrip(":")), st["group"]))
            else:
                items.append(Paragraph(f'<font color="#A8701A">•</font>&nbsp;&nbsp;{_p(line.strip())}', st["ing"]))
                items.append(Spacer(1, 3))
        body = [BalancedColumns(items, nCols=2, innerPadding=14)] if len(lines) > 9 else items
        story.append(KeepTogether([Paragraph("INGREDIENTS", st["h2"]), *body]))

    # Method: numbered steps, headings as group titles
    steps = [s for s in (r.steps or []) if s and s.strip()]
    if steps:
        story.append(Paragraph("METHOD", st["h2"]))
        run: list = []

        def flush():
            if run:
                story.append(ListFlowable(
                    [ListItem(Paragraph(_p(s), st["step"]), leftIndent=22) for s in run],
                    bulletType="1", start=flush.n, bulletFontName=SANS_BOLD, bulletFontSize=11,
                    bulletColor=HONEY, leftIndent=22))
                flush.n += len(run)
                run.clear()
        flush.n = 1
        for s in steps:
            if _is_heading(s):
                flush()
                story.append(Paragraph(_p(s.strip().rstrip(":")), st["group"]))
            else:
                run.append(s.strip())
        flush()

    if r.notes:
        story += [Paragraph("FAMILY NOTES", st["h2"]), Paragraph(_p(r.notes), st["note"])]
    card = _photo(getattr(r, "card_image_url", None), media_dir, BODY_W, 6 * inch) if photos else None
    if card:
        story.append(KeepTogether([Paragraph("FROM THE ORIGINAL CARD", st["h2"]), Spacer(1, 4), card]))
    if r.source_url:
        url = escape(r.source_url)
        story += [Spacer(1, 14), Paragraph(f'Source: <link href="{url}" color="#3D5A80">{_p(r.source_url)}</link>', st["small"])]
    return story


# ---------------------------------------------------------------------------
# Documents
# ---------------------------------------------------------------------------
class _Doc(BaseDocTemplate):
    def __init__(self, buf, footer: str, title: str, cover: bool = True, **kw):
        super().__init__(buf, pagesize=LETTER, leftMargin=MARGIN, rightMargin=MARGIN, topMargin=MARGIN,
                         bottomMargin=MARGIN, title=title, author="HomeHub", creator="HomeHub", **kw)
        self.footer = footer
        frame = Frame(MARGIN, MARGIN, BODY_W, PAGE_H - 2 * MARGIN, id="body", leftPadding=0, rightPadding=0,
                      topPadding=0, bottomPadding=0)
        body = PageTemplate("body", frames=[frame], onPage=self._footer)
        # The first template is the first page's: a cookbook opens on its cover, a single recipe on a body page
        self.addPageTemplates([PageTemplate("cover", frames=[frame]), body] if cover else [body])
        self._n = 0

    def _footer(self, canv, doc):
        canv.saveState()
        canv.setStrokeColor(LINE)
        canv.setLineWidth(0.6)
        canv.line(MARGIN, MARGIN - 18, PAGE_W - MARGIN, MARGIN - 18)
        canv.setFont(SANS, 8.5)
        canv.setFillColor(MUTED)
        canv.drawString(MARGIN, MARGIN - 31, _printable(self.footer))
        canv.drawRightString(PAGE_W - MARGIN, MARGIN - 31, str(doc.page))
        canv.restoreState()

    def afterFlowable(self, flowable):
        # Each recipe title becomes a contents line and a PDF bookmark
        if isinstance(flowable, Paragraph) and flowable.style.name == "RecipeTitle":
            text = flowable.getPlainText()
            key = f"r{self._n}"
            self._n += 1
            self.canv.bookmarkPage(key)
            self.canv.addOutlineEntry(text, key, level=0)
            self.notify("TOCEntry", (0, escape(text), self.page, key))

    def handle_documentBegin(self):
        self._n = 0
        super().handle_documentBegin()


def recipe_pdf(r, media_dir: str, photos: bool = True) -> bytes:
    """One recipe, ready to print or keep."""
    _register()
    st = _styles()
    buf = io.BytesIO()
    doc = _Doc(buf, footer=f"{_printable(r.title)}  ·  HomeHub", title=_printable(r.title), cover=False)
    doc.build(recipe_story(r, st, media_dir, photos))
    return buf.getvalue()


def cookbook_pdf(recipes: list, media_dir: str, title: str = "Our Family Cookbook", photos: bool = True) -> bytes:
    """Several recipes: a cover, a clickable contents page, then one recipe per page."""
    _register()
    st = _styles()
    title = _printable(title.strip() or "Our Family Cookbook")
    buf = io.BytesIO()
    doc = _Doc(buf, footer=title, title=title)

    count = len(recipes)
    story: list = [Spacer(1, PAGE_H * 0.26), Paragraph(escape(title), st["cover"]), Spacer(1, 14),
                   Rule(BODY_W, color=HONEY, thickness=1.5), Spacer(1, 14),
                   Paragraph(f"{count} recipe{'s' if count != 1 else ''}  ·  {date.today():%B %Y}", st["coversub"])]
    cover_pic = next((p for p in (_photo(r.image_url, media_dir, BODY_W, 3.2 * inch, "CENTER") for r in recipes[:6]) if p), None) if photos else None
    if cover_pic:
        story += [Spacer(1, 28), cover_pic]

    toc = TableOfContents(dotsMinLevel=0)
    toc.levelStyles = [st["toc"]]
    story += [NextPageTemplate("body"), PageBreak(), Paragraph("Contents", st["toch"]), toc]
    for r in recipes:
        story.append(PageBreak())
        story += recipe_story(r, st, media_dir, photos)
    doc.multiBuild(story)
    return buf.getvalue()


def safe_filename(name: str, fallback: str = "recipe") -> str:
    cleaned = re.sub(r"[^\w\- ]+", "", unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode()).strip()
    return (re.sub(r"\s+", " ", cleaned)[:80] or fallback) + ".pdf"
