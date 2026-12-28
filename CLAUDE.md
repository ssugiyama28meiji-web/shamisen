# 三味線譜エディタ（公開用リポジトリ）

このリポジトリは GitHub Pages で公開しているアプリ（https://ssugiyama28meiji-web.github.io/shamisen/ ）の**出し先**です。
返事はいつも日本語で、専門用語を使わずに書いてください。

**アプリの元のファイルは、非公開の開発用リポジトリ `shamisen-dev` にあります。** 開発の仕方・決まりごとは、そちらの CLAUDE.md を読んでください。

- `src/index.html` と `index.html`・`sw.js` は、開発用リポジトリの `tools/deploy.sh` が作ります。**ここで直接直さないでください**（次に公開したときに上書きされます）。
- 開発用リポジトリがこのセッションに無いときは、直し始める前に、頼んだ人に「`shamisen-dev` もセッションに加えてください」と伝えてください。
- ここにだけあるもの：`bp/`（音を拾う AI モデル Basic Pitch）、`icons/`、`manifest.webmanifest`、`tools/build.py`、`tools/sw.template.js`、`manual.pdf`（開発用リポジトリの説明書から deploy.sh が入れる）。

## 画面のあるものを作る・直すとき

持ち主の決まりです。**アプリやソフトの画面を作る・直すときは、始める前に必ず `.claude/skills/ui-design/SKILL.md`（スキル `ui-design`）を読み、その進め方で作って点検してください。** 持ち主が選んだ9個のUIデザインのスキルの使い分けをまとめたものです。
**有料のサービス・素材・道具は使いません。**
**文字は必ず日本語の書体・日本の字形で出します**（中国語の字形にしない）。決まりは `ui-design` の「日本語の書体」。
