"""起動の手順。部品を入れる → 新しい版を確かめる → AI のモデルを用意する → アプリを開く。

新しい版は、ダウンロードしたフォルダには書き込まず ShamisenGijiroku/app/versions に置き、
動くことを確かめてから current.txt を書き換える。GitHub から受け取るだけで、録音や議事録は送らない。
"""
import hashlib
import json
import os
import shutil
import socket
import ssl
import subprocess
import sys
import time
import urllib.request
from pathlib import Path, PurePosixPath

import shortcut
import store

HERE = Path(__file__).resolve().parent
API = "https://api.github.com/repos/ssugiyama28meiji-web/shamisen"
RAW = "https://raw.githubusercontent.com/ssugiyama28meiji-web/shamisen"
BRANCH = "main"
MINE = "tools/gijiroku/"
SHARED = "tools/transcribe/transcribe.py"
VENV = store.APP / "venv"
PYTHON = VENV / ("Scripts/python.exe" if os.name == "nt" else "bin/python")
VERSIONS = store.APP / "versions"
FIRST = VERSIONS / "first"  # 最初にダウンロードした版の写し
CURRENT = store.APP / "current.txt"  # start.command / start.bat も読む


def install(code):
    """code の requirements.txt に合わせて部品を入れる（同じなら何もしない）"""
    want, done = (code / "requirements.txt").read_text(encoding="utf-8"), store.APP / "installed.txt"
    if PYTHON.exists() and done.exists() and done.read_text(encoding="utf-8") == want:
        return
    print("必要な部品を入れています。しばらくかかります。", flush=True)
    if not PYTHON.exists():
        subprocess.run([sys.executable, "-m", "venv", str(VENV)], check=True)
    done.unlink(missing_ok=True)
    subprocess.run([str(PYTHON), "-m", "pip", "install", "-q", "--disable-pip-version-check", "-r", str(code / "requirements.txt")], check=True)
    done.write_text(want, encoding="utf-8")


def fetch(url, timeout=8):
    import certifi  # Mac の Python は、はじめは証明書を持っていないことがある
    req = urllib.request.Request(url, headers={"User-Agent": "gijiroku-updater"})
    trust = ssl.create_default_context()
    trust.load_verify_locations(certifi.where())
    with urllib.request.urlopen(req, timeout=timeout, context=trust) as r:
        return r.read()


def blob(data):
    """git と同じ計算のしかたの、ファイルの指紋"""
    return hashlib.sha1(b"blob %d\0" % len(data) + data).hexdigest()


def same_file(path, sha):
    if not path.is_file():
        return False
    data = path.read_bytes()
    return blob(data) == sha or blob(data.replace(b"\r\n", b"\n")) == sha  # ZIP では .bat の改行が変わる


def latest():
    """main の今の版と、アプリに要るファイルの一覧 {場所: 指紋}"""
    commit = json.loads(fetch(f"{API}/commits/{BRANCH}"))
    tree = json.loads(fetch(f"{API}/git/trees/{commit['commit']['tree']['sha']}?recursive=1"))
    files = {}
    for x in tree["tree"]:
        path = PurePosixPath(x["path"])
        if x["type"] != "blob" or x["mode"] == "120000" or ".." in path.parts or "\\" in x["path"] or ":" in x["path"]:
            continue
        if x["path"] == SHARED or (x["path"].startswith(MINE) and not x["path"].startswith(MINE + "tests/")):
            files[x["path"]] = x["sha"]
    if tree.get("truncated") or SHARED not in files or MINE + "app.py" not in files:
        raise ValueError("新しい版の中身がそろっていません")
    return commit["sha"], files


def download(commit, files, root):
    """新しい版を別のフォルダにそろえる。変わっていないファイルは今の版から写す"""
    new = VERSIONS / commit[:12]
    tmp = VERSIONS / f"{commit[:12]}.tmp"
    for d in (tmp, new):
        if d.exists():
            shutil.rmtree(d)
    for path, sha in files.items():
        to = tmp / path
        to.parent.mkdir(parents=True, exist_ok=True)
        if same_file(root / path, sha):
            shutil.copyfile(root / path, to)
            continue
        data = fetch(f"{RAW}/{commit}/{path}", timeout=60)
        if blob(data) != sha:
            raise ValueError(f"{path} を正しく受け取れませんでした")
        to.write_bytes(data)
    tmp.rename(new)
    return new


def update():
    """新しい版があれば聞いてから入れ、その場所を返す。なければ None"""
    root = HERE.parent.parent
    if (root / ".git").exists():  # 開発用のフォルダ
        return None
    try:
        commit, files = latest()
    except Exception as e:  # ネットがない・GitHub が混んでいるなど。今の版で開く
        print(f"新しい版があるか確かめられませんでした。今の版で開きます（{e}）")
        return None
    if all(same_file(root / p, sha) for p, sha in files.items()):
        return None
    try:
        answer = input("新しい版があります。更新しますか？（Enter＝はい、n＝あとで）: ")
    except EOFError:
        answer = "n"
    if answer.strip().lower() in ("n", "no", "ｎ", "いいえ"):
        return None
    print("更新しています…", flush=True)
    try:
        code = download(commit, files, root) / "tools" / "gijiroku"
        install(code)
        subprocess.run([str(PYTHON), "-c", "import app"], cwd=code, check=True)  # 動くか確かめてから切り替える
    except Exception as e:
        print(f"更新できませんでした。今の版で開きます（{e}）")
        install(HERE)
        return None
    tmp = CURRENT.with_suffix(".tmp")
    tmp.write_text(commit[:12], encoding="ascii")
    os.replace(tmp, CURRENT)
    for old in VERSIONS.iterdir():  # 今の版と、1 つ前の版だけ残す
        if old not in (code.parent.parent, FIRST) and old not in HERE.parents:
            shutil.rmtree(old, ignore_errors=True)
    print("更新しました")
    return code


def keep_first():
    """ダウンロードしたフォルダを消しても動くよう、写しを置く"""
    if VERSIONS in HERE.parents and FIRST.exists():
        return
    tmp = VERSIONS / "first.tmp"
    for d in (tmp, FIRST):
        if d.exists():
            shutil.rmtree(d)
    skip = shutil.ignore_patterns("__pycache__", "tests", "out")
    shutil.copytree(HERE, tmp / "tools" / "gijiroku", ignore=skip)
    (tmp / "tools" / "transcribe").mkdir()
    shutil.copyfile(HERE.parent / "transcribe" / "transcribe.py", tmp / SHARED)
    tmp.rename(FIRST)


def make_icon():
    try:
        keep_first()
        shortcut.make(HERE)
    except (OSError, subprocess.SubprocessError) as e:  # アイコンがなくても、アプリは使える
        print(f"アイコンを作れませんでした。いつもの起動用ファイルから開いてください（{e}）")


def open_ollama():
    """要約用の AI が止まっていたら開く"""
    def ready():
        with socket.socket() as s:
            s.settimeout(1)
            return s.connect_ex(("127.0.0.1", 11434)) == 0

    if ready():
        return
    try:
        if os.name == "nt":
            exe = Path(os.environ.get("LOCALAPPDATA", "")) / "Programs" / "Ollama" / "ollama app.exe"
            if not exe.exists():
                return
            subprocess.Popen([str(exe)])
        elif sys.platform == "darwin":
            if subprocess.run(["open", "-g", "-a", "Ollama"], capture_output=True).returncode:
                return
        else:
            return
    except OSError:
        return
    print("要約用の AI（Ollama）を開いています…", flush=True)
    for _ in range(30):
        if ready():
            return
        time.sleep(1)


def running():
    with socket.socket() as s:
        s.settimeout(1)
        return s.connect_ex(("127.0.0.1", int(os.environ.get("GIJIROKU_PORT", 8765)))) == 0


def main():
    store.prepare()
    args = sys.argv[1:]
    if "--ready" not in args:
        install(HERE)
        return subprocess.run([str(PYTHON), str(HERE / "launch.py"), "--ready"]).returncode
    if not running():
        new = None if "--updated" in args else update()
        if new:
            return subprocess.run([str(PYTHON), str(new / "launch.py"), "--ready", "--updated"], cwd=new).returncode
        if not (HERE.parent.parent / ".git").exists():
            make_icon()
        open_ollama()
        code = subprocess.run([str(PYTHON), str(HERE / "setup_models.py")], cwd=HERE).returncode
        if code:
            return code
    return subprocess.run([str(PYTHON), str(HERE / "app.py")], cwd=HERE).returncode


if __name__ == "__main__":
    try:
        sys.exit(main())
    except subprocess.CalledProcessError:
        sys.exit("準備できませんでした。ネットにつながっているか確かめて、もう一度開いてください。")
    except KeyboardInterrupt:
        sys.exit(0)
