#!/bin/bash
# 議事録メーカーを開く（Mac・Linux）。初回は必要なものを入れるので時間がかかる
set -u
cd "$(dirname "$0")" || exit 1
base="${GIJIROKU_HOME:-$HOME/ShamisenGijiroku}"
venv="$base/app/venv"
stop() { echo; echo "$1"; read -r -p "Enter キーで閉じます" _; exit 1; }

py=""
for c in python3.13 python3.12 python3.11 python3.10 python3; do
  if command -v "$c" >/dev/null && "$c" -c 'import sys; sys.exit(not (3,10) <= sys.version_info[:2] <= (3,13))' 2>/dev/null; then py=$c; break; fi
done
[ -n "$py" ] || stop "Python 3.13 が必要です。https://www.python.org/downloads/ から入れてください。"
mkdir -p "$base/app" && chmod 700 "$base"
if ! cmp -s requirements.txt "$base/app/installed.txt"; then
  echo "必要な部品を入れています（初回だけ）"
  "$py" -m venv "$venv" && "$venv/bin/pip" install -q --disable-pip-version-check -r requirements.txt || stop "部品を入れられませんでした。ネットにつながっているか確かめてください。"
  cp requirements.txt "$base/app/installed.txt"
fi
"$venv/bin/python" setup_models.py || stop "準備が終わっていません。上の案内を見てください。"
"$venv/bin/python" app.py || stop "止まりました。上の案内を見てください。"
