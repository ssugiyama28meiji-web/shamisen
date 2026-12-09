#!/usr/bin/env python3
"""見本「六段（一段）」の楽譜データを作る（PDF「一段.pdf」を譜面に起こしたもの）。
位置・長さは16分音符=1。弦 s: 0=一の糸 1=二の糸 2=三の糸。"""
import json, sys
U = 30  # 16分音符 = 30 tick
# 譜面の数字（文化譜の勘所）→ アプリの内部の値（半音の数）。アプリの FRET と同じ並び
FRET=['0','1','2','3','#','4','5','6','7','8','9','♭','10','11','12','13','1#','14','15','16','17','18','19','1♭','20']
FI=lambda v: FRET.index(str(v))
H, S_, R_ = 'haji', 'sukui', 'suri'
O_ = 'oshi'  # オシ（前の音に「）

def n(p, d, s, f, tech='', fin=0, red=False):
    return ('n', p, d, s, f, tech, fin, red)
def ch(p, d, frets, fins=(0, 0, 0)):   # 和音 frets=(一,二,三) None=弾かない
    return [n(p, d, s, f, fin=fins[s]) for s, f in enumerate(frets) if f is not None]
def rest(p, d): return ('r', p, d)
def q4(p, s, frets, techs, fin0=3, red=False):  # 16分×4（4 3 0 0 型）
    return [n(p + i, 1, s, f, t, fin0 if i == 0 else 0, red) for i, (f, t) in enumerate(zip(frets, techs))]
HSH = ['', H, S_, H]
def red(lst): return [x[:7] + (True,) for x in lst]

M = []  # (長さ16分, [音], {box:(p,d), cmt:[(p,text)], tie:[p], sec:text, trip:[...], cresc:(p,d)})
def m(notes, length=8, **kw): M.append((length, notes, kw))

# ---------- 音合わせ ----------
m([n(7, 1, 0, 0)], sec='音合わせ')
m([n(0, 4, 0, 0), n(4, 3, 0, 0), n(7, 1, 0, 0)], tie=[0])
m([n(0, 4, 0, 0), n(4, 3, 0, 0), n(7, 1, 0, 0)], tie=[0])
for _ in range(3): m([n(0, 4, 0, 0), n(4, 4, 0, 0)])
m([n(0, 4, 0, 0), n(4, 2, 0, 0), n(6, 2, 1, 0, O_)], cmt=[(0, 'Ha!')])
for _ in range(3): m([n(0, 4, 1, 0, red=True), n(4, 4, 1, 0)], box=(0, 4))
m([n(0, 4, 1, 0, red=True), n(4, 2, 1, 0), n(6, 2, 2, 0, O_)], box=(0, 4), cmt=[(0, 'Ha!')])
for _ in range(3): m([n(0, 4, 2, 0, red=True), n(4, 4, 2, 0)], box=(0, 4))
m([n(0, 4, 2, 0, red=True)] + ch(4, 2, (0, 0, 0)) + ch(6, 2, (0, 0, 0)), box=(0, 4), cmt=[(0, 'Ha!')])
m(ch(0, 4, (0, 0, 0)) + ch(4, 4, (0, 0, 0)), tie=[0])

# ---------- 一段 ----------
m([n(0, 4, 0, 0), n(4, 4, 0, 3)], sec='一段')
m([n(0, 4, 0, 4, fin=3), n(4, 4, 1, 3)])
m(red(q4(0, 1, [4, 3, 0, 0], HSH)) + [n(4, 4, 0, 4, fin=3)], box=(0, 4))
m(q4(0, 0, [4, 3, 0, 0], HSH) + [n(4, 3, 0, 0), n(7, 1, 0, 4)])
m([n(0, 4, 0, 6, fin=3), n(4, 4, 0, 6, fin=3)])
for a, b in [(6, 9), (9, 10), (10, 12), (12, 10)]:
    m([n(0, 2, 0, a, fin=3), n(2, 2, 0, b, R_, 3), n(4, 4, 0, b, fin=3)])
m([n(0, 1, 0, 10, fin=3), n(1, 2, 0, 12, R_, 3), n(3, 1, 0, 12, fin=3), n(4, 4, 0, 12, fin=3)])
for a, b in [(12, 10), (10, 9), (9, 6)]:
    m([n(0, 2, 0, a, fin=3), n(2, 2, 0, b, R_, 3), n(4, 4, 0, b, fin=3)])
m([n(0, 2, 0, 6, fin=3), n(2, 2, 0, 9, R_, 3), n(4, 2, 0, 4, fin=3), n(6, 2, 0, 4, fin=3)])
m([n(0, 1, 0, 4, fin=3), n(1, 1, 0, 3, H), n(2, 1, 0, 0, H), n(3, 1, 0, 3), n(4, 2, 0, 3), n(6, 2, 0, 3)])
m([n(0, 2, 0, 4, fin=3), n(2, 1, 1, 3), n(3, 1, 1, 3, H), n(4, 2, 1, 0), n(6, 2, 0, 4, fin=3)])

# ---------- 半間 ----------
m([n(0, 2, 1, 0), n(2, 2, 1, 3)], length=4, sec='半間')
m([n(0, 2, 1, 4, fin=3), n(2, 1, 2, 3), n(3, 1, 2, 3, H), n(4, 2, 2, 0), n(6, 2, 1, 3)])
m([n(0, 2, 1, 4, fin=3, red=True), n(2, 2, 1, 4, S_, 3, True), n(4, 2, 1, 4, fin=3), n(6, 2, 1, 4, fin=3)], box=(0, 4))
m(red(q4(0, 1, [4, 3, 0, 0], HSH)) + [n(4, 2, 1, 0), n(6, 2, 1, 3)], box=(0, 4))
# （2ページ目）
m([n(0, 2, 1, 4, fin=3, red=True), n(2, 2, 2, 3, O_, red=True), n(4, 2, 2, 4), n(6, 2, 2, 6)], box=(0, 4))
m([n(0, 2, 2, 6, red=True), n(2, 2, 2, 9, S_, red=True), n(4, 2, 2, 10), n(6, 2, 2, 12)], box=(0, 4))
P3 = [n(0, 1, 2, 14), rest(1, 1), n(2, 1, 2, 19), n(3, 1, 2, 19, S_), n(4, 2, 2, 19), n(6, 2, 2, 19)]
m(P3)
m([n(0, 2, 2, 19, red=True), n(2, 2, 2, 19, S_, red=True), n(4, 2, 2, 16), n(6, 2, 2, 16)], box=(0, 4))
m(P3)
m([n(0, 2, 2, 19, red=True), n(2, 2, 2, 19, S_, red=True), n(4, 2, 2, 16), n(6, 2, 2, 16)], box=(0, 4))
m([n(0, 2, 2, 14, red=True), n(2, 2, 2, 14, S_, red=True), n(4, 2, 2, 16, fin=3), n(6, 2, 2, 16, fin=3)], box=(0, 4))
m(red(q4(0, 2, [14] * 4, HSH, 0) + q4(4, 2, [12] * 4, HSH, 0)), box=(0, 8))
m([n(0, 2, 2, 10, red=True), n(2, 2, 2, 10, S_, red=True), n(4, 2, 2, 12, fin=3), n(6, 2, 2, 12, fin=3)], box=(0, 4))
m(red(q4(0, 2, [10] * 4, HSH, 0) + q4(4, 2, [9] * 4, HSH, 0)), box=(0, 8))
m([n(0, 2, 2, 6, red=True), n(2, 2, 2, 6, S_, red=True), n(4, 2, 2, 9, fin=3), n(6, 2, 2, 9, fin=3)], box=(0, 4))
m([n(0, 2, 2, 6, red=True), n(2, 2, 2, 9, S_, 3, True), n(4, 2, 2, 6), n(6, 2, 2, 4)], box=(0, 4))
m([n(0, 2, 2, 6, fin=3, red=True), n(2, 2, 2, 4, S_, red=True), n(4, 2, 2, 6, fin=3), n(6, 2, 2, 4, fin=3)], box=(0, 4))
m(red(q4(0, 2, [4, 3, 0, 0], HSH)) + [n(4, 2, 2, 3), n(6, 2, 2, 4)], box=(0, 4))
m([n(0, 2, 2, 6, fin=3, red=True), n(2, 2, 2, 6, S_, 3, True), n(4, 2, 2, 6, fin=3), n(6, 2, 2, 4, fin=3)], box=(0, 4))
m(red(q4(0, 2, [4, 3, 0, 0], HSH)) + [n(4, 2, 2, 3), n(6, 2, 2, 4)], box=(0, 4))
m([n(0, 2, 2, 6, fin=3, red=True), n(2, 2, 2, 6, S_, 3, True), n(4, 2, 2, 6, fin=3), n(6, 2, 2, 4, fin=3)], box=(0, 4))
m(red(q4(0, 2, [4, 3, 0, 0], HSH)) + [n(4, 2, 2, 3), n(6, 2, 2, 4, fin=3)], box=(0, 4))
m(red(q4(0, 2, [4, 3, 0, 0], HSH)) + [n(4, 2, 2, 3), n(6, 2, 2, 4, fin=3)], box=(0, 4))
m(red(q4(0, 2, [4, 3, 0, 0], HSH) + q4(4, 2, [4, 3, 0, 0], HSH)), box=(0, 8))
m(red(q4(0, 2, [4, 3, 0, 0], HSH) + q4(4, 2, [4, 3, 0, 0], HSH)), box=(0, 8))
# カマシ（3連符：16分3つで8分1つ分）
G1 = [(4, '', 3), (3, H, 0), (0, H, 0)]
G2 = [(0, S_, 0), (3, H, 0), (0, H, 0)]
G3 = [(0, '', 0), (3, H, 0), (0, H, 0)]
m([], trip=[(0, G1, True), (2, G2, True), (4, G3, False), (6, G2, False)], box=(0, 4), cresc=(0, 12))
m([n(4, 2, 2, 0), n(6, 2, 1, 3)], trip=[(0, G3, False), (2, G2, False)], cmt=[(0, 'Ha!'), (4, 'f')])
m([n(0, 2, 1, 4, fin=3, red=True), n(2, 2, 1, 4, S_, 3, True), n(4, 2, 1, 4, fin=3), n(6, 1, 1, 4, fin=3), n(7, 1, 1, 3, H)], box=(0, 4))
m([n(0, 2, 1, 4, fin=3)] + ch(2, 4, (0, 4, 0), (0, 3, 0)) + ch(6, 2, (0, 4, 0), (0, 3, 0)))
m(ch(0, 4, (0, 4, 0), (0, 3, 0)) + ch(4, 4, (0, 4, 0), (0, 3, 0)), tie=[0])

# ---------- データにする ----------
items, ev, t0 = [], [], 0
gid = [0]
def uid(): gid[0] += 1; return f'rk{gid[0]}'
prevlen = 8
for i, (L, notes, kw) in enumerate(M):
    if L != prevlen: ev.append({'type': 'ts', 't': t0, 'num': L // 4, 'den': 4})
    prevlen = L
    used = 0
    for x in notes:
        if x[0] == 'r':
            items.append({'id': uid(), 'k': 'rest', 't': t0 + x[1] * U, 'd': x[2] * U}); used += x[2]; continue
        _, p, d, s, f, tech, fin, rd = x
        it = {'id': uid(), 'k': 'note', 't': t0 + p * U, 'd': d * U, 's': s, 'f': FI(f)}
        if tech: it['tech'] = tech
        if fin: it['fin'] = fin
        if rd: it['red'] = True
        items.append(it)
    for p, grp, rd in kw.get('trip', []):
        tg = uid()
        for k, (f, tech, fin) in enumerate(grp):
            it = {'id': uid(), 'k': 'note', 't': t0 + p * U + k * 20, 'd': 20, 's': 2, 'f': FI(f), 'tu': 3, 'tg': tg}
            if tech: it['tech'] = tech
            if fin: it['fin'] = fin
            if rd: it['red'] = True
            items.append(it)
    if 'box' in kw:
        p, d = kw['box']; items.append({'id': uid(), 'k': 'mark', 'type': 'box', 't': t0 + p * U, 'd': d * U, 'text': ''})
    for p in kw.get('tie', []):
        # PDF のとおり、タイはそれぞれの糸の音の下に付ける
        ts = sorted({it['s'] for it in items if it['k'] == 'note' and it['t'] == t0 + p * U})
        items.append({'id': uid(), 'k': 'mark', 'type': 'tie', 't': t0 + p * U, 'd': 120, 'text': '', 'ts': ts, 'tdir': 'd'})
    for p, txt in kw.get('cmt', []):
        items.append({'id': uid(), 'k': 'cmt', 't': t0 + p * U, 'd': 60, 'text': txt})
    if 'sec' in kw:
        items.append({'id': uid(), 'k': 'mark', 'type': 'sec', 't': t0, 'd': 120, 'text': kw['sec']})
    if 'cresc' in kw:
        p, d = kw['cresc']; items.append({'id': uid(), 'k': 'mark', 'type': 'cresc', 't': t0 + p * U, 'd': d * U, 'text': ''})
    t0 += L * U

# 各小節の長さの確認（音符・休符が小節からはみ出していないか）
song = {'v': 4, 'title': '六段（一段）', 'author': '', 'num': 2, 'den': 4, 'tempo': 100, 'mpl': 4, 'secBrk': True, 'ev': ev,
        'parts': [{'id': 'p_rk', 'name': '三味線', 'tun': {'kind': 'niage', 'base': 4}, 'items': items}]}
if __name__ == '__main__':
    print(len(M), 'measures', len([i for i in items if i['k'] == 'note']), 'notes', 'end', t0, file=sys.stderr)
    print(json.dumps(song, ensure_ascii=False, separators=(',', ':')))
