"""会議のデータの置き場所。すべてこの PC の中のフォルダに置く。"""
import json
import os
import re
import secrets
import shutil
import threading
from datetime import datetime
from pathlib import Path

# 「書類」や「デスクトップ」は iCloud や OneDrive に自動で上がることがあるので使わない
ROOT = Path(os.environ.get("GIJIROKU_HOME", Path.home() / "ShamisenGijiroku"))
MEETINGS = ROOT / "meetings"
APP = ROOT / "app"  # モデルなど、個人情報ではないもの
SETTINGS = ROOT / "settings.json"
DEFAULTS = {"club": "三味線サークル", "terms": "新歓、春合宿、定期演奏会、本手、替手、撥、糸、駒、六段、津軽じょんがら節", "llm": "qwen3:8b", "pdf_password": ""}
META = ("title", "date", "place", "attendees")

lock = threading.RLock()


class NotFound(Exception):
    pass


def prepare():
    for d in (ROOT, MEETINGS, APP):
        d.mkdir(parents=True, exist_ok=True)
    os.chmod(ROOT, 0o700)  # PC のほかの利用者から見えないように


def read(path, default=None):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return default


def write(path, data):
    """途中で電源が落ちても壊れないよう、別名で書いてから置き換える"""
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=1), encoding="utf-8")
    os.replace(tmp, path)


def settings():
    return {**DEFAULTS, **(read(SETTINGS) or {})}


def save_settings(new):
    with lock:
        now = settings()
        now.update({k: str(new[k]).strip() for k in DEFAULTS if k in new})
        write(SETTINGS, now)
        return now


def folder(mid):
    if not re.fullmatch(r"[0-9]{8}-[0-9a-f]{12}", mid):
        raise NotFound(mid)
    d = MEETINGS / mid
    if not (d / "meeting.json").exists():
        raise NotFound(mid)
    return d


def clean_meta(data):
    meta = {k: str(data.get(k) or "").strip() for k in META}
    try:
        datetime.strptime(meta["date"], "%Y-%m-%d")
    except ValueError:
        meta["date"] = datetime.now().strftime("%Y-%m-%d")
    meta["title"] = meta["title"] or "会議"
    return meta


def create(data):
    meta = clean_meta(data)
    mid = f"{meta['date'].replace('-', '')}-{secrets.token_hex(6)}"
    d = MEETINGS / mid
    d.mkdir()
    now = datetime.now().isoformat(timespec="seconds")
    auto = data.get("date_auto") if data.get("date_auto") in ("name", "file") else ""  # 日付をファイルから入れたとき
    write(d / "meeting.json", {"id": mid, **meta, "created": now, "date_auto": auto, "state": "recording", "step": "", "progress": 0, "error": ""})
    return mid


def get(mid):
    return read(folder(mid) / "meeting.json")


def update(mid, **changes):
    with lock:
        d = folder(mid)
        meeting = read(d / "meeting.json")
        meeting.update(changes)
        write(d / "meeting.json", meeting)
        return meeting


def all_meetings():
    found = [read(p) for p in MEETINGS.glob("*/meeting.json")]
    return sorted((m for m in found if m and m["state"] != "deleting"), key=lambda m: (m["date"], m["created"]), reverse=True)


def audio(mid):
    return next(folder(mid).glob("audio.*"), None)


def remove_audio(mid):
    for p in [*folder(mid).glob("audio.*"), *folder(mid).glob("play.*")]:
        p.unlink()


def remove(mid):
    shutil.rmtree(folder(mid))
