# 録音の文字起こし（日本語）

m4a・mp3・wav・mp4 などの録音を、Whisper large-v3 で文字起こしします。音声はどこにも送りません。

```sh
tools/transcribe/setup.sh      # 初回だけ（約3GBをダウンロード）
~/.cache/transcribe-ja/venv/bin/python tools/transcribe/transcribe.py 録音.m4a --speakers
```

- 結果は `tools/transcribe/out/<元の名前>.md` に出ます（`-o` で変えられます）。
- `--speakers`：2人の会話で、声の大きさの差から話し手を分けます。差が小さいときは分けません。短い返事や相づちは取り違えることがあるので、見直してください。
- `--start 60 --end 120`：一部だけ試すとき（秒）。
- 4コアのCPUで、録音の長さの半分くらいの時間がかかります。
- 固有名詞や専門用語は間違えやすいので、最後に見直してください。

**このリポジトリの中身はサイトとして公開されます。** 録音と結果はコミットしないでください（`out/` と音声ファイルは、このフォルダの `.gitignore` で外してあります）。

クラウドの環境で使うときは、`huggingface.co` と `openaipublic.azureedge.net` への接続を許可しておく必要があります。
