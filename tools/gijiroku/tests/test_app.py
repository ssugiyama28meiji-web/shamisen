"""python -m pytest tools/gijiroku/tests （AI のモデルはなくても動く）"""
import io
import sys
from datetime import date
from pathlib import Path

import numpy as np
import pytest
from pypdf import PdfReader

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import app as web  # noqa: E402
import asr  # noqa: E402
import minutes  # noqa: E402
import pdf  # noqa: E402
import store  # noqa: E402

BASE = f"http://127.0.0.1:{web.PORT}"
MEETING = {"title": "1月/定例会議", "date": "2027-01-09", "place": "部室", "attendees": "鈴木、田中、佐藤"}
MINUTES = {"summary": "合宿の日程を決めた。", "decisions": [{"text": "合宿は<b>河口湖</b> & 2泊", "t": 3.0}],
           "todos": [{"what": "宿の予約", "who": "田中", "when": "来週の金曜", "date": "2027-01-15", "check": False, "t": 5.0}],
           "schedule": [{"what": "春合宿", "when": "2月27日から3月1日まで", "date": "2027-02-27", "time": "", "place": "河口湖", "check": True, "t": 3.0}],
           "pending": [], "topics": [{"title": "春合宿", "points": ["参加費は二万五千円"], "t": 3.0}]}


@pytest.fixture
def client(tmp_path, monkeypatch):
    for name, path in (("ROOT", tmp_path), ("MEETINGS", tmp_path / "meetings"), ("APP", tmp_path / "app"), ("SETTINGS", tmp_path / "settings.json")):
        monkeypatch.setattr(store, name, path)
    store.prepare()
    while not web.jobs.empty():
        web.jobs.get()
    web.cancelled.clear()
    c = web.app.test_client()

    def call(method, path, **kw):
        head = {"X-Gijiroku": "1", **kw.pop("headers", {})}
        return c.open("/api/" + path, method=method, base_url=kw.pop("base_url", BASE), headers=head, **kw)
    return call


def make(call):
    return call("POST", "meetings", json=MEETING).json["id"]


def text(data, password=None):
    r = PdfReader(io.BytesIO(data))
    if password:
        assert r.is_encrypted and not r.decrypt("ちがう")
        assert r.decrypt(password)
    return "".join(p.extract_text() for p in r.pages)


def test_other_sites_cannot_read_or_write(client):
    assert client("GET", "meetings", base_url="http://evil.example").status_code == 403
    assert client("POST", "meetings", json=MEETING, headers={"X-Gijiroku": ""}).status_code == 403
    assert "default-src 'self'" in client("GET", "meetings").headers["Content-Security-Policy"]


def test_folder_names_cannot_escape(client):
    for bad in ("..", "x", "20270109-..%2f..%2fabcd"):
        assert client("GET", f"meetings/{bad}").status_code == 404


def test_audio_chunks_can_be_resent(client):
    mid = make(client)
    put = lambda at, data: client("POST", f"meetings/{mid}/audio?ext=webm&offset={at}", data=data)  # noqa: E731
    assert put(0, b"aaaa").json["size"] == 4
    assert put(4, b"bbbb").json["size"] == 8
    assert put(4, b"bbbbcc").json["size"] == 10  # 返事が届かず、もう一度送られたとき
    assert put(20, b"x").status_code == 409
    assert store.audio(mid).read_bytes() == b"aaaabbbbcc"
    assert client("POST", f"meetings/{mid}/audio?ext=exe&offset=0", data=b"x").status_code == 400


def test_whole_flow_resumes_where_it_stopped(client, monkeypatch):
    mid = make(client)
    client("POST", f"meetings/{mid}/audio?ext=wav&offset=0", data=b"x")
    calls = []
    monkeypatch.setattr(asr, "decode", lambda p: np.zeros(16000, np.float32))
    monkeypatch.setattr(asr, "transcribe", lambda a, hint, tell: calls.append(hint) or [{"t": 0, "text": "合宿", "unsure": False}])
    monkeypatch.setattr(minutes, "models", lambda: None)
    client("POST", f"meetings/{mid}/start")
    with pytest.raises(ValueError, match="Ollama"):
        web.process(web.jobs.get())
    store.update(mid, state="error")
    monkeypatch.setattr(minutes, "models", lambda: ["qwen3:8b"])
    monkeypatch.setattr(minutes, "make", lambda *a: MINUTES)
    client("POST", f"meetings/{mid}/start")
    web.process(web.jobs.get())
    assert len(calls) == 1 and "田中" in calls[0]
    assert store.get(mid)["state"] == "done"
    r = client("GET", f"meetings/{mid}/pdf?download=1")
    assert "田中" in text(r.data) and "attachment" in r.headers["Content-Disposition"] and "%2F" not in r.headers["Content-Disposition"]


def test_date_comes_from_the_recording(client, monkeypatch, tmp_path):
    import av

    def record(stamp):
        path = tmp_path / "r.m4a"
        with av.open(str(path), "w") as f:
            f.metadata["creation_time"] = stamp
            s = f.add_stream("aac", rate=16000, layout="mono")
            fr = av.AudioFrame.from_ndarray(np.zeros((1, 16000), np.float32), format="fltp", layout="mono")
            fr.sample_rate = 16000
            f.mux(s.encode(fr))
            f.mux(s.encode(None))
        return path.read_bytes()
    assert asr.recorded_on((tmp_path / "x", record("1970-01-01T00:00:00Z"))[0].with_name("r.m4a")) == ""
    monkeypatch.setattr(asr, "transcribe", lambda *a: [{"t": 0, "text": "合宿", "unsure": False}])
    monkeypatch.setattr(minutes, "models", lambda: ["qwen3:8b"])
    seen = []
    monkeypatch.setattr(minutes, "make", lambda t, meeting, *a: seen.append(meeting["date"]) or MINUTES)
    for auto, expect in (("file", "2026-03-05"), ("name", MEETING["date"]), ("", MEETING["date"])):
        mid = client("POST", "meetings", json={**MEETING, "date_auto": auto}).json["id"]
        client("POST", f"meetings/{mid}/audio?ext=m4a&offset=0", data=record("2026-03-05T03:00:00Z"))
        client("POST", f"meetings/{mid}/start")
        web.process(web.jobs.get())
        assert seen[-1] == expect == store.get(mid)["date"]


def test_edit_rebuilds_pdf_with_password(client):
    mid = make(client)
    client("PUT", "settings", json={"pdf_password": "撥2027"})
    edited = {**MINUTES, "todos": [{"what": "糸を買う", "who": "佐藤", "date": "だめな日付", "when": "月末"}, {"what": " "}]}
    assert client("PUT", f"meetings/{mid}", json={"meeting": MEETING, "minutes": edited}).status_code == 200
    got = client("GET", f"meetings/{mid}").json["minutes"]
    assert len(got["todos"]) == 1 and got["todos"][0]["date"] == "" and not got["schedule"][0]["check"]
    body = text(client("GET", f"meetings/{mid}/pdf").data, "撥2027")
    assert "糸を買う" in body and "月末" in body


def test_doubt_mark_stays_until_fixed(client):
    mid = make(client)
    for iso, mark in (("2027-02-20", True), ("2027-02-27", False)):
        plan = [{**MINUTES["schedule"][0], "date": iso}]
        client("PUT", f"meetings/{mid}", json={"meeting": MEETING, "minutes": {**MINUTES, "schedule": plan}})
        assert client("GET", f"meetings/{mid}").json["minutes"]["schedule"][0]["check"] is mark


def test_delete(client):
    mid = make(client)
    client("POST", f"meetings/{mid}/audio?ext=wav&offset=0", data=b"x")
    client("DELETE", f"meetings/{mid}/audio")
    assert store.audio(mid) is None
    where = store.folder(mid)
    client("DELETE", f"meetings/{mid}")
    assert not where.exists()


def test_delete_while_working(client):
    mid = make(client)
    store.update(mid, state="working")
    assert client("PUT", f"meetings/{mid}", json={"meeting": MEETING}).status_code == 409
    client("DELETE", f"meetings/{mid}")
    assert client("GET", "meetings").json == []
    store.folder(mid)  # 処理が止まるまでは残る
    web.cancelled.clear()
    web.resume()  # 途中で閉じても、次に開いたときに消える
    with pytest.raises(store.NotFound):
        store.folder(mid)


def test_pdf_shows_everything_and_escapes_html():
    body = text(pdf.build(MEETING, MINUTES, "三味線サークル")).replace("\n", "")
    for word in ("<b>河口湖</b> & 2泊", "宿の予約", "1月15日(金)", "2月27日(土)※", "3月1日まで", "参加費は二万五千円"):
        assert word in body
    many = {**MINUTES, "topics": [{"title": f"議題{i}", "points": ["長い話" * 80] * 3, "t": 0} for i in range(20)]}
    many["todos"] = [{**MINUTES["todos"][0], "what": "とても長い作業" * 300}] * 2
    assert len(PdfReader(io.BytesIO(pdf.build(MEETING, many, "x"))).pages) > 3


def test_dates():
    day = date(2027, 1, 9)
    assert "来週: 2027-01-11(月)" in minutes.calendar(day)
    ok = lambda when, iso: not minutes.doubtful(when, iso, day)  # noqa: E731
    assert ok("来週の金曜日", "2027-01-15") and not ok("来週の金曜日", "2027-01-16")
    assert ok("4月17日の土曜日", "2027-04-17") and not ok("4月17日", "2027-04-10")
    assert ok("2日間", "2027-02-27") and not ok("2月6日", "2026-02-06") and ok("未定", "")


def test_relative_dates_are_worked_out_by_code():
    day = date(2027, 1, 9)
    for when, iso in (("今週中に", "2027-01-10"), ("来週中", "2027-01-17"), ("今月末まで", "2027-01-31"), ("来月いっぱい", "2027-02-28"),
                      ("来週末", ""), ("来週の金曜日まで", "2027-01-15"), ("1月末まで", "2027-01-31"),
                      ("2月27日から3月1日まで", "2027-02-27"), ("12月３日", "2027-12-03"), ("1月5日", "2028-01-05"), ("2月30日", ""), ("17日の土曜日", "")):
        assert minutes.deadline(when, day) == iso, when
    assert minutes.deadline("来月末", date(2026, 12, 31)) == "2027-01-31"
    assert minutes.doubtful("来週の金曜日", "2027-01-22", day) and minutes.doubtful("今週の日曜", "2027-01-31", day)
    raw = {"todos": [{"line": 1, "what": "アンケート", "who": "佐藤", "when": "今週中に", "date": "2027-01-31"}]}
    assert minutes.tidy(raw, {1: 0}, day)["todos"][0]["date"] == "2027-01-10"


def test_tasks_are_not_lost_or_mixed_with_postponed():
    todo = lambda what, t, who="": {"what": what, "who": who, "t": t}  # noqa: E731
    todos = [todo("春合宿の宿の予約", 1, "田中")]
    minutes.add_missed(todos, [todo("合宿の宿を予約する", 2), todo("別の言い方", 1), todo("会場の申し込み", 9, "鈴木")])
    assert [x["what"] for x in todos] == ["春合宿の宿の予約", "会場の申し込み"]
    pending = [{"text": "糸と撥の買い替えは次回の会議で決定"}]
    assert minutes.postponed(todo("糸と撥の買い替え", 3), pending) and not minutes.postponed(todo("会場の申し込み", 9), pending)
    raw = {"schedule": [{"line": 1, "what": "合宿", "when": "2月27日から", "date": "", "time": "2月27日から3月1日まで", "place": ""}]}
    got = minutes.tidy(raw, {}, date(2027, 1, 9))["schedule"][0]
    assert got["time"] == "" and got["date"] == "2027-02-27"


def test_wrong_person_is_marked():
    talk = [{"t": 1, "text": "私、"}, {"t": 2, "text": "鈴木がやります。"}, {"t": 3, "text": "会計からです。"}, {"t": 4, "text": "もう一度連絡します。"}]
    assert minutes.named_nearby("鈴木さん", 1, talk) and minutes.named_nearby("鈴木", 2, talk)
    assert not minutes.named_nearby("鈴木", 4, talk) and not minutes.named_nearby("鈴木、田中", 2, talk)


def test_chunks_cover_everything():
    lines = [(i, "あ" * 40) for i in range(1, 1000)]
    parts = minutes.chunks(lines)
    assert len(parts) > 5 and {i for p in parts for i, _ in p} == set(range(1, 1000))
    assert all(sum(len(t) for _, t in p) <= minutes.CHUNK for p in parts)


def test_make_merges_overlap_and_drops_old(monkeypatch):
    x = {"line": 1, "when": "4月10日", "time": "", "place": ""}
    raw = {"topics": [{"line": 1, "title": "ライブ", "points": ["日程"]}], "decisions": [], "todos": [], "pending": [],
           "schedule": [{**x, "what": "新歓ライブ", "date": "2027-04-10"}, {**x, "line": 2, "what": "新歓ライブ", "when": "4月17日", "date": "2027-04-17"}]}

    def ask(model, prompt, schema, alive, **kw):
        if "pairs" in schema["properties"]:
            return {"pairs": [{"drop": 1, "keep": 2}, {"drop": 99, "keep": 1}]}
        return {"summary": "まとめ"} if "summary" in schema["properties"] else raw
    monkeypatch.setattr(minutes, "ask", ask)
    monkeypatch.setattr(minutes, "unload", lambda m: None)
    got = minutes.make([{"t": 0, "text": "あ" * 4000}, {"t": 9, "text": "い" * 4000}], MEETING, "", "m", lambda p: None)
    assert [s["date"] for s in got["schedule"]] == ["2027-04-17"] and got["schedule"][0]["t"] == 9
    assert len(got["topics"]) == 1 and got["summary"] == "まとめ"


def test_cloud_models_are_never_offered(monkeypatch):
    class Fake:
        def open(self, *a, **k):
            return io.BytesIO(b'{"models":[{"name":"qwen3:8b"},{"name":"big:120b-cloud"},{"name":"x","remote_host":"https://ollama.com"}]}')
    monkeypatch.setattr(minutes, "direct", Fake())
    assert minutes.models() == ["qwen3:8b"]


def test_decode_and_player(tmp_path):
    import av
    wav = tmp_path / "a.webm"
    with av.open(str(wav), "w") as f:
        s = f.add_stream("libopus", rate=48000, layout="mono")
        tone = (np.sin(np.arange(48000 * 3) * 0.06) * 0.2).astype(np.float32)
        for i in range(0, len(tone), 48000):
            fr = av.AudioFrame.from_ndarray(tone[None, i:i + 48000], format="fltp", layout="mono")
            fr.sample_rate, fr.pts = 48000, i
            f.mux(s.encode(fr))
        f.mux(s.encode(None))
    cut = tmp_path / "cut.webm"
    cut.write_bytes(wav.read_bytes()[:-3000])  # 録音の途中で落ちたファイル
    assert abs(len(asr.decode(wav)) / 16000 - 3) < 0.1
    audio = asr.decode(cut)
    assert 1 < len(audio) / 16000 < 3
    asr.write_player(audio, tmp_path / "p.m4a")
    assert abs(len(asr.decode(tmp_path / "p.m4a")) - len(audio)) < 4000
