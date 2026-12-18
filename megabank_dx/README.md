# メガバンク統合報告書 DX・AI テキストマイニング

みずほFG・MUFG・SMFG の統合報告書2026（本編PDF）で、DX文・AI文を数える。
処理は卒論案Bの方法（pdfminer のブロック抽出 → NFKC → ノイズ除去 → 文分割 → 段階1・2の除外 → 辞書判定）にそろえた。

## 実行

```
python3 -I scripts/collect.py    # PDF取得（MUFG・SMFG）と work/manifest.json 作成
python3 -I scripts/analyze.py    # 集計 → 出力/*.csv、work/ に確認用サンプル
python3 -I scripts/figures.py    # 図1・図2
python3 -I scripts/records.py    # 使用資料一覧・適合率チェック・除外ルールの確認記録
```

- みずほのPDFは、`raw/pdf/みずほ/data26d_all_browsing.pdf` に置く。公式サイトがこの実行環境からは403のため、PCで保存したものを使った。
- `raw/` と `work/` はリポジトリに入れていない。
- 必要なもの：pdfminer.six、beautifulsoup4、matplotlib、Noto Sans CJK JP フォント。採用HPを取る場合は Playwright も要る。
- 採用HPの取得・抽出のコード（`htmltext.py`、`render.js`）は残してある。集計の対象は `analyze.py` の `KINDS` で決める。
- `dictionaries.py` は、卒論の元スクリプトが読めなかったため、Notion の計画から作り直した辞書。元の辞書に差し替えるときはこのファイルを置き換える。
