# -*- coding: utf-8 -*-
"""採用HPのHTMLから本文だけを取り出す。

ヘッダー・フッター・メニュー・パンくず・ボタン・フォーム・モーダル・Cookie案内を除き、
見出しで区切ったセクションのうち、募集要項・選考・待遇・FAQ・エントリー等は段階1として除く。
"""
import re
from bs4 import BeautifulSoup, NavigableString, Tag
from textproc import nfkc, HTML_EXCL_SECTION_RE

DROP_TAGS = ["script", "style", "noscript", "header", "footer", "nav", "aside", "form", "button",
             "svg", "iframe", "select", "option", "template", "dialog", "input", "label"]
DROP_ATTR_RE = re.compile(
    r"(?:^|[-_ ])(header|footer|gnav|g-nav|globalnav|global-nav|global_nav|nav|navi|navigation|menu|"
    r"breadcrumb|breadcrumbs|topicpath|topic-path|pankuzu|bread|sitemap|cookie|consent|modal|drawer|"
    r"hamburger|pagetop|page-top|to-top|totop|sns|share|social|entry|entry-btn|btn|button|cta|"
    r"skip|sr-only|visually-hidden|hidden|footer-nav|sidebar|side-nav|local-nav|lnav|pager|pagination|"
    r"related|recommend|banner|slider-nav|tab-list|tablist)(?:$|[-_ 0-9])", re.I)
BLOCK_TAGS = {"p", "li", "dd", "dt", "td", "th", "figcaption", "blockquote", "h1", "h2", "h3", "h4",
              "h5", "h6", "div", "section", "article", "caption", "summary"}
HEAD_TAGS = {"h1": 1, "h2": 2, "h3": 3, "h4": 4, "h5": 5, "h6": 6}


def _attr_text(el):
    if not isinstance(el, Tag) or el.attrs is None:
        return ""
    cls = el.get("class") or []
    if isinstance(cls, str):
        cls = [cls]
    return " ".join(cls) + " " + (el.get("id") or "") + " " + (el.get("role") or "")


def main_blocks(html):
    """[(種類, 見出しレベル or 0, テキスト)] を文書順に返す。"""
    soup = BeautifulSoup(html, "html.parser")
    for t in soup(DROP_TAGS):
        t.decompose()
    for el in list(soup.find_all(True)):
        if getattr(el, "decomposed", False) or el.attrs is None:
            continue
        if el.name in ("html", "body", "main"):
            continue
        a = _attr_text(el)
        if a.strip() and DROP_ATTR_RE.search(a):
            el.decompose()
            continue
        if el.get("aria-hidden") == "true" or (el.get("role") in ("navigation", "banner", "contentinfo")):
            el.decompose()
    # 段落・画像・見出しを中に含むリンク（関連記事カード・バナー）は本文ではないので捨てる
    for a_ in list(soup.find_all("a")):
        if getattr(a_, "decomposed", False) or a_.attrs is None:
            continue
        if a_.find(["p", "div", "img", "h1", "h2", "h3", "h4", "h5", "h6", "li", "picture", "figure"]):
            a_.decompose()
    # 本文が画像で、文章が代替テキスト（alt）にだけある場合（例：SMBC Olive開発プロジェクト）は、
    # 15字以上の alt を段落として扱う。PC用・スマホ用で同じ alt が重なるのは文の重複除去で1回になる。
    for img in list(soup.find_all("img")):
        if getattr(img, "decomposed", False) or img.attrs is None:
            continue
        alt = (img.get("alt") or "").strip()
        if len(alt) >= 15:
            p = soup.new_tag("p")
            p.string = alt
            img.replace_with(p)
    root = soup.find("main") or soup.find(attrs={"role": "main"}) or soup.body or soup
    out = []

    def walk(el):
        for ch in el.children:
            if isinstance(ch, NavigableString):
                continue
            if not isinstance(ch, Tag):
                continue
            if ch.name in HEAD_TAGS:
                t = nfkc(ch.get_text(" ", strip=True))
                if t:
                    out.append(("h", HEAD_TAGS[ch.name], t))
                continue
            if ch.name == "a":
                # 段落の外にあるリンク（ボタン・メニュー・関連記事カード）は本文にしない。
                # 段落の中のリンクは、段落ごと取るので残る。
                continue
            has_block_child = any(isinstance(c, Tag) and (c.name in BLOCK_TAGS or c.name in HEAD_TAGS)
                                  and c.get_text(strip=True) for c in ch.children)
            if ch.name in BLOCK_TAGS and not has_block_child:
                t = nfkc(ch.get_text("", strip=True))
                t = re.sub(r"\s+", " ", t).strip()
                if t:
                    out.append(("p", 0, t))
            else:
                walk(ch)
    walk(root)
    return out


def page_text_units(html):
    """本文の段落リストと、段階1で落としたセクションのリストを返す。
    returns kept: [(str, 見出しか)], dropped_sections: [(見出し, テキスト)]"""
    blocks = main_blocks(html)
    kept, dropped = [], []
    skip_level = None
    cur_head = None
    for kind, lvl, t in blocks:
        if kind == "h":
            if skip_level is not None and lvl <= skip_level:
                skip_level = None
            if skip_level is None and HTML_EXCL_SECTION_RE.search(t) and len(t) < 40:
                skip_level = lvl
                cur_head = t
                dropped.append((t, t))
                continue
            if skip_level is not None:
                dropped.append((cur_head, t))
                continue
            kept.append((t, True))
        else:
            if skip_level is not None:
                dropped.append((cur_head, t))
            else:
                kept.append((t, False))
    return kept, dropped
