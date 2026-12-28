# 三味線譜エディタ

三味線の文化譜を作って再生できる楽譜エディタです。パソコン・iPhone・iPad のブラウザで動きます。

## 使い方

**https://ssugiyama28meiji-web.github.io/shamisen/** を開くだけで使えます。

### アプリとして入れる（ホーム画面・デスクトップにアイコンを置く）

- **パソコンの Chrome / Edge**：アドレスバー右端の「インストール」アイコンを押す
- **iPhone / iPad の Safari**：共有ボタン →「ホーム画面に追加」
- **Android の Chrome**：メニュー →「アプリをインストール」

一度開けば、ネットにつながっていなくても使えます。

## 曲のデータについて

- 曲の一覧は、使っているブラウザの中に保存されます（端末ごと・ブラウザごとに別です）。
- 別の端末で使うときや控えを取るときは、メニューの「名前を付けて保存」でファイルにしてください。
- iCloud Drive・Google ドライブ・OneDrive のフォルダに保存すると、他の端末からも開けます。

## 音声・動画から譜面の下書きを作る（AI）

メニューの「音声・動画から作る（AI）」で、mp3・m4a・wav・mp4・mov などのファイルから譜面の下書きを作れます。

- 音の聞き取りには Spotify が公開している AI モデル [Basic Pitch](https://github.com/spotify/basic-pitch-ts)（Apache License 2.0）を使っています。
- 解析はすべて端末の中で行います。音声がどこかに送られることはありません。
- モデル（約2MB）は初めて使うときに読み込み、その後はオフラインでも使えます。
- 三味線だけの演奏がいちばん正確です。歌や他の楽器が入っていると、余計な音を拾います。
- YouTube などの動画サイトの URL には対応していません。自分で録音・録画したファイルを使ってください。

## 座席表メーカー

定期演奏会の曲ごとの座席表を作るアプリも入っています：**https://ssugiyama28meiji-web.github.io/shamisen/seating/**
複数人で同時に編集したり、コメントを付けたりできます。くわしくは [`seating/README.md`](seating/README.md) を見てください。

## 議事録メーカー

会議を録音すると、議事録の PDF を自動で作るアプリも入っています。個人情報を守るため、サイトではなく係の PC に入れて使います（録音も議事録も外に送りません）。くわしくは [`tools/gijiroku/README.md`](tools/gijiroku/README.md) を見てください。

## ファイル構成

| ファイル | 役目 |
|---|---|
| `index.html` | アプリ本体 |
| `manifest.webmanifest` | アプリとして入れるための情報（名前・アイコンなど） |
| `manual.pdf` | 説明書（アプリのメニュー「説明書（PDF）を開く」で開きます） |
| `sw.js` | オフラインで使うための仕組み |
| `icons/` | アイコン |
| `bp/` | 音声から譜面を作る AI（Basic Pitch とそのモデル。`bp/LICENSE` を参照） |
| `src/index.html` | アプリの元のファイル（ここを直す） |
| `seating/` | 座席表メーカー（別のアプリ。`seating/README.md` を参照） |
| `tools/build.py` | `src/index.html` から公開用の `index.html` と `sw.js` を作る |
| `tools/gijiroku/` | 議事録メーカー（サイトとは別のアプリ）。[使い方](tools/gijiroku/README.md) |
| `tools/transcribe/` | 録音の文字起こし（サイトとは別の道具）。[使い方](tools/transcribe/README.md) |

## 更新のしかた

1. `src/index.html` を直す
2. `python3 tools/build.py` を実行する
3. 変更をコミットして `main` に入れると、数分で公開ページに反映されます
