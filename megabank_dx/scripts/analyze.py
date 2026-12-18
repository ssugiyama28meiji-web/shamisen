# -*- coding: utf-8 -*-
"""メガバンク3（+1）グループの統合報告書の DX文・AI文を数える。
（採用HPの取得・抽出処理は残してあるが、KINDS に入れた資料だけを集計する。）

入力：work/manifest.json（collect で作る）
出力：出力/ 以下の CSV・図、work/ 以下の確認用ファイル
使い方：python3 -I analyze.py
"""
import csv
import json
import os
import random
import re
import sys
from collections import Counter, defaultdict

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import dictionaries as D  # noqa: E402
import textproc as T  # noqa: E402
import htmltext as H  # noqa: E402

BASE = os.path.dirname(HERE)
OUT = os.path.join(BASE, "出力")
WORK = os.path.join(BASE, "work")
BANKS = ["みずほ", "MUFG", "SMFG"]
KINDS = ["統合報告書"]  # 採用HPも集計するときは "採用HP" を足す


def wcsv(name, rows, header):
    os.makedirs(OUT, exist_ok=True)
    with open(os.path.join(OUT, name), "w", encoding="utf-8-sig", newline="") as f:
        w = csv.writer(f)
        w.writerow(header)
        w.writerows(rows)


# ------------------------------------------------------------------ 文の取り出し
def occurrences_pdf(doc):
    """[(loc, sent, stage, reason)]。stage: None=残す, 1, 2"""
    blocks, npages = T.extract_pdf(doc["path"])
    kept_blocks, _ = T.clean_pdf_blocks(blocks, npages)
    pagecls = T.classify_pdf_pages(blocks, npages)
    doc["npages"] = npages
    doc["pagecls"] = pagecls
    # 述語・句点のない同じ行が3ページ以上に出る → 柱・サイドの目次ナビ（20%未満のページにしか出ない変種）
    pages_of = defaultdict(set)
    for b in kept_blocks:
        for s in T.split_sentences(b["text"]):
            pages_of[s.strip()].add(b["page"])
    occ = []
    for b in kept_blocks:
        p = b["page"]
        dec, cat, why = pagecls[p]
        for s in T.split_sentences(b["text"]):
            if dec == "除外":
                occ.append((f"p.{p}", s, 1, f"{cat}（{why}）"))
            else:
                r = T.stage2_reason(s)
                if not r and len(pages_of[s.strip()]) >= 3 and not T.PRED_RE.search(s) \
                        and not re.search(r"[。！？!?]$", s.strip()):
                    r = "見出し・ナビの繰り返し（3ページ以上・述語と句点なし）"
                occ.append((f"p.{p}", s, 2 if r else None, r))
    return occ


def occurrences_html(doc):
    occ = []
    for pg in doc["pages"]:
        url = pg["url"]
        if pg.get("excluded"):
            occ.append((url, pg.get("title", ""), 1, f"{pg['excluded']}（ページごと・未取得）"))
            continue
        with open(pg["cache"], encoding="utf-8") as f:
            d = json.load(f)
        cls = T.classify_html_page(d.get("final_url", url), d.get("title", ""), d.get("h1", ""))
        kept, dropped = H.page_text_units(d.get("html", ""))
        pg["n_units"] = len(kept)
        if cls:
            for u, _ in kept:
                for s in T.split_sentences(u):
                    occ.append((url, s, 1, f"{cls[0]}（ページごと：{cls[1]}）"))
            continue
        for head, u in dropped:
            for s in T.split_sentences(u):
                occ.append((url, s, 1, f"除外セクション「{head}」"))
        for u, is_head in kept:
            for s in T.split_sentences(u):
                r = T.stage2_reason(s, heading=is_head)
                occ.append((url, s, 2 if r else None, r))
    return occ


def resolve(occ):
    """同じ資料の中（採用HPはサイト内の全ページ）で同じ文は1回だけ。
    どこかで残っていれば「残す」、すべて除外なら最初の除外理由で除外。"""
    first = {}
    order = []
    for loc, s, st, r in occ:
        key = s
        if key not in first:
            first[key] = {"loc": loc, "sent": s, "stage": st, "reason": r}
            order.append(key)
        elif first[key]["stage"] is not None and st is None:
            first[key].update({"loc": loc, "stage": None, "reason": None})
    return [first[k] for k in order]


def annotate(rec):
    s = rec["sent"]
    rec["dx_hits"] = D.dx_hits(s)
    rec["ai_hits"] = D.ai_hits(s)
    rec["is_dx"] = bool(rec["dx_hits"])
    rec["is_ai"] = bool(rec["ai_hits"])
    rec["themes"] = D.themes_of(s) if rec["is_ai"] else []
    rec["nonbank"] = D.is_nonbank_only(s)
    return rec


# ------------------------------------------------------------------ 集計
def metrics(recs):
    n = len(recs)
    ndx = sum(r["is_dx"] for r in recs)
    nai = sum(r["is_ai"] for r in recs)
    nai_dx = sum(r["is_ai"] and r["is_dx"] for r in recs)
    pct = lambda a, b: round(100 * a / b, 2) if b else None
    return {"全文数": n, "DX文数": ndx, "DX被覆率": pct(ndx, n), "AI文数": nai,
            "AI文のうちDX文でもある数": nai_dx,
            "AI文の割合(AI文/DX文)": pct(nai, ndx), "AI文/全文": pct(nai, n)}


def main():
    with open(os.path.join(WORK, "manifest.json"), encoding="utf-8") as f:
        manifest = json.load(f)
    random.seed(int(os.environ.get("SEED", "20261218")))
    docs = []
    for doc in manifest:
        if doc["kind"] not in KINDS:
            continue
        if not doc.get("ok", True):
            docs.append({**doc, "recs": None})
            continue
        occ = occurrences_pdf(doc) if doc["kind"] == "統合報告書" else occurrences_html(doc)
        recs = [annotate(r) for r in resolve(occ)]
        docs.append({**doc, "recs": recs})
        print(doc["bank"], doc["kind"], len(recs), "文（除外前）", file=sys.stderr)

    # ---------------- 集計サマリー
    summ_rows, header = [], None
    summ = {}
    for d in docs:
        if d["recs"] is None:
            continue
        pre = d["recs"]
        post = [r for r in pre if r["stage"] is None]
        post_nb = [r for r in post if not r["nonbank"]]
        m_pre, m_post, m_nb = metrics(pre), metrics(post), metrics(post_nb)
        summ[(d["bank"], d["kind"])] = {"pre": m_pre, "post": m_post, "nb": m_nb, "post_recs": post}
        note = "全文数100未満：数が少なく割合がぶれやすい" if m_post["全文数"] < 100 else ""
        row = [d["bank"], d["kind"]]
        for k in ["全文数", "DX文数", "DX被覆率", "AI文数", "AI文の割合(AI文/DX文)", "AI文/全文"]:
            row += [m_pre[k], m_post[k], m_nb[k]]
        row += [m_post["AI文のうちDX文でもある数"], note]
        summ_rows.append(row)
    header = ["銀行", "資料"]
    for k in ["全文数", "DX文数", "DX被覆率(%)", "AI文数", "AI文の割合(AI文÷DX文×100)", "AI文÷全文×100"]:
        header += [f"{k}_除外前", f"{k}_除外後", f"{k}_除外後・銀行以外除く"]
    header += ["除外後AI文のうちDX文でもある数", "注記"]
    # テーマ構成と差
    theme_names = list(D.THEMES.keys())
    for row in summ_rows:
        post = summ[(row[0], row[1])]["post_recs"]
        ai = [r for r in post if r["is_ai"]]
        c = Counter(t for r in ai for t in r["themes"])
        none = sum(1 for r in ai if not r["themes"])
        for t in theme_names:
            row += [c[t], round(100 * c[t] / len(ai), 1) if ai else None]
        row += [none]
    for t in theme_names:
        header += [f"テーマ_{t}_文数", f"テーマ_{t}_AI文に占める%"]
    header += ["テーマ_該当なし_文数"]
    if "採用HP" in KINDS:
        # 採用HP − 統合報告書
        for row in summ_rows:
            b = row[0]
            if ("採用HP" in [k for (bb, k) in summ if bb == b]) and (b, "統合報告書") in summ:
                a = summ[(b, "採用HP")]["post"]["AI文の割合(AI文/DX文)"]
                r = summ[(b, "統合報告書")]["post"]["AI文の割合(AI文/DX文)"]
                a0 = summ[(b, "採用HP")]["pre"]["AI文の割合(AI文/DX文)"]
                r0 = summ[(b, "統合報告書")]["pre"]["AI文の割合(AI文/DX文)"]
                row += [round(a - r, 2) if a is not None and r is not None else None,
                        round(a0 - r0, 2) if a0 is not None and r0 is not None else None]
            else:
                row += [None, None]
        header += ["採用HP−統合報告書_AI文の割合の差_除外後(ポイント)", "同_除外前(ポイント)"]
    wcsv("集計サマリー.csv", summ_rows, header)

    # ---------------- 語別頻度（除外後、千文あたり）
    rows = []
    for (b, k), v in summ.items():
        post = v["post_recs"]
        n = len(post)
        dxc, aic = Counter(), Counter()
        for r in post:
            dxc.update(r["dx_hits"])
            aic.update(r["ai_hits"])
        for term in D.DX_TERMS:
            rows.append([b, k, "DX辞書", term, dxc[term], n, round(1000 * dxc[term] / n, 2) if n else None])
        for term, _ in D.AI_TERMS:
            rows.append([b, k, "AI辞書", term, aic[term], n, round(1000 * aic[term] / n, 2) if n else None])
    wcsv("語別頻度.csv", rows, ["銀行", "資料", "辞書", "語", "出現回数", "全文数(除外後)", "千文あたり"])

    # ---------------- AI文一覧
    rows = []
    for (b, k), v in summ.items():
        for r in v["post_recs"]:
            if r["is_ai"]:
                rows.append([b, k, r["loc"], r["sent"], "・".join(f"{t}×{c}" if c > 1 else t for t, c in r["ai_hits"].items()),
                             "・".join(r["themes"]) or "該当なし", "はい" if r["is_dx"] else "いいえ",
                             "はい" if r["nonbank"] else ""])
    wcsv("AI文一覧.csv", rows, ["銀行", "資料", "URLまたはページ", "文", "当てはまったAI語", "テーマ", "DX文か", "銀行以外の話か"])

    # ---------------- 除外一覧・除外の集計
    rows, agg = [], []
    for d in docs:
        if d["recs"] is None:
            continue
        ex = [r for r in d["recs"] if r["stage"] is not None]
        for r in ex:
            rows.append([d["bank"], d["kind"], r["loc"], r["sent"], f"段階{r['stage']}", r["reason"],
                         "はい" if r["is_dx"] else "", "はい" if r["is_ai"] else ""])
        if d["kind"] == "統合報告書":
            ex_pages = sorted({p for p, v in d["pagecls"].items() if v[0] == "除外"})
            chk_pages = sorted({p for p, v in d["pagecls"].items() if v[0] == "要確認"})
            n_pages = d["npages"]
        else:
            ex_pages = sorted({pg["url"] for pg in d["pages"] if pg.get("excluded")} |
                              {r["loc"] for r in ex if r["stage"] == 1 and "ページごと" in (r["reason"] or "")})
            chk_pages = []
            n_pages = len(d["pages"])
        reasons = Counter(r["reason"].split("（")[0] if r["stage"] == 1 else r["reason"] for r in ex)
        agg.append([d["bank"], d["kind"], n_pages, len(ex_pages), len(chk_pages),
                    sum(1 for r in ex if r["stage"] == 1), sum(1 for r in ex if r["stage"] == 2),
                    sum(1 for r in ex if r["is_dx"]), sum(1 for r in ex if r["is_ai"]),
                    "; ".join(f"{k}:{v}" for k, v in reasons.most_common()),
                    ", ".join(map(str, ex_pages)) if d["kind"] == "統合報告書" else "",
                    ", ".join(map(str, chk_pages))])
    wcsv("除外一覧.csv", rows, ["銀行", "資料", "ページ番号またはURL", "テキスト", "段階", "理由", "DX文か", "AI文か"])
    wcsv("除外の集計.csv", agg, ["銀行", "資料", "ページ数", "除外したページ数", "要確認ページ数（除外せず）",
                              "段階1で除外した文数", "段階2で除外した文数", "除外文のうちDX文", "除外文のうちAI文",
                              "理由別の件数", "除外したページ番号", "要確認ページ番号"])
    # 要確認ページの一覧
    rows = []
    for d in docs:
        if d["recs"] is not None and d["kind"] == "統合報告書":
            for p, v in sorted(d["pagecls"].items()):
                if v[0] in ("除外", "要確認"):
                    rows.append([d["bank"], p, v[0], v[1], v[2]])
    wcsv("ページ判定（除外・要確認）.csv", rows, ["銀行", "ページ", "判定", "区分", "根拠"])

    # ---------------- 段階3用のサンプル・除外DX/AI文
    samp_ex, samp_keep = [], []
    allex = [(d["bank"], d["kind"], r) for d in docs if d["recs"] for r in d["recs"] if r["stage"] is not None]
    allkeep = [(d["bank"], d["kind"], r) for d in docs if d["recs"] for r in d["recs"] if r["stage"] is None]
    for b, k, r in random.sample(allex, min(30, len(allex))):
        samp_ex.append([b, k, r["loc"], r["sent"], r["stage"], r["reason"]])
    for b, k, r in random.sample(allkeep, min(30, len(allkeep))):
        samp_keep.append([b, k, r["loc"], r["sent"]])
    with open(os.path.join(WORK, "stage3_sample.json"), "w", encoding="utf-8") as f:
        json.dump({"excluded": samp_ex, "kept": samp_keep}, f, ensure_ascii=False, indent=0)

    # ---------------- 適合率チェック用：資料ごとにAI文から最大20文
    pc = []
    for (b, k), v in summ.items():
        ai = [r for r in v["post_recs"] if r["is_ai"]]
        for r in random.sample(ai, min(20, len(ai))):
            pc.append([b, k, r["loc"], r["sent"], "・".join(r["ai_hits"])])
    with open(os.path.join(WORK, "precision_sample.json"), "w", encoding="utf-8") as f:
        json.dump(pc, f, ensure_ascii=False, indent=0)

    with open(os.path.join(WORK, "summary.json"), "w", encoding="utf-8") as f:
        json.dump({f"{b}|{k}": {"pre": v["pre"], "post": v["post"], "nb": v["nb"]} for (b, k), v in summ.items()},
                  f, ensure_ascii=False, indent=1)
    print(json.dumps({f"{b}|{k}": v["post"] for (b, k), v in summ.items()}, ensure_ascii=False, indent=1))


if __name__ == "__main__":
    main()
