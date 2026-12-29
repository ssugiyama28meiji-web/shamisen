/* 席の移り変わりの計算（画面には触らない）。
   スライド（曲と席移動）の並びから、だれが・いつ・どこを通って動くかを作る。

   座標は x＝舞台の中央から（左が負）、y＝いちばん前の段の席の真ん中から後ろへ。
   観客が上の図なので、左＝上手、右＝下手。
   歩くのは、いつも自分の段の前（観客側）。席の目の前まで来て立ち止まり、そのまま後ろの椅子に座る。立つときはその逆。
   椅子の列は通り抜けられないので、ちがう段へ移るときは列の端を回る。
   入場・退場の順番はスライドごとの rankIn・rankOut（段ごとの数。小さい段から。同じ数はいっしょに）。なければ前の段から。
   退場は全員がいっせいに立ってから、順番に出る（stand が 'each' のスライドは、出る番の人から立つ）。
   袖に入る間隔は入場と同じ（gapIn 秒に 1 人）。段が替わるところも同じ間隔でつながる。
   入場は着いた人から座り、前の組の全員が座ってから次の組が座る（sit が 'all' のスライドは、全員そろってから座る）。
   clear のスライドの前では、続けて出る人も含めて全員がいったん袖へはけてから入り直す。
   そうでなければ、残る人は舞台の上で席を移る。席移動は前の段から少しずつ遅らせる。
   mode が 'people' でなければ、退場のあと・入場の前に、椅子を動かす（tasks は chairs.js の chairTasks）。
   担当の人は袖から出てきて、1 脚ずつ運び、終わったら袖へ戻る。出る袖・戻る袖は crewDir（上手に近い人・下手に近い人ごと）で決まる。mode が 'chairs' のときは椅子だけで、席に着く人は動かさない。
   時間は目安：席の間隔 1 つぶん（pitch）を約 0.8m、歩く速さを毎秒約 1m と見ている。 */

const HOLD = 16; /* 椅子を持つ人は、椅子の少し前に立つ */

/* 席が変わったとみなすか。段の人数が変わって列ごと半席ずれただけの人は、動いたことにしない */
export const seatChanged = (a, b, pitch) => a.ri !== b.ri || Math.abs(a.x - b.x) > pitch / 2 + 1;

/* 通る側。段に決めた方向がなければ、席に近い側 */
export const sideOf = (dir, x) => dir === 'L' || dir === 'R' ? dir : x <= 0 ? 'L' : 'R';

/* 椅子を動かす人が通る袖。L＝上手に近い人、R＝下手に近い人。はじめは、入るのは近い側から、戻るのはどちらも下手へ */
export const CREW_DIR = { L: { in: 'L', out: 'R' }, R: { in: 'R', out: 'R' } };
/* 仕事を人ごとに分け、動かす椅子の場所の平均で、上手・下手のどちらに近いかを決める。担当が未定の椅子は、3 脚ごとに「未定」の人が運ぶことにする */
export function crewGroups(tasks, dir) {
  const by = new Map(); let u = 0;
  for (const q of tasks) { const k = q.m || '?' + (1 + Math.floor(u++ / 3)); by.has(k) ? by.get(k).push(q) : by.set(k, [q]); }
  return [...by].map(([key, list]) => {
    const xs = list.flatMap(q => [q.from, q.to].filter(Boolean).map(p => p.x)), side = xs.reduce((a, x) => a + x, 0) <= 0 ? 'L' : 'R';
    return { key, list, side, ...CREW_DIR[side], ...dir?.[side] };
  });
}

/* slides: [{ seats:[{ sid, m, x, ri, ci, in, out }], rankIn, rankOut, half, clear, sit, stand, tasks, crewDir }]（m は人。空席は入れない。half＝段ごとの、中央から端の席までの長さ） */
export function buildSim(slides, o = {}) {
  const { pitch = 78, rowH = 74, speed = 100, gapIn = 1, gapRow = 1.2, stand = .4, hold = 2, order = 'seq', mode = 'people' } = o;
  const maxX = slides.reduce((a, s) => s.seats.reduce((b, q) => Math.max(b, Math.abs(q.x)), a), Math.max(pitch, o.maxX || 0));
  const edge = maxX + pitch * .8, wing = edge + pitch * .7; /* edge＝舞台の端の通路、wing＝袖（見えない所） */
  const Y = ri => ri * rowH, lane = ri => Y(ri) - rowH / 2; /* lane＝その段の前（観客側）の通路。ここに立ってから座る */
  const sgn = s => s === 'L' ? -1 : 1;

  /* 同じ人が 2 か所に座っているときは、2 人目を別の人として扱う */
  const keyed = s => { const m = new Map(); for (const q of mode === 'chairs' ? [] : s?.seats || []) { let k = q.m, n = 2; while (m.has(k)) k = `${q.m}#${n++}`; m.set(k, q); } return m; };

  const tracks = {}, crew = {}; /* crew＝椅子を動かす人の動き */
  /* 点は [x, y, 立ち止まる秒数]。立ち止まる分も道のりとして数える */
  const stepLen = (p, q) => Math.hypot(q[0] - p[0], q[1] - p[1]) + (q[2] || 0) * speed;
  const walk = (key, kind, pts, t0, seat, slide, T, into = tracks) => {
    const ps = pts.filter((p, i) => !i || p[2] || p[0] !== pts[i - 1][0] || p[1] !== pts[i - 1][1]), cum = [0];
    for (let i = 1; i < ps.length; i++) cum.push(cum[i - 1] + stepLen(ps[i - 1], ps[i]));
    const t1 = t0 + (T ?? cum[cum.length - 1] / speed);
    (into[key] ||= []).push({ kind, pts: ps, cum, t0, t1, seat, slide });
    return t1;
  };
  const lenOf = pts => pts.reduce((a, p, i) => i ? a + stepLen(pts[i - 1], p) : 0, 0);
  const front = (x, ri, sec = stand) => [[x, lane(ri)], [x, lane(ri), sec]]; /* 席の目の前に来て、少し立ち止まる */
  const byRank = fs => { const g = []; for (const f of fs) (g.at(-1)?.[0].rank === f.rank ? g.at(-1) : (g.push([]), g.at(-1))).push(f); return g; }; /* いっしょに動く段をまとめる */
  /* 段 ri の列の端（前後のスライドの広いほう）の、すぐ外側 */
  const rowEnd = (ri, ...ss) => Math.max(pitch / 2, ...ss.map(i => slides[i]?.half?.[ri] ?? Math.max(0, ...(slides[i]?.seats || []).filter(q => q.ri === ri).map(q => Math.abs(q.x))))) + pitch * .8;
  const route = (a, b, from, to) => {
    const start = [a.x, Y(a.ri)], up = front(a.x, a.ri, .3), down = front(b.x, b.ri), end = [b.x, Y(b.ri)];
    if (a.ri === b.ri) return [start, ...up, ...down, end];
    let e = 0; for (let r = Math.min(a.ri, b.ri); r < Math.max(a.ri, b.ri); r++) e = Math.max(e, rowEnd(r, from, to));
    const s = Math.abs(a.x + e) + Math.abs(b.x + e) <= Math.abs(a.x - e) + Math.abs(b.x - e) ? -e : e;
    return [start, ...up, [s, lane(a.ri)], [s, lane(b.ri)], ...down, end];
  };
  /* 段と側ごとに 1 列。並びは動く順。退場は出口に近い人から、入場は奥の席の人から */
  const files = (list, isIn, rank) => {
    const g = new Map();
    for (const e of list) { const id = e.seat.ri + e.side; g.has(id) ? g.get(id).push(e) : g.set(id, [e]); }
    const out = [...g.values()].map(l => ({ ri: l[0].seat.ri, rank: rank?.[l[0].seat.ri] ?? l[0].seat.ri, side: l[0].side, auto: l.some(e => e.auto), list: l.sort((a, b) => (a.seat.x - b.seat.x) * sgn(l[0].side) * (isIn ? 1 : -1)) }));
    return out.sort((a, b) => a.rank - b.rank || a.ri - b.ri || (a.side < b.side ? -1 : 1));
  };

  /* 椅子を動かす。st＝始める時刻 */
  const carry = (tasks, st, from, to) => {
    const all = crewGroups(tasks, slides[to].crewDir), work = { t0: st, t1: st, n: all.length, tasks: [] }, late = {};
    for (const { key, list, in: dIn, out: dOut } of all) {
      list.sort((a, b) => !a.from - !b.from || Math.abs((a.to || a.from).x) - Math.abs((b.to || b.from).x));
      /* 袖にある椅子は入る側から出し、片付ける椅子は戻る側の袖へ入れる */
      const inS = sgn(dIn), outS = sgn(dOut), q0 = list[0]; let x = inS * wing, ri = (q0.from || q0.to).ri, d = 0;
      const pts = [[x, lane(ri)]], add = (px, py, sec) => { const p = sec ? [px, py, sec] : [px, py]; d += stepLen(pts.at(-1), p); pts.push(p); };
      const row = r2 => { /* 椅子の列は通り抜けられないので、段を移るときは列の端を回る */
        if (r2 === ri) return; if (Math.abs(x) < wing) { let e = 0; for (let r = Math.min(ri, r2); r < Math.max(ri, r2); r++) e = Math.max(e, rowEnd(r, from, to)); x = (x <= 0 ? -1 : 1) * e; add(x, lane(ri)); }
        ri = r2; add(x, lane(ri));
      };
      const walkTo = q => { row(q.ri); x = q.x; add(x, lane(ri)); add(x, Y(ri) - HOLD); }, back = () => add(x, lane(ri)), off = s => { x = s * wing; add(x, lane(ri)); };
      const mine = [];
      for (const q of list) {
        const e = { ...q, who: key }; mine.push(e);
        if (q.from) { walkTo(q.from); add(x, Y(ri) - HOLD, .4); e.pick = d; back(); } else { if (Math.abs(x) < wing) off(inS); add(x, lane(ri), .3); e.pick = d; }
        if (q.to) { walkTo(q.to); e.place = d; add(x, Y(ri) - HOLD, .4); back(); } else { off(outS); e.place = d; }
      }
      if (Math.abs(x) < wing) off(outS);
      const lk = Math.sign(pts[0][0]), at = st + (late[lk] = (late[lk] ?? -1) + 1) * .6; /* 同じ袖からは少しずつ間をあけて出る */
      for (const e of mine) { e.pick = at + e.pick / speed; e.place = at + e.place / speed; work.tasks.push(e); }
      work.t1 = Math.max(work.t1, walk(key, 'crew', pts, at, null, to, undefined, crew));
    }
    return work;
  };

  const segs = []; let t = 0;
  const trans = (from, to) => {
    const A = keyed(slides[from]), B = keyed(slides[to]), t0 = t, tasks = from >= 0 && slides[to]?.tasks || [], go = mode !== 'people' && tasks.length > 0, clear = from >= 0 && !!slides[to]?.clear, seq = order === 'seq' || clear || go;
    const outs = [], ins = [], moves = [], stays = [], shifts = [];
    for (const [k, a] of A) {
      const b = clear ? null : B.get(k);
      if (!b) outs.push({ key: k, m: a.m, seat: a, side: sideOf(a.out, a.x), auto: !a.out });
      else if (seatChanged(a, b, pitch)) moves.push({ key: k, m: a.m, a, b });
      else (a.x === b.x ? stays : shifts).push({ key: k, a, b });
    }
    for (const [k, b] of B) if (clear || !A.has(k)) ins.push({ key: k, m: b.m, seat: b, side: sideOf(b.in, b.x), auto: !b.in });
    const fo = files(outs, false, slides[from]?.rankOut), fi = files(ins, true, slides[to]?.rankIn), phases = [];
    let end = t0, st = t0, last = -Infinity; /* last＝前の組の最後の人が袖に入る時刻 */
    const each = slides[from]?.stand === 'each';
    const pout = (f, q, sec) => [[q.x, Y(q.ri)], ...front(q.x, q.ri, sec), [sgn(f.side) * wing, lane(q.ri)]];
    for (const row of byRank(fo)) {
      /* 袖に入る時刻から逆に数えて、歩き出すまで待つ秒数を決める。どの人も、待つ秒数が 0 より小さくならないようにする */
      const need = f => f.list.map(e => lenOf(pout(f, e.seat, each ? .3 : .8)) / speed), fs = row.map(f => ({ f, n: need(f) })), prev = last;
      for (const { f, n } of fs) {
        const a0 = Math.max(prev + gapIn, ...n.map((x, i) => x - i * gapIn));
        f.list.forEach((e, i) => { const wait = a0 + i * gapIn - n[i], q = e.seat; last = Math.max(last, a0 + i * gapIn); end = Math.max(end, walk(e.key, 'out', pout(f, q, each ? .3 : .8 + wait), each ? st + wait : st, q, from)); });
      }
    }
    if (outs.length) phases.push({ kind: 'out', n: outs.length, t0: st, t1: end });
    if (seq) st = end + (clear && outs.length && ins.length ? .5 : 0);
    let work = null;
    if (go) { work = carry(tasks, st, from, to); phases.push({ kind: 'chair', n: work.n, k: tasks.length, t0: work.t0, t1: work.t1 }); end = Math.max(end, work.t1); st = end + (mode === 'chairs' ? 0 : .3); }
    const tc = from < 0 ? t0 : work ? work.t1 : st; /* 椅子の並びを次のスライドのものに替える時刻 */
    let e2 = st;
    moves.sort((p, q) => p.a.ri - q.a.ri || p.a.x - q.a.x);
    const rows = [...new Set(moves.map(e => e.a.ri))];
    for (const e of moves) { e.pts = route(e.a, e.b, from, to); e.at = st + rows.indexOf(e.a.ri) * gapRow; e.wait = moves.find(q => q !== e && q.a.ri === e.b.ri && Math.abs(q.a.x - e.b.x) < pitch * .6); }
    /* 行き先にまだ人がいるときは、その人が立ってから着くように、出るのを少し待つ */
    for (let n = 0; n < moves.length; n++) for (const e of moves) if (e.wait) e.at = Math.max(e.at, e.wait.at + .3 - lenOf(e.pts) / speed);
    for (const e of moves) { e2 = Math.max(e2, walk(e.key, 'move', e.pts, e.at, e.b, to)); delete e.wait; }
    for (const e of shifts) e2 = Math.max(e2, walk(e.key, 'shift', [[e.a.x, Y(e.a.ri)], [e.b.x, Y(e.b.ri)]], st, e.b, to, .8));
    for (const e of stays) walk(e.key, 'stay', [[e.b.x, Y(e.b.ri)]], st, e.b, to, 0);
    if (moves.length) phases.push({ kind: 'move', n: moves.length, t0: st, t1: e2 });
    end = Math.max(end, e2); if (seq) st = end;
    let e3 = st, s0 = st; const plan = [];
    const pts = (f, e, more = 0) => { const q = e.seat; return [[sgn(f.side) * wing, lane(q.ri)], ...front(q.x, q.ri, stand + more), [q.x, Y(q.ri)]]; };
    byRank(fi).forEach((row, n) => {
      const first = Math.min(...row.map(f => Math.min(...f.list.map((e, i) => i * gapIn + lenOf(pts(f, e)) / speed)))); /* 歩き出してから最初の人が座るまで */
      if (n) s0 = Math.max(s0 + .4, e3 + .2 - first);
      for (const f of row) f.list.forEach((e, i) => { const at = s0 + i * gapIn, done = at + lenOf(pts(f, e)) / speed; plan.push({ f, e, at, done }); e3 = Math.max(e3, done); });
    });
    for (const q of plan) walk(q.e.key, 'in', pts(q.f, q.e, slides[to].sit === 'all' ? e3 - q.done : 0), q.at, q.e.seat, to);
    if (ins.length) phases.push({ kind: 'in', n: ins.length, t0: st, t1: e3 });
    t = Math.max(end, e3);
    segs.push({ type: 'trans', from, to, t0, t1: t, tc, phases, out: fo, move: moves, in: fi, tasks, work });
  };
  const all = mode !== 'chairs';
  for (let i = 0; i < slides.length; i++) { if (i || all) trans(i - 1, i); segs.push({ type: 'hold', slide: i, t0: t, t1: t + hold }); t += hold; }
  if (slides.length && all) trans(slides.length - 1, slides.length);
  return { segs, tracks, crew, dur: t, edge, wing, rowH };
}

/* 時刻 t でのその人の様子。舞台にいなければ null */
export function personAt(track, t) {
  let w = null; for (const s of track) { if (s.t0 <= t) w = s; else break; }
  if (!w) return null;
  const { pts, cum, t0, t1 } = w;
  if (t >= t1) { if (w.kind === 'out' || w.kind === 'crew') return null; const p = pts[pts.length - 1]; return { x: p[0], y: p[1], w, moving: false, k: 0 }; }
  const d = cum[cum.length - 1] * (t - t0) / (t1 - t0); let i = 1; while (i < cum.length - 1 && cum[i] < d) i++;
  const r = (d - cum[i - 1]) / ((cum[i] - cum[i - 1]) || 1), a = pts[i - 1], b = pts[i];
  /* k＝立っている度合い（席を立つとき・座るときに少しずつ変える） */
  const up = w.kind === 'shift' ? 0 : Math.min(1, w.kind === 'in' || w.kind === 'crew' ? 1 : (t - t0) / .3, w.kind === 'out' || w.kind === 'crew' ? 1 : (t1 - t) / .3);
  return { x: a[0] + (b[0] - a[0]) * r, y: a[1] + (b[1] - a[1]) * r, w, moving: true, k: up };
}

export const segAt = (sim, t) => sim.segs.find(s => t < s.t1) || sim.segs[sim.segs.length - 1] || null;

/* 動かしている椅子の、時刻 t での場所。まだ袖にある・もう袖に入ったときは null */
export function chairAt(sim, e, t) {
  const q = t < e.pick ? e.from : t >= e.place ? e.to : 0;
  if (q !== 0) return q && { x: q.x, y: q.ri * sim.rowH, st: t < e.pick ? 0 : 2 };
  const p = personAt(sim.crew[e.who], t); return p && { x: p.x, y: p.y + HOLD, st: 1 };
}
