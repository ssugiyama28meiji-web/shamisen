#!/usr/bin/env bash
# 同梱していないスキルを、確認ずみの版（下の番号）だけ取り寄せる。
# 使い方: fetch.sh <名前> <置き場所の親フォルダ>   → 置いた場所を1行で出す
# 取り寄せるだけで、中のスクリプトは動かさない。
set -euo pipefail
name="${1:-}"; dest="${2:-}"
case "$name" in
  hallmark)        repo=nutlope/hallmark;                         sha=04977e15f3dfd6ee4b74c887dac3eb52665d6c92; path=skills/hallmark;;
  taste-skill)     repo=Leonxlnx/taste-skill;                     sha=033b4aa63209158a6a8dd90c8a20bc2e782efbca; path=skills/taste-skill;;
  scroll-world)    repo=oso95/scroll-world;                       sha=71cc36d3bb150248ae36a2c552f9cbf88802a79c; path=skills/scroll-world;;
  jakub-skills)    repo=jakubkrehel/skills;                       sha=0c1a63218beb7600046ab5e8b5bd6b6518468a36; path=skills;;
  frontend-slides) repo=zarazhangrui/frontend-slides;             sha=9906a34d640d2111f724544cbc50f7f130569ae1; path=;;
  diagram-design)  repo=cathrynlavery/diagram-design;             sha=987b52658a9dd4f1677a9fdd44c26c41d259bda4; path=skills/diagram-design;;
  archify)         repo=tt-a1i/archify;                           sha=4bf3d33a43a7f95e8c0af6c6194eafda4fcc8c87; path=archify;;
  clone-website)   repo=JCodesMore/ai-website-cloner-template;    sha=d0aa509f43e6f73a06ec391f88f8ab4c2a8aa79c; path=;;
  stitch-skills)   repo=google-labs-code/stitch-skills;           sha=5f0a59a4b58fd4e1eac60b95447bfb8005412902; path=plugins;;
  ui-ux-pro-max)   repo=nextlevelbuilder/ui-ux-pro-max-skill;     sha=336a501bafa5d34c3d91f39b45d35636d410252b; path=;;
  *) echo "名前: hallmark taste-skill scroll-world jakub-skills frontend-slides diagram-design archify clone-website stitch-skills ui-ux-pro-max" >&2; exit 2;;
esac
[ -n "$dest" ] || { echo "置き場所の親フォルダを指定してください（作業用の一時フォルダ）" >&2; exit 2; }
out="$dest/$name"
[ ! -e "$out" ] || { echo "すでにあります: $out" >&2; exit 1; }
mkdir -p "$out"; cd "$out"
git init -q .
git remote add origin "https://github.com/$repo.git"
# 途中で送り元が変わっても、番号が違えば取れない
git fetch -q --depth 1 --filter=blob:none origin "$sha"
if [ -n "$path" ]; then git sparse-checkout set "$path"; fi
git -c advice.detachedHead=false checkout -q "$sha"
echo "$PWD${path:+/$path}"
