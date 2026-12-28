/* 席の移り変わりの計算（画面には触らない）。
   スライド（曲と席移動）の並びから、だれが・いつ・どこを通って動くかを作る。

   座標は x＝舞台の中央から（左が負）、y＝いちばん前の段の席の真ん中から後ろへ。
   観客が上の図なので、左＝上手、右＝下手。
   時間は目安：席の間隔 1 つぶん（pitch）を約 0.8m、歩く速さを毎秒約 1m と見ている。 */

/* 席が変わったとみなすか。段の人数が変わって列ごと半席ずれただけの人は、動いたことにしない */
export const seatChanged = (a, b, pitch) => a.ri !== b.ri || Math.abs(a.x - b.x) > pitch / 2 + 1;

/* 通る側。段に決めた方向がなければ、席に近い側 */
export const sideOf = (dir, x) => dir === 'L' || dir === 'R' ? dir : x <= 0 ? 'L' : 'R';

/* slides: [{ seats:[{ sid, m, x, ri, ci, in, out }] }]（m は人。空席は入れない） */
export function buildSim(slides, o = {}) {
  const { pitch = 78, rowH = 74, speed = 100, gapIn = 1, gapOut = .6, hold = 2, order = 'seq' } = o;
  const maxX = slides.reduce((a, s) => s.seats.reduce((b, q) => Math.max(b, Math.abs(q.x)), a), Math.max(pitch, o.maxX || 0));
  const edge = maxX + pitch * .8, wing = edge + pitch * .7; /* edge＝舞台の端の通路、wing＝袖（見えない所） */
  const Y = ri => ri * rowH, lane = ri => Y(ri) + rowH / 2; /* lane＝その段の後ろの通路 */
  const sgn = s => s === 'L' ? -1 : 1;

  /* 同じ人が 2 か所に座っているときは、2 人目を別の人として扱う */
  const keyed = s => { const m = new Map(); for (const q of s?.seats || []) { let k = q.m, n = 2; while (m.has(k)) k = `${q.m}#${n++}`; m.set(k, q); } return m; };

  const tracks = {};
  const walk = (key, kind, pts, t0, seat, slide, T) => {
    const ps = pts.filter((p, i) => !i || p[0] !== pts[i - 1][0] || p[1] !== pts[i - 1][1]), cum = [0];
    for (let i = 1; i < ps.length; i++) cum.push(cum[i - 1] + Math.hypot(ps[i][0] - ps[i - 1][0], ps[i][1] - ps[i - 1][1]));
    const t1 = t0 + (T ?? cum[cum.length - 1] / speed);
    (tracks[key] ||= []).push({ kind, pts: ps, cum, t0, t1, seat, slide });
    return t1;
  };
  const route = (a, b) => {
    const d = b.ri - a.ri, end = [b.x, Y(b.ri)], start = [a.x, Y(a.ri)];
    if (d === 0) return [start, [a.x, lane(a.ri)], [b.x, lane(a.ri)], end];
    if (Math.abs(d) === 1) { const y = lane(Math.min(a.ri, b.ri)); return [start, [a.x, y], [b.x, y], end]; }
    const s = Math.abs(a.x + edge) + Math.abs(b.x + edge) <= Math.abs(a.x - edge) + Math.abs(b.x - edge) ? -edge : edge;
    const ya = d > 0 ? lane(a.ri) : lane(a.ri - 1), yb = d > 0 ? lane(b.ri - 1) : lane(b.ri);
    return [start, [a.x, ya], [s, ya], [s, yb], [b.x, yb], end];
  };
  /* 段と側ごとに 1 列。退場は出口に近い人から、入場は奥の席の人から */
  const files = (list, isIn) => {
    const g = new Map();
    for (const e of list) { const id = e.seat.ri + e.side; g.has(id) ? g.get(id).push(e) : g.set(id, [e]); }
    const out = [...g.values()].map(l => ({ ri: l[0].seat.ri, side: l[0].side, auto: l.some(e => e.auto), list: l.sort((a, b) => (a.seat.x - b.seat.x) * sgn(l[0].side) * (isIn ? 1 : -1)) }));
    return out.sort((a, b) => a.ri - b.ri || (a.side < b.side ? -1 : 1));
  };

  const segs = []; let t = 0;
  const trans = (from, to) => {
    const A = keyed(slides[from]), B = keyed(slides[to]), t0 = t, seq = order === 'seq';
    const outs = [], ins = [], moves = [], stays = [], shifts = [];
    for (const [k, a] of A) {
      const b = B.get(k);
      if (!b) outs.push({ key: k, m: a.m, seat: a, side: sideOf(a.out, a.x), auto: !a.out });
      else if (seatChanged(a, b, pitch)) moves.push({ key: k, m: a.m, a, b });
      else (a.x === b.x ? stays : shifts).push({ key: k, a, b });
    }
    for (const [k, b] of B) if (!A.has(k)) ins.push({ key: k, m: b.m, seat: b, side: sideOf(b.in, b.x), auto: !b.in });
    const fo = files(outs, false), fi = files(ins, true), phases = [];
    let end = t0, st = t0;
    for (const f of fo) f.list.forEach((e, i) => { const q = e.seat, y = lane(q.ri); end = Math.max(end, walk(e.key, 'out', [[q.x, Y(q.ri)], [q.x, y], [sgn(f.side) * wing, y]], st + i * gapOut, q, from)); });
    if (outs.length) phases.push({ kind: 'out', n: outs.length, t0: st, t1: end });
    if (seq) st = end;
    const tc = from < 0 ? t0 : st; /* 椅子の並びを次のスライドのものに替える時刻 */
    let e2 = st;
    for (const e of moves) e2 = Math.max(e2, walk(e.key, 'move', route(e.a, e.b), st, e.b, to));
    for (const e of shifts) e2 = Math.max(e2, walk(e.key, 'shift', [[e.a.x, Y(e.a.ri)], [e.b.x, Y(e.b.ri)]], st, e.b, to, .8));
    for (const e of stays) walk(e.key, 'stay', [[e.b.x, Y(e.b.ri)]], st, e.b, to, 0);
    if (moves.length) phases.push({ kind: 'move', n: moves.length, t0: st, t1: e2 });
    end = Math.max(end, e2); if (seq) st = end;
    let e3 = st;
    for (const f of fi) f.list.forEach((e, i) => { const q = e.seat, y = lane(q.ri); e3 = Math.max(e3, walk(e.key, 'in', [[sgn(f.side) * wing, y], [q.x, y], [q.x, Y(q.ri)]], st + i * gapIn, q, to)); });
    if (ins.length) phases.push({ kind: 'in', n: ins.length, t0: st, t1: e3 });
    t = Math.max(end, e3);
    segs.push({ type: 'trans', from, to, t0, t1: t, tc, phases, out: fo, move: moves, in: fi });
  };
  for (let i = 0; i < slides.length; i++) { trans(i - 1, i); segs.push({ type: 'hold', slide: i, t0: t, t1: t + hold }); t += hold; }
  if (slides.length) trans(slides.length - 1, slides.length);
  return { segs, tracks, dur: t, edge, wing };
}

/* 時刻 t でのその人の様子。舞台にいなければ null */
export function personAt(track, t) {
  let w = null; for (const s of track) { if (s.t0 <= t) w = s; else break; }
  if (!w) return null;
  const { pts, cum, t0, t1 } = w;
  if (t >= t1) { if (w.kind === 'out') return null; const p = pts[pts.length - 1]; return { x: p[0], y: p[1], w, moving: false, k: 0 }; }
  const d = cum[cum.length - 1] * (t - t0) / (t1 - t0); let i = 1; while (i < cum.length - 1 && cum[i] < d) i++;
  const r = (d - cum[i - 1]) / ((cum[i] - cum[i - 1]) || 1), a = pts[i - 1], b = pts[i];
  /* k＝立っている度合い（席を立つとき・座るときに少しずつ変える） */
  const up = w.kind === 'shift' ? 0 : Math.min(1, w.kind === 'in' ? 1 : (t - t0) / .3, w.kind === 'out' ? 1 : (t1 - t) / .3);
  return { x: a[0] + (b[0] - a[0]) * r, y: a[1] + (b[1] - a[1]) * r, w, moving: true, k: up };
}

export const segAt = (sim, t) => sim.segs.find(s => t < s.t1) || sim.segs[sim.segs.length - 1] || null;
