#!/usr/bin/env bash
# 文字起こしの環境を作る（何度実行してもよい。できている所は飛ばす）
# 要るもの: python3, ffmpeg, curl, 空き容量 約15GB
# つながる必要がある先: pypi.org, huggingface.co, openaipublic.azureedge.net
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
home=${TRANSCRIBE_HOME:-$HOME/.cache/transcribe-ja}
sha=e5b1a55b89c1367dacf97e3e19bfd829a01529dbfdeefa8caeb59b3f1b81dadb
url=https://openaipublic.azureedge.net/main/whisper/models/$sha/large-v3.pt
command -v ffmpeg >/dev/null || { echo "ffmpeg が必要です" >&2; exit 1; }
mkdir -p "$home/hf"

[ -x "$home/venv/bin/python" ] || python3 -m venv "$home/venv"
if command -v uv >/dev/null; then
  uv pip install -q --python "$home/venv/bin/python" -r "$here/requirements.txt"
else
  "$home/venv/bin/pip" install -q -r "$here/requirements.txt"
fi

if [ ! -f "$home/model/.done" ]; then
  for f in config.json generation_config.json preprocessor_config.json tokenizer.json \
           tokenizer_config.json vocab.json merges.txt normalizer.json added_tokens.json special_tokens_map.json; do
    curl -sSfL --retry 4 -o "$home/hf/$f" "https://huggingface.co/openai/whisper-large-v3/resolve/main/$f"
  done
  # 重みは Hugging Face だと別の配信ホストへ転送されるので、OpenAI の配布元から取る
  echo "モデル（約3GB）をダウンロードしています"
  curl -sSf --retry 4 -C - -o "$home/large-v3.pt" "$url"
  echo "$sha  $home/large-v3.pt" | sha256sum -c - || { rm -f "$home/large-v3.pt"; exit 1; }
  "$home/venv/bin/python" "$here/convert.py" "$home"
  touch "$home/model/.done"
  rm -f "$home/large-v3.pt" "$home/hf/model.safetensors"
fi
echo "準備ができました: $home"
