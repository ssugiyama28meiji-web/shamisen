"""録音を、この PC の中だけで文字にする（tools/transcribe の部品を使う）。"""
import os
import sys
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from pathlib import Path

os.environ["HF_HUB_OFFLINE"] = "1"  # 動いている間は、モデルの確認のためにもネットを見に行かない

import av  # noqa: E402
import numpy as np  # noqa: E402

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "transcribe"))
from transcribe import LEVEL, RATE, pieces  # noqa: E402

import store  # noqa: E402

# 音のない所で Whisper が言いがちな、実際には話していない言葉
GHOSTS = {"ご視聴ありがとうございました", "ご視聴ありがとうございました。", "ご清聴ありがとうございました。",
          "チャンネル登録をお願いします。", "最後までご視聴いただきありがとうございます。"}


def model_dir():
    """使えるモデルの場所。tools/transcribe で用意済みなら、それを使う"""
    shared = Path(os.environ.get("TRANSCRIBE_HOME", Path.home() / ".cache/transcribe-ja"))
    for d, mark in ((store.APP / "whisper-large-v3", ".done"), (shared / "model", ".done")):
        if (d / mark).exists():
            return d
    return None


def decode(src):
    """音声・動画ファイルを、音量をそろえた 16kHz モノラルにする"""
    out = []
    with av.open(str(src)) as f:
        if not f.streams.audio:
            raise ValueError("このファイルには音声が入っていません")
        graph = av.filter.Graph()
        nodes = [graph.add_abuffer(template=f.streams.audio[0])]
        for spec in LEVEL.split(","):
            name, args = spec.split("=", 1)
            nodes.append(graph.add(name, args))
        nodes += [graph.add("aresample", str(RATE)),
                  graph.add("aformat", f"sample_fmts=flt:channel_layouts=mono:sample_rates={RATE}"),
                  graph.add("abuffersink")]
        graph.link_nodes(*nodes).configure()

        def pull():
            while True:
                try:
                    out.append(graph.pull().to_ndarray().reshape(-1))
                except (av.BlockingIOError, av.EOFError):
                    return

        try:
            for frame in f.decode(audio=0):
                graph.push(frame)
                pull()
        except av.InvalidDataError:
            if not out:  # 録音が途中で切れたファイルは、読めた所まで使う
                raise
        graph.push(None)
        pull()
    if not out:
        raise ValueError("音声を読み取れませんでした")
    return np.concatenate(out).astype(np.float32)


def recorded_on(src):
    """録音アプリがファイルの中に書いた日（この PC の時刻で）。なければ "" """
    with av.open(str(src)) as f:
        stamps = [f.metadata.get("creation_time"), *(s.metadata.get("creation_time") for s in f.streams)]
    for text in filter(None, stamps):
        try:
            at = datetime.fromisoformat(text.replace("Z", "+00:00")).astimezone()
        except (ValueError, OverflowError, OSError):
            continue
        if at.year >= 2010 and at <= datetime.now().astimezone():  # 時計の合っていない機器の日付は使わない
            return at.date().isoformat()
    return ""


def write_player(audio, path):
    """聞き直し用のファイル。好きな所へ飛べる形にする"""
    with av.open(str(path), "w", options={"movflags": "faststart"}) as f:
        stream = f.add_stream("aac", rate=RATE, layout="mono")
        stream.bit_rate = 48000
        step = RATE * 10
        for i in range(0, len(audio), step):
            frame = av.AudioFrame.from_ndarray(audio[None, i:i + step], format="fltp", layout="mono")
            frame.sample_rate, frame.pts = RATE, i
            f.mux(stream.encode(frame))
        f.mux(stream.encode(None))


def transcribe(audio, hint, progress):
    """[{t: 秒, text, unsure}] を返す。hint は名前や曲名など、聞き取りの手がかり"""
    from faster_whisper import WhisperModel

    todo = pieces(audio)
    if not todo:
        raise ValueError("話し声が見つかりませんでした。マイクの設定を確かめてください")
    where = model_dir()
    if not where:
        raise ValueError("文字起こしのモデルがありません。起動用のファイルから開き直してください")
    workers = min(4, os.cpu_count() or 1)
    model = WhisperModel(str(where), device="cpu", compute_type="int8", cpu_threads=1, num_workers=workers)

    def run(piece):
        a, b = piece
        segments, _ = model.transcribe(audio[a:b], language="ja", beam_size=5, hotwords=hint or None,
                                       condition_on_previous_text=False, no_speech_threshold=None)
        return [{"t": round(s.start + a / RATE, 1), "text": s.text.strip(), "unsure": s.avg_logprob < -0.5}
                for s in segments]

    rows = []
    pool = ThreadPoolExecutor(workers)
    try:
        for i, part in enumerate(pool.map(run, todo), 1):
            rows += [r for r in part if r["text"] and r["text"] not in GHOSTS]
            progress(i / len(todo))
    finally:
        pool.shutdown(cancel_futures=True)
    if not rows:
        raise ValueError("話し声が見つかりませんでした。マイクの設定を確かめてください")
    return rows
