/* 曲と曲の間で、椅子をどう動かすかの計算。画面には触らない。
   段ごとに前の並びと次の並びを左から順に組み合わせ、動かす長さがいちばん短くなるようにして、
   余った椅子（片付ける）と足りない椅子（出す）を決める。 */
function matchRow(A, B, pitch) {
  A = [...A].sort((p, q) => p.x - q.x); B = [...B].sort((p, q) => p.x - q.x);
  const swap = A.length > B.length, S = swap ? B : A, L = swap ? A : B, n = S.length, m = L.length, far = Math.max(pitch, ...L.map(q => Math.abs(q.x)));
  /* 組にならない椅子は、同じ長さなら端のものを選ぶ */
  const skip = q => .01 * (1 - Math.abs(q.x) / far), D = Array.from({ length: n + 1 }, () => Array(m + 1).fill(Infinity)); D[0][0] = 0;
  for (let i = 0; i <= n; i++) for (let j = 1; j <= m; j++) D[i][j] = Math.min(D[i][j - 1] + skip(L[j - 1]), i ? D[i - 1][j - 1] + Math.abs(S[i - 1].x - L[j - 1].x) / pitch : Infinity);
  const pairs = [], rest = [];
  for (let i = n, j = m; j > 0; j--) {
    if (i && D[i][j] === D[i - 1][j - 1] + Math.abs(S[i - 1].x - L[j - 1].x) / pitch) { i--; pairs.push(swap ? [L[j - 1], S[i]] : [S[i], L[j - 1]]); } else rest.push(L[j - 1]);
  }
  return { pairs, add: swap ? [] : rest, del: swap ? rest : [] };
}
/* prev・next は段ごとの椅子 [[{ id, x }]]。返す key は、次の曲にある椅子は席の id、片付ける椅子は 'x' + 前の曲の席の id */
export function chairPlan(prev, next, pitch) {
  const rows = [];
  for (let ri = 0; ri < Math.max(prev.length, next.length); ri++) {
    const A = prev[ri] || [], B = next[ri] || []; if (!A.length && !B.length) continue;
    const { pairs, add, del } = matchRow(A, B, pitch), items = [];
    for (const [a, b] of pairs) { const dx = b.x - a.x; items.push({ key: b.id, x: b.x, dx, kind: Math.abs(dx) < pitch * .3 ? 'stay' : 'shift' }); }
    for (const b of add) items.push({ key: b.id, x: b.x, dx: 0, kind: 'add' });
    for (const a of del) items.push({ key: 'x' + a.id, x: a.x, dx: 0, kind: 'del' });
    items.sort((p, q) => (p.kind === 'del') - (q.kind === 'del') || p.x - q.x);
    rows.push({ ri, before: A.length, after: B.length, diff: B.length - A.length, items });
  }
  /* 余っている段の椅子を、いちばん近い足りない段へ回す。残りは袖へ・袖から（-1＝袖） */
  const over = rows.filter(r => r.diff < 0).map(r => ({ ri: r.ri, n: -r.diff })), moves = [];
  for (const r of rows.filter(r => r.diff > 0)) {
    let need = r.diff;
    for (const o of [...over].sort((p, q) => Math.abs(p.ri - r.ri) - Math.abs(q.ri - r.ri))) { const k = Math.min(need, o.n); if (k) { moves.push({ from: o.ri, to: r.ri, n: k }); o.n -= k; need -= k; } }
    if (need) moves.push({ from: -1, to: r.ri, n: need });
  }
  for (const o of over) if (o.n) moves.push({ from: o.ri, to: -1, n: o.n });
  const sum = k => rows.reduce((a, r) => a + r[k], 0);
  return { rows, moves, before: sum('before'), after: sum('after'), diff: sum('diff'), work: rows.reduce((a, r) => a + r.items.filter(i => i.kind !== 'stay').length, 0) };
}
