"""議事録メーカー。この PC の中だけで動く小さなサーバーと、処理の順番待ち。"""
import os
import queue
import sys
import threading
import traceback
import webbrowser
from datetime import date
from urllib.parse import quote

from flask import Flask, abort, jsonify, request, send_file, send_from_directory
from werkzeug.exceptions import HTTPException

import asr
import minutes
import pdf
import store

PORT = int(os.environ.get("GIJIROKU_PORT", 8765))
AUDIO = {"webm", "m4a", "mp3", "wav", "mp4", "mov", "aac", "ogg", "opus", "flac", "wma", "amr", "3gp", "caf"}

app = Flask(__name__, static_folder=None)
jobs = queue.Queue()
cancelled = set()


class Cancelled(Exception):
    pass


# ---- 外からの読み書きを防ぐ ----

@app.before_request
def guard():
    # ほかのサイトが、このアプリのふりをした名前で読みに来るのを防ぐ
    if request.host not in {f"127.0.0.1:{PORT}", f"localhost:{PORT}"}:
        abort(403)
    # ほかのサイトは、この見出しを付けた書き込みができない（ブラウザが止める）
    if request.method != "GET" and request.headers.get("X-Gijiroku") != "1":
        abort(403)


@app.after_request
def headers(r):
    r.headers["Content-Security-Policy"] = "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
    r.headers["X-Content-Type-Options"] = "nosniff"
    r.headers["Referrer-Policy"] = "no-referrer"
    r.headers["Cross-Origin-Resource-Policy"] = "same-origin"
    r.headers["Cache-Control"] = "no-store"
    return r


@app.errorhandler(store.NotFound)
def missing(_):
    return jsonify(error="会議が見つかりません"), 404


@app.errorhandler(Exception)
def failed(e):
    if isinstance(e, HTTPException):
        return jsonify(error=e.description), e.code
    traceback.print_exc()
    return jsonify(error=f"うまくいきませんでした: {e}"), 500


# ---- 議事録を作る ----

def write_pdf(mid):
    s, d = store.settings(), store.folder(mid)
    data = pdf.build(store.get(mid), store.read(d / "minutes.json"), s["club"], s["pdf_password"])
    (d / "minutes.pdf").write_bytes(data)


def process(mid):
    """文字起こし → 議事録 → PDF。できている所は飛ばす"""
    d, s = store.folder(mid), store.settings()

    def progress(step):
        last = [-1]

        def tell(x):
            if mid in cancelled:
                raise Cancelled
            if int(x * 100) != last[0]:
                last[0] = int(x * 100)
                store.update(mid, state="working", step=step, progress=last[0], error="")
        tell(0)
        return tell

    if not (d / "transcript.json").exists():
        tell = progress("文字起こし")
        src = store.audio(mid)
        if not src:
            raise ValueError("録音がありません")
        audio = asr.decode(src)
        if store.get(mid).get("date_auto") == "file" and (day := asr.recorded_on(src)):
            store.update(mid, date=day)
        asr.write_player(audio, d / "play.m4a")
        meeting = store.get(mid)
        hint = "、".join(x for x in (meeting["attendees"], s["terms"]) if x).replace("\n", "、")
        store.write(d / "transcript.json", asr.transcribe(audio, hint, tell))
    if not (d / "minutes.json").exists():
        tell = progress("議事録")
        have = minutes.models()
        if have is None:
            raise ValueError("要約用の AI（Ollama）が動いていません。Ollama を開いてから「もう一度」を押してください")
        if s["llm"] not in have:
            raise ValueError(f"要約用の AI のモデル {s['llm']} が、この PC に入っていません。設定で選び直してください")
        got = minutes.make(store.read(d / "transcript.json"), store.get(mid), s["terms"], s["llm"], tell)
        store.write(d / "minutes.json", got)
    write_pdf(mid)
    store.update(mid, state="done", step="", progress=100, error="")


def worker():
    while True:
        mid = jobs.get()
        try:
            if mid not in cancelled:
                process(mid)
        except (Cancelled, store.NotFound):
            pass
        except Exception as e:  # 1 つ失敗しても、次の会議は続ける
            traceback.print_exc()
            store.update(mid, state="error", error=str(e) or type(e).__name__)
        finally:
            if mid in cancelled:
                try:
                    store.remove(mid)
                except (store.NotFound, OSError):
                    traceback.print_exc()
                cancelled.discard(mid)


def enqueue(mid):
    with store.lock:
        if store.get(mid)["state"] in ("waiting", "working"):
            abort(409, "いま作っているところです")
        store.update(mid, state="waiting", step="", progress=0, error="")
        jobs.put(mid)


def resume():
    """前に閉じたとき途中だったものを続ける"""
    for path in store.MEETINGS.glob("*/meeting.json"):
        m = store.read(path)
        if m["state"] == "deleting":
            store.remove(m["id"])
        elif m["state"] in ("waiting", "working"):
            jobs.put(m["id"])


def idle(mid):
    if store.get(mid)["state"] in ("waiting", "working", "deleting"):
        abort(409, "いま作っているところです。終わってからもう一度試してください")


# ---- 画面とのやりとり ----

@app.get("/")
def home():
    return send_from_directory(app.root_path + "/static", "index.html")


@app.get("/static/<path:name>")
def static_file(name):
    return send_from_directory(app.root_path + "/static", name)


@app.get("/api/status")
def status():
    have = minutes.models()
    return jsonify(settings=store.settings(), models=have, whisper=asr.model_dir() is not None, folder=str(store.ROOT))


@app.put("/api/settings")
def put_settings():
    return jsonify(store.save_settings(request.get_json()))


@app.get("/api/meetings")
def meetings():
    return jsonify(store.all_meetings())


@app.post("/api/meetings")
def new_meeting():
    return jsonify(id=store.create(request.get_json()))


@app.get("/api/meetings/<mid>")
def meeting(mid):
    d = store.folder(mid)
    return jsonify(meeting=store.get(mid), minutes=store.read(d / "minutes.json"), transcript=store.read(d / "transcript.json"),
                   audio=store.audio(mid) is not None, player=(d / "play.m4a").exists(), pdf=(d / "minutes.pdf").exists())


@app.post("/api/meetings/<mid>/audio")
def add_audio(mid):
    """録音を少しずつ受け取って書き足す。同じ所を送り直されても二重にならない"""
    ext, offset = request.args.get("ext", ""), request.args.get("offset", type=int)
    if ext not in AUDIO or offset is None or offset < 0:
        abort(400, "この種類のファイルは使えません")
    if store.get(mid)["state"] != "recording":
        abort(409, "この会議の録音は、もう終わっています")
    with store.lock:
        path = store.folder(mid) / f"audio.{ext}"
        with open(path, "r+b" if path.exists() else "w+b") as f:
            if offset > f.seek(0, os.SEEK_END):
                abort(409, "録音の途中が抜けています")
            f.truncate(offset)
            f.seek(offset)
            f.write(request.get_data())
            f.flush()
            os.fsync(f.fileno())
            return jsonify(size=f.tell())


@app.post("/api/meetings/<mid>/start")
def start(mid):
    if not store.audio(mid) and not (store.folder(mid) / "transcript.json").exists():
        abort(400, "録音がありません")
    enqueue(mid)
    return jsonify(ok=True)


@app.post("/api/meetings/<mid>/remake")
def remake(mid):
    """文字起こしはそのまま、または文字起こしからやり直す"""
    idle(mid)
    d = store.folder(mid)
    if request.args.get("from") == "audio":
        if not store.audio(mid):
            abort(400, "録音を消したので、文字起こしからはやり直せません")
        (d / "transcript.json").unlink(missing_ok=True)
    (d / "minutes.json").unlink(missing_ok=True)
    enqueue(mid)
    return jsonify(ok=True)


def clean_minutes(m, day):
    """画面で直した内容を、決まった形にそろえる"""
    def rows(kind, *fields):
        out = []
        for x in m.get(kind, []):
            row = {k: str(x.get(k) or "").strip() for k in fields}
            if row[fields[0]]:
                out.append({**row, "t": x.get("t")})
        return out

    out = {"summary": str(m.get("summary") or "").strip(), "decisions": rows("decisions", "text"), "pending": rows("pending", "text"),
           "todos": rows("todos", "what", "who", "when", "date"), "schedule": rows("schedule", "what", "when", "date", "time", "place"),
           "topics": []}
    for kind in ("todos", "schedule"):
        for row in out[kind]:
            row["date"] = minutes.to_date(row["date"])
            row["check"] = minutes.doubtful(row["when"], row["date"], day)  # 直っていれば印が消える
        out[kind].sort(key=lambda x: x["date"] or "9999")
    for x in m.get("topics", []):
        points = [str(p).strip() for p in x.get("points", []) if str(p).strip()]
        if str(x.get("title") or "").strip() or points:
            out["topics"].append({"title": str(x.get("title") or "").strip(), "points": points, "t": x.get("t")})
    return out


@app.put("/api/meetings/<mid>")
def save(mid):
    idle(mid)
    data, d = request.get_json(), store.folder(mid)
    meta = store.clean_meta(data["meeting"])
    store.update(mid, **meta, date_auto="")  # 人が見て保存した
    if data.get("minutes"):
        store.write(d / "minutes.json", clean_minutes(data["minutes"], date.fromisoformat(meta["date"])))
        write_pdf(mid)
        store.update(mid, state="done", error="")
    return jsonify(ok=True)


@app.get("/api/meetings/<mid>/pdf")
def get_pdf(mid):
    m, path = store.get(mid), store.folder(mid) / "minutes.pdf"
    if not path.exists():
        abort(404, "PDF はまだできていません")
    r = send_file(path, mimetype="application/pdf")
    how = "attachment" if request.args.get("download") else "inline"
    title = "".join("_" if c in '\\/:*?"<>|' or ord(c) < 32 else c for c in m["title"])
    name = quote(f"議事録_{m['date']}_{title}.pdf")
    r.headers["Content-Disposition"] = f"{how}; filename*=UTF-8''{name}"
    return r


@app.get("/api/meetings/<mid>/play")
def play(mid):
    path = store.folder(mid) / "play.m4a"
    if not path.exists():
        abort(404, "録音はありません")
    return send_file(path, mimetype="audio/mp4", conditional=True)


@app.delete("/api/meetings/<mid>/audio")
def delete_audio(mid):
    idle(mid)
    store.remove_audio(mid)
    return jsonify(ok=True)


@app.delete("/api/meetings/<mid>")
def delete(mid):
    with store.lock:
        if store.get(mid)["state"] in ("waiting", "working"):
            cancelled.add(mid)  # 作っている途中なら、止まったところで消す
            store.update(mid, state="deleting")
        else:
            store.remove(mid)
    return jsonify(ok=True)


def main():
    import socket

    from waitress import create_server
    url = f"http://127.0.0.1:{PORT}/"
    with socket.socket() as s:
        if s.connect_ex(("127.0.0.1", PORT)) == 0:
            print("もう動いているので、画面だけ開きます")
            webbrowser.open(url)
            return
    store.prepare()
    server = create_server(app, host="127.0.0.1", port=PORT, threads=8, max_request_body_size=64 * 1024 * 1024)
    resume()
    threading.Thread(target=worker, daemon=True).start()
    print(f"議事録メーカーを開きました: {url}\n終わるときは、この窓を閉じてください。")
    if "--no-browser" not in sys.argv:
        webbrowser.open(url)
    server.run()


if __name__ == "__main__":
    main()
