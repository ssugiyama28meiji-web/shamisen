# -*- coding: utf-8 -*-
"""資料を取得して work/manifest.json と 出力/使用資料一覧.csv の元を作る。"""
import json
import os
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import fetch  # noqa: E402

BASE = os.path.dirname(HERE)
WORK = os.path.join(BASE, "work")
TODAY = time.strftime("%Y-%m-%d")

M = "https://www.saiyo.bk.mufg.jp/"
S = "https://www.smbc-freshers.com/"
mufg_iv = ["cs_01", "cs_02", "cs_03", "cs_04", "cs_05", "fe_01", "fe_02", "fe_03", "finance_01", "finance_02",
           "finance_03", "gl_01", "gm_01", "gm_02", "gm_03", "gm_04", "op_01", "op_02", "sd_01", "sd_02", "sd_03",
           "sd_04", "tb_01", "tb_02", "tb_03", "tb_04", "tb_05", "wm_01", "wm_02", "wm_03", "wm_04"]

RECRUIT = {
    "MUFG": {
        "title": "三菱UFJ銀行 新卒採用サイト",
        "linked_from": "https://www.bk.mufg.jp/ （「新卒採用」リンク）",
        "pages": [(M, "トップ")]
        + [(M + p, "企業・事業紹介") for p in ["message/", "3min/", "strategy/", "global/", "social-issue/",
                                         "company/brief.html", "company/mufgway_ideal.html", "work/"]]
        + [(M + "job/system/", "IT・システム・デジタル系の職種")]
        + [(M + f"interview/{p}.html", "社員紹介") for p in mufg_iv]
        + [(M + "project/project01.html", "プロジェクト紹介"), (M + "project/project03.html", "プロジェクト紹介")],
        "excluded": [(M + "internship/", "Internship", "説明会・インターン日程"),
                     (M + "qa/", "FAQ", "FAQ"),
                     ("https://www.mypage.bk.mufg.jp/mufgbank2028/", "2028 Mypage", "エントリー・マイページ"),
                     (M + "policy/", "個人情報保護方針・ハラスメントなどの相談窓口", "サイト案内・規約"),
                     (M + "cookies/", "クッキー （Cookie）について", "サイト案内・規約")],
        "out_of_scope": [(M + "number/", "数字で見るMUFG"), (M + "education/", "人材育成"), (M + "dei/", "DEI"),
                         (M + "job/", "職種紹介（IT系以外の職種を含む一覧）"),
                         ("https://www.mysite.bk.mufg.jp/career/circle/", "MUFG Circle（採用オウンドメディア・別ホスト）")],
    },
    "SMFG": {
        "title": "三井住友銀行 新卒採用サイト（RECRUITING SITE）",
        "linked_from": "https://www.smbc.co.jp/recruit/ （「新卒採用」リンク）",
        "pages": [(S, "トップ")]
        + [(S + p, "企業・事業紹介") for p in ["company", "career", "message01", "message02", "conceptmessage/"]]
        + [(S + p, "IT・システム・デジタル系の職種") for p in ["course06", "course07", "course09"]]
        + [(S + f"interview{i:02d}", "社員紹介") for i in range(1, 16)]
        + [(S + "olive/", "プロジェクト紹介")],
        "excluded": [(S + "job", "募集要項", "募集要項・応募・選考"),
                     (S + "schedule", "エントリースケジュール", "募集要項・応募・選考"),
                     (S + "place", "イベント会場のご案内", "説明会・インターン日程"),
                     (S + "seminar", "セミナー情報", "説明会・インターン日程"),
                     (S + "faq", "FAQ", "FAQ"),
                     (S + "internship", "2028卒インターンシップ", "説明会・インターン日程"),
                     ("https://mypage.smbc-recruitment.jp/2028/", "2028卒 マイページ", "エントリー・マイページ")],
        "out_of_scope": [(S + "office", "オフィス紹介"), (S + "diversity", "多様な人材の活躍"),
                         (S + "humancapital/", "働く場所としてのSMBC"), (S + "close/", "SMBC DISCOVERY TOWN"),
                         (S + "course", "コース紹介（IT系以外を含む一覧）"),
                         (S + "course01〜05,08,10〜12・opencourse", "IT系以外のコース紹介"),
                         (S + "movie.html ほか動画ページ", "動画（本文がほぼない）")],
    },
}

REPORTS = [
    {"bank": "MUFG", "title": "MUFG Report 2026（統合報告書）本編",
     "url": "https://www.mufg.jp/dam/ir/report/disclosure/pdf/ir2026_all_ja.pdf",
     "page_url": "https://www.mufg.jp/ir/report/disclosure/index.html", "path": "raw/pdf/MUFG/ir2026_all_ja.pdf"},
    {"bank": "SMFG", "title": "SMBC GROUP REPORT 2026（統合報告書）",
     "url": "https://www.smfg.co.jp/investor/financial/disclosure/fy2025_f01_pdf/fy2025_f01_00.pdf",
     "page_url": "https://www.smfg.co.jp/investor/financial/disclosure.html", "path": "raw/pdf/SMFG/fy2025_f01_00.pdf"},
]
# みずほのサイトはこの実行環境から 403（Akamai の Access Denied）。統合報告書は利用者がPCで公式IRページから保存したPDFを使う。
PROVIDED = [
    {"bank": "みずほ", "title": "みずほフィナンシャルグループ 統合報告書 2026（ディスクロージャー誌 本編）",
     "url": "https://www.mizuho-fg.co.jp/ の IR ページから利用者が保存（ファイル名 data26d_all_browsing.pdf）",
     "page_url": "https://www.mizuho-fg.co.jp/investors/ （この環境からは 403 のため未確認）",
     "path": "raw/pdf/みずほ/data26d_all_browsing.pdf", "date": "2026-12-18",
     "note": "この環境からは取得不可（403）。利用者提供のPDF（作成日 2026-07-24、78ページ）"},
]
UNAVAILABLE = [
    {"bank": "みずほ", "kind": "採用HP", "title": "〈みずほ〉新卒採用サイト",
     "url": "https://www.mizuho-fg.co.jp/saiyou/group/index.html",
     "why": "取得不可：サイト全体（robots.txt を含む）がこの実行環境からのアクセスに 403 Access Denied を返した"},
]
# りそなは利用者の指示で対象外（2026-12-18）。


def main():
    log_date = {}
    if os.path.exists(fetch.LOG):
        for line in open(fetch.LOG, encoding="utf-8"):
            r = json.loads(line)
            if r.get("result") == "ok":
                log_date[r["url"]] = r.get("date", TODAY)
    man = []
    for r in REPORTS:
        man.append({"bank": r["bank"], "kind": "統合報告書", "title": r["title"], "url": r["url"],
                    "page_url": r["page_url"], "date": log_date.get(r["url"], TODAY),
                    "path": os.path.join(BASE, r["path"]), "ok": True})
    for r in PROVIDED:
        man.append({"bank": r["bank"], "kind": "統合報告書", "title": r["title"], "url": r["url"],
                    "page_url": r["page_url"], "date": r["date"], "path": os.path.join(BASE, r["path"]),
                    "note": r["note"], "ok": True})
    for bank, cfg in RECRUIT.items():
        pages = []
        for url, cat in cfg["pages"]:
            d = fetch.get_page(url, bank)
            cache = os.path.join(fetch.RAW, "html", bank, "p_" + __import__("hashlib").md5(url.encode()).hexdigest() + ".json")
            pages.append({"url": url, "category": cat, "title": d.get("title", ""), "ok": bool(d.get("ok")),
                          "method": d.get("method", ""), "date": d.get("fetched", TODAY),
                          "error": d.get("error", ""), "cache": cache if d.get("ok") else None})
            print(bank, cat, url, d.get("ok"), d.get("method"), (d.get("title") or "")[:40], file=sys.stderr)
        for url, title, cat in cfg["excluded"]:
            pages.append({"url": url, "category": "除外（段階1）", "title": title, "excluded": cat, "ok": False,
                          "date": TODAY, "method": "未取得"})
        man.append({"bank": bank, "kind": "採用HP", "title": cfg["title"], "url": cfg["pages"][0][0],
                    "linked_from": cfg["linked_from"], "pages": [p for p in pages if p["ok"] or p.get("excluded")],
                    "failed": [p for p in pages if not p["ok"] and not p.get("excluded")],
                    "out_of_scope": cfg["out_of_scope"], "date": TODAY, "ok": True})
    for u in UNAVAILABLE:
        man.append({**u, "ok": False, "date": TODAY})
    with open(os.path.join(WORK, "manifest.json"), "w", encoding="utf-8") as f:
        json.dump(man, f, ensure_ascii=False, indent=1)


if __name__ == "__main__":
    main()
