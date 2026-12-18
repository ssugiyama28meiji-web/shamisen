# -*- coding: utf-8 -*-
"""本文の取り出し（PDF・HTML）、正規化、文分割、ノイズ除外（段階1・段階2）。

PDF：pdfminer のブロック抽出（LAParams line_margin=1.2, char_margin=3.0, boxes_flow=0.5）
     → NFKC → ブロックのノイズ除去（全ページの20%以上に出るブロック／15字未満／日本語割合0.3未満）
     → 文分割。dx_pipeline.py v0.2 の手順を Notion の記述から再構成。
"""
import re
import unicodedata
from collections import Counter

# ---------------------------------------------------------------- 共通
JA_RE = re.compile(r"[\u3040-\u30ff\u3400-\u9fff\uff66-\uff9f々〆ヵヶー]")


def fix_spacing(s):
    """PDFの字間あき（「ガ バ ナ ン ス」「A I」）を詰める。日本語どうし、1文字の英字どうしの間の空白だけ。"""
    s = re.sub(r"(?<=[^\x00-\x7F]) (?=[^\x00-\x7F])", "", s)
    s = re.sub(r"(?<![A-Za-z])([A-Za-z]) (?=[A-Za-z](?![A-Za-z]))", r"\1", s)
    return s


def nfkc(s):
    return fix_spacing(unicodedata.normalize("NFKC", s))


def ja_ratio(s):
    t = re.sub(r"\s", "", s)
    return len(JA_RE.findall(t)) / len(t) if t else 0.0


def join_lines(text):
    """ブロック内の改行をつなぐ。英数字どうしの間だけ空白を入れる。"""
    lines = [l.strip() for l in text.split("\n") if l.strip()]
    out = ""
    for l in lines:
        if out and re.match(r"[A-Za-z0-9]", l[0]) and re.search(r"[A-Za-z0-9,.]$", out):
            out += " " + l
        else:
            out += l
    return fix_spacing(re.sub(r"[ \t\u3000]+", " ", out).strip())


SENT_SPLIT_RE = re.compile(r"(?<=[。！？!?])")


def split_sentences(text):
    sents = []
    for part in SENT_SPLIT_RE.split(text):
        p = part.strip(" 　・●■◆▶▼►-–—")
        if len(p) >= 2:
            sents.append(p)
    return sents


# ---------------------------------------------------------------- PDF
def extract_pdf(path):
    """ページごとのブロック [{page, y0_rel, text}] と総ページ数を返す。"""
    from pdfminer.high_level import extract_pages
    from pdfminer.layout import LAParams, LTTextBox
    la = LAParams(line_margin=1.2, char_margin=3.0, boxes_flow=0.5)
    blocks = []
    npages = 0
    for pno, page in enumerate(extract_pages(path, laparams=la), start=1):
        npages = pno
        h = page.height or 1
        w = page.width or 1
        for el in page:
            if isinstance(el, LTTextBox):
                # ページの表示範囲の外にあるブロック（見えない重ね置き）は捨てる
                if el.y0 >= h or el.y1 <= 0 or el.x0 >= w or el.x1 <= 0:
                    continue
                t = join_lines(nfkc(el.get_text()))
                if t:
                    blocks.append({"page": pno, "top_rel": 1 - el.y1 / h, "text": t})
    return blocks, npages


def _block_key(t):
    return re.sub(r"\d+", "#", re.sub(r"\s", "", t))


def clean_pdf_blocks(blocks, npages):
    """ヘッダ等（全ページの20%以上に出る）・15字未満・日本語割合0.3未満のブロックを除く。"""
    pages_of = {}
    for b in blocks:
        pages_of.setdefault(_block_key(b["text"]), set()).add(b["page"])
    thr = max(2, 0.2 * npages)
    kept, dropped = [], []
    for b in blocks:
        reason = None
        if len(pages_of[_block_key(b["text"])]) >= thr:
            reason = "繰り返しブロック（20%以上のページ）"
        elif len(re.sub(r"\s", "", b["text"])) < 15:
            reason = "15字未満のブロック"
        elif ja_ratio(b["text"]) < 0.3:
            reason = "日本語割合0.3未満のブロック"
        (dropped if reason else kept).append({**b, "drop": reason})
    return kept, dropped


# ---------------------------------------------------------------- 段階1（PDFのページ除外）
PAGE_CATS = [
    ("表紙・目次", r"目次|CONTENTS|Contents|INDEX|もくじ"),
    ("編集方針・免責", r"編集方針|報告対象(?:範囲|期間|組織)|将来(?:の)?見通しに関する|将来予測に関する|将来の業績に関する記述|免責|見通しに関する注意"),
    ("役員一覧・スキルマトリックス", r"役員一覧|役員紹介|取締役一覧|執行役一覧|グループの取締役|取締役紹介|スキル・?マトリ(?:ッ)?クス|備えるべきスキル|略歴|所有(?:する)?(?:当社)?株式(?:の)?数|取締役会出席状況|出席状況|選任理由|重要な兼職"),
    ("会社概要・ネットワーク", r"会社概要|会社情報|コーポレートデータ|コーポレート・データ|企業データ|国内外ネットワーク|海外ネットワーク|拠点一覧|グループ会社一覧|主要(?:な)?グループ会社|株式情報|株主情報|格付"),
    ("財務データ・ESGデータ", r"財務データ|財務諸表|連結貸借対照表|連結損益計算書|ESGデータ|非財務データ|KPI一覧|主要(?:な)?(?:財務|経営)指標|財務ハイライト|非財務ハイライト|連結業績サマリー|11年|10年間の|データ集|データセクション"),
    ("対照表・保証・用語集", r"GRI|SASB|TCFD(?:提言)?(?:との)?対照表|内容索引|対照表|第三者保証|独立した第三者|保証報告書|用語集|Glossary"),
]
PAGE_CAT_RES = [(k, re.compile(v)) for k, v in PAGE_CATS]
# 見出しにあるときだけ使う語（本文中では別の意味で出やすい）
HEAD_ONLY = [("財務データ・ESGデータ", re.compile(r"業績と財務状況|競合他社比較|外部評価")),
             ("表紙・目次", re.compile(r"^(?:目次|CONTENTS|Contents)"))]


def classify_pdf_pages(blocks_all, npages):
    """ページごとに {page: (判定, 区分, 根拠)}。判定は 除外 / 要確認 / 対象。

    - 上部（上から18%）の見出しブロックに区分の語 → 除外
    - ページ本文で区分の語が3回以上、または異なる語が2種以上で、ページの文字の多くが
      数字・短い行（表・一覧）である → 除外
    - 語が2回程度でどちらとも言えない → 要確認（除外しない）
    - 1回だけ → 対象
    - 1ページ目・最終ページで本文が少ない → 表紙・裏表紙として除外
    """
    # 全ページの20%以上に出るブロック（ヘッダ・サイドの目次ナビ等）は、見出し・区分の語の判定に使わない
    # （文字数・表らしさ・ページ番号の並びの判定には全ブロックを使う）
    pages_of = {}
    for b in blocks_all:
        pages_of.setdefault(_block_key(b["text"]), set()).add(b["page"])
    thr = max(2, 0.2 * npages)
    by_page, by_page_all = {}, {}
    for b in blocks_all:
        by_page_all.setdefault(b["page"], []).append(b)
        if len(pages_of[_block_key(b["text"])]) < thr:
            by_page.setdefault(b["page"], []).append(b)
    res = {}
    for p in range(1, npages + 1):
        bl_kw = by_page.get(p, [])
        bl = by_page_all.get(p, [])
        # 見出し：ページ上部（上から18%）にある短いブロック（40字以下）だけを見る
        top = " ".join(b["text"] for b in bl_kw if b["top_rel"] < 0.18 and len(b["text"]) <= 40)
        allt_kw = " ".join(b["text"] for b in bl_kw)
        allt = " ".join(b["text"] for b in bl)
        nchar = len(re.sub(r"\s", "", allt))
        digits = len(re.findall(r"[0-9.,%△▲\-()]", allt))
        dig_ratio = digits / nchar if nchar else 0
        short_blocks = sum(1 for b in bl if len(b["text"]) < 25)
        short_ratio = short_blocks / len(bl) if bl else 1
        decided = None
        if (p == 1 or p == npages) and nchar < 600:
            decided = ("除外", "表紙・裏表紙", f"{'1ページ目' if p == 1 else '最終ページ'}・本文{nchar}字")

        if not decided:
            for cat, rx in PAGE_CAT_RES:
                mt = rx.findall(top)
                if mt:
                    decided = ("除外", cat, f"上部見出し：{mt[0]}")
                    break
        # 章の扉・開示ガイド：「> P24」型の参照が3つ以上、またはページ番号の並び（目次と同じ働き）
        n_ref = len(re.findall(r"[>＞]\s?P\.?\s?\d{1,3}", allt))
        num_run = any(re.fullmatch(r"(?:\d{1,3}\s+){5,}\d{1,3}", b["text"].strip()) for b in bl)
        # 「19 CFOメッセージ25 社外取締役座談会…」型（ページ番号＋見出しの並び）
        n_items = len(re.findall(r"(?<!\d)\d{2,3} ?[ァ-ヶA-Za-z一-龥]", allt))
        num_run = num_run or (n_items >= 3 and nchar < 600 and "。" not in allt)
        if not decided and ((n_ref >= 3 and nchar < 600) or num_run or re.search(r"開示情報ガイド", top)):
            why = f"「> P数字」の参照{n_ref}件" if n_ref >= 3 else ("ページ番号の並び" if num_run else "開示情報ガイド")
            decided = ("除外", "表紙・目次（章の扉・開示ガイド）", why)
        if not decided:
            heads = [b["text"] for b in bl_kw if b["top_rel"] < 0.18]
            for cat, rx in HEAD_ONLY:
                mt = [m.group(0) for hb in heads for m in [rx.search(hb[:40])] if m]
                if mt:
                    decided = ("除外", cat, f"上部見出し：{mt[0]}")
                    break
        if not decided:
            best = None
            for cat, rx in PAGE_CAT_RES:
                ma = rx.findall(allt_kw)
                if ma:
                    score = (len(ma), len(set(ma)))
                    if not best or score > best[1]:
                        best = (cat, score, ma)
            if best:
                cat, (n, kinds), ma = best
                tabular = dig_ratio >= 0.25 or short_ratio >= 0.6
                if ((n >= 3 or kinds >= 2) and tabular) or (cat in ("役員一覧・スキルマトリックス", "編集方針・免責") and n >= 3):
                    decided = ("除外", cat, f"本文に{n}回（{'/'.join(sorted(set(ma)))}）・表/一覧形式")
                elif n >= 2:
                    decided = ("要確認", cat, f"本文に{n}回（{'/'.join(sorted(set(ma)))}）")
                else:
                    decided = ("対象", "", "")
            else:
                decided = ("対象", "", "")
        res[p] = decided
    return res


# ---------------------------------------------------------------- 段階1（採用HPのページ・セクション除外）
HTML_EXCL_PAGE = [
    ("募集要項・応募・選考", r"募集要項|応募資格|応募方法|選考(?:フロー|スケジュール|プロセス|の流れ|情報)|採用(?:スケジュール|フロー)|requirements?|guideline|application|flow|schedule"),
    ("説明会・インターン日程", r"説明会|セミナー(?:日程|情報)|イベント(?:日程|情報|一覧)|インターン(?:シップ)?(?:日程|スケジュール|募集)|event|seminar"),
    ("待遇・福利厚生・勤務地", r"初任給|給与|待遇|福利厚生|勤務地|勤務時間|休日|休暇|benefit|welfare"),
    ("FAQ", r"FAQ|よくある(?:ご)?質問|Q&A|faq"),
    ("エントリー・マイページ", r"エントリー|マイページ|ログイン|登録|entry|mypage|login|register"),
    ("サイト案内・規約", r"サイトマップ|プライバシー|個人情報(?:の取扱|保護)|Cookie|クッキー|利用規約|ご利用(?:にあたって|条件)|お問い?合わせ|sitemap|privacy|cookie|terms|policy|contact|inquiry"),
]
HTML_EXCL_PAGE_RES = [(k, re.compile(v, re.I)) for k, v in HTML_EXCL_PAGE]


def classify_html_page(url, title, h1=""):
    """URL・タイトル・h1 から、ページごと除外するか判定。(区分, 根拠) or None"""
    path = re.sub(r"^https?://[^/]+", "", url)
    for cat, rx in HTML_EXCL_PAGE_RES:
        for src, s in (("URL", path), ("タイトル", title or ""), ("見出し", h1 or "")):
            # タイトルはサイト名を含むことがあるので「|」「｜」の前だけ見る
            if src == "タイトル":
                s = re.split(r"[|｜\-–]", s)[0]
            m = rx.search(s)
            if m:
                return cat, f"{src}：{m.group(0)}"
    return None


HTML_EXCL_SECTION_RE = re.compile(
    r"募集要項|応募資格|応募方法|選考(?:フロー|スケジュール|プロセス|の流れ|について)|採用スケジュール|"
    r"説明会|セミナー日程|イベント情報|初任給|給与|待遇|福利厚生|勤務地|勤務時間|休日・?休暇|"
    r"FAQ|よくある(?:ご)?質問|Q&A|エントリー|マイページ|サイトマップ|プライバシー|Cookie|利用規約|お問い?合わせ")


# ---------------------------------------------------------------- 段階2（文ごとの除外）
PRED_RE = re.compile(
    r"(?:ます|ました|ません|です|でした|でしょう|している|しています|される|された|できる|できた|"
    r"ている|てきた|ていく|であり|ください|しよう|ましょう|ませんか|"
    r"に選定|を受賞|に認定|を取得|を開始|を導入|を実現|を推進|を目指|をめざ|を図|を進め|を強化|を支援)"
    r"|(?:[ぁ-ん](?:する|した|して|いる|いた|ある|あった|ない|なる|なった|れる|られる|せる|たい|だ|である|おり|くる))[。！？!?]?$"
)
DATE_TITLE_RE = re.compile(
    r"^(?:19|20)\d{2}年(?:\s*\d{1,2}月)?\s*\S{0,40}?(?:取締役|執行役|執行役員|監査役|部長|室長|副部長|頭取|社長|会長|"
    r"CEO|CFO|CIO|CDO|CDTO|CTO|CRO|CHRO|理事|委員|課長|支店長|グループ長|本部長|代表|就任|退任|現職|兼)")
PROFILE_RE = re.compile(r"(?:19|20)\d{2}年(?:度)?(?:新卒)?\s*(?:入社|入行|入庫|入所)|学部|学科|研究科|専攻|大学院|卒業|修了|卒$|卒\s")
BIO_RE = re.compile(r"を歴任|に就任するなど|(?:氏|さん)は.{0,60}(?:経験|知見|識見|見識)を有|(?:分野|領域)での豊富な(?:経験|知見)を有")
CAREER_YEAR_RE = re.compile(r"^(?:入社|入行)?\s*\d{1,2}年目")
TIMELINE_RE = re.compile(r"^(?:19|20)\d{2}(?:年度?|/|\.|\s)?(?:\s*\d{1,2}月)?")
HASHTAG_RE = re.compile(r"^(?:#[^#\s]{1,30}\s*)+$")
NOTE_RE = re.compile(r"^(?:※|＊|\*\d*|\*|注\s?\d+|注[：:)）]|\(注|（注|〈注|出所|出典|資料[:：]|Source|\(出所|（出所|（出典)")
URL_RE = re.compile(r"https?://|www\.|[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[a-z]{2,}|(?:TEL|Tel|電話)[:：]?\s*0\d|0\d{1,4}-\d{1,4}-\d{3,4}|©|\(c\)|Copyright|All rights reserved", re.I)
CERT_RE = re.compile(r"DX銘柄|DX認定|DX注目企業|くるみん|えるぼし|健康経営|ホワイト500|なでしこ銘柄|PRIDE指標|"
                     r"ユースエール|トモニン|プラチナ|女性活躍|Great Place to Work|MSCI|FTSE|S&P|GPIF|CDP|ESG指数|SBT|RE100")
BUTTON_RE = re.compile(r"(?:エントリー|詳しく|もっと見る|詳細|一覧|戻る|次へ|前へ|ページトップ|TOP|閉じる|メニュー|MENU|応募)(?:はこちら|を見る|する)?$|はこちら$|^(?:VIEW MORE|MORE|READ MORE|SEE MORE)$", re.I)


def _num_sym_ratio(s):
    if not s:
        return 0
    return sum(1 for c in s if c.isdigit() or c.isspace() or not (JA_RE.match(c) or c.isalpha())) / len(s)


SIGNATURE_RE = re.compile(r"(?:代表執行役|執行役|取締役|グループC[A-Z]{1,4}O|頭取|社長|会長|部長|室長)[^\s。]{0,25}\s?[一-龥々]{1,4}\s[一-龥々ぁ-んァ-ン]{1,4}$")
ROLE_RE = re.compile(r"執行役|取締役(?!会)|部門長|本部長|部長|社長|会長|頭取|議長|C[A-Z]{1,3}O(?![A-Za-z])|所長|オフィサー|調査役")
INNER_NOTE_RE = re.compile(r"[(（]出典[)）]|出所[:：]|出典[:：]|(?:取材|撮影|掲載|プロジェクト|PJ)当時のもの")


def stage2_reason(sent, heading=False):
    """文ごとの除外理由（なければ None）。heading=True は HTML の見出しタグから来た文。"""
    s = sent.strip()
    L = len(s)
    has_pred = bool(PRED_RE.search(s))
    if URL_RE.search(s) and (L < 80 or not has_pred):
        return "URL・連絡先・著作権表記"
    if NOTE_RE.match(s):
        # 番号のない「*」で始まり、述語のある30字以上の文は本文として残す
        if not (re.match(r"^[*＊](?!\d)", s) and has_pred and L >= 30):
            return "注記・出所"
    # 「(年度)※1. 対象範囲は…」型：図表の単位ラベル（括弧）の直後に注記記号＋番号
    if re.match(r"^[(（][^)）]{0,8}[)）]\s?[※＊*]\s?\d", s) and not heading:
        return "注記・出所"
    if INNER_NOTE_RE.search(s) or (len(re.findall(r"[*＊]\d", s)) >= 2 and not s.endswith("。")):
        return "注記・出所"
    if re.search(r"[>＞→]\s?P\.?\s?\d{1,3}(?!\d)", s) and L < 60:
        return "ページ参照（目次・扉）"
    # 「P.47 人的資本P.52 DX/AI戦略…」型（ページ番号つき見出しの並び。句点なし）
    if len(re.findall(r"(?<![A-Za-z])P\.\s?\d{1,3}(?!\d)", s)) >= 2 and not re.search(r"[。！？!?]$", s):
        return "ページ参照（目次・扉）"
    if SIGNATURE_RE.search(s) and not s.endswith("。"):
        return "見出し＋署名（肩書き・氏名）"
    if DATE_TITLE_RE.match(s) and not re.search(r"(?:ました|ます|です|した|する)。?$", s):
        return "経歴（年月＋役職・部署）"
    if BIO_RE.search(s):
        return "経歴（役員・社員の略歴文）"
    if L < 60 and PROFILE_RE.search(s) and not re.search(r"(?:ました|ます|です|でした|した|する|ている)。?$", s):
        return "プロフィール（入社年・学部・名札）"
    if CAREER_YEAR_RE.match(s) and L < 40 and not re.search(r"(?:ました|ます|です|した|する)。?$", s):
        return "キャリア年表"
    if TIMELINE_RE.match(s) and L < 90 and not PRED_RE.search(s) and not s.endswith("。") and not re.search(r"[はが]", s):
        return "年表・年付きの見出し（述語なし）"
    if HASHTAG_RE.match(s):
        return "タグ・ラベル"
    if L >= 4 and _num_sym_ratio(s) >= 0.4:
        return "数字・記号の羅列"
    if len(CERT_RE.findall(s)) >= 2 and not has_pred:
        return "認定・ロゴの一覧"
    if BUTTON_RE.search(s) and L < 20:
        return "ボタン文言"
    # 「●」でつながった見出し・図表ラベルの並び（どの項目も40字未満で述語・読点なし）
    if "●" in s and not re.search(r"[。！？!?]$", s):
        parts = [x.strip() for x in s.split("●") if x.strip()]
        if parts and all(len(x) < 40 and "、" not in x and not PRED_RE.search(x) for x in parts):
            return "見出し・図表ラベル（●区切りの項目の並び）"
    # 肩書き＋氏名のキャプション（述語・読点・句点なし）
    if not has_pred and "、" not in s and L <= 100 and not re.search(r"[。！？!?]$", s) and ROLE_RE.search(s):
        return "経歴（肩書き・氏名のキャプション）"
    # 社員紹介のキャプション「○○部 氏名 △△グループに所属し、…を担当」（句点なし）
    if re.search(r"に所属し", s) and not re.search(r"[。！？!?]$", s):
        return "経歴（社員紹介のキャプション）"
    # ページ・段の境界で切れた本文（助詞や読点で終わる）は見出しではないので残す
    if 15 <= L < 30 and not has_pred and (re.search(r"こと$", s) or not re.search(r"[。！？!?」をにがはでとのもへや、]$", s)):
        return "見出し・図表ラベル（30字未満・述語と句点なし）"
    if L < 15 and not has_pred:
        # 句点で終わる短い文（「そして、AI。」など）は本文の一部として残す。HTMLの見出しは除く
        if s.endswith("。") and not heading:
            return None
        return "断片（15字未満・述語なし）"
    return None
