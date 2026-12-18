# -*- coding: utf-8 -*-
"""robots.txt を守り、1回ごとに数秒あけて取得する。"""
import hashlib
import json
import os
import subprocess
import sys
import time
import urllib.parse
import urllib.request
import urllib.robotparser

HERE = os.path.dirname(os.path.abspath(__file__))
BASE = os.path.dirname(HERE)
RAW = os.path.join(BASE, "raw")
UA = "Mozilla/5.0 (X11; Linux x86_64) research-textmining-bot (student project; low-rate)"
DELAY = 4.0
_robots = {}
_last = [0.0]
LOG = os.path.join(BASE, "work", "fetch_log.jsonl")


def _wait():
    d = time.time() - _last[0]
    if d < DELAY:
        time.sleep(DELAY - d)
    _last[0] = time.time()


def robots_ok(url):
    p = urllib.parse.urlparse(url)
    root = f"{p.scheme}://{p.netloc}"
    if root not in _robots:
        rp = urllib.robotparser.RobotFileParser()
        try:
            _wait()
            req = urllib.request.Request(root + "/robots.txt", headers={"User-Agent": UA})
            with urllib.request.urlopen(req, timeout=30) as r:
                rp.parse(r.read().decode("utf-8", "replace").splitlines())
        except urllib.error.HTTPError as e:
            if e.code in (401, 403):
                rp.disallow_all = True
            else:
                rp.allow_all = True
        except Exception:
            rp.allow_all = True
        _robots[root] = rp
    return _robots[root].can_fetch(UA, url)


def _log(rec):
    os.makedirs(os.path.dirname(LOG), exist_ok=True)
    with open(LOG, "a", encoding="utf-8") as f:
        f.write(json.dumps(rec, ensure_ascii=False) + "\n")


def fetch_file(url, outdir):
    """PDF などをそのまま保存。(path or None, 状態)"""
    if not robots_ok(url):
        _log({"url": url, "result": "robots.txt で不許可"})
        return None, "robots.txt で不許可"
    _wait()
    os.makedirs(outdir, exist_ok=True)
    name = os.path.basename(urllib.parse.urlparse(url).path) or hashlib.md5(url.encode()).hexdigest()
    path = os.path.join(outdir, name)
    try:
        req = urllib.request.Request(url, headers={"User-Agent": UA})
        with urllib.request.urlopen(req, timeout=120) as r, open(path, "wb") as f:
            f.write(r.read())
        _log({"url": url, "result": "ok", "path": path, "date": time.strftime("%Y-%m-%d")})
        return path, "ok"
    except Exception as e:
        _log({"url": url, "result": f"error: {e}"})
        return None, f"取得不可（{e}）"


def render(url, bank):
    """Playwright で表示後のページを取る。dict を返す。キャッシュあり。"""
    outdir = os.path.join(RAW, "html", bank)
    os.makedirs(outdir, exist_ok=True)
    out = os.path.join(outdir, hashlib.md5(url.encode()).hexdigest() + ".json")
    if os.path.exists(out):
        with open(out, encoding="utf-8") as f:
            return json.load(f)
    if not robots_ok(url):
        rec = {"url": url, "ok": False, "error": "robots.txt で不許可"}
        _log(rec)
        return rec
    _wait()
    subprocess.run(["node", os.path.join(HERE, "render.js"), url, out], timeout=120,
                   cwd=os.path.join(BASE, "work"))
    try:
        with open(out, encoding="utf-8") as f:
            d = json.load(f)
    except Exception as e:
        d = {"url": url, "ok": False, "error": str(e)}
    d["fetched"] = time.strftime("%Y-%m-%d")
    with open(out, "w", encoding="utf-8") as f:
        json.dump(d, f, ensure_ascii=False)
    _log({"url": url, "result": "ok" if d.get("ok") else d.get("error", d.get("status")), "date": d["fetched"]})
    return d


if __name__ == "__main__":
    u = sys.argv[1]
    d = render(u, sys.argv[2] if len(sys.argv) > 2 else "misc")
    print(d.get("final_url"), d.get("status"), d.get("title"))
    for l in d.get("links", [])[:400]:
        print(l["href"], "|", l["text"].replace("\n", " ")[:60])


def _http_get(url):
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept-Language": "ja"})
    with urllib.request.urlopen(req, timeout=60) as r:
        return r.status, r.geturl(), r.headers.get("Content-Type", ""), r.read()


def get_page(url, bank):
    """静的HTMLを取り、本文が少なければ Playwright で表示後の HTML を取る。キャッシュあり。"""
    from bs4 import BeautifulSoup
    outdir = os.path.join(RAW, "html", bank)
    os.makedirs(outdir, exist_ok=True)
    out = os.path.join(outdir, "p_" + hashlib.md5(url.encode()).hexdigest() + ".json")
    if os.path.exists(out):
        with open(out, encoding="utf-8") as f:
            return json.load(f)
    if not robots_ok(url):
        d = {"url": url, "ok": False, "error": "robots.txt で不許可"}
        _log(d)
        return d
    _wait()
    try:
        status, final, ctype, body = _http_get(url)
        soup = BeautifulSoup(body, "html.parser")
        html = str(soup)
        links = [{"href": urllib.parse.urljoin(final, a["href"]), "text": a.get_text(" ", strip=True)[:120]}
                 for a in soup.find_all("a", href=True)]
        for t in soup(["script", "style", "noscript", "header", "footer", "nav"]):
            t.decompose()
        body_len = len(soup.get_text("", strip=True))
        d = {"url": url, "final_url": final, "status": status, "ctype": ctype, "ok": True, "method": "http",
             "title": soup.title.get_text(strip=True) if soup.title else "",
             "h1": soup.h1.get_text(" ", strip=True) if soup.h1 else "", "html": html, "links": links,
             "body_len": body_len}
    except Exception as e:
        d = {"url": url, "ok": False, "error": f"http: {e}", "body_len": 0}
    if (not d.get("ok")) or d.get("body_len", 0) < 300 or "javascript" in d.get("html", "")[:5000].lower() and d.get("body_len", 0) < 800:
        r = render(url, bank)
        if r.get("ok"):
            r["method"] = "playwright"
            d = r
        elif not d.get("ok"):
            d["error"] = (d.get("error") or "") + f" / playwright: {r.get('error') or r.get('status')}"
    d["fetched"] = time.strftime("%Y-%m-%d")
    with open(out, "w", encoding="utf-8") as f:
        json.dump(d, f, ensure_ascii=False)
    _log({"url": url, "result": "ok" if d.get("ok") else d.get("error"), "method": d.get("method"), "date": d["fetched"]})
    return d
