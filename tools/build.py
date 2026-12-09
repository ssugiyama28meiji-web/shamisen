#!/usr/bin/env python3
"""src/index.html（アプリの元のファイル）から、公開用の index.html と sw.js を作る。

使い方:  python3 tools/build.py
"""
import re, pathlib, hashlib
root = pathlib.Path(__file__).resolve().parent.parent
src = (root / 'src' / 'index.html').read_text(encoding='utf-8')
head = '''<link rel="manifest" href="manifest.webmanifest">
<meta name="theme-color" content="#1f2d4f">
<link rel="icon" href="icons/favicon-32.png" sizes="32x32">
<link rel="icon" href="icons/icon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="icons/apple-touch-icon.png">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="三味線譜">
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
'''
assert src.index('</title>') < src.index('</head>')  # 先頭（head 内）の title にだけ付け足す
html = src.replace('</title>', '</title>\n' + head, 1)
html = re.sub(r'<meta name="claude:search"[^>]*>\n?', '', html)
(root / 'index.html').write_text(html, encoding='utf-8')
# アプリを更新したら、オフライン用に保存しておく分も入れ替わるように版の名前を変える
ver = hashlib.sha1(html.encode('utf-8')).hexdigest()[:10]
sw = (root / 'tools' / 'sw.template.js').read_text(encoding='utf-8').replace('__VER__', ver)
(root / 'sw.js').write_text(sw, encoding='utf-8')
print('built version', ver)
