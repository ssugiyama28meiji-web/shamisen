/* 曲と曲の間で、椅子をどう動かすかの計算。画面には触らない。
   段ごとに前の並びと次の並びを左から順に組み合わせ、動かす長さがいちばん短くなるようにして、
   余った椅子（片付ける）と足りない椅子（出す）を決める。 */
export function matchRow(A, B, pitch) {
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
/* 表では 1 段を 1 列に並べる。px＝表に描く位置。次の曲にある椅子はその席の位置のまま、
   片付ける椅子は元の位置に描き、次の椅子と重なるときだけ、いちばん近い空いている所へ寄せる */
function lineUp(items, pitch) {
  const used = [], free = x => used.every(u => Math.abs(u - x) > pitch * .92);
  for (const i of items) if (i.kind !== 'del') used.push(i.px = i.x);
  for (const i of items.filter(i => i.kind === 'del').sort((p, q) => Math.abs(p.x) - Math.abs(q.x))) {
    const at = [i.x, ...used.flatMap(u => [u - pitch, u + pitch])].filter(free).sort((p, q) => Math.abs(p - i.x) - Math.abs(q - i.x) || Math.abs(q) - Math.abs(p));
    used.push(i.px = at[0] ?? i.x);
  }
}
/* prev・next は段ごとの椅子 [[{ id, x }]]。返す key は、次の曲にある椅子は席の id、片付ける椅子は 'x' + 前の曲の席の id */
export function chairPlan(prev, next, pitch) {
  const rows = [];
  for (let ri = 0; ri < Math.max(prev.length, next.length); ri++) {
    const A = prev[ri] || [], B = next[ri] || []; if (!A.length && !B.length) continue;
    const { pairs, add, del } = matchRow(A, B, pitch), items = [];
    for (const [a, b] of pairs) { const dx = b.x - a.x; items.push({ key: b.id, from: a.id, x: b.x, x0: a.x, dx, kind: Math.abs(dx) < pitch * .3 ? 'stay' : 'shift' }); }
    for (const b of add) items.push({ key: b.id, x: b.x, dx: 0, kind: 'add' });
    for (const a of del) items.push({ key: 'x' + a.id, from: a.id, x: a.x, x0: a.x, dx: 0, kind: 'del' });
    lineUp(items, pitch);
    items.sort((p, q) => p.px - q.px);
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

/* 表の椅子を「だれが・どこから・どこへ運ぶか」の仕事にする。who(key)＝その椅子の担当（未定なら ''）。
   余った段から足りない段へ回す椅子は、片付けと出すのをまとめて 1 つの仕事にする（担当が別々なら、袖をはさんで 2 つに分ける）。
   from・to は { x, ri }。null は舞台袖 */
export function chairTasks(plan, who) {
  const D = {}, A = {}, out = [], at = (i, ri, k) => ({ x: i[k], ri, id: k === 'x' ? i.key : i.from });
  for (const r of plan.rows) { D[r.ri] = r.items.filter(i => i.kind === 'del'); A[r.ri] = r.items.filter(i => i.kind === 'add'); for (const i of r.items) if (i.kind === 'shift') out.push({ m: who(i.key), keys: [i.key], from: at(i, r.ri, 'x0'), to: at(i, r.ri, 'x') }); }
  for (const m of plan.moves) for (let n = 0; n < m.n; n++) {
    const d = m.from < 0 ? [null] : D[m.from], a = m.to < 0 ? [null] : A[m.to]; let best = null;
    for (const p of d) for (const q of a) {
      const u = p && who(p.key), v = q && who(q.key), cost = (p && q ? (u && u === v ? 0 : !u && !v ? 1e4 : !u || !v ? 2e4 : 3e4) + Math.abs(p.x0 - q.x) : 0);
      if (!best || cost < best.cost) best = { cost, p, q, u, v };
    }
    const { p, q, u, v } = best; if (p) d.splice(d.indexOf(p), 1); if (q) a.splice(a.indexOf(q), 1);
    if (p && q && u && v && u !== v) out.push({ m: u, keys: [p.key], from: at(p, m.from, 'x0'), to: null }, { m: v, keys: [q.key], from: null, to: at(q, m.to, 'x') });
    else out.push({ m: u || v || '', keys: [p, q].filter(Boolean).map(i => i.key), from: p && at(p, m.from, 'x0'), to: q && at(q, m.to, 'x') });
  }
  return out;
}
/* 担当が決まっていない椅子に、仮の担当を割り当てる。cand＝使ってよい人（先に使いたい順の組）、load＝これまでに運んだ数（書き足す）。
   1 人 3 脚くらいずつ、となり合う椅子をまとめて持つ */
export function autoCrew(plan, who, cand, load = {}) {
  const T = chairTasks(plan, who), v = {}, rest = [];
  for (const t of T) if (t.m) { load[t.m] = (load[t.m] || 0) + 1; for (const k of t.keys) if (!who(k)) v[k] = t.m; } else rest.push(t);
  const p = t => t.to || t.from; rest.sort((a, b) => p(a).ri - p(b).ri || p(a).x - p(b).x);
  const need = Math.ceil(rest.length / 3), busy = new Set(T.map(t => t.m)), pool = [];
  for (const g of cand) for (const m of g.filter(m => !busy.has(m)).map((m, i) => [load[m] || 0, i, m]).sort((a, b) => a[0] - b[0] || a[1] - b[1])) if (pool.length < need) pool.push(m[2]);
  if (!pool.length) pool.push(...[...busy].filter(Boolean)); if (!pool.length) return v;
  rest.forEach((t, i) => { const m = pool[Math.floor(i * pool.length / rest.length)]; load[m] = (load[m] || 0) + 1; for (const k of t.keys) v[k] = m; });
  return v;
}
/* 人数から、段ごとの席の数を決める。1 段は 11 席まで。割り切れない分は前の段から 1 席ずつ増やす（19 → 10-9、35 → 9-9-9-8） */
export function rowsFor(n, max = 11) { n = Math.max(1, Math.min(200, Math.floor(n))); const k = Math.ceil(n / max); return Array.from({ length: k }, (_, i) => Math.floor(n / k) + (i < n % k ? 1 : 0)); }
