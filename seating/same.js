/* 「座席の増減なし」のための計算。どの曲も同じ椅子の並びにそろえる。画面には触らない。
   並び（shape）は段ごとの { off（半席ずらし）, gaps（席ごとに、椅子を置かないすき間か） }。 */
import { matchRow } from './chairs.js';

export const shapeOf = p => (p.rows || []).map(r => ({ off: r.off || 0, gaps: r.seats.map(s => !!s.gap) }));
const key = sh => sh.map(r => r.off + ':' + r.gaps.map(g => g ? 'x' : 'o').join('')).join('/');
export const sameShape = (p, q) => key(shapeOf(p)) === key(shapeOf(q));
export const chairCount = p => (p.rows || []).reduce((a, r) => a + r.seats.filter(s => !s.gap).length, 0);
/* 席がいちばん多い曲（同じ数なら先の曲） */
export const biggest = list => list.reduce((a, p) => !a || chairCount(p) > chairCount(a) ? p : a, null);

const EMPTY = { m: null, r: null, star: false, label: '' };
const slotX = (row, ci) => ci - (row.gaps.length - 1) / 2 + row.off / 2; /* 中央からの位置（席の数で数える） */
const keepGroups = p => { const has = new Set(p.rows.flatMap(r => r.seats.map(s => s.id))); p.groups = (p.groups || []).map(g => ({ ...g, seats: g.seats.filter(x => has.has(x)) })).filter(g => g.seats.length); return p; };
/* 段の設定（入退場の方向など）だけを写す */
const rowMeta = r => { const { seats, off, ...m } = r || {}; return m; };

/* p の人を shape の席へ移す。同じ段の、いちばん近い席へ。段に入りきらない人は、近い段の空いている席へ。
   id(k) は新しい席の id（k が同じなら、いつも同じ id を返すもの）。席が足りずに外れた人の数を lost に入れて返す */
export function fitTo(p, shape, id) {
  if (key(shapeOf(p)) === key(shape)) return { p, lost: 0 };
  const old = p.rows || [], put = shape.map(r => r.gaps.map(() => null)), over = [];
  old.forEach((r, ri) => {
    const sh = { off: r.off || 0, gaps: r.seats }, B = shape[ri] ? shape[ri].gaps.flatMap((g, ci) => g ? [] : [{ x: slotX(shape[ri], ci), ci }]) : [];
    let A = r.seats.map((s, ci) => ({ s, x: slotX(sh, ci), ri })).filter(a => !a.s.gap);
    /* 席が多すぎる段は、だれも座っていない席から先に外す（印やラベルのない席、端の席の順） */
    const spare = A.filter(a => !a.s.m).sort((a, b) => !!(a.s.star || a.s.label || a.s.r) - !!(b.s.star || b.s.label || b.s.r) || Math.abs(b.x) - Math.abs(a.x)).slice(0, Math.max(0, A.length - B.length));
    A = A.filter(a => !spare.includes(a));
    const { pairs, del } = matchRow(A, B, 1);
    for (const [a, b] of pairs) put[ri][b.ci] = a.s;
    over.push(...del.filter(a => a.s.m));
  });
  let lost = 0;
  for (const a of over) {
    let best = null;
    shape.forEach((r, ri) => r.gaps.forEach((g, ci) => { if (g || put[ri][ci]?.m) return; const c = Math.abs(ri - a.ri) * 1000 + Math.abs(slotX(r, ci) - a.x); if (!best || c < best.c) best = { c, ri, ci }; }));
    if (best) put[best.ri][best.ci] = a.s; else lost++;
  }
  p.rows = shape.map((r, ri) => ({ ...rowMeta(old[ri] || old[old.length - 1]), off: r.off, seats: r.gaps.map((g, ci) => put[ri][ci] ? { ...put[ri][ci], gap: false } : { ...EMPTY, id: id(ri + '-' + ci), ...(g ? { gap: true } : {}) }) }));
  return { p: keepGroups(p), lost };
}

/* ある曲の並びを A から B に変えたとき、ほかの曲 q にも同じ変え方をする（足した席・消した席・ずらした段が同じ場所になる）。
   A・B の席は id で見分ける */
export function follow(q, A, B, id) {
  if (!sameShape(q, A)) return fitTo(q, shapeOf(B), id);
  const at = {}; A.rows.forEach((r, ri) => r.seats.forEach((s, ci) => { at[s.id] = [ri, ci]; }));
  const from = (r, ri) => A.rows.length === B.rows.length ? ri : r.seats.map(s => at[s.id]?.[0]).find(x => x != null);
  const before = q.rows.flatMap(r => r.seats).filter(s => s.m).length;
  q.rows = B.rows.map((r, ri) => {
    const o = q.rows[from(r, ri) ?? -1];
    return { ...rowMeta(o || r), off: r.off || 0, seats: r.seats.map(s => { const c = at[s.id], t = c && q.rows[c[0]].seats[c[1]]; return s.gap ? { ...EMPTY, r: t?.r ?? null, id: t?.id || id(s.id), gap: true } : t ? { ...t, gap: false } : { ...EMPTY, id: id(s.id) }; }) };
  });
  return { p: keepGroups(q), lost: before - q.rows.flatMap(r => r.seats).filter(s => s.m).length };
}
