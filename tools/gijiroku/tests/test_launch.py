import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import launch  # noqa: E402

FILES = {"tools/gijiroku/app.py": b"print('new')\n", "tools/gijiroku/launch.py": b"same\n", "tools/gijiroku/start.bat": b"a\nb\n",
         "tools/transcribe/transcribe.py": b"t\n", "tools/gijiroku/requirements.txt": b"r\n"}
COMMIT = "a" * 40


@pytest.fixture
def world(tmp_path, monkeypatch):
    """GitHub の代わりと、ダウンロードしたフォルダ"""
    root, app = tmp_path / "zip", tmp_path / "app"
    for path, data in FILES.items():
        p = root / path
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(data.replace(b"\n", b"\r\n") if path.endswith(".bat") else data)
    (app / "versions").mkdir(parents=True)
    for name, value in (("HERE", root / "tools/gijiroku"), ("VERSIONS", app / "versions"), ("CURRENT", app / "current.txt")):
        monkeypatch.setattr(launch, name, value)
    asked, raw = [], dict(FILES)

    def fetch(url, timeout=8):
        asked.append(url)
        if url.endswith("/commits/main"):
            return json.dumps({"sha": COMMIT, "commit": {"tree": {"sha": "t"}}}).encode()
        if "/git/trees/" in url:
            tree = [{"path": p, "type": "blob", "mode": "100644", "sha": launch.blob(d)} for p, d in FILES.items()]
            tree += [{"path": p, "type": "blob", "mode": "100644", "sha": "x"} for p in ("index.html", "tools/gijiroku/tests/t.py", "tools/gijiroku/../../evil")]
            return json.dumps({"tree": tree}).encode()
        return raw[url.split(COMMIT + "/")[1]]
    monkeypatch.setattr(launch, "fetch", fetch)
    monkeypatch.setattr(launch, "install", lambda code: None)
    monkeypatch.setattr(launch.subprocess, "run", lambda *a, **k: None)
    monkeypatch.setattr("builtins.input", lambda text: "")
    return root, app, asked, raw


def test_nothing_to_do_when_same(world):
    assert launch.update() is None and len(world[2]) == 2


def test_update_goes_to_a_new_folder(world):
    root, app, asked, _ = world
    (root / "tools/gijiroku/app.py").write_text("old")
    for old in ("old1", "old2"):
        (app / "versions" / old).mkdir()
    code = launch.update()
    assert (code / "app.py").read_bytes() == FILES["tools/gijiroku/app.py"]
    assert (code.parent / "transcribe/transcribe.py").exists()
    assert (app / "current.txt").read_text(encoding="utf-8") == COMMIT[:12]
    assert len(asked) == 3  # 変わったファイルだけ受け取る
    assert (root / "tools/gijiroku/app.py").read_text() == "old"  # 元のフォルダはそのまま
    assert [p.name for p in (app / "versions").iterdir()] == [COMMIT[:12]]


@pytest.mark.parametrize("trouble", ["declined", "offline", "damaged", "broken"])
def test_keeps_old_version_on_trouble(world, monkeypatch, trouble):
    root, app, _, raw = world
    (root / "tools/gijiroku/app.py").write_text("old")

    def fail(*a, **k):
        raise OSError("だめ")
    if trouble == "declined":
        monkeypatch.setattr("builtins.input", lambda text: "n")
    elif trouble == "offline":
        monkeypatch.setattr(launch, "fetch", fail)
    elif trouble == "damaged":
        raw["tools/gijiroku/app.py"] = b"cut"
    else:
        monkeypatch.setattr(launch.subprocess, "run", fail)
    assert launch.update() is None
    assert not (app / "current.txt").exists()
