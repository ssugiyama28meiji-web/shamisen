#!/bin/bash
# 議事録メーカーを開く（Mac・Linux）。Python を探して launch.py に渡すだけ。更新で新しい版が入っていれば、そちらを使う
set -u
cd "$(dirname "$0")" || exit 1
export PYTHONUTF8=1
stop() { echo; echo "$1"; read -r -p "Enter キーで閉じます" _; exit 1; }

py=""
for c in python3.13 python3.12 python3.11 python3.10 python3; do
  if command -v "$c" >/dev/null && "$c" -c 'import sys; sys.exit(not (3,10) <= sys.version_info[:2] <= (3,13))' 2>/dev/null; then py=$c; break; fi
done
[ -n "$py" ] || stop "Python 3.13 が必要です。https://www.python.org/downloads/ から入れてください。"
app="${GIJIROKU_HOME:-$HOME/ShamisenGijiroku}/app"
code="$app/versions/$(cat "$app/current.txt" 2>/dev/null)/tools/gijiroku"
[ -f "$app/current.txt" ] && [ -f "$code/launch.py" ] && cd "$code"
[ -f launch.py ] || cd "$app/versions/first/tools/gijiroku" || stop "アプリが見つかりません。もう一度ダウンロードしてください。"
"$py" launch.py || stop "止まりました。上の案内を見てください。"
