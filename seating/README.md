# 座席表メーカー

定期演奏会の曲ごとの座席表を作るアプリです。**https://ssugiyama28meiji-web.github.io/shamisen/seating/** を開くと使えます。

三味線譜エディタとは別のアプリです。持ち主の決まりで、**お互いの画面へ移るリンクやボタンは付けません**。アイコンや設定のファイルも共有しません（`seating/` の中だけで動きます）。

## できること

- 部員の登録（期と名前を分けた入力表。フルネームで入れても自動で名字だけにする。同じ名字は期で「小林(12)」、期も同じなら下の名前の頭の字で「山崎(琴)」のように自動で区別）
- Google スプレッドシート（URL）・Excel / CSV ファイル・セルの貼り付けから部員を取り込み（すでにいる人は重ねない。もう一度取り込めば増えた人だけ追加）
- 曲ごとの座席表（段ごとの席の数、半席ずらし、本手・替手などの色分け、★＝着席の基準となる人、席の上のラベル、席の囲み）
- ドラッグ＆ドロップ（マウス・指）か、名前→席の順に押して座らせる
- 人数の自動集計（「計34 (10-8-8-8)」・パートごとの人数）、同じ人の重複・不参加の人が座っているときの警告
- 前の曲との違い（新しく入る人・席が変わる人の矢印・抜ける人）、曲の複製、並びの写し
- **セトリ**：公演を作ると、最初に曲名をまとめて入れる画面が出る（スキップできる）。1行に1曲で、番号・調弦・「休憩」「MC」を見分け、曲の数だけ座席表を作る。あとから「セトリ」タブで追加・並べ替え
- **席移動の表**：曲と曲の間に自動で出る。段ごとの椅子の過不足、どこからどこへ何脚動かすか、椅子ごとの担当（左端に段ごとの担当と脚数）。席の並びを変えると表も変わる
- 椅子を置かないすき間（「椅子なしにする」。席の数にも席移動の表にも入らない）
- 段ごとの入場・退場の方向（上手／下手。未定なら席に近い側）と、段の順番（前の段から＝はじめの設定／後ろの段から／いっしょに／段ごとに決める）。座席表の「入」「退」の印に①②で順番を出す
- 曲と曲の間は、続けて出る人も含めて全員がいったん舞台袖にはける（曲ごとに「舞台に残る」にもできる）。退場は全員いっせいに立ってから、入場は着いた人から座る（どちらも曲ごとに変えられる）
- シミュレーション（はじめの入場 → 各曲 → おわりの退場を動かして見る。決めた順番で、席の前に立ってから座る。速さ、1人を追う、一覧の PDF）。全部か曲の間ごとに、動画（MP4）にして保存・送信できる
- 個人別の出番の表、版の保存と復元、元に戻す／やり直す
- PDF（スマホ・タブレットでは、そのままファイルを作って保存・送信。パソコンでは印刷の画面から「PDF に保存」）
- **共有**：リンクを開いた人どうしで同時に編集、今開いている人の表示、曲・席へのコメント（返信・解決）

## 保存先

| 保存先 | 内容 |
|---|---|
| この端末だけ | ブラウザの中（localStorage）に保存。設定はいりません |
| 共有 | Firebase の Cloud Firestore に保存。保存先のプロジェクトを `config.js` に入れておくと、だれも設定しなくても「共有」で公演を作れ、リンクも短くなります（`#c=…`）。`config.js` が `null` のあいだは、最初に1人がアプリの「共有の設定（Firebase）」の手順どおりに設定します |

共有のリンクには、公演ごとの長いランダムな ID が入っています。リンクを知っている人だけが読み書きでき、公演の一覧は取れません（`firestore.rules`）。

同時に編集しても変更が消えないように、曲の座席は曲ごとに1つのドキュメントにまとめ、トランザクションで書き換えています。

## ファイル

| ファイル | 役目 |
|---|---|
| `index.html` / `style.css` / `app.js` | アプリ本体（ビルドはいりません。直せばそのまま反映されます） |
| `fonts/` | 日本語の書体 [Noto Sans JP](https://fonts.google.com/noto/specimen/Noto+Sans+JP)（SIL Open Font License 1.1）。どの端末でも漢字が日本の字形で出るように同梱。字の種類ごとに分かれていて、使う字の分だけ読み込む（`@fontsource-variable/noto-sans-jp` 6.0.0 から） |
| `firebase.js` | Firebase の SDK（app と firestore だけをまとめたもの。Apache License 2.0） |
| `pdf.js` | スマホ用に PDF のファイルを作る（印刷と同じ中身を絵にして A4 に入れる） |
| `video.js` | シミュレーションの絵を1コマずつ動画（MP4・H.264）にする。端末の中だけで作り、外には送らない |
| `mp4-muxer.js` | 動画をファイルにまとめる [mp4-muxer](https://github.com/Vanilagy/mp4-muxer) 5.2.2（MIT License。動画を作るときだけ読み込む） |
| `html2canvas.min.js` | 画面の一部を絵にする [html2canvas](https://github.com/niklasvh/html2canvas) 1.4.1（MIT License。PDF を作るときだけ読み込む） |
| `xlsx.core.min.js` | Excel を読む SheetJS 0.18.5（Apache License 2.0。取り込むときだけ読み込む） |
| `config.js` | 共有の保存先（Firebase の projectId と apiKey。どちらも公開を前提にした値で、パスワードではない）。一度決めたら変えない |
| `sim.js` | 席の移り変わり（だれが・いつ・どこを通るか）の計算。画面には触らない |
| `chairs.js` | 席移動の表の計算（椅子の過不足と動かし方）。画面には触らない |
| `setlist.js` | セトリの文字を、曲名・調弦・休憩などに分ける |
| `namesplit.js` | フルネームを名字と下の名前に分ける（[NameDivider](https://github.com/rskmoi/namedivider-python) の BasicNameDivider を移したもの。MIT License） |
| `firestore.rules` | Firestore に貼り付けるルール（アプリの設定画面にも同じものが出ます） |

### firebase.js の作り方

```sh
npm i firebase esbuild
cat > entry.js <<'X'
export { initializeApp, deleteApp } from 'firebase/app';
export { getFirestore, doc, collection, getDoc, getDocs, setDoc, updateDoc, deleteDoc, onSnapshot, runTransaction, serverTimestamp, writeBatch, query, orderBy, deleteField, connectFirestoreEmulator } from 'firebase/firestore';
X
npx esbuild entry.js --bundle --format=esm --minify --legal-comments=eof --outfile=firebase.js
```

### 試すとき（Firestore エミュレータ）

`firebase emulators:start --only firestore --project demo-seat` で起動し、
`seating/#c=<20文字以上のID>&p=demo-seat&k=x&e=127.0.0.1:8080` のように `e=` を付けて開くと、エミュレータにつながります。
