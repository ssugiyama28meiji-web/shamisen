"""日本語の録音を、この端末の中だけで文字起こしする。使い方は README.md。"""
import argparse
import os
import subprocess
import sys
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
from faster_whisper import WhisperModel
from faster_whisper.audio import decode_audio
from faster_whisper.vad import VadOptions, get_speech_timestamps

RATE = 16000
PIECE = 22 * RATE  # Whisper が一度に見る 30 秒より短く切ると、抜けや繰り返しが出にくい
# 声の小さい話し手が無音とみなされて抜けないよう、音量をそろえる
LEVEL = "highpass=f=80,dynaudnorm=f=250:g=15:m=30:p=0.9"


def load(src, start, end, filters=None):
    with tempfile.TemporaryDirectory() as d:
        wav = f"{d}/a.wav"
        cmd = ["ffmpeg", "-nostdin", "-loglevel", "error", "-ss", str(start)]
        if end is not None:
            cmd += ["-to", str(end)]
        cmd += ["-i", str(src), "-vn", "-ac", "1"]
        if filters:
            cmd += ["-af", filters]
        subprocess.run(cmd + ["-ar", str(RATE), wav], check=True)
        return decode_audio(wav)


def pieces(audio):
    """話している所を、無音の位置で区切って PIECE 以下にまとめる"""
    opts = VadOptions(threshold=0.3, min_silence_duration_ms=300, speech_pad_ms=200,
                      max_speech_duration_s=PIECE / RATE)
    out = []
    for s in get_speech_timestamps(audio, opts):
        if out and s["end"] - out[-1][0] <= PIECE:
            out[-1][1] = s["end"]
        else:
            out.append([s["start"], s["end"]])
    return out


def loudness(audio, start, end):
    """声が出ている瞬間の音量（dB）。間（ま）の無音に引きずられないよう、大きい方から 2 割の所を見る"""
    part = audio[int(start * RATE):int(end * RATE)]
    frame = RATE // 20
    if len(part) < frame:
        return -90.0
    frames = part[:len(part) // frame * frame].reshape(-1, frame)
    return float(np.percentile(20 * np.log10(frames.std(axis=1) + 1e-9), 80))


def split_level(levels):
    """音量を大小 2 組に分ける境目（2-means）と、2 組の差"""
    lo, hi = np.percentile(levels, [20, 80])
    for _ in range(50):
        mid = (lo + hi) / 2
        low, high = levels[levels < mid], levels[levels >= mid]
        if not len(low) or not len(high):
            break
        lo, hi = low.mean(), high.mean()
    return (lo + hi) / 2, hi - lo


def clock(sec):
    sec = int(sec)
    return f"{sec // 3600}:{sec // 60 % 60:02d}:{sec % 60:02d}" if sec >= 3600 else f"{sec // 60:02d}:{sec % 60:02d}"


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("audio", type=Path)
    p.add_argument("-o", "--output", type=Path, help="書き出し先（既定: out/<元の名前>.md）")
    p.add_argument("--speakers", action="store_true", help="2 人の会話で、元の音量の大小から話し手を分ける")
    p.add_argument("--start", type=float, default=0, help="ここから（秒）")
    p.add_argument("--end", type=float, help="ここまで（秒）")
    p.add_argument("--workers", type=int, default=min(4, os.cpu_count() or 1))
    args = p.parse_args()
    if not args.audio.is_file():
        sys.exit(f"ファイルがありません: {args.audio}")

    home = Path(os.environ.get("TRANSCRIBE_HOME", Path.home() / ".cache/transcribe-ja"))
    if not (home / "model/.done").exists():
        sys.exit("先に setup.sh を実行してください")
    out = args.output or Path(__file__).parent / "out" / f"{args.audio.stem}.md"

    raw = load(args.audio, args.start, args.end)
    level = load(args.audio, args.start, args.end, LEVEL)
    todo = pieces(level)
    if not todo:
        sys.exit("話し声が見つかりませんでした")
    print(f"{len(todo)} 区間を {args.workers} 並列で処理します", flush=True)
    model = WhisperModel(str(home / "model"), device="cpu", compute_type="int8",
                         cpu_threads=1, num_workers=args.workers)

    def run(piece):
        a, b = piece
        segments, _ = model.transcribe(level[a:b], language="ja", beam_size=5,
                                       condition_on_previous_text=False, no_speech_threshold=None)
        return [(s.start + a / RATE, min(s.end, (b - a) / RATE) + a / RATE, s.text.strip(), s.avg_logprob)
                for s in segments]

    began, rows = time.time(), []
    with ThreadPoolExecutor(args.workers) as pool:
        for i, part in enumerate(pool.map(run, todo), 1):
            rows += part
            print(f"{i}/{len(todo)}  {time.time() - began:.0f}秒", flush=True)

    names = [""] * len(rows)
    if args.speakers and rows:
        levels = np.array([loudness(raw, a, b) for a, b, _, _ in rows])
        cut, gap = split_level(levels)
        if gap < 5:
            print(f"音量の差が {gap:.1f}dB と小さいので、話し手は分けません")
        else:
            names = ["声が大きい側" if v >= cut else "声が小さい側" for v in levels]

    lines, last, prev_end = [f"# {args.audio.name}", "", "自動の文字起こしです。（？）は自信の低い所。"], None, 0
    for (a, b, text, score), name in zip(rows, names):
        if a - prev_end > 10:
            lines += ["", f"*（{clock(prev_end + args.start)}〜{clock(a + args.start)} 声なし）*"]
            last = None
        if not name or name != last:
            lines += ["", f"**[{clock(a + args.start)}]{' ' + name if name else ''}**"]
        lines.append(text + ("（？）" if score < -0.5 else ""))
        last, prev_end = name, b
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text("\n".join(lines) + "\n", encoding="utf-8")
    print(f"書き出しました: {out}")


if __name__ == "__main__":
    main()
