"""議事録の PDF を作る。"""
import io
import re
from datetime import date
from pathlib import Path
from xml.sax.saxutils import escape

from pypdf import PdfReader, PdfWriter
from reportlab.lib.colors import HexColor
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import KeepTogether, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

FONTS = Path(__file__).resolve().parent / "fonts"
pdfmetrics.registerFont(TTFont("Body", FONTS / "BIZUDGothic-Regular.ttf"))
pdfmetrics.registerFont(TTFont("Bold", FONTS / "BIZUDGothic-Bold.ttf"))
NAVY, LINE, MUTE, PALE = HexColor("#1f2d4f"), HexColor("#c9ced8"), HexColor("#5b6472"), HexColor("#eef1f6")
WEEK = "月火水木金土日"


def style(name, font="Body", size=10, lead=16, **more):
    return ParagraphStyle(name, fontName=font, fontSize=size, leading=lead, wordWrap="CJK", **more)


TITLE = style("title", "Bold", 18, 25, textColor=NAVY)
HEAD = style("head", "Bold", 12.5, 18, textColor=NAVY, spaceBefore=12, spaceAfter=5)
TOPIC = style("topic", "Bold", 10.5, 16, spaceBefore=6)
BODY = style("body")
ITEM = style("item", leftIndent=12, bulletIndent=1, bulletFontName="Body", bulletFontSize=10, spaceAfter=2)
CELL = style("cell", size=9.5, lead=14)
CELLHEAD = style("cellhead", "Bold", 9.5, 14, textColor=NAVY)
NOTE = style("note", size=8, lead=12, textColor=MUTE)


def day_text(iso, year):
    d = date.fromisoformat(iso)
    return (f"{d.year}年" if d.year != year else "") + f"{d.month}月{d.day}日({WEEK[d.weekday()]})"


def when_text(x, year):
    if not x.get("date"):
        return x.get("when") or "未定"
    return day_text(x["date"], year) + ("※" if x.get("check") else "")


def plan_when(x, year):
    """予定の日にち。何日か続くときは、終わりの日も分かるように発言の言い方も添える"""
    long = x.get("date") and len(re.findall(r"[0-9０-９]日", x.get("when") or "")) > 1
    return "\n".join(t for t in (when_text(x, year), x["when"] if long else "", x["time"]) if t)


def para(text, st=CELL):
    return Paragraph(escape(str(text)).replace("\n", "<br/>"), st)


def table(head, rows, widths):
    t = Table([[para(h, CELLHEAD) for h in head]] + [[para(c) for c in r] for r in rows],
              colWidths=[w * mm for w in widths], repeatRows=1, splitInRow=1)
    t.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), PALE), ("GRID", (0, 0), (-1, -1), 0.5, LINE), ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("TOPPADDING", (0, 0), (-1, -1), 4), ("BOTTOMPADDING", (0, 0), (-1, -1), 5)]))
    return t


def bullets(texts):
    return [Paragraph(escape(t), ITEM, bulletText="・") for t in texts]


def build(meeting, m, club, password=""):
    """PDF のバイト列を返す"""
    held = date.fromisoformat(meeting["date"])
    flow = [para(meeting["title"], TITLE), Spacer(1, 4)]
    info = [("日付", f"{held.year}年{day_text(meeting['date'], held.year)}"), ("場所", meeting["place"]), ("出席者", meeting["attendees"])]
    t = Table([[para(k, CELLHEAD), para(v)] for k, v in info if v], colWidths=[20 * mm, 154 * mm])
    t.setStyle(TableStyle([("VALIGN", (0, 0), (-1, -1), "TOP"), ("LINEBELOW", (0, 0), (-1, -1), 0.5, LINE),
                           ("TOPPADDING", (0, 0), (-1, -1), 3), ("BOTTOMPADDING", (0, 0), (-1, -1), 4)]))
    flow.append(t)

    def section(title, parts):
        if parts:
            flow.extend([KeepTogether([para(title, HEAD), parts[0]]), *parts[1:]])

    section("まとめ", [para(m["summary"], BODY)] if m["summary"] else [])
    section("決まったこと", bullets(x["text"] for x in m["decisions"]))
    todos = [["□ " + x["what"], x["who"] or "未定", when_text(x, held.year)] for x in m["todos"]]
    plans = [[plan_when(x, held.year), x["what"], x["place"]] for x in m["schedule"]]
    # 表は大きいので KeepTogether に入れず、見出しだけ次の行と離れないようにする
    for title, head, rows, widths in (("やること", ("内容", "担当", "期限"), todos, (100, 34, 40)),
                                      ("今後のスケジュール", ("日にち", "予定", "場所"), plans, (44, 90, 40))):
        if rows:
            flow += [Paragraph(title, ParagraphStyle(title, HEAD, keepWithNext=1)), table(head, rows, widths)]
    if any(x.get("check") for x in m["todos"] + m["schedule"]):
        flow += [Spacer(1, 3), para("※ 発言と日付が合っていない可能性があります。確認してください。", NOTE)]
    section("持ち越し・次回に決めること", bullets(x["text"] for x in m["pending"]))
    talk = []
    for x in m["topics"]:
        lines = bullets(x["points"])
        talk += [KeepTogether([para(x["title"], TOPIC), *lines[:1]]), *lines[1:]]
    section("話し合いの内容", talk)

    def footer(c, doc):
        c.setFont("Body", 8)
        c.setFillColor(MUTE)
        c.drawString(18 * mm, 10 * mm, f"{club}　部外秘　／　録音から自動で作成")
        c.drawRightString(192 * mm, 10 * mm, str(doc.page))

    raw = io.BytesIO()
    SimpleDocTemplate(raw, pagesize=A4, leftMargin=18 * mm, rightMargin=18 * mm, topMargin=17 * mm, bottomMargin=18 * mm,
                      title=meeting["title"], author=club).build(flow, onFirstPage=footer, onLaterPages=footer)
    if not password:
        return raw.getvalue()
    locked, out = PdfWriter(clone_from=PdfReader(raw)), io.BytesIO()
    locked.encrypt(password, algorithm="AES-256")
    locked.write(out)
    return out.getvalue()
