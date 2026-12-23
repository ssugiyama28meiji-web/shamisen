"""AI のモデルを、この PC にダウンロードする（初回だけ）。録音や議事録は送らない。"""
import json
import sys
import urllib.request

import store

store.prepare()


def whisper():
    import asr  # 先に読むとネットを使わない設定になるので、ダウンロードの間だけ戻す
    if asr.model_dir():
        return
    print("文字起こしのモデル（約3GB）をダウンロードします。しばらくかかります。", flush=True)
    import huggingface_hub.constants as hf
    hf.HF_HUB_OFFLINE = False
    from faster_whisper import download_model
    where = store.APP / "whisper-large-v3"
    download_model("large-v3", output_dir=str(where))
    (where / ".done").touch()


def llm():
    import minutes
    name = store.settings()["llm"]
    have = minutes.models()
    if have is None:
        sys.exit("\n要約用の AI「Ollama」が動いていません。\n"
                 "https://ollama.com/download から入れて、一度開いてから、もう一度このファイルを開いてください。")
    if name in have:
        return
    print(f"要約用のモデル {name} をダウンロードします。しばらくかかります。", flush=True)
    req = urllib.request.Request(minutes.OLLAMA + "/api/pull", json.dumps({"model": name}).encode(), {"Content-Type": "application/json"})
    with minutes.direct.open(req) as r:
        last = -1
        for line in r:
            x = json.loads(line)
            if x.get("error"):
                sys.exit(f"ダウンロードできませんでした: {x['error']}")
            if x.get("total"):
                now = 100 * x.get("completed", 0) // x["total"]
                if now != last:
                    print(f"\r{now}% ", end="", flush=True)
                    last = now
    print()


whisper()
llm()
