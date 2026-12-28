"""アイコンから開けるようにする。デスクトップ（Windows はスタートメニューにも）に「議事録メーカー」を作る。"""
import base64
import os
import shutil
import subprocess
import sys
from pathlib import Path

import store

NAME = "議事録メーカー"
MARK = store.APP / "shortcut.txt"  # 作ったしるし。使う人がアイコンを消したら、作り直さない


def windows(start, icon):
    q = lambda p: "'" + str(p).replace("'", "''") + "'"  # noqa: E731
    script = f"""$ErrorActionPreference = 'Stop'
$tmp = Join-Path {q(store.APP)} 'gijiroku.lnk'
$s = (New-Object -ComObject WScript.Shell).CreateShortcut($tmp)
$s.TargetPath = {q(start)}
$s.WorkingDirectory = {q(start.parent)}
$s.IconLocation = {q(str(icon) + ',0')}
$s.Save()
foreach ($where in 'Desktop', 'Programs') {{
  Copy-Item -LiteralPath $tmp -Destination (Join-Path ([Environment]::GetFolderPath($where)) {q(NAME + '.lnk')}) -Force
}}
Remove-Item -LiteralPath $tmp
"""
    # 日本語が化けないよう、決まった形（UTF-16 の Base64）で渡す
    subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-EncodedCommand",
                    base64.b64encode(script.encode("utf-16-le")).decode()], check=True, timeout=60, capture_output=True)


def mac(start, icon, desktop):
    box = desktop / f"{NAME}.app" / "Contents"
    (box / "MacOS").mkdir(parents=True, exist_ok=True)
    (box / "Resources").mkdir(exist_ok=True)
    shutil.copyfile(icon, box / "Resources" / "icon.icns")
    run = box / "MacOS" / "run"
    quoted = str(start).replace("'", "'\\''")
    run.write_text(f"#!/bin/bash\nexec open -a Terminal '{quoted}'\n", encoding="utf-8")
    run.chmod(0o755)
    (box / "Info.plist").write_text("""<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>run</string>
<key>CFBundleIdentifier</key><string>local.shamisen.gijiroku</string>
<key>CFBundleName</key><string>議事録メーカー</string>
<key>CFBundleIconFile</key><string>icon</string>
<key>CFBundlePackageType</key><string>APPL</string>
</dict></plist>
""", encoding="utf-8")


def make(code):
    """起動用のファイルをデータのフォルダに写し、そこを指すアイコンを作る。
    ダウンロードしたフォルダを消したり動かしたりしても、アイコンは使える"""
    win = os.name == "nt"
    start = store.APP / ("start.bat" if win else "start.command")
    text = (code / start.name).read_bytes().replace(b"\r\n", b"\n")
    text = text.replace(b"\n", b"\r\n") if win else text
    if not start.exists() or start.read_bytes() != text:
        tmp = start.with_suffix(".tmp")
        tmp.write_bytes(text)
        tmp.chmod(0o755)
        os.replace(tmp, start)  # いま動いている起動用ファイルを、書きかけにしない
    if MARK.exists() or not (win or sys.platform == "darwin"):
        return
    kind = "ico" if win else "icns"
    icon = store.APP / f"icon.{kind}"
    shutil.copyfile(code / icon.name, icon)
    if win:
        windows(start, icon)
    else:
        mac(start, icon, Path.home() / "Desktop")
    MARK.write_text("1", encoding="ascii")
    print(f"デスクトップに「{NAME}」のアイコンを作りました。次からは、それを押すだけで開けます。", flush=True)
