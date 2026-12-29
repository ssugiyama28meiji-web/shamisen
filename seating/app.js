/* 座席表メーカー
   定期演奏会の曲ごとの座席表を作る。データは「この端末だけ」（localStorage）か「共有」（Firebase Firestore）に保存する。
   共有のときは、同じリンクを開いた人どうしで同時に編集でき、コメントも付けられる。

   データの形（公演 1 つぶん）
     meta                  { title, date, defPat（はじめの席の並び）, setFix（セトリを確定した）, same（座席の増減なし）, view（見るだけのリンクの ID）, createdAt }
     members/{id}          { name（名字）, given（下の名前）, year, alias, absent, order }
     pieces/{id}           { order, title, tuning, memo, rows:[{off, in, out, seats:[{id, m, r, star, label, gap（椅子を置かないすき間）}]}], groups:[{id, seats:[席id], label, color}] }
                           kind:'break' のものは休憩・MC など（曲ではないので、番号も席も無い）。以前の kind:'move'（席移動だけの
                           スライド）も同じ扱いにする。曲と曲の間の「席移動の表」は、前後の席の並びからいつも自動で作る。
                           crew は、その表で椅子を動かす担当 { 椅子の key: 部員の id }（key は chairs.js）
                           crewDir は、その人たちが入る袖・戻る袖 { L:{in,out}, R:{in,out} }（L＝上手に近い人、R＝下手に近い人）
                           段の in / out は入場・退場の方向（'L'＝図の左＝上手、'R'＝図の右＝下手、''＝未定で近い側）
     comments/{id}         { piece, seat, text, author, at, resolved, parent }
     snapshots/{id}        { label, at, author, data }   （版。data は JSON の文字列）
     presence/{id}         { name, at }                  （今開いている人。共有のときだけ）
     見るだけのリンクは、公演とは別の ID のドキュメント { ro, title, at, data } を開く。data は見せてよい分だけの写し（JSON の文字列）で、
     編集した人の画面が書きかえる。元の公演の ID は入れないので、見る人は元の座席表にたどり着けない。
   曲の座席は 1 つのドキュメントにまとめ、変更はトランザクション（読んで→直して→書く）で行うので、
   同時に同じ曲を直しても、どちらかの変更が消えることはない。 */

import { splitName } from './namesplit.js';
import { buildSim, personAt, segAt, chairAt, crewGroups, CREW_DIR } from './sim.js';
import { SHARED } from './config.js';
import { makePDF } from './pdf.js';
import { makeVideo } from './video.js';
import { parseSetlist, splitSetRows, tuneText } from './setlist.js';
import { chairPlan, chairTasks, autoCrew, rowsFor } from './chairs.js';
import { shapeOf, sameShape, chairCount, biggest, fitTo, follow } from './same.js';

/* ---------- 小さな道具 ---------- */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const AB = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const rid = (n = 8) => { const a = crypto.getRandomValues(new Uint8Array(n)); let s = ''; for (const b of a) s += AB[b % 62]; return s; };
const clone = o => o == null ? o : JSON.parse(JSON.stringify(o));
const sortKeys = o => Array.isArray(o) ? o.map(sortKeys) : (o && typeof o === 'object') ? Object.keys(o).sort().reduce((a, k) => (a[k] = sortKeys(o[k]), a), {}) : o;
const stable = o => JSON.stringify(sortKeys(o ?? null));
const LS = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } },
  del(k) { try { localStorage.removeItem(k); } catch { } },
};
const fmtTime = t => { if (!t) return ''; const d = new Date(t), n = new Date(); const hm = `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`; return d.toDateString() === n.toDateString() ? hm : `${d.getMonth() + 1}/${d.getDate()} ${hm}`; };
/* 席の色の上にのせる文字の色。黒と白のうち、明るさの差が大きいほうにする */
const onColor = hex => {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || ''); if (!m) return '#222';
  const v = parseInt(m[1], 16), [R, G, B] = [v >> 16, v >> 8 & 255, v & 255].map(x => (x /= 255) <= .03928 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4), L = .2126 * R + .7152 * G + .0722 * B;
  return 1.05 / (L + .05) > (L + .05) / .066 ? '#fff' : '#222';
};
const nameColor = s => { let h = 0; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) % 360; return `hsl(${h} 55% 34%)`; };
const yearNum = y => { const n = parseFloat(String(y ?? '').replace(/[^\d.]/g, '')); return isNaN(n) ? 1e9 : n; };

/* アイコン（線の太さと大きさをそろえた自前のもの。文字の色に合わせて色が変わる） */
const ICON = {
  back: '<path d="M15 5l-7 7 7 7"/>', save: '<path d="M5 4h11l3 3v13H5z"/><path d="M8 4v5h7V4M8 20v-6h8v6"/>', warn: '<path d="M12 4L2.5 20h19z"/><path d="M12 10v5M12 17.6v.1"/>',
  off: '<path d="M4 4l16 16M8.5 8.6A5 5 0 0 0 7 18h10M19.6 16.2A4 4 0 0 0 17 10a5.5 5.5 0 0 0-6-3.6"/>', wait: '<path d="M12 3a9 9 0 1 0 9 9"/>', check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  undo: '<path d="M8 5L4 9l4 4"/><path d="M4 9h10a5.5 5.5 0 0 1 0 11H9"/>', redo: '<path d="M16 5l4 4-4 4"/><path d="M20 9H10a5.5 5.5 0 0 0 0 11h5"/>',
  zoom: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.5 15.5L20.5 20.5M10.5 8v5M8 10.5h5"/>', fit: '<path d="M3 12h18M7 8l-4 4 4 4M17 8l4 4-4 4"/>',
  more: '<g fill="currentColor" stroke="none"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></g>', moreV: '<g fill="currentColor" stroke="none"><circle cx="12" cy="5" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="12" cy="19" r="2"/></g>',
  note: '<path d="M5 4h14v11l-5 5H5z"/><path d="M8 9h8M8 13h5"/>', door: '<path d="M13 4h6v16h-6M3 12h11M10 8l4 4-4 4"/>', cmt: '<path d="M4 5h16v11H11l-4 4v-4H4z"/>', pin: '<path d="M12 21s6.5-6 6.5-11a6.5 6.5 0 0 0-13 0C5.5 15 12 21 12 21z"/><circle cx="12" cy="10" r="2.2"/>',
  up: '<path d="M6 15l6-6 6 6"/>', down: '<path d="M6 9l6 6 6-6"/>', arrowUp: '<path d="M12 19V5M6 11l6-6 6 6"/>', x: '<path d="M6 6l12 12M18 6L6 18"/>', trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5"/>',
  play: '<path d="M7 4.5v15l12-7.5z" fill="currentColor"/>', pause: '<path d="M8 5v14M16 5v14" stroke-width="4"/>', prev: '<path d="M19 5v14L9 12z" fill="currentColor"/><path d="M6 5v14"/>', next: '<path d="M5 5v14l10-7z" fill="currentColor"/><path d="M18 5v14"/>', again: '<path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3L20 9.4M20 4v5.4h-5.4"/>',
};
const ic = k => `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true">${ICON[k]}</svg>`;
/* 画面を動かすとき。「動きを減らす」設定の人には、すぐに切り替える */
const glide = (el, block) => el?.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block });
let toastT = 0;
function toast(msg, ms = Math.max(3200, [...msg].length * 130)) { const t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => t.hidden = true, ms); }

async function copyText(s) {
  try { await navigator.clipboard.writeText(s); toast('コピーしました'); }
  catch { const ta = document.createElement('textarea'); ta.value = s; document.body.append(ta); ta.select(); try { document.execCommand('copy'); toast('コピーしました'); } catch { toast('コピーできませんでした。手で選んでコピーしてください'); } ta.remove(); }
}

/* ---------- 定数 ---------- */
/* 席の色。名前も色も固定で、その色が何のパートかは曲ごとに入れる（曲の parts） */
const COLORS = [{ id: 'b', name: '青', color: '#a4c2f4' }, { id: 'r', name: '赤', color: '#f2b3b3' }, { id: 'g', name: '緑', color: '#b6d7a8' }, { id: 'y', name: '黄', color: '#ffe599' }, { id: 'o', name: '橙', color: '#fbd5ae' }];
/* 以前は公演ごとに色とパートを自由に作れた（meta.roles）。その席は、いちばん近い色として扱う（濃い青 → 青） */
const OLD_ROLES = [{ id: 'hon', name: '本手', color: '#8cc069' }, { id: 'kae', name: '替手', color: '#f6a53c' }];
const hue = h => { const [a, b, c] = [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16)), M = Math.max(a, b, c), d = M - Math.min(a, b, c); return d ? ((M === a ? (b - c) / d : M === b ? 2 + (c - a) / d : 4 + (a - b) / d) * 60 + 360) % 360 : 210; };
const nearColor = h => /^#[0-9a-f]{6}$/i.test(h || '') ? COLORS.map(c => { const d = Math.abs(hue(h) - hue(c.color)); return [Math.min(d, 360 - d), c.id]; }).sort((a, b) => a[0] - b[0])[0][1] : 'b';
const GROUP_COLORS = ['#fde2e4', '#ececec', '#d6ecc9', '#fff1c9', '#dbe8fb', '#efdcf7'];
const GROUP_NAMES = ['うすい桃色', 'うすい灰色', 'うすい緑', 'うすい黄色', 'うすい青', 'うすい紫'];
const SEAT_W = 70, SEAT_H = 44, PITCH = 78, LABEL_H = 18, ROW_H = SEAT_H + LABEL_H + 12, PADX = 32, FLOW_W = 48, FLOW_IN = 22, /* FLOW_IN＝右の「入・退」の印を、盤面の端から離す長さ */ TOP = 24, BOTTOM = 14;
const COLLS = ['members', 'pieces', 'comments'];

const QUOTA = '今日の、無料で使える量を超えました。夕方5時ごろに元に戻るので、そのあとでもう一度試してください'; /* 太平洋時間の 0 時に戻る */
const SAVE_ERR = e => e.code === 'resource-exhausted' ? QUOTA : `保存できませんでした。ページを開き直して、もう一度試してください（${e.code || e.message}）`;

/* ---------- 保存先：この端末だけ ---------- */
class LocalStore {
  constructor(cid) {
    this.kind = 'L'; this.cid = cid; this.key = 'seat.L.' + cid; this.subs = new Set(); this.status = 'ok';
    this.load();
    addEventListener('storage', e => { if (e.key === this.key) { this.load(); this.emit(); } });
  }
  load() {
    const d = LS.get(this.key, null) || {}; this.db = { meta: d.meta || null, members: d.members || {}, pieces: d.pieces || {}, comments: d.comments || {}, snapshots: d.snapshots || {} };
    this.state = { loaded: true, meta: this.db.meta, members: this.db.members, pieces: this.db.pieces, comments: this.db.comments, presence: {} };
  }
  on(f) { this.subs.add(f); }
  emit() { for (const f of this.subs) f(); }
  save() {
    if (!LS.set(this.key, this.db)) toast('この端末の保存できる量がいっぱいです。古い版を消すか、JSON で控えを取ってください', 5000);
    this.state = { loaded: true, meta: this.db.meta, members: this.db.members, pieces: this.db.pieces, comments: this.db.comments, presence: {} };
    this.emit(); touched();
  }
  get(coll, id) { return coll === 'meta' ? this.db.meta : (this.db[coll] || {})[id] || null; }
  setRaw(coll, id, v) { if (coll === 'meta') this.db.meta = v; else if (v == null) delete (this.db[coll] ??= {})[id]; else (this.db[coll] ??= {})[id] = v; }
  async put(coll, id, v) { this.setRaw(coll, id, clone(v)); this.save(); }
  async patch(coll, id, p) { await this.put(coll, id, { ...(this.get(coll, id) || {}), ...p }); }
  async del(coll, id) { this.setRaw(coll, id, null); this.save(); }
  async tx(coll, id, fn) {
    const cur = clone(this.get(coll, id)); const nv = fn(clone(cur));
    if (nv === undefined) return { ok: false };
    this.setRaw(coll, id, nv === null ? null : clone(nv)); this.save();
    return { ok: true, before: cur, after: nv === null ? null : clone(nv) };
  }
  async list(coll) { return clone(this.db[coll] || {}); }
  async batch(ops) { for (const o of ops) this.setRaw(o.coll, o.id, o.op === 'del' ? null : clone(o.v)); this.save(); }
  setPresence() { }
  leave() { }
}

/* ---------- 保存先：共有（Firebase Firestore） ---------- */
let F = null;
class FireStore {
  constructor(conf) {
    this.kind = 'F'; this.conf = conf; this.cid = conf.c; this.subs = new Set();
    this.raw = { meta: null, members: {}, pieces: {}, comments: {}, presence: {} };
    this.got = new Set(); this.overlay = {}; this.pending = 0; this.err = '';
    this.state = { loaded: false, meta: null, members: {}, pieces: {}, comments: {}, presence: {} };
    this.me = rid(10);
  }
  async init(listen = true) {
    F = F || await import('./firebase.js');
    const name = 'seat-' + this.conf.p + (this.conf.e ? '-emu' : '');
    this.app = F.initializeApp({ apiKey: this.conf.k, projectId: this.conf.p }, name + '-' + rid(4));
    this.fs = F.getFirestore(this.app);
    if (this.conf.e) { const [h, p] = this.conf.e.split(':'); F.connectFirestoreEmulator(this.fs, h, +p || 8080); }
    if (!listen) return;
    const onErr = e => { console.error(e); this.err = e.code === 'resource-exhausted' ? QUOTA : e.code === 'permission-denied' ? 'Firebase のルールで読み書きが止められています。設定の手順の「ルール」を貼り付けたか確かめてください' : 'Firebase につながりませんでした：' + (e.message || e.code); this.emit(); };
    F.onSnapshot(F.doc(this.fs, 'concerts', this.cid), s => { this.raw.meta = s.exists() ? s.data() : null; this.got.add('meta'); this.recompute(); }, onErr);
    for (const c of [...COLLS, 'presence']) {
      F.onSnapshot(F.collection(this.fs, 'concerts', this.cid, c), qs => { const o = {}; qs.forEach(d => o[d.id] = d.data()); this.raw[c] = o; this.got.add(c); this.recompute(); }, onErr);
    }
  }
  ref(coll, id) { return coll === 'meta' ? F.doc(this.fs, 'concerts', this.cid) : F.doc(this.fs, 'concerts', this.cid, coll, id); }
  on(f) { this.subs.add(f); }
  emit() { for (const f of this.subs) f(); }
  get status() { return this.err ? 'err' : !navigator.onLine ? 'off' : this.pending ? 'saving' : 'ok'; }
  recompute() {
    const s = { loaded: this.got.has('meta') && COLLS.every(c => this.got.has(c)), meta: this.raw.meta };
    for (const c of [...COLLS, 'presence']) s[c] = { ...this.raw[c] };
    for (const [key, o] of Object.entries(this.overlay)) {
      const [c, id] = key.split('/');
      if (o.done !== undefined && stable(c === 'meta' ? this.raw.meta : this.raw[c][id]) === stable(o.done)) { delete this.overlay[key]; continue; }
      const v = o.done !== undefined ? o.done : o.v;
      if (c === 'meta') s.meta = v; else if (v == null) delete s[c][id]; else s[c][id] = v;
    }
    this.state = s; this.emit();
  }
  get(coll, id) { return coll === 'meta' ? this.state.meta : this.state[coll]?.[id] || null; }
  track(p) { this.pending++; this.emit(); return p.catch(e => { console.error(e); toast(SAVE_ERR(e)); throw e; }).finally(() => { this.pending--; this.emit(); touched(); }); }
  put(coll, id, v) { return this.track(F.setDoc(this.ref(coll, id), clone(v))); }
  patch(coll, id, p) { return this.track(F.setDoc(this.ref(coll, id), clone(p), { merge: true })); }
  del(coll, id) { return this.track(F.deleteDoc(this.ref(coll, id))); }
  async tx(coll, id, fn) {
    const key = coll + '/' + id, cur = clone(this.get(coll, id)), local = fn(clone(cur));
    if (local === undefined) return { ok: false };
    const o = this.overlay[key] = { v: local === null ? null : clone(local), n: (this.overlay[key]?.n || 0) + 1 };
    this.recompute();
    let before, after, ok = true;
    this.pending++; this.emit();
    try {
      await F.runTransaction(this.fs, async t => {
        const r = this.ref(coll, id), s = await t.get(r), c = s.exists() ? s.data() : null, nv = fn(clone(c));
        before = c; after = nv;
        if (nv === undefined) return;
        if (nv === null) t.delete(r); else t.set(r, clone(nv));
      });
      if (after === undefined) ok = false;
    } catch (e) {
      console.error(e);
      if (e.code === 'unavailable' || e.code === 'failed-precondition' || !navigator.onLine) {
        /* つながっていないときは、ふつうの書き込みにして、つながったら送る（同じ曲を同時に直していたら、あとの方が残る） */
        before = cur; after = local === null ? null : clone(local);
        (local === null ? F.deleteDoc(this.ref(coll, id)) : F.setDoc(this.ref(coll, id), clone(local))).catch(() => { });
        toast('ネットにつながっていません。つながったら保存されます');
      } else { ok = false; toast(SAVE_ERR(e)); }
    } finally { this.pending--; touched(); }
    if (this.overlay[key] === o) { if (ok) { o.done = after === null ? null : clone(after); setTimeout(() => { if (this.overlay[key] === o) { delete this.overlay[key]; this.recompute(); } }, 4000); } else delete this.overlay[key]; }
    this.recompute();
    return ok ? { ok: true, before, after } : { ok: false };
  }
  async list(coll) { const qs = await F.getDocs(F.collection(this.fs, 'concerts', this.cid, coll)); const o = {}; qs.forEach(d => o[d.id] = d.data()); return o; }
  async batch(ops) {
    for (let i = 0; i < ops.length; i += 400) {
      const b = F.writeBatch(this.fs);
      for (const o of ops.slice(i, i + 400)) { const r = this.ref(o.coll, o.id); if (o.op === 'del') b.delete(r); else b.set(r, clone(o.v)); }
      await this.track(b.commit());
    }
  }
  setPresence(name) { F.setDoc(this.ref('presence', this.me), { name, at: Date.now() }).catch(() => { }); }
  leave() { try { F.deleteDoc(this.ref('presence', this.me)); } catch { } }
}

/* ---------- 見るだけのリンク ---------- */
/* リンクを開いた人の側。写しを読むだけで、書きこみは何もしない */
class ViewStore extends FireStore {
  constructor(conf) { super(conf); this.kind = 'V'; }
  async init() {
    await super.init(false);
    F.onSnapshot(F.doc(this.fs, 'concerts', this.cid), s => {
      const v = s.exists() ? s.data() : null, none = { meta: null, members: {}, pieces: {} }; let d = none;
      try { if (v?.ro && v.data) d = JSON.parse(v.data); } catch (e) { console.error(e); }
      this.off = !!v?.off; this.at = v?.at || 0; this.state = { loaded: true, ...none, ...d, comments: {}, presence: {} }; this.emit();
    }, e => { console.error(e); this.err = e.code === 'resource-exhausted' ? QUOTA : `つながりませんでした。ネットの接続を確かめて、開き直してください（${e.code || e.message}）`; this.emit(); });
  }
  async put() { } async patch() { } async del() { } async batch() { } async tx() { return { ok: false }; } async list() { return {}; }
  setPresence() { } leave() { }
}
const RO = () => store?.kind === 'V';
/* 見せてよい分だけの写し。下の名前・コメント・版・セトリの確定などは入れない。同じ名字の人の区別は、表示の字だけを入れる */
function viewData() {
  const s = S(), m = s.meta, nm = nameMap(), members = {};
  for (const [id, x] of Object.entries(s.members)) members[id] = { name: x.name || '', year: x.year ?? '', alias: nm[id].s, absent: !!x.absent, order: x.order ?? 0 };
  return stable({ meta: { title: m.title || '', date: m.date || '', same: !!m.same, ...(m.roles ? { roles: m.roles } : {}) }, members, pieces: s.pieces });
}
let viewT = 0, viewSent = null, viewW = null;
/* 写しを書く先。共有の公演では同じ保存先、この端末だけの公演では、写しだけを共有の保存先に置く */
async function viewDb() {
  if (store.kind === 'F') return store;
  if (!viewW) { const f = fbConf(); viewW = new FireStore({ c: '', p: f.p, k: f.k, e: f.e || '' }); await viewW.init(false); }
  return viewW;
}
const viewDoc = (w, id) => F.doc(w.fs, 'concerts', id);
const soon = p => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error('timeout')), 12000))]);
/* 変更のあと、少し待ってから写しを書きかえる（続けて直している間は 1 回にまとめる） */
function touched() { clearTimeout(viewT); viewT = setTimeout(() => pushView().catch(() => { }), 2000); }
async function pushView() {
  clearTimeout(viewT); viewT = 0;
  if (!store || RO() || !S().loaded || !S().meta?.view || !fbConf()) return;
  const data = viewData(); if (data === viewSent) return; viewSent = data;
  try { const w = await viewDb(); await soon(F.setDoc(viewDoc(w, S().meta.view), { ro: true, title: S().meta.title || '', at: Date.now(), data })); if (ui.viewErr) { ui.viewErr = false; render(); } }
  catch (e) { console.error(e); viewSent = null; ui.viewErr = true; render(); throw e; }
}
/* 開いたとき、写しが古いまま（前の人が閉じるのが早かったなど）なら直す */
async function checkView() {
  if (RO() || !S().meta?.view || !fbConf()) return;
  try { const w = await viewDb(), q = await F.getDoc(viewDoc(w, S().meta.view)); if (q.exists() && q.data().data === viewData()) viewSent = q.data().data; else await pushView(); } catch (e) { console.error(e); }
}
document.addEventListener('visibilitychange', () => { if (document.hidden && viewT) pushView().catch(() => { }); });
const viewURL = () => { const f = store.kind === 'F' ? store.conf : fbConf(); return location.origin + location.pathname + '#' + linkHash({ cid: S().meta.view, p: f.p, k: f.k, e: f.e }, 'v'); };
async function makeView() {
  if (!fbConf()) { await fbSetup(); if (!fbConf()) return; }
  if (!navigator.onLine) return toast('ネットにつながっていません。つながってから、もう一度押してください');
  const id = rid(22), r = await store.tx('meta', 'main', m => m && !m.view ? { ...m, view: id } : undefined);
  if (!r.ok && !S().meta?.view) return;
  render(); try { await pushView(); toast('見るだけのリンクを作りました'); } catch { toast('リンクの中身を送れませんでした。ネットの接続を確かめて「もう一度送る」を押してください'); }
}
async function stopView() {
  if (!await confirmBox('見るだけのリンクを止める', 'このリンクを開いても、座席表が見られなくなります。もう一度作ると、別のリンクになります。', '止める', true)) return;
  const id = S().meta?.view; if (!id) return;
  try { const w = await viewDb(); await soon(F.setDoc(viewDoc(w, id), { ro: true, off: true, title: '', at: Date.now(), data: '' })); } catch (e) { console.error(e); return toast('止められませんでした。ネットの接続を確かめて、もう一度押してください'); }
  viewSent = null; ui.viewErr = false; await store.tx('meta', 'main', m => { if (!m || m.view !== id) return; const { view, ...x } = m; return x; }); render(); toast('見るだけのリンクを止めました');
}
function viewPanelHTML() {
  const on = S().meta.view;
  return `<div class="panel" id="view"><h2>見るだけのリンク</h2>
    <p style="margin-top:0">部員に座席表を見せるためのリンクです。開いた人が自分の名前を選ぶと、自分の席・入る袖・運ぶ椅子だけが曲順に出ます。座席表・個人別・シミュレーションを見たり、PDF にしたりもできます。直すことはできません。</p>
    ${on ? `<pre style="white-space:pre-wrap;word-break:break-all">${esc(viewURL())}</pre>
      ${ui.viewErr ? '<p class="err">最新の座席表を送れていません。ネットの接続を確かめてください。<button class="btn sm" data-act="viewPush">もう一度送る</button></p>' : ''}
      <div class="acts2"><button class="btn pri" data-act="viewCopy">リンクをコピー</button><a class="btn" href="${esc(viewURL())}" target="_blank" rel="noopener">開いて確かめる</a><button class="btn dng" data-act="viewStop">リンクを止める</button></div>
      <p class="hint">座席表を直すと、数秒で見る人の画面も変わります。下の名前・コメント・版は、見る人には出ません。</p>`
      : `<p><button class="btn pri" data-act="viewMake">見るだけのリンクを作る</button></p>${store.kind === 'L' ? '<p class="hint">この公演はこの端末に保存したまま、見せる分の写しだけをネットに置きます。</p>' : ''}`}</div>`;
}

/* ---------- 画面の状態 ---------- */
let store = null;
/* セトリの入力の行。t＝曲名、u＝調弦、n＝人数、o＝調弦を手で入れる */
const newSlRow = () => ({ t: '', u: '', n: '', o: false }), newSlRows = () => [newSlRow(), newSlRow()];
const ui = {
  view: 'home', tab: LS.get('seat.tab', 'board'), side: 'roster', sideMin: false,
  addRows: [{ y: '', n: '', a: '' }, { y: '', n: '', a: '' }],
  me: '', act: null, mv: null, /* me＝1 人分のページを開いている部員、act＝選んでいる曲、mv＝席移動の表を選んでいるときの、次の曲の id */ sel: null, pick: null, multi: false, fit: true, search: '', open: {}, slRows: newSlRows(), pSort: '', draft: '', draftSeat: true, showRes: false, reply: null, replyDraft: '',
  sim: { t: 0, playing: false, speed: 2, order: 'seq', who: '', mode: 'both' },
};
const ME = { get name() { return LS.get('seat.name', ''); }, set name(v) { LS.set('seat.name', v); } };
const UNDO = { stack: [], redo: [] };

const S = () => store.state;
const roles = () => COLORS;
const roleId = id => !id || COLORS.some(c => c.id === id) ? id : (o => o ? nearColor(o.color) : '')((S().meta?.roles || []).concat(OLD_ROLES).find(r => r.id === id));
const roleOf = id => { const k = roleId(id); return COLORS.find(r => r.id === k) || null; };
/* その曲での、色のパート名。曲に入れていなければ、以前の設定の名前（色の名前でないもの）を使う */
const partName = (p, id) => p.parts?.[id] ?? ((S().meta?.roles || []).find(r => roleId(r.id) === id && !/^(濃い)?[青赤緑黄橙]$/.test(r.name))?.name || '');
const partOf = (p, r) => partName(p, r.id) || r.name;
const pieceList = () => Object.entries(S().pieces).map(([id, p]) => ({ ...p, id })).sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.id.localeCompare(b.id));
/* 休憩・MC などは曲と同じ並びに入れるが、番号も席も無い（'move' は以前の「席移動」のスライド） */
const isBreak = p => p?.kind === 'break' || p?.kind === 'move';
const songList = () => pieceList().filter(p => !isBreak(p));
const pieceNo = p => isBreak(p) ? '' : songList().findIndex(x => x.id === p.id) + 1 + '.';
const pieceName = p => pieceNo(p) + (p.title || (isBreak(p) ? (p.kind === 'move' ? '席移動' : '休憩') : '（曲名なし）'));
const DIR = { L: '左（上手）', R: '右（下手）' };
const memberList = () => Object.entries(S().members).map(([id, m]) => ({ ...m, id })).sort((a, b) => yearNum(a.year) - yearNum(b.year) || (a.order ?? 0) - (b.order ?? 0) || String(a.name).localeCompare(String(b.name), 'ja'));
/* 表示する名前。同じ名字の人は期で、期も同じなら下の名前の頭の字で区別する（小林(12)・山崎(琴)）。「区別」を入れた人はそれを使う */
function nameMap() {
  const ms = memberList(), by = {};
  for (const m of ms) (by[m.name] ||= []).push(m);
  const o = {};
  for (const m of ms) {
    const same = by[m.name]; let s = '';
    if (m.alias) s = m.alias;
    else if (same.length > 1) {
      const sy = same.filter(x => String(x.year ?? '') === String(m.year ?? ''));
      if (sy.length === 1 && m.year) s = m.year;
      else if (m.given) {
        const gs = Array.from(m.given), head = (x, k) => Array.from(x.given || '').slice(0, k).join('');
        let k = 1; while (k < gs.length && sy.some(x => x.id !== m.id && head(x, k) === gs.slice(0, k).join(''))) k++;
        s = gs.slice(0, k).join('');
      } else s = m.year ?? '';
    }
    o[m.id] = { n: m.name || '（名前なし）', s: String(s || ''), full: (m.name || '') + (s ? `(${s})` : '') };
  }
  return o;
}
const allSeats = p => (p?.rows || []).flatMap((r, ri) => (r.seats || []).map((s, ci) => ({ s, ri, ci })));
function findSeat(p, sid) { for (const [ri, r] of (p?.rows || []).entries()) { const ci = (r.seats || []).findIndex(s => s.id === sid); if (ci >= 0) return { ri, ci, s: r.seats[ci], row: r }; } return null; }
const seatOfMember = (p, mid) => allSeats(p).find(x => x.s.m === mid) || null;
const newSeat = (r = null) => ({ id: rid(6), m: null, r, star: false, label: '' });
/* 一つ前の曲（休憩などは飛ばす） */
const prevPiece = pid => { const l = songList(), i = l.findIndex(p => p.id === pid); return i > 0 ? l[i - 1] : null; };

/* ---------- 変更（すべてここを通す。元に戻せるように前後を覚える） ---------- */
async function commit(coll, id, fn, keep = true) {
  const r = await store.tx(coll, id, fn);
  if (r.ok && keep) { UNDO.stack.push([{ coll, id, before: r.before, after: r.after }]); if (UNDO.stack.length > 150) UNDO.stack.shift(); UNDO.redo = []; render(); }
  return r;
}
async function commitMany(list) {
  const rs = await Promise.all(list.map(([coll, id, fn]) => store.tx(coll, id, fn).then(r => ({ ...r, coll, id }))));
  const ok = rs.filter(r => r.ok).map(r => ({ coll: r.coll, id: r.id, before: r.before, after: r.after }));
  if (ok.length) { UNDO.stack.push(ok); UNDO.redo = []; render(); }
  return rs;
}
async function undoRedo(isUndo) {
  const from = isUndo ? UNDO.stack : UNDO.redo, to = isUndo ? UNDO.redo : UNDO.stack, g = from.pop();
  if (!g) return;
  const rs = await Promise.all([...g].reverse().map(e => store.tx(e.coll, e.id, cur => stable(cur) === stable(isUndo ? e.after : e.before) ? (isUndo ? e.before : e.after) : undefined)));
  if (rs.every(r => r.ok)) { to.push(g); toast(isUndo ? '元に戻しました' : 'やり直しました', 1400); }
  else toast('ほかの人が同じところを変えたので、' + (isUndo ? '元に戻せませんでした' : 'やり直せませんでした'));
  render();
}
const pieceTx = (pid, fn) => commit('pieces', pid, p => { if (!p) return; const r = fn(p); return r === undefined ? p : r || undefined; });

/* ---------- 座席の増減なし（どの曲も、席がいちばん多い曲と同じ並びにする。椅子は動かない） ---------- */
const sameOn = () => !!S().meta?.same;
/* 本当に全部の曲がそろっているか。そろっている間は、席移動の表やシミュレーションの席移動を出さない */
const noMoves = () => { const l = songList(); return sameOn() && l.every(p => sameShape(p, l[0])); };
/* 新しい席の id。やり直しで何度呼ばれても、同じ席には同じ id を返す */
const idMaker = () => { const o = {}; return k => o[k] ??= rid(6); };
const fitOp = (pid, shape) => { const id = idMaker(); return ['pieces', pid, p => p ? fitTo(p, shape, id).p : undefined]; };
/* 椅子の並びが変わる変更。増減なしのときは、ほかの曲にも同じ変更をする。やめたとき・できなかったときは false */
async function chairTx(pid, fn) {
  const A = sameOn() && clone(S().pieces[pid]), B2 = clone(A); if (!A || fn(B2) === false || sameShape(A, B2)) return (await pieceTx(pid, fn)).ok;
  const rest = songList().filter(p => p.id !== pid).map(p => ({ p, id: idMaker() })), out = rest.map(({ p, id }) => ({ p, n: follow(clone(p), A, B2, id).lost })).filter(x => x.n);
  if (out.length && !await confirmBox('全部の曲の席が変わります', `「座席の増減なし」なので、ほかの曲の同じ席もなくなります。次の曲では、そこに座っている人が外れます。<br><b>${out.map(x => `${esc(pieceName(x.p))}（${x.n}人）`).join('、')}</b>`, '変える', true)) return false;
  const rs = await commitMany([['pieces', pid, p => p && fn(p) !== false ? p : undefined], ...rest.map(({ p, id }) => ['pieces', p.id, q => q ? follow(q, A, B2, id).p : undefined])]);
  if (!rs.every(x => x.ok)) toast('変えられなかった曲があります。ネットの接続を確かめてください');
  return rs[0].ok;
}
/* 席がいちばん多い曲に、ほかの曲をそろえる変更の一覧。add＝これから足す曲のデータ（その場で並びをそろえる） */
function evenOps(add = []) {
  const l = songList(), ref = biggest([...l, ...add]); if (!ref || !chairCount(ref)) return [];
  const sh = shapeOf(ref); for (const v of add) fitTo(v, sh, idMaker());
  return l.filter(p => !sameShape(p, ref)).map(p => fitOp(p.id, sh));
}
async function setSame(on) {
  if (on === sameOn() && (!on || noMoves())) return;
  if (on !== sameOn() && songList().length && !await confirmBox('座席の増減を変える', on ? '「増減なし」にすると、全部の曲が、席のいちばん多い曲と同じ並びに変わり、席移動の表がなくなります。今の並びは「版」に残します。' : '「増減あり」にすると、曲ごとに席の数を変えられるようになります。今の並びはそのまま残ります。', '変える', true)) return;
  const l = songList(), ref = biggest(l), ops = on ? evenOps() : [];
  if (ops.length) saveSnap('「増減なし」にする前', true).catch(() => { }); /* 曲ごとの並びに、あとからでも戻せるように */
  const rs = await commitMany([...ops, ['meta', 'main', m => m && { ...m, same: on }]]); ui.mv = null; ui.sel = null; render();
  if (!rs.every(x => x.ok)) return toast('変えられなかった曲があります。ネットの接続を確かめてください');
  toast(!on ? '「増減あり」にしました。曲ごとに席の数を変えられます' : ops.length ? `全部の曲を「${pieceName(ref)}」と同じ${chairCount(ref)}席にそろえました。前の並びは「版」に残してあります` : '「増減なし」にしました');
}
function sameHTML() {
  const on = sameOn(), l = songList(), ref = biggest(l), bad = on && !noMoves(), name = v => v ? '増減なし' : '増減あり';
  /* 作るときに決めるもの。曲ができたあとは、決めた内容だけを見せる（変えるのは、たたんだ中から確かめたうえで） */
  const fixed = l.length > 0;
  return `<div class="fld same">${fixed ? `<p class="fixd"><b>${name(on)}</b><span class="badge">作成のときに決定</span></p>` : `<div class="segm" role="group" aria-label="曲ごとの座席の増減">${[0, 1].map(v => `<button data-act="same" data-v="${v}" class="${+on === v ? 'on' : ''}" aria-pressed="${+on === v}">${name(v)}</button>`).join('')}</div>`}
    <p class="hint">${on ? `どの曲も、席がいちばん多い曲と同じ並びにします${ref && chairCount(ref) ? `（今は${chairCount(ref)}席）` : ''}。椅子は動かさないので、席移動はありません。使わない席は空席になります。` : '曲ごとに席の数を決めます。数が変わる所には、席移動の表ができます。'}${fixed ? '' : '<b>曲を作ったあとは基本的に変えられないので、先に決めてください。</b>'}</p>
    ${fixed ? `<details data-open="same" ${ui.open.same ? 'open' : ''}><summary>どうしても変えるとき</summary><p class="hint" style="margin:4px 0 8px">${on ? '曲ごとの席の数を、また別々に決められるようにします。' : '全部の曲の席の並びが変わります。'}</p><button class="btn sm dng" data-act="same" data-v="${on ? 0 : 1}">「${name(!on)}」に変える</button></details>` : ''}
    ${bad ? `<p class="warnt">席の並びがそろっていない曲があります。 <button class="btn sm" data-act="same" data-v="1">そろえ直す</button></p>` : ''}</div>`;
}

/* 座席の操作（曲のデータを受け取って直す。何度呼ばれても同じ結果になるように書く） */
const OP = {
  place: (sid, mid) => p => {
    const t = findSeat(p, sid); if (!t) return false;
    if (t.s.m === mid) return false;
    const prev = seatOfMember(p, mid), occ = t.s.m;
    t.s.m = mid; t.s.gap = false; if (prev) prev.s.m = occ ?? null;
  },
  clear: sids => p => { let c = 0; for (const sid of sids) { const t = findSeat(p, sid); if (t?.s.m) { t.s.m = null; c++; } } if (!c) return false; },
  role: (sids, r) => p => { for (const sid of sids) { const t = findSeat(p, sid); if (t) t.s.r = r; } },
  star: (sids, on) => p => { for (const sid of sids) { const t = findSeat(p, sid); if (t) t.s.star = on; } },
  gap: (sids, on) => p => { for (const sid of sids) { const t = findSeat(p, sid); if (t) { t.s.gap = on; if (on) { t.s.m = null; t.s.star = false; } } } },
  label: (sid, text) => p => { const t = findSeat(p, sid); if (!t) return false; t.s.label = text; },
  insert: (sid, side, nid) => p => { const t = findSeat(p, sid); if (!t) return false; t.row.seats.splice(t.ci + (side > 0 ? 1 : 0), 0, { ...newSeat(t.s.r), id: nid }); },
  remove: sids => p => {
    for (const r of p.rows) r.seats = r.seats.filter(s => !sids.includes(s.id));
    p.groups = (p.groups || []).map(g => ({ ...g, seats: g.seats.filter(x => !sids.includes(x)) })).filter(g => g.seats.length);
  },
  rowShift: (ri, d) => p => { const r = p.rows[ri]; if (!r) return false; r.off = d === 0 ? 0 : (r.off || 0) + d; },
  rowAddSeat: (ri, atStart, nid) => p => { const r = p.rows[ri]; if (!r) return false; const ref = atStart ? r.seats[0] : r.seats[r.seats.length - 1]; const s = { ...newSeat(ref?.r ?? null), id: nid }; atStart ? r.seats.unshift(s) : r.seats.push(s); },
  rowAdd: (ri, below, ids) => p => { const ref = p.rows[ri] || p.rows[p.rows.length - 1]; const n = ids.length; p.rows.splice(below ? ri + 1 : ri, 0, { off: ref?.off || 0, in: ref?.in || '', out: ref?.out || '', seats: ids.slice(0, n).map((id, i) => ({ ...newSeat(ref?.seats?.[i]?.r ?? null), id })) }); },
  rowDel: ri => p => { const r = p.rows[ri]; if (!r) return false; const ids = r.seats.map(s => s.id); p.rows.splice(ri, 1); p.groups = (p.groups || []).map(g => ({ ...g, seats: g.seats.filter(x => !ids.includes(x)) })).filter(g => g.seats.length); },
  group: g => p => { (p.groups ||= []).push(g); },
  groupEdit: (gid, v) => p => { const g = (p.groups || []).find(g => g.id === gid); if (!g) return false; Object.assign(g, v); },
  flow: (list, ord, more = {}) => p => {
    let c = 0; const set = (o, k, v) => { if ((o[k] || '') !== v) { o[k] = v; c++; } };
    list.forEach((v, ri) => { const r = p.rows[ri]; if (r) { set(r, 'in', v.in); set(r, 'out', v.out); } });
    if (ord) for (const K of ['In', 'Out']) { set(p, 'ord' + K, ord[K]); if (ord[K] === 'row') ord['n' + K].forEach((n, ri) => { if (p.rows[ri]) set(p.rows[ri], 'n' + K, n); }); }
    for (const k in more) set(p, k, more[k]);
    if (!c) return false;
  },
  groupDel: gid => p => { p.groups = (p.groups || []).filter(g => g.id !== gid); },
  meta: v => p => { Object.assign(p, v); },
  refit: (ns, ids) => p => {
    const N = ns.reduce((a, b) => a + b, 0), old = p.rows; let l = old.flatMap(r => r.seats).filter(s => !s.gap);
    for (let i = l.length - 1; i >= 0 && l.length > N; i--) if (!l[i].m) l.splice(i, 1);
    l = l.slice(0, N); while (l.length < N) l.push({ ...newSeat(), id: ids[l.length] });
    p.rows = ns.map((n, ri) => { const { seats, off, ...r } = old[ri] || old[old.length - 1] || {}; return { ...r, off: 0, seats: l.splice(0, n) }; });
    const has = new Set(p.rows.flatMap(r => r.seats.map(s => s.id))); p.groups = (p.groups || []).map(g => ({ ...g, seats: g.seats.filter(x => has.has(x)) })).filter(g => g.seats.length);
  },
  crew: v => p => { const c = { ...p.crew }; for (const k in v) v[k] ? c[k] = v[k] : delete c[k]; p.crew = c; },
};

function makeRows(pattern, split) {
  const ns = String(pattern || '').split(/[^\d]+/).map(Number).filter(n => n > 0 && n <= 40).slice(0, 12);
  return (ns.length ? ns : [8]).map(n => ({ off: 0, seats: Array.from({ length: n }, (_, i) => newSeat(split ? (i < Math.ceil(n / 2) ? 'b' : 'r') : null)) }));
}
function cloneLayout(src, withMembers) {
  const map = {};
  const rows = (src.rows || []).map(r => ({ off: r.off || 0, in: r.in || '', out: r.out || '', ...(r.nIn ? { nIn: r.nIn } : {}), ...(r.nOut ? { nOut: r.nOut } : {}), seats: r.seats.map(s => { const id = rid(6); map[s.id] = id; return { ...s, id, m: withMembers ? s.m : null }; }) }));
  const groups = (src.groups || []).map(g => ({ ...g, id: rid(6), seats: g.seats.map(x => map[x]).filter(Boolean) }));
  return { rows, groups, ordIn: src.ordIn || '', ordOut: src.ordOut || '', sit: src.sit || '', stand: src.stand || '', ...(src.parts ? { parts: { ...src.parts } } : {}) };
}

/* ---------- 起動 ---------- */
const app = $('#app');
function parseHash() { const o = {}; for (const kv of location.hash.replace(/^#/, '').split('&')) { const [k, v] = kv.split('='); if (k) o[k] = decodeURIComponent(v || ''); } return o; }
/* 共有の保存先。config.js に入れてあればそれを使い、なければこの端末で設定したものを使う */
const fbConf = () => SHARED || LS.get('seat.fb', null);
/* 公演を開くリンクの # から後ろ。config.js の保存先なら、公演の ID だけで足りる */
const linkHash = ({ cid, p, k, e }, kind = 'c') => SHARED && p === SHARED.p ? `${kind}=${cid}` : `${kind}=${cid}&p=${encodeURIComponent(p)}&k=${encodeURIComponent(k)}${e ? '&e=' + encodeURIComponent(e) : ''}`;
function shareURL(c = store) { return location.origin + location.pathname + '#' + linkHash({ ...c.conf, cid: c.cid }); }
function remember() {
  const m = S().meta; if (!m || RO()) return;
  const list = LS.get('seat.recent', []).filter(r => r.cid !== store.cid);
  list.unshift({ cid: store.cid, kind: store.kind, title: m.title || '（名前なし）', date: m.date || '', at: Date.now(), ...(store.kind === 'F' ? { p: store.conf.p, k: store.conf.k, e: store.conf.e || '' } : {}) });
  LS.set('seat.recent', list.slice(0, 40));
}
addEventListener('hashchange', () => location.reload());

async function boot() {
  const h = parseHash(); if ((h.c || h.v) && !h.p && SHARED) Object.assign(h, SHARED);
  if (h.v && h.p) {
    store = new ViewStore({ c: h.v, p: h.p, k: h.k || '', e: h.e || '' }); ui.view = 'concert';
    ui.me = h.m || LS.get('seat.me.' + h.v, ''); ui.tab = h.m ? 'my' : LS.get('seat.vtab', 'my');
    try { await store.init(); } catch (e) { console.error(e); store.err = 'つながりませんでした。ネットの接続を確かめて、開き直してください'; }
    addEventListener('online', render); addEventListener('offline', render);
  } else if (h.c && h.p) {
    store = new FireStore({ c: h.c, p: h.p, k: h.k || '', e: h.e || '' });
    if (!fbConf()) LS.set('seat.fb', { p: h.p, k: h.k || '', ...(h.e ? { e: h.e } : {}) });
    try { await store.init(); } catch (e) { console.error(e); app.innerHTML = `<div class="page"><div class="panel"><h2>開けませんでした</h2><p class="err">${esc(e.message)}</p><a href="./">公演の一覧へ</a></div></div>`; return; }
    ui.view = 'concert';
    setInterval(() => ME.name && store.setPresence(ME.name), 30000);
    addEventListener('pagehide', () => store.leave());
    addEventListener('online', render); addEventListener('offline', render);
  } else if (h.l) { store = new LocalStore(h.l); ui.view = 'concert'; }
  else ui.view = 'home';
  let named = false, remembered = '', checked = false;
  store?.on(() => {
    /* 見るだけのリンクの ID を、編集用のリンクの形で開いたときも、見るだけにする */
    if (store.kind === 'F' && S().meta?.ro) { location.hash = linkHash({ ...store.conf, cid: store.cid }, 'v'); return; }
    render();
    if (S().loaded && S().meta) {
      if (!checked) { checked = true; checkView(); }
      const key = S().meta.title + '|' + S().meta.date; if (key !== remembered) { remembered = key; remember(); }
      if (!named && store.kind === 'F') { named = true; if (!ME.name) askName(); else store.setPresence(ME.name); }
    }
  });
  render(); if (store?.kind === 'L' && S().meta) { checked = true; checkView(); }
}

async function askName(force) {
  const v = await modal('あなたの名前', `<p class="hint" style="margin-top:0">コメントや「今開いている人」の表示に使います（この端末に覚えます）。</p><label class="fld"><span>名前</span><input id="mName" value="${esc(ME.name)}" maxlength="20" placeholder="例：杉山"></label>`, [{ t: force ? 'キャンセル' : 'あとで', v: null }, { t: '名前を決める', v: 'ok', pri: true }], { focus: '#mName', read: () => $('#mName').value.trim() });
  if (v && v !== 'ok' && typeof v === 'string') { ME.name = v; store?.setPresence(v); render(); return v; }
  return ME.name;
}

/* ---------- 描画 ---------- */
let rafOn = false, deferred = false;
function render() { if (rafOn) return; rafOn = true; requestAnimationFrame(() => { rafOn = false; draw(); }); }
document.addEventListener('focusout', () => { if (deferred) { deferred = false; setTimeout(render, 0); } });
function draw() {
  const ae = document.activeElement;
  if (ae && app.contains(ae) && ae.dataset.defer != null) { deferred = true; return; }
  if (drag?.started) { deferred = true; return; }
  const fk = ae && app.contains(ae) ? ae.dataset.fk : null, ss = ae?.selectionStart, se = ae?.selectionEnd;
  const ks = $$('[data-ks]', app).map(e => [e.dataset.ks, e.scrollTop, e.scrollLeft]), at = fk ? null : focusKey(ae);
  app.innerHTML = ui.view === 'home' ? homeHTML() : concertHTML();
  if (fk) { const e = $(`[data-fk="${fk}"]`, app); if (e) { e.focus(); try { e.setSelectionRange(ss, se); } catch { } } }
  const top = $('.top', app); if (top) document.documentElement.style.setProperty('--topH', top.offsetHeight + 'px');
  fitBoards(); fitMoves(); simMount();
  for (const [k, t, l] of ks) { const e = $(`[data-ks="${k}"]`, app); if (e) { e.scrollTop = t; e.scrollLeft = l; } }
  const tab = $('.tabs .on', app); if (tab) { const box = tab.parentElement; if (tab.offsetLeft < box.scrollLeft) box.scrollLeft = tab.offsetLeft - 24; else if (tab.offsetLeft + tab.offsetWidth > box.scrollLeft + box.clientWidth) box.scrollLeft = tab.offsetLeft + tab.offsetWidth - box.clientWidth + 24; }
  if (at) { const list = $$(at.sel, app); (list.find(e => !e.disabled) || (ui.sel && at.insp ? $(`[data-seat="${[...ui.sel.sids][0]}"]`, app) : null))?.focus({ preventScroll: true }); }
  if (showSel) { showSel = false; const a = ui.sel && $(`[data-seat="${[...ui.sel.sids].at(-1)}"]`, app)?.getBoundingClientRect(), b = $('.insp', app)?.getBoundingClientRect(); if (a && b && a.bottom > b.top - 8 && a.left < b.right && a.right > b.left) scrollBy(0, a.bottom - b.top + 16); }
  if (focusNext) { const e = $(focusNext, app); focusNext = null; e?.focus({ preventScroll: true }); if (e) glide(e, 'nearest'); }
}
/* 描き直すと部品が入れ替わるので、選んでいた部品を探す手がかりを作る */
let focusNext = null, showSel = false;
function focusKey(e) {
  if (!e || !app.contains(e) || !(e.dataset.act || e.dataset.seat)) return null;
  const keys = e.dataset.seat ? ['seat'] : ['act', 'v', 'p', 'r', 'g'];
  return { sel: keys.filter(k => e.dataset[k] != null).map(k => `[data-${k}="${CSS.escape(e.dataset[k])}"]`).join(''), insp: !!e.closest('.insp') };
}
/* 座席表と席移動の表の、縮め方と中央の線の位置。席移動の表の左端に段の欄（幅 box）を置き、椅子に重ならないようにする。
   余裕がなければ、座席表も表もいっしょに右へ寄せて縮めるので、席の位置と中央の線はいつもそろう。cw＝枠の幅（px）、half＝表の椅子の、中央から端まで */
function boardGeo(cw) {
  const e = $('.pieces', app), half = +e?.dataset.half, W = +e?.dataset.w; if (!half || !cw) return null;
  const box = Math.round(Math.max(62, Math.min(158, cw * .15))), nar = box < 100, C = box + (nar ? 9 : 20), R = W / 2 - FLOW_IN; /* C＝椅子を置いてはいけない左の幅 */
  const sc = Math.min(1, cw / W, (cw - C) / (half + R)), cx = Math.max(cw / 2, C + half * sc);
  return { sc, cx, box, nar, W };
}
function fitBoards(root = app) {
  for (const bw of $$('.bw', root)) {
    const b = bw.firstElementChild, w = +b.dataset.w, h = +b.dataset.h, cw = bw.clientWidth, big = !ui.fit && root === app, geo = !big && b.dataset.board ? boardGeo(cw) : null;
    bw.classList.toggle('geo', !!geo);
    if (big) { bw.classList.add('scroll'); b.style.transform = ''; bw.style.height = ''; b.classList.remove('tiny'); continue; }
    const sc = geo ? geo.sc : Math.min(1, cw / w), left = geo ? geo.cx - w * sc / 2 : 0;
    b.classList.toggle('tiny', root === app && sc < .75);
    b.style.transform = sc < 1 ? `scale(${sc})` : ''; b.style.marginLeft = geo ? left + 'px' : sc < 1 ? '0' : 'auto';
    if (geo) { b.style.setProperty('--ll', -left / sc + 'px'); b.style.setProperty('--lw', cw / sc + 'px'); } /* 段の線は、枠の端から端まで引く */
    bw.style.height = Math.ceil(h * sc) + 'px';
  }
}
/* 席移動の表を、座席表と同じ縮め方・同じ中央の線に合わせる */
function fitMoves() {
  for (const e of $$('.mrows', app)) {
    const g = boardGeo(e.clientWidth); if (!g) continue; /* 閉じている表は、開いたときに合わせる */
    e.classList.toggle('nar', g.nar); for (const [k, v] of [['box', g.box], ['cx', g.cx], ['msw', g.W * g.sc]]) e.style.setProperty('--' + k, v + 'px');
  }
  const bw = $('.pieces .bw.geo', app); $('.pieces', app)?.style.setProperty('--shift', (bw ? boardGeo(bw.clientWidth).cx - bw.clientWidth / 2 : 0) + 'px');
}
addEventListener('resize', () => { fitBoards(); fitMoves(); });

function statusHTML() {
  if (!store) return '';
  const tag = (k, short, t, cls = '') => `<span class="status ${cls}" title="${esc(t)}">${ic(k)}<span class="tx"> ${short}</span></span>`;
  if (store.kind === 'L') return tag('save', 'この端末に保存', 'この端末だけに保存しています');
  const st = store.status;
  if (RO()) return st === 'off' ? tag('off', 'オフライン', 'ネットにつながると、最新の座席表になります', 'off') : `<span class="badge sh ro" title="${store.at ? esc(fmtTime(store.at)) + ' に更新' : ''}">見るだけ</span>`;
  return st === 'err' ? tag('warn', '接続エラー', store.err, 'off') : st === 'off' ? tag('off', 'オフライン', 'ネットにつながると保存されます', 'off') : st === 'saving' ? tag('wait', '保存中', '保存しています') : tag('check', '保存済み', '保存済み');
}
function presenceHTML() {
  const now = Date.now(), ps = Object.entries(S().presence || {}).filter(([id, p]) => now - (p.at || 0) < 75000 && id !== store.me);
  const names = [...new Set(ps.map(([, p]) => p.name).filter(Boolean))];
  if (!names.length) return '';
  return `<span class="who" title="今開いている人：${esc(names.join('、'))}">${names.slice(0, 5).map(n => `<span style="background:${nameColor(n)}">${esc([...n][0])}</span>`).join('')}${names.length > 5 ? `<span style="background:#666">+${names.length - 5}</span>` : ''}</span>`;
}

const fitBtn = () => `<button class="btn sm" data-act="fit">${ui.fit ? ic('zoom') + ' 大きく表示' : ic('fit') + ' 幅に合わせる'}</button>`;
const VIEW_TABS = ['my', 'board', 'person', 'sim'];
function concertHTML() {
  const s = S();
  if (store.kind !== 'L' && store.err && !s.loaded) return `<div class="page"><div class="panel"><h2>開けませんでした</h2><p class="err">${esc(store.err)}</p>${RO() ? '' : '<a href="./">公演の一覧へ</a>'}</div></div>`;
  if (!s.loaded) return '<p class="loading">読み込み中…</p>';
  if (!s.meta && RO()) return `<div class="page"><div class="panel"><h2>${store.off ? 'このリンクは止められています' : '座席表が見つかりませんでした'}</h2><p style="margin-bottom:0">${store.off ? '新しいリンクがないか、リンクを送ってくれた人に聞いてください。' : 'リンクが途中で切れていないか確かめてください。'}</p></div></div>`;
  if (!s.meta) return `<div class="page"><div class="panel"><h2>この公演は見つかりませんでした</h2><p>リンクが正しいか確かめてください。</p><a href="./">公演の一覧へ</a></div></div>`;
  if (ui.tab === 'setlist') ui.tab = 'settings'; /* 以前のセトリのタブ */
  const tabs = [['my', '自分の出番'], ['board', '座席表'], ['members', '部員'], ['person', '個人別'], ['sim', 'シミュレーション'], ['check', '点検'], ['versions', '版'], ['settings', '設定']].filter(([k]) => RO() ? VIEW_TABS.includes(k) : k !== 'my');
  if (!tabs.some(([k]) => k === ui.tab)) ui.tab = 'board';
  if (setupOn()) return setupHTML();
  const bad = RO() ? 0 : checks().filter(g => g.lv === 'fix').reduce((a, g) => a + g.l.length, 0);
  const body = ui.tab === 'my' ? meTab() : ui.tab === 'check' ? checkHTML() : ui.tab === 'members' ? membersHTML() : ui.tab === 'person' ? personHTML() : ui.tab === 'sim' ? simHTML() : ui.tab === 'versions' ? versionsHTML() : ui.tab === 'settings' ? settingsHTML() : boardTabHTML();
  return `<header class="top">
    ${RO() ? '' : `<a class="btn sm" href="./" title="公演の一覧" aria-label="公演の一覧へ">${ic('back')}<span class="hm"> 一覧</span></a>`}
    <h1 class="ttl" title="${esc(s.meta.title || '')}">${esc(s.meta.title || '（名前なし）')}</h1>
    ${presenceHTML()}${statusHTML()}
    ${RO() ? '' : `<button class="btn sm" data-act="undo" title="元に戻す（Ctrl+Z）" aria-label="元に戻す" ${UNDO.stack.length ? '' : 'disabled'}>${ic('undo')}<span class="hm"> 戻す</span></button>
    <button class="btn sm" data-act="redo" title="やり直す（Ctrl+Shift+Z）" aria-label="やり直す" ${UNDO.redo.length ? '' : 'disabled'}>${ic('redo')}</button>`}
    ${ui.tab === 'board' || ui.tab === 'sim' ? `<span class="hm">${fitBtn()}</span>` : ''}
    <button class="btn sm" data-act="pdf">PDF</button>
  </header>
  <nav class="tabs" aria-label="画面の切り替え">${tabs.map(([k, t]) => `<button data-act="tab" data-v="${k}" class="${ui.tab === k ? 'on' : ''}" ${ui.tab === k ? 'aria-current="page"' : ''}>${t}${k === 'check' && bad ? `<span class="tbn" title="直すところ">${bad}</span>` : ''}</button>`).join('')}</nav>
  ${body}`;
}

/* --- 座席表タブ --- */
function boardTabHTML() {
  const ps = pieceList(), songs = songList();
  if (ui.act && !songs.some(p => p.id === ui.act)) ui.act = null;
  if (!ui.act && songs.length) ui.act = songs[0].id;
  if (ui.sel && !S().pieces[ui.sel.pid]) ui.sel = null;
  const nm = nameMap();
  if (ui.mv && (ui.open['mv-' + ui.mv] === false || !prevPiece(ui.mv) || noMoves())) ui.mv = null;
  /* 盤面の幅を全部の曲と席移動の表でそろえる。中央の線と席の位置が、上から下まで同じ所に来る */
  const W = Math.max(0, ...songs.map((p, i) => Math.max(layoutOf(p).w, i ? 2 * planHalf(planOf(songs[i - 1], p)) : 0)));
  let prev = null; const still = noMoves(), half = still ? 0 : Math.max(0, ...songs.map((p, i) => i ? planHalf(planOf(songs[i - 1], p)) : 0)), size = `data-w="${W}" data-half="${half}"`;
  const cards = ps.map(p => { if (isBreak(p)) return breakHTML(p); const h = (prev && !still ? moveTableHTML(prev, p, nm, W) : '') + pieceCardHTML(p, nm, W); prev = p; return h; }).join('');
  if (RO()) return `<div class="layout view"><div class="pieces" ${size}>${songs.length ? cards : '<div class="empty-hint"><p>まだ曲がありません。</p></div>'}</div></div>`;
  const empty = !songs.length ? `<div class="empty-hint">${memberList().length ? '' : '<p>はじめに「部員」タブで部員を登録すると、曲の座席に並べられます。</p><p><button class="btn" data-act="tab" data-v="members">部員を登録する</button></p>'}<p>まだ曲がありません。セトリを入れると、曲の数だけ座席表ができます。</p><p><button class="btn" data-act="goSetlist">セトリを入力する</button></p></div>` : '';
  return `<div class="layout ${ui.sideMin ? 'sidemin' : ''}">
    <div class="pieces" ${size}>${empty}${cards}<div class="addp"><button class="btn pri" data-act="addPiece">＋ 曲を追加</button></div></div>
    ${sideHTML(nm)}
  </div>${inspectorHTML(nm)}${pickbarHTML(nm)}`;
}

/* 席の横の位置（中央から）。段・番号も一緒に返す */
function seatPos(p) {
  const pos = {};
  (p.rows || []).forEach((r, ri) => r.seats.forEach((s, ci) => { pos[s.id] = { x: (ci - (r.seats.length - 1) / 2) * PITCH + (r.off || 0) * PITCH / 2, y: ri * ROW_H, ri, ci }; }));
  return pos;
}
function layoutOf(p) {
  const pos = seatPos(p), flow = p.ordIn || p.ordOut || (p.rows || []).some(r => r.in || r.out); let half = SEAT_W, nR = Math.max(1, (p.rows || []).length);
  for (const q of Object.values(pos)) half = Math.max(half, Math.abs(q.x) + SEAT_W / 2);
  const w = Math.ceil(2 * half + 2 * (PADX + (flow ? FLOW_W : 0))), h = TOP + nR * ROW_H - 12 + BOTTOM;
  for (const k in pos) { pos[k].l = pos[k].x - SEAT_W / 2 + w / 2; pos[k].t = TOP + pos[k].y + LABEL_H; }
  return { pos, w, h };
}

function pieceStats(p) {
  const seats = allSeats(p).filter(x => !x.s.gap), rowsN = (p.rows || []).map(r => r.seats.filter(s => !s.gap).length), filled = seats.filter(x => x.s.m).length;
  const byRole = {}; for (const x of seats) { const k = roleId(x.s.r); if (k) byRole[k] = (byRole[k] || 0) + 1; }
  const cnt = {}; for (const x of seats) if (x.s.m) cnt[x.s.m] = (cnt[x.s.m] || 0) + 1;
  const dup = new Set(Object.keys(cnt).filter(k => cnt[k] > 1));
  const absent = seats.filter(x => x.s.m && S().members[x.s.m]?.absent).length;
  const gone = seats.filter(x => x.s.m && !S().members[x.s.m]).length;
  return { total: seats.length, rowsN, filled, byRole, dup, absent, gone };
}

/* 段の両端に出す入場・退場の印。①②は段の順番（同じ番号はいっしょ）。方向が未定でも、順番を決めてあれば右側に出す */
function flowHTML(p, ri, top, w, opt) {
  const r = p.rows[ri]; if (!r.seats.length || idleRow(p, ri)) return '';
  const no = K => `<b>${String.fromCodePoint(0x245f + Math.min(20, rowNums(p, K, true)[ri]))}</b>`;
  const f = side => {
    const has = (k, K) => r[k] === side || (side === 'R' && !r[k] && p['ord' + K]);
    return (has('in', 'In') ? `<span class="i">${no('In')}${!r.in ? '入' : side === 'L' ? '入→' : '←入'}</span>` : '') + (has('out', 'Out') ? `<span class="o">${no('Out')}${!r.out ? '退' : side === 'L' ? '←退' : '退→'}</span>` : '');
  };
  const a = f('L'), b = f('R');
  /* 印を押しても、方向と順番を変えられる */
  const box = (left, x) => x ? opt.print ? `<div class="flow" style="left:${left}px;top:${top}px">${x}</div>` : `<button class="flow" data-act="flow" data-p="${p.id}" style="left:${left}px;top:${top}px" title="入退場の方向・順番を変える" aria-label="${ri + 1}段目の入退場の方向・順番を変える">${x}</button>` : '';
  return box(opt.print ? 4 : 27, a) + box(w - FLOW_W - FLOW_IN, b);
}

function openComments(pid) { return Object.values(S().comments).filter(c => c.piece === pid && !c.parent && !c.resolved); }

/* 名前の長さに合わせた字の大きさ。t2・t3 は、スマホで盤面を縮めたときに名前を大きくするのに使う */
const sizeCls = (text, sub) => { const n = [...text].length; return (n >= 5 ? 'xs' : n === 4 ? 'sm' : n === 3 ? 't3' : 't2') + (sub ? ' two' : ''); };
/* 段と段の境目の薄い横線。n＝段の数、top＝1段目の上の位置 */
const rowLines = (n, left, width, top = TOP) => Array.from({ length: Math.max(0, n - 1) }, (_, i) => `<div class="rline" style="left:${left}px;width:${width}px;top:${lineY(i + 1, top)}px"></div>`).join('');
const lineY = (ri, top = TOP) => top + ri * ROW_H - 6; /* 前の段の席の下と、次の段のラベルの上の真ん中 */
function boardHTML(p, nm, opt = {}) {
  const paper = opt.print; if (RO()) opt = { ...opt, print: true }; /* 見るだけのときは、紙と同じで押せる所のない図にする */
  const L = layoutOf(p), st = opt.print ? null : pieceStats(p);
  const sel = !opt.print && ui.sel?.pid === p.id ? ui.sel.sids : null;
  const cmSeat = {}; if (!opt.print) for (const c of openComments(p.id)) if (c.seat) cmSeat[c.seat] = (cmSeat[c.seat] || 0) + 1;
  /* 客席側から見た中央の線（盤面は中央をはさんで左右同じ幅にしてあるので、真ん中が舞台の中央） */
  let h = `<div class="cline" style="left:${L.w / 2}px"></div>`;
  for (const g of p.groups || []) {
    const ps = g.seats.map(x => L.pos[x]).filter(Boolean); if (!ps.length) continue;
    const x1 = Math.min(...ps.map(q => q.l)) - 6, x2 = Math.max(...ps.map(q => q.l)) + SEAT_W + 6, y1 = Math.min(...ps.map(q => q.t)) - LABEL_H - 3, y2 = Math.max(...ps.map(q => q.t)) + SEAT_H + 6;
    h += `<div class="grp" style="left:${x1}px;top:${y1}px;width:${x2 - x1}px;height:${y2 - y1}px;background:${esc(g.color || GROUP_COLORS[0])}"></div>`;
    if (g.label) h += opt.print ? `<div class="glabel" style="left:${x1}px;top:${y1 - 19}px;cursor:default">${esc(g.label)}</div>` : `<button class="glabel" data-act="groupEdit" data-p="${p.id}" data-g="${g.id}" style="left:${x1}px;top:${y1 - 19}px">${esc(g.label)}</button>`;
    else if (!opt.print) h += `<button class="glabel" data-act="groupEdit" data-p="${p.id}" data-g="${g.id}" style="left:${x1}px;top:${y1 - 19}px">囲みを編集</button>`;
  }
  (p.rows || []).forEach((r, ri) => {
    if (!opt.print) h += `<button class="rowh" data-act="rowMenu" data-p="${p.id}" data-r="${ri}" style="top:${TOP + ri * ROW_H + LABEL_H}px" title="${ri + 1}段目の操作" aria-label="${ri + 1}段目の操作">${ic('moreV')}</button>`;
    h += flowHTML(p, ri, TOP + ri * ROW_H + LABEL_H, L.w, opt);
    for (const s of r.seats) {
      if (s.gap && opt.print) continue;
      const q = L.pos[s.id], role = roleOf(s.r), m = s.m ? S().members[s.m] : null, d = s.m ? nm[s.m] : null;
      const cls = ['seat'];
      if (s.gap) cls.push('gap'); else if (!s.m) { cls.push('empty'); if (role) cls.push('rl'); }
      if (s.m && !m) cls.push('gone'); if (m?.absent) cls.push('absent');
      if (sel?.has(s.id)) cls.push('sel'); if (st?.dup.has(s.m)) cls.push('dup');
      const text = d ? d.n : s.m ? '（削除）' : '';
      cls.push(sizeCls(text, d?.s));
      const bg = s.gap ? 'transparent' : role?.color || '#fff', fg = s.gap ? 'inherit' : onColor(bg);
      h += `<div class="${cls.join(' ')}" ${opt.print ? '' : `role="button" tabindex="0" aria-pressed="${!!sel?.has(s.id)}" aria-label="${esc([`${q.ri + 1}段${q.ci + 1}番`, d ? d.full : s.m ? '削除した部員' : s.gap ? '椅子なし' : '空席', !s.gap && role && partOf(p, role), s.star && '着席の基準', s.label, m?.absent && '不参加', cmSeat[s.id] && `コメント${cmSeat[s.id]}件`].filter(Boolean).join('、'))}" data-seat="${s.id}" data-p="${p.id}" ${s.m ? `data-drag="seat" data-m="${s.m}"` : ''}`} style="left:${q.l}px;top:${q.t}px;background:${esc(bg)};color:${fg}" title="${esc(d?.full || '')}${role ? '・' + esc(partOf(p, role)) : ''}">
        ${s.star ? '<span class="star">★</span>' : ''}<span class="n">${esc(text)}</span>${d?.s ? `<span class="s">(${esc(d.s)})</span>` : ''}
        ${cmSeat[s.id] ? `<span class="cm">${ic('cmt')}${cmSeat[s.id]}</span>` : ''}
      </div>`;
      if (s.label) h += `<div class="slabel" style="left:${q.l}px;top:${q.t - LABEL_H}px">${esc(s.label)}</div>`;
    }
  });
  if (!(p.rows || []).length && !opt.print) h += `<div class="hint" style="position:absolute;left:0;right:0;top:${TOP + 20}px;text-align:center">段がありません</div>`;
  if (paper) return h; /* 印刷では、紙に合わせた枠を slidesOut が付ける */
  const W = Math.max(L.w, opt.W || 0);
  return `<div class="bw" data-ks="bw-${p.id}"><div class="board" data-w="${W}" data-h="${L.h}" data-board="${p.id}" style="width:${W}px;height:${L.h}px">${rowLines((p.rows || []).length, 0, W)}<div class="bin" style="left:${(W - L.w) / 2}px;width:${L.w}px;height:${L.h}px">${h}</div></div></div>`;
}

/* 見出しの人数。増減なしでは席の数がどの曲も同じなので、出る人の数を先に書く */
const cntHTML = st => sameOn() ? `${st.filled}人<small class="of">／${st.total}席</small>` : `計${st.total} (${st.rowsN.join('-') || 0})`;
function pieceHeadHTML(p, opt = {}) {
  const st = pieceStats(p);
  return `<div class="phead"><h2 class="pt" title="${esc(pieceName(p))}">${esc(pieceName(p))}${p.tuning ? `(${esc(p.tuning)})` : ''}</h2><span class="aud">観客<div class="cross">✚</div></span>
    <span class="cnt"><span>${cntHTML(st)}</span>${opt.print ? '' : `${!sameOn() && st.filled < st.total ? `<span class="hint">配置${st.filled}</span>` : ''}<button class="ibtn" data-act="pieceMenu" data-p="${p.id}" title="曲の操作" aria-label="「${esc(pieceName(p))}」の操作">${ic('more')}</button>`}</span></div>`;
}

/* 使っている色と、そのパート名・人数。named＝パート名のある色だけ */
const legendHTML = (p, st, named) => roles().filter(r => st.byRole[r.id] && (!named || partName(p, r.id))).map(r => `<span class="tag" title="${r.name}"><i style="background:${r.color}"></i>${esc(partOf(p, r))} ${st.byRole[r.id]}</span>`).join('');
/* 色ごとのパート名を、曲ごとに決める */
async function partsDialog(pid) {
  const p = songList().find(x => x.id === pid); if (!p) return; const st = pieceStats(p), many = songList().length > 1;
  const names = [...new Set(['本手', '替手', 'イントロ', ...songList().flatMap(q => roles().map(r => partName(q, r.id)))])].filter(Boolean);
  const v = await modal('色とパート名', `<p class="hint" style="margin-top:0">「${esc(pieceName(p))}」で、それぞれの色が何のパートかを入れます。空にすると色の名前で出ます。</p>
    <datalist id="ptL">${names.map(t => `<option value="${esc(t)}"></option>`).join('')}</datalist>
    <div class="ptl">${roles().map(r => `<label><span><i style="background:${r.color}"></i>${r.name}<small>${st.byRole[r.id] || 0}席</small></span><input class="tin" data-part="${r.id}" list="ptL" maxlength="20" value="${esc(partName(p, r.id))}" placeholder="例：本手"></label>`).join('')}</div>
    ${many ? '<label class="chk" style="margin-top:8px"><input type="checkbox" id="ptAll"> ほかの曲にも同じパート名を使う</label>' : ''}`,
    [{ t: 'キャンセル', v: null }, { t: '決める', v: 'ok', pri: true }], { focus: '[data-part]', read: () => ({ parts: Object.fromEntries($$('.modal [data-part]').map(e => [e.dataset.part, e.value.trim()])), all: !!$('#ptAll')?.checked }) });
  if (!v) return;
  if (!v.all) return pieceTx(pid, OP.meta({ parts: v.parts }));
  const rs = await commitMany(songList().map(q => ['pieces', q.id, x => x && { ...x, parts: v.parts }])); if (!rs.every(r => r.ok)) toast('変えられなかった曲があります。ネットの接続を確かめてください');
}

function pieceCardHTML(p, nm, W) {
  const st = pieceStats(p), flowSet = p.ordIn || p.ordOut || p.sit || p.stand || p.wings || (p.rows || []).some(r => r.in || r.out);
  const warn = [];
  if (st.dup.size) warn.push(`同じ人が2か所にいます：${[...st.dup].map(m => esc(nm[m]?.full || '?')).join('、')}`);
  if (st.absent) warn.push(`不参加の人が${st.absent}人座っています`);
  if (st.gone) warn.push(`削除した部員の席が${st.gone}つあります`);
  if (RO()) warn.length = 0;
  const rs = legendHTML(p, st);
  const nc = openComments(p.id).length;
  return `<section class="card ${ui.act === p.id && !ui.mv && !RO() ? 'act' : ''}" data-card="${p.id}">
    ${pieceHeadHTML(p, { print: RO() })}
    <div class="pmeta">${rs}${p.memo ? `<span class="memo">${ic('note')} ${esc(p.memo)}</span>` : ''}${warn.map(w => `<span class="warn">${ic('warn')} ${w}</span>`).join('')}</div>
    ${boardHTML(p, nm, { W })}
    ${RO() ? `<div class="pfoot"><span class="mb1">${fitBtn()}</span></div>` : `<div class="pfoot"><button class="btn sm" data-act="rowAddEnd" data-p="${p.id}">＋ 段を追加</button>
      ${(p.rows || []).length ? `<button class="btn sm touch" data-act="rowsMenu" data-p="${p.id}">段の操作</button>` : ''}
      <button class="btn sm ${flowSet ? 'on' : ''}" data-act="flow" data-p="${p.id}">${ic('door')} 入退場の方向・順番</button>
      <button class="btn sm" data-act="parts" data-p="${p.id}">パート名</button>
      <span class="sp"></span><span class="mb1">${fitBtn()}</span><button class="btn sm" data-act="comments" data-p="${p.id}">${ic('cmt')} コメント${nc ? ` ${nc}` : ''}</button></div>`}
  </section>`;
}

function sideHTML(nm) {
  const p = songList().find(x => x.id === ui.act) || null;
  const nc = p ? openComments(ui.act).length : 0;
  const mvp = ui.mv && prevPiece(ui.mv);
  return `<aside class="side ${ui.sideMin ? 'min' : ''}" data-dropzone="roster">
    <div class="stabs"><button data-act="side" data-v="roster" class="${ui.side === 'roster' ? 'on' : ''}" aria-pressed="${ui.side === 'roster'}">部員</button><button data-act="side" data-v="comments" class="${ui.side === 'comments' ? 'on' : ''}" aria-pressed="${ui.side === 'comments'}">コメント${nc ? ` (${nc})` : ''}</button><button class="grip" data-act="sideMin" aria-expanded="${!ui.sideMin}" aria-label="${ui.sideMin ? '一覧を開く' : '一覧をたたむ'}">${ic(ui.sideMin ? 'up' : 'down')}</button></div>
    <div class="sbody" data-ks="side">${p ? `<div class="hint" style="margin-bottom:6px">${mvp && ui.side !== 'comments' ? `対象の席移動：<b>${esc(pieceName(mvp))} → ${esc(pieceName(p))}</b>` : `対象の曲：<b>${esc(pieceName(p))}</b>`}</div>` : ''}${ui.side === 'comments' ? commentsHTML(p, nm) : rosterHTML(p, nm, mvp)}</div>
  </aside>`;
}

function rosterHTML(p, nm, mvp) {
  const ms = memberList();
  if (!ms.length) return `<p class="hint">部員がまだいません。</p><button class="btn" data-act="tab" data-v="members">部員を登録する</button>`;
  const q = ui.search.trim(), inP = new Set(p ? allSeats(p).map(x => x.s.m).filter(Boolean) : []);
  const f = ms.filter(m => !q || (nm[m.id].full + (m.year ?? '')).includes(q));
  /* 席移動の表を選んでいるときは、椅子を動かす担当を決める。数字は、その人が運ぶ椅子の数 */
  const load = {}; if (mvp) for (const r of planOf(mvp, p).rows) for (const i of r.items) { const k = p.crew?.[i.key]; if (k) load[k] = (load[k] || 0) + 1; }
  const chip = m => `<button type="button" aria-pressed="${ui.pick === m.id}" class="chip ${(mvp ? load[m.id] : inP.has(m.id)) ? 'placed' : ''} ${ui.pick === m.id ? 'pick' : ''} ${m.absent ? 'absent' : ''}" data-drag="member" data-m="${m.id}" data-act="pick" data-v="${m.id}" title="${esc(nm[m.id].full)}${m.year ? '・' + esc(m.year) + '期' : ''}">${esc(nm[m.id].full)}${load[m.id] ? `<b class="ln">${load[m.id]}脚</b>` : ''}</button>`;
  const un = f.filter(m => !m.absent && !inP.has(m.id)), pl = f.filter(m => !m.absent && inP.has(m.id)), ab = f.filter(m => m.absent);
  const find = `<input class="sinput" placeholder="名前でさがす" aria-label="部員を名前でさがす" type="search" data-fk="search" data-input="search" value="${esc(ui.search)}">`;
  if (mvp) {
    const was = new Set(allSeats(mvp).map(x => x.s.m)), g = [['どちらの曲にも出ない', m => !was.has(m.id) && !inP.has(m.id)], ['前の曲だけに出る', m => was.has(m.id) && !inP.has(m.id)], ['次の曲に出る', m => inP.has(m.id)]];
    return `${find}<p class="hint" style="margin:0 0 8px">名前を椅子か「1段目」などの欄へドラッグします（名前を押してから椅子を押しても決まります）。</p>
    <div class="roster">${g.map(([t, w]) => { const l = f.filter(m => !m.absent && w(m)); return l.length ? `<h3>${t}（${l.length}人）</h3>${l.map(chip).join('')}` : ''; }).join('')}${ab.length ? `<h3>不参加（${ab.length}人）</h3>${ab.map(chip).join('')}` : ''}</div><p class="hint" style="margin:10px 0 0">段の欄に入れると、その段の未定の椅子がまとめて決まります。椅子の名前をここへ戻すと未定になります。</p>`;
  }
  return `${find}
    <p class="hint" style="margin:0 0 8px">名前を席へドラッグするか、名前を押してから席を押すと座らせられます。席の名前をここへ戻すと空席になります。</p>
    <div class="roster">
      <h3>まだ座っていない（${un.length}人）</h3>${un.map(chip).join('') || '<span class="hint">全員座っています</span>'}
      <h3>この曲に座っている（${pl.length}人）</h3>${pl.map(chip).join('')}
      ${ab.length ? `<h3>不参加（${ab.length}人）</h3>${ab.map(chip).join('')}` : ''}
    </div>`;
}

function seatName(p, sid, nm) { const t = findSeat(p, sid); if (!t) return '（削除された席）'; return t.s.m ? (nm[t.s.m]?.full || '?') + 'の席' : `${t.ri + 1}段目${t.ci + 1}番の席`; }
function commentsHTML(p, nm) {
  if (!p) return '<p class="hint">曲がありません。</p>';
  const all = Object.entries(S().comments).map(([id, c]) => ({ ...c, id }));
  const roots = all.filter(c => c.piece === ui.act && !c.parent).sort((a, b) => (a.at || 0) - (b.at || 0));
  const shown = roots.filter(c => ui.showRes || !c.resolved), nres = roots.filter(c => c.resolved).length;
  const one = ui.sel?.pid === ui.act && ui.sel.sids.size === 1 ? [...ui.sel.sids][0] : null;
  const item = (c, isRoot) => `<div class="h"><b>${esc(c.author || '名無し')}</b><span>${fmtTime(c.at)}</span></div>
    ${isRoot && c.seat ? `<button class="ref" data-act="selSeat" data-p="${c.piece}" data-s="${c.seat}">${ic('pin')} ${esc(seatName(p, c.seat, nm))}</button>` : ''}
    <div class="t">${esc(c.text)}</div>`;
  const thread = c => {
    const reps = all.filter(r => r.parent === c.id).sort((a, b) => (a.at || 0) - (b.at || 0));
    return `<div class="cmt ${c.resolved ? 'res' : ''}">${item(c, true)}
      ${reps.map(r => `<div class="rp">${item(r)}<div class="acts"><button class="ibtn" data-act="cDel" data-v="${r.id}">削除</button></div></div>`).join('')}
      ${ui.reply === c.id ? `<div class="cform rp"><textarea data-fk="reply" data-input="replyDraft" placeholder="返信を書く" aria-label="返信">${esc(ui.replyDraft)}</textarea><div class="row"><button class="btn sm pri" data-act="cReplySend" data-v="${c.id}">返信する</button><button class="btn sm" data-act="cReply" data-v="">やめる</button></div></div>` : ''}
      <div class="acts"><button class="ibtn" data-act="cReply" data-v="${c.id}">返信</button><button class="ibtn" data-act="cRes" data-v="${c.id}">${c.resolved ? '未解決に戻す' : '解決にする'}</button><button class="ibtn" data-act="cDel" data-v="${c.id}">削除</button></div></div>`;
  };
  return `<div class="cform"><textarea aria-label="この曲へのコメント" data-fk="draft" data-input="draft" placeholder="この曲へのコメント（例：ここは3段目を1人増やしたい）">${esc(ui.draft)}</textarea>
      <div class="row">${one ? `<label class="chk"><input type="checkbox" data-input="draftSeat" ${ui.draftSeat ? 'checked' : ''}> ${esc(seatName(p, one, nm))}について</label>` : '<span class="hint">席を選んでから書くと、その席に付けられます</span>'}<span style="flex:1"></span><button class="btn sm pri" data-act="cSend">送る</button></div></div>
    ${shown.map(thread).join('') || '<p class="hint">コメントはまだありません。</p>'}
    ${nres ? `<button class="ibtn" data-act="showRes">${ui.showRes ? '解決済みを隠す' : `解決済み（${nres}）を表示`}</button>` : ''}`;
}

function inspectorHTML(nm) {
  if (!ui.sel || !ui.sel.sids.size) return '';
  const p = S().pieces[ui.sel.pid]; if (!p) return '';
  const sids = [...ui.sel.sids].filter(s => findSeat(p, s)); if (!sids.length) return '';
  const seats = sids.map(s => findSeat(p, s).s), one = sids.length === 1 ? seats[0] : null;
  const allStar = seats.every(s => s.star);
  const label = one ? (one.m ? nm[one.m]?.full || '?' : `${findSeat(p, one.id).ri + 1}段目${findSeat(p, one.id).ci + 1}番`) : `${sids.length}席`;
  const same = [...new Set(seats.map(s => roleId(s.r) || ''))], cur = same.length === 1 ? same[0] : null;
  const role = (v, name, bg, col) => `<button ${col ? `title="${col}"` : ''} class="rolebtn ${cur === v ? 'on' : ''}" aria-pressed="${cur === v}" data-act="role" data-v="${v}" style="background:${esc(bg)};color:${onColor(bg)}">${esc(name)}</button>`;
  /* スマホでは席が隠れないように、よく使うものだけを出して、残りは「その他」に入れる（only-w＝広い画面だけ、only-s＝スマホだけ） */
  return `<div class="insp ${ui.sideMin ? 'low' : ui.side === 'roster' ? 'over' : ''}" role="toolbar" aria-label="選んだ席の操作"><span class="lbl">${esc(label)}</span>
    ${roles().map(r => role(r.id, partOf(p, r), r.color, partName(p, r.id) ? r.name : '')).join('')}${role('', '色なし', '#ffffff')}
    <span class="sep only-w"></span>
    <button class="btn sm ${allStar ? 'on' : ''}" aria-pressed="${allStar}" data-act="star" title="着席の基準となる人">★ 基準</button>
    ${one ? '<button class="btn sm only-w" data-act="label">ラベル</button>' : ''}
    <button class="btn sm only-w" data-act="group">囲む</button>
    ${seats.some(s => s.m) ? '<button class="btn sm" data-act="clear">空席にする</button>' : ''}
    <span class="sep only-w"></span>
    ${one ? '<button class="btn sm only-w" data-act="ins" data-v="-1" title="左に席を追加" aria-label="左に席を追加">＋左</button><button class="btn sm only-w" data-act="ins" data-v="1" title="右に席を追加" aria-label="右に席を追加">右＋</button>' : ''}
    <button class="btn sm only-w" data-act="gap" title="椅子を置かないすき間にする（席の数にも、席移動の表にも入らない）">${seats.every(s => s.gap) ? '椅子を置く' : '椅子なしにする'}</button>
    <button class="btn sm dng only-w" data-act="delSeat">席を削除</button>
    <button class="btn sm ${ui.multi ? 'on' : ''}" aria-pressed="${ui.multi}" data-act="multi" title="押すたびに選ぶ席を足していく（席を長押ししても始められます）">複数選択</button>
    <button class="btn sm only-s" data-act="seatMenu" aria-haspopup="menu">その他</button>
    <button class="ibtn" data-act="desel" title="選ぶのをやめる（Esc）" aria-label="選ぶのをやめる">${ic('x')}</button></div>`;
}
function pickbarHTML(nm) { return ui.pick && S().members[ui.pick] ? `<div class="pickbar" role="status">「${esc(nm[ui.pick].full)}」${ui.mv ? 'が動かす椅子を押してください' : 'を座らせる席を押してください'}<button data-act="pick" data-v="">やめる</button></div>` : ''; }

/* --- 休憩など・席移動の表（座席表のタブの、曲と曲の間に出る） --- */
const breakHTML = p => `<div class="brk"><span>${esc(pieceName(p))}</span>${RO() ? '' : `<button class="ibtn" data-act="pieceMenu" data-p="${p.id}" title="操作" aria-label="「${esc(pieceName(p))}」の操作">${ic('more')}</button>`}</div>`;
const chairsOf = p => { const pos = seatPos(p); return (p.rows || []).map(r => r.seats.filter(s => !s.gap).map(s => ({ id: s.id, x: pos[s.id].x }))); };
const planOf = (prev, p) => chairPlan(chairsOf(prev), chairsOf(p), PITCH);
const planHalf = P => Math.max(PITCH, ...P.rows.flatMap(r => r.items.map(i => Math.abs(i.px)))) + SEAT_W / 2 + 6;
const CH = { add: ['＋', '出す'], del: ['−', '片付ける'], shift: ['', 'ずらす'], stay: ['', 'そのまま'] };
const overText = d => d > 0 ? `不足${d}` : d < 0 ? `余り${-d}` : '過不足なし';
/* 席移動の表。左端に段ごとの過不足と担当、段ごとに椅子を 1 列。W＝座席表の盤面の幅（同じ縮め方にして、前後の曲の席と位置をそろえる） */
function moveTableHTML(prev, p, nm, W) {
  const flat = RO(), P = planOf(prev, p), crew = p.crew || {}, who = k => nm[crew[k]] ? crew[k] : '';
  const half = W / 2, open = ui.open['mv-' + p.id] !== false;
  const todo = P.rows.reduce((a, r) => a + r.items.filter(i => i.kind !== 'stay' && !who(i.key)).length, 0);
  const over = d => `<span class="ov ${d > 0 ? 'lack' : d < 0 ? 'over' : ''}">${overText(d)}</span>`;
  const chair = (i, ri) => {
    const m = who(i.key), t = m ? nm[m].n : '', sg = i.kind === 'shift' ? (i.dx < 0 ? '←' : '→') : CH[i.kind][0], n = [...t].length;
    const st = `left:${(i.px - SEAT_W / 2 + half) / W * 100}%;width:${SEAT_W / W * 100}%`, inn = `${sg ? `<i>${sg}</i>` : ''}${t ? `<b class="${n > 3 ? 'n4' : n === 3 ? 'n3' : ''}">${esc(t)}</b>` : ''}`;
    return flat ? `<span class="ch ${i.kind}" style="${st}">${inn}</span>` : `<button class="ch ${i.kind}" tabindex="-1" data-act="crew" data-p="${p.id}" data-r="${ri}" data-v="${i.key}" ${i.kind === 'stay' ? '' : `data-ck="${i.key}" ${m ? `data-drag="crew" data-m="${m}"` : ''}`} style="${st}" title="${CH[i.kind][1]}${m ? '・担当 ' + esc(nm[m].full) : ''}" aria-label="${ri + 1}段目の椅子（${CH[i.kind][1]}）${m ? '。担当 ' + esc(nm[m].full) : ''}">${inn}</button>`;
  };
  const rows = P.rows.map(r => {
    const cnt = {}; for (const i of r.items) if (who(i.key)) cnt[who(i.key)] = (cnt[who(i.key)] || 0) + 1;
    const names = Object.entries(cnt).map(([m, n]) => `<span class="cw">${esc(nm[m].full)}<small>${n}</small></span>`).join(''), work = r.items.some(i => i.kind !== 'stay');
    const left = `<span class="rn"><b>${r.ri + 1}段目</b>${r.before}→${r.after}</span>${over(r.diff)}<span class="cws">${names || (flat || !work ? '' : '<span class="ask">担当を決める</span>')}</span>`;
    return `<div class="mr">${flat ? `<div class="ml">${left}</div>` : `<button class="ml" data-act="crew" data-p="${p.id}" data-r="${r.ri}" ${work ? `data-ckrow="${r.ri}"` : ''}>${left}</button>`}
      <div class="mc"><div class="ms" style="--w:${W}"><div class="lane">${r.items.map(i => chair(i, r.ri)).join('')}</div></div></div></div>`;
  }).join('');
  const at = i => i < 0 ? '舞台袖' : `${i + 1}段目`, moves = P.moves.map(m => `${at(m.from)}から${at(m.to)}へ<b>${m.n}脚</b>`).join('、');
  const ttl = `${esc(pieceName(prev))} → ${esc(between(prev, p))}${esc(pieceName(p))}`;
  const head = `<span class="mt"><b>席移動</b><span>${ttl}</span></span><span class="mn">${P.before}→${P.after}脚 ${over(P.diff)}${todo && !flat ? `<span class="todo">担当未定${todo}</span>` : ''}</span>`;
  const body = P.work ? `${moves ? `<p class="how">${moves}</p>` : ''}<div class="mrows"><i class="mcl"></i>${rows}</div><p class="cdl">${ic('door')} ${crewDirText(p)}${flat ? '' : ` <button class="btn sm" data-act="crewDir" data-p="${p.id}">方向を変える</button>`}</p><p class="key"><span><i class="ch add">＋</i>出す</span><span><i class="ch del">−</i>片付ける</span><span><i class="ch shift">→</i>ずらす</span><span><i class="ch"></i>そのまま</span>${todo && !flat ? `<button class="btn sm" data-act="crewAuto" data-p="${p.id}">未定の${todo}脚に仮の担当を入れる</button>` : ''}</p>` : '<p class="how">椅子は動かしません。</p>';
  return `<details class="mvt ${ui.mv === p.id && !RO() ? 'act' : ''}" data-open="mv-${p.id}" ${open ? `open data-card="mv-${p.id}"` : ''}><summary>${head}</summary>${body}</details>`;
}
/* 椅子を動かす担当を決める。key があればその椅子だけ、なければその段の動かす椅子 */
async function crewDialog(pid, ri, key) {
  const p = songList().find(x => x.id === pid), prev = p && prevPiece(pid); if (!prev) return;
  const nm = nameMap(), row = planOf(prev, p).rows.find(r => r.ri === ri); if (!row) return;
  const crew = p.crew || {}, all = row.items, some = all.filter(i => i.kind !== 'stay' || nm[crew[i.key]]), items = key ? all.filter(i => i.key === key) : some.length ? some : all; if (!items.length) return;
  if (!memberList().length) return toast('先に「部員」タブで部員を登録してください');
  const has = q => new Set(allSeats(q).map(x => x.s.m).filter(Boolean)), A = has(prev), C = has(p), ms = memberList().filter(m => !m.absent || Object.values(crew).includes(m.id));
  const grp = [['どちらの曲にも出ない人', m => !A.has(m.id) && !C.has(m.id)], ['前の曲だけに出る人', m => A.has(m.id) && !C.has(m.id)], ['次の曲に出る人', m => C.has(m.id)]];
  const opts = (v, first) => (first ? `<option value="-">${first}</option>` : '') + `<option value="" ${!first && !v ? 'selected' : ''}>未定</option>` + grp.map(([t, f]) => { const l = ms.filter(f); return l.length ? `<optgroup label="${t}">${l.map(m => `<option value="${m.id}" ${v === m.id ? 'selected' : ''}>${esc(nm[m.id].full)}</option>`).join('')}</optgroup>` : ''; }).join('');
  const next = all.filter(i => i.kind !== 'del'), dels = all.filter(i => i.kind === 'del'), no = i => i.kind === 'del' ? (dels.length > 1 ? `（${dels.indexOf(i) + 1}脚目）` : '') : `：左から${next.indexOf(i) + 1}番目`;
  const v = await modal(`${ri + 1}段目の担当`, `<p class="hint" style="margin-top:0">「${esc(pieceName(prev))}」から「${esc(pieceName(p))}」へ、椅子を動かす人を決めます。</p>
    ${items.length > 1 ? `<label class="fld"><span>まとめて決める（${items.length}脚）</span><select id="cwAll">${opts('', '選ぶ…')}</select></label>` : ''}
    <div class="cwl">${items.map(i => `<label><span><i class="ch ${i.kind}">${i.kind === 'shift' ? (i.dx < 0 ? '←' : '→') : CH[i.kind][0]}</i>${CH[i.kind][1]}${no(i)}</span><select data-cw="${i.key}">${opts(nm[crew[i.key]] ? crew[i.key] : '')}</select></label>`).join('')}</div>`,
    [{ t: 'キャンセル', v: null }, { t: '決める', v: 'ok', pri: true }], {
      focus: items.length > 1 ? '#cwAll' : '[data-cw]', read: () => Object.fromEntries($$('.modal [data-cw]').map(e => [e.dataset.cw, e.value])),
      init: bg => $('#cwAll', bg)?.addEventListener('change', e => { if (e.target.value !== '-') for (const x of $$('[data-cw]', bg)) x.value = e.target.value; }),
    });
  if (v) pieceTx(pid, OP.crew(v));
}
/* 担当を椅子 1 脚、または段の未定の椅子ぜんぶに入れる（ドラッグでも、名前を押してからでも） */
function setCrew(pid, mid, key, ri) {
  const p = songList().find(x => x.id === pid), prev = p && prevPiece(pid); if (!prev || !S().members[mid]) return;
  const c = p.crew || {}, un = k => !S().members[c[k]]; let keys = [key];
  if (!key) { keys = (planOf(prev, p).rows.find(r => r.ri === ri)?.items || []).filter(i => i.kind !== 'stay' && un(i.key)).map(i => i.key); if (!keys.length) return toast('この段に、担当が未定の椅子はありません。変えるときは椅子に入れてください'); }
  return pieceTx(pid, OP.crew(Object.fromEntries(keys.map(k => [k, mid]))));
}
/* 担当が未定の椅子。only があればその曲の前だけ */
const undecided = only => songList().flatMap((p, i, l) => !i || only && p.id !== only ? [] : planOf(l[i - 1], p).rows.flatMap(r => r.items.filter(x => x.kind !== 'stay' && !S().members[p.crew?.[x.key]])));
/* 未定の椅子に、仮の担当をまとめて入れる。どちらの曲にも出ない人 → 前の曲だけの人 → 次の曲に出る人の順に選び、運ぶ数が片寄らないようにする */
async function fillCrew(only) {
  const ms = memberList().filter(m => !m.absent).map(m => m.id), l = songList(), load = {}, ops = []; if (!ms.length) return toast('先に「部員」タブで部員を登録してください');
  for (const [i, p] of l.entries()) {
    if (!i) continue; const has = q => new Set(allSeats(q).map(x => x.s.m)), A = has(l[i - 1]), C = has(p), c = p.crew || {};
    const v = autoCrew(planOf(l[i - 1], p), k => S().members[c[k]] ? c[k] : '', [ms.filter(m => !A.has(m) && !C.has(m)), ms.filter(m => A.has(m) && !C.has(m)), ms.filter(m => C.has(m))], load);
    if (Object.keys(v).length && (!only || only === p.id)) ops.push(['pieces', p.id, q => { if (!q) return; const cur = q.crew || {}; OP.crew(Object.fromEntries(Object.entries(v).filter(([k]) => !S().members[cur[k]])))(q); return q; }]);
  }
  if (!ops.length) return toast('担当が未定の椅子はありません');
  const rs = await commitMany(ops); toast(rs.every(r => r.ok) ? '仮の担当を入れました。「戻す」で取り消せます' : '入れられなかった曲があります。ネットの接続を確かめてください');
}

/* 席の数の書き方をそろえる。「35」のように人数だけなら、段に分ける（1 段に収まる数ならそのまま） */
const normPat = t => { const n = (String(t ?? '').normalize('NFKC').match(/\d+/g) || []).map(Number).filter(x => x > 0); return (n.length === 1 ? rowsFor(n[0]) : n).join('-'); };
/* 今ある曲を、人数に合わせて並べ直す。席の色や人は、前の段の左から順に詰め直す */
async function refitDialog(pid) {
  const p = songList().find(x => x.id === pid); if (!p) return; const st = pieceStats(p);
  const v = await modal('人数から席を並べ直す', `<p class="hint" style="margin-top:0">「${esc(pieceName(p))}」は今 ${st.total}席（${st.rowsN.join('-') || 0}）です。人数を入れると、段の数と席の数を自動で決めます。</p>
    <div class="row2"><label class="fld"><span>人数</span><input id="rfN" inputmode="numeric" value="${st.total || ''}"></label><label class="fld"><span>段ごとの席の数（前の段から）</span><input id="rfP" value="${esc(rowsFor(st.total || 8).join('-'))}"></label></div>
    <p class="hint" style="margin:0">${sameOn() ? '「座席の増減なし」なので、全部の曲が同じ並びになります。座っている人は、近い席へ移ります。' : `座っている人と席の色は、前の段の左から順に詰め直します。${st.filled ? `人が座っている席は ${st.filled}席です。それより少なくすると、後ろの人から外れます。` : ''}`}「戻す」で元に戻せます。</p>`,
    [{ t: 'キャンセル', v: null }, { t: '並べ直す', v: 'ok', pri: true }], { focus: '#rfN', read: () => $('#rfP').value, init: bg => bindCount($('#rfN', bg), $('#rfP', bg)) });
  if (!v) return; const pat = normPat(v); if (!pat) return toast('人数を数字で入れてください');
  const ns = pat.split('-').map(Number), N = ns.reduce((a, b) => a + b, 0), ids = Array.from({ length: N }, () => rid(6));
  if (!sameOn()) return pieceTx(pid, OP.refit(ns, ids));
  const l = songList(), most = l.map(q => [allSeats(q).filter(x => x.s.m).length, q]).sort((a, b) => b[0] - a[0])[0];
  if (N < most[0]) return toast(`「${pieceName(most[1])}」に${most[0]}人座っているので、${most[0]}席より少なくはできません`);
  const rs = await commitMany(l.map(q => fitOp(q.id, ns.map(n => ({ off: 0, gaps: Array(n).fill(false) }))))); toast(rs.every(x => x.ok) ? `全部の曲を${N}席に並べ直しました` : '変えられなかった曲があります。ネットの接続を確かめてください');
}
/* 人数の欄に入れたら、段ごとの席の数の欄を書きかえる */
const bindCount = (n, p) => n.addEventListener('input', () => { const x = +n.value.normalize('NFKC'); if (x > 0) p.value = rowsFor(x).join('-'); });

/* --- セトリ（設定のタブの中）・公演を作ったあとの最初の画面 --- */
const defPat = () => S().meta?.defPat || '8-8';
const setupOn = () => { try { return sessionStorage.getItem('seat.setup') === store.cid && !pieceList().length; } catch { return false; } };
const setupEnd = () => { try { sessionStorage.removeItem('seat.setup'); } catch { } };
/* 1 行の中身。曲名に「(C#-G#-C#)」「35人」と書いてあれば、調弦・人数の欄が空のときに使う */
function slInfo(r) {
  const x = parseSetlist(r.t, true)[0], raw = r.n.trim() || (x?.n ? String(x.n) : ''), own = x?.brk ? '' : normPat(raw);
  return { title: x?.title || '', brk: !!x?.brk, tuning: tuneText(r.u) || x?.tuning || '', fromT: !r.u.trim() && !!x?.tuning, bad: !x?.brk && !!raw && !own, own };
}
/* 曲名の入っている行の、席の並び。人数を入れなかった曲は、はじめの席の数を使う */
const setRows = () => { const pat = normPat(ui.slPat ?? defPat()); return ui.slRows.map(slInfo).filter(x => x.title).map(x => ({ ...x, pat: x.own || pat })); };
const slNote = r => {
  const x = slInfo(r); if (x.brk) return '席のない区切りになります';
  return [x.bad ? '<span class="warnt">人数は「35」のように数字で入れてください</span>' : '', x.title && songList().some(p => p.title === x.title) ? '<span class="warnt">同じ名前の曲がもうあります</span>' : '', x.fromT ? `調弦 <b>${esc(x.tuning)}</b>` : '', x.own ? `席の並び <b>${x.own}</b>` : ''].filter(Boolean).join('　');
};
/* 行ごとの曲順。今ある曲の続きから数え、休憩・MC は数えない。まだ書いていない行は、最後にあるものだけ、次に入る番号を薄く出す */
function slNos() {
  let n = songList().length; const l = ui.slRows.map(slInfo), last = l.findLastIndex(x => x.title);
  return l.map((x, i) => x.brk || (!x.title && i < last) ? { t: '' } : { t: ++n, off: !x.title });
}
const SL_EX = ['例：じょんがら節', '例：響'];
function slRowHTML(r, i) {
  const no = slNos()[i];
  const u = normTuning(r.u), oth = r.o || (!!u && !TUNINGS.includes(u)), at = (k, f) => `data-defer data-sr="${i}" data-sk="${k}" data-fk="sr-${k}-${i}" aria-label="${f}（${i + 1}行目）"`;
  return `<div class="slr" role="group" aria-label="${i + 1}行目"><span class="no ${no.off ? 'off' : ''}">${no.t}</span><input class="tin" ${at('t', '曲名')} value="${esc(r.t)}" placeholder="${SL_EX[i] || ''}" enterkeyhint="next"><select class="tin" ${at('u', '調弦')}><option value="">—</option>${TUNINGS.map(t => `<option value="${t}" ${!oth && u === t ? 'selected' : ''}>${t}</option>`).join('')}<option value="other" ${oth ? 'selected' : ''}>それ以外</option></select><input class="tin" ${at('n', '人数')} value="${esc(r.n)}" inputmode="numeric" placeholder="—"><button class="ibtn" data-act="srDel" data-v="${i}" title="この行を消す" aria-label="${i + 1}行目を消す" tabindex="-1">${ic('x')}</button>
    <input class="tin uo" ${at('x', '調弦を手で入れる')} value="${esc(oth ? r.u : '')}" placeholder="例：C-F-C" ${oth ? '' : 'hidden'}><p class="pr">${slNote(r)}</p></div>`;
}
function slRowDOM() { const i = ui.slRows.push(newSlRow()) - 1; $('#slGrid')?.insertAdjacentHTML('beforeend', slRowHTML(ui.slRows[i], i)); return i; }
/* 打っているあいだは、欄はそのままで、下の説明とボタンの字だけを書きかえる */
function slTouch(i) {
  const l = $$('#slGrid .slr'), nos = slNos(); if (l[i]) $('.pr', l[i]).innerHTML = slNote(ui.slRows[i]);
  l.forEach((e, j) => { const o = $('.no', e); o.textContent = nos[j].t; o.classList.toggle('off', !!nos[j].off); });
  $('#slSame').innerHTML = sameNote(); $('#slGo').textContent = setBtnText(); }
/* 増減なしのとき、全部の曲が何席になるか */
function sameNote() {
  if (!sameOn()) return ''; const l = [...songList(), ...setRows().filter(x => !x.brk).map(x => ({ rows: makeRows(x.pat) }))], b = biggest(l);
  return b ? `「増減なし」なので、どの曲も <b>${chairCount(b)}席（${pieceStats(b).rowsN.join('-')}）</b>になります。` : '';
}
const setBtnText = () => { const n = setRows().filter(x => !x.brk).length; return n ? `${n}曲の座席表を作る` : '座席表を作る'; };
const patNote = () => { const t = ui.slPat ?? defPat(), n = normPat(t); return n && n !== t.trim() ? `席の並び <b>${n}</b>` : ''; };
const setFormHTML = () => `<section class="sec"><h3>曲名の入力</h3><div class="slh" aria-hidden="true"><span>曲順</span><span>曲名</span><span>調弦</span><span>人数</span></div><div id="slGrid">${ui.slRows.map(slRowHTML).join('')}</div>
  <div class="acts2"><button class="btn" data-act="srMore">＋ 行を増やす</button></div>
  <p class="hint">調弦と人数は、空のままでもかまいません。「休憩」「MC」と書いた行は、席のない区切りになります。曲順の一覧をコピーして曲名の欄に貼り付けると、まとめて入ります。</p></section>
  <section class="sec"><h3 id="slPatH">人数を入れない曲の席の数</h3><div class="fld"><input aria-labelledby="slPatH" data-fk="slPat" data-input="slPat" value="${esc(ui.slPat ?? defPat())}" placeholder="例：35 または 10-8-8-8" inputmode="text" style="max-width:220px"></div>
  <p class="hint" id="slPatN" aria-live="polite">${patNote()}</p>
  <p class="hint" style="margin-top:0">「35」のように人数だけか、「10-8-8-8」のように前の段から書きます。あとから曲ごとに直せます。</p>
  <p id="slSame" aria-live="polite">${sameNote()}</p></section>`;
function setupHTML() {
  return `<header class="top"><a class="btn sm" href="./" title="公演の一覧" aria-label="公演の一覧へ">${ic('back')}<span class="hm"> 一覧</span></a><h1 class="ttl">${esc(S().meta.title || '（名前なし）')}</h1>${statusHTML()}</header>
  <div class="page setup"><div class="panel"><h2>セトリを入力</h2><p style="margin-top:0">入力した曲の数だけ、座席表ができます。</p><section class="sec"><h3>曲ごとの座席の増減</h3>${sameHTML()}</section>${setFormHTML()}
    <div class="acts2"><button class="btn pri" data-act="slAdd" id="slGo">${setBtnText()}</button><button class="btn" data-act="slSkip">スキップ</button></div>
    <p class="hint" style="margin:0">スキップしても、あとから「設定」の「セトリ」で入力できます。座席の増減も、曲を作るまでは「設定」で選べます。</p></div></div>`;
}
function setlistHTML() {
  const ps = pieceList(), fix = setFixed();
  return `<div class="panel" id="setlist"><h2>セトリ（${songList().length}曲）${fix ? '<span class="badge sh">確定済み</span>' : ''}</h2>
    ${ps.length ? `<p class="hint" style="margin-top:0">${fix ? '曲の順番は動かせません。変えるときは、確定を外してください。' : '曲順が決まったら「確定」すると、まちがって順番を動かすことがなくなります。'}</p><p style="margin:0 0 12px"><button class="btn ${fix ? '' : 'pri'}" data-act="slFix">${fix ? '確定を外す' : 'セトリを確定する'}</button></p><ul class="sll ${fix ? 'fix' : ''}">${ps.map((p, i) => { const brk = isBreak(p), st = brk ? null : pieceStats(p), nm = esc(pieceName(p)); return `<li class="${brk ? 'b' : ''}"><span class="no">${pieceNo(p)}</span>
      <input class="tin" data-defer data-fk="sl-${p.id}" data-pbind="title" data-p="${p.id}" aria-label="${brk ? '休憩などの名前' : `${i + 1}行目の曲名`}" value="${esc(p.title || (brk ? pieceName(p) : ''))}">
      ${fix ? '' : `<button class="ibtn" data-act="slUp" data-p="${p.id}" title="上へ" aria-label="「${nm}」を上へ" ${i ? '' : 'disabled'}>${ic('arrowUp')}</button><button class="ibtn dn" data-act="slDown" data-p="${p.id}" title="下へ" aria-label="「${nm}」を下へ" ${i < ps.length - 1 ? '' : 'disabled'}>${ic('arrowUp')}</button>`}
      <button class="ibtn" data-act="pieceMenu" data-p="${p.id}" title="操作" aria-label="「${nm}」の操作">${ic('more')}</button>
      ${brk ? '' : `<button class="lk" data-act="slOpen" data-p="${p.id}">座席表を開く<span class="hint">${esc(p.tuning || '調弦なし')}・${st.total}席 (${st.rowsN.join('-') || 0})</span></button>`}</li>`; }).join('')}</ul>` : '<p class="hint">まだ曲がありません。下に曲名を入れると、曲の数だけ座席表ができます。</p>'}
    <div class="acts2"><button class="btn" data-act="addPiece">＋ 曲を1つ追加</button><button class="btn" data-act="slBreak">＋ 休憩を追加</button></div>
    <details data-open="slMore" ${ui.open.slMore ?? !ps.length ? 'open' : ''}><summary>曲をまとめて追加</summary><div style="padding-top:8px">${setFormHTML()}<div class="acts2"><button class="btn" data-act="slAdd" id="slGo">${setBtnText()}</button></div></div></details></div>`;
}
/* 入力されたセトリから、曲の数だけ座席表を作る（まとめて1回で「戻す」ことができる） */
async function addSetlist() {
  const stop = (i, k, t) => { toast(t); $(`[data-fk="sr-${k}-${i}"]`)?.focus(); };
  const noT = ui.slRows.findIndex(r => !slInfo(r).title && (r.u.trim() || r.n.trim())), badN = ui.slRows.findIndex(r => slInfo(r).title && slInfo(r).bad);
  if (noT >= 0) return stop(noT, 't', '調弦や人数だけの行があります。曲名を入れてください');
  if (badN >= 0) return stop(badN, 'n', `「${slInfo(ui.slRows[badN]).title}」の人数を「35」のように数字で入れてください`);
  const l = setRows(); if (!l.length) return stop(0, 't', '曲名を入れてください');
  const pat = normPat(ui.slPat ?? defPat()), first = !songList().length; if (!/[1-9]/.test(pat)) return toast('「人数を入れない曲の席の数」を「8-8」のように入れてください');
  const base = pieceList().reduce((a, p) => Math.max(a, p.order ?? 0), 0), n = l.filter(x => !x.brk).length;
  const add = l.map((x, i) => ({ order: base + i + 1, title: x.title, tuning: x.tuning, memo: '', rows: x.brk ? [] : makeRows(x.pat), groups: [], ...(x.brk ? { kind: 'break' } : {}) })), ops = sameOn() ? evenOps(add.filter(v => !isBreak(v))) : [];
  const rs = await commitMany([...add.map(v => ['pieces', rid(10), () => clone(v)]), ...ops, ...(pat !== defPat() ? [['meta', 'main', m => m && { ...m, defPat: pat }]] : [])]);
  if (!rs.every(r => r.ok)) return toast('作れなかった曲があります。ネットの接続を確かめてください');
  ui.slRows = newSlRows(); ui.slPat = undefined; setupEnd();
  if (first) { ui.tab = 'board'; LS.set('seat.tab', 'board'); ui.act = null; scrollTo(0, 0); }
  if (document.activeElement && app.contains(document.activeElement)) document.activeElement.blur();
  render(); toast(n ? `${n}曲の座席表を作りました` : '追加しました');
}

/* --- 部員タブ --- */
function membersHTML() {
  const ms = memberList(), nm = nameMap(), ps = songList();
  const cnt = {}; for (const p of ps) for (const m of new Set(allSeats(p).map(x => x.s.m).filter(Boolean))) cnt[m] = (cnt[m] || 0) + 1;
  return `<div class="page">
  <div class="panel"><h2>部員を追加</h2>
    <p class="hint" style="margin-top:0">期と名前を入れて「追加する」を押します。フルネームで入れても、自動で名字だけにします（下の名前は一覧に残ります）。</p>
    <details data-open="names" ${ui.open.names ? 'open' : ''}><summary>同じ名字の人の見分け方</summary><p class="hint">「小林(12)」のように期を付けます。期も同じなら「山崎(琴)」のように下の名前の頭の字を付けます。「区別」に字を入れると、それを使います。</p></details>
    <div class="addgrid" id="addgrid"><span class="ah">期</span><span class="ah">名前</span><span class="ah">区別</span><span></span>${ui.addRows.map(addRowHTML).join('')}</div>
    <div class="acts2"><button class="btn pri" data-act="addRows">追加する</button><button class="btn" data-act="arMore">＋ 行を増やす</button></div></div>
  ${importPanelHTML()}
  <div class="panel"><h2>部員の一覧（${ms.length}人）</h2>
    ${ms.length ? `<div class="tbw" data-ks="mt"><table class="tb"><thead><tr><th>期</th><th>名字</th><th>下の名前</th><th>区別</th><th>表示</th><th>不参加</th><th>出る曲</th><th><span class="vh">操作</span></th></tr></thead><tbody>
    ${ms.map(m => `<tr class="${m.absent ? 'abs' : ''}"><td><input class="tin" data-defer data-bind="year" data-m="${m.id}" aria-label="${esc(nm[m.id].full)}の期" value="${esc(m.year ?? '')}" style="width:58px" inputmode="numeric"></td>
      <td><input class="tin" data-defer data-bind="name" data-m="${m.id}" aria-label="${esc(nm[m.id].full)}の名字" value="${esc(m.name)}" style="min-width:80px"></td>
      <td><input class="tin" data-defer data-bind="given" data-m="${m.id}" aria-label="${esc(nm[m.id].full)}の下の名前" value="${esc(m.given ?? '')}" style="min-width:70px" placeholder="—"></td>
      <td><input class="tin" data-defer data-bind="alias" data-m="${m.id}" aria-label="${esc(nm[m.id].full)}の区別" value="${esc(m.alias ?? '')}" style="width:70px" placeholder="—"></td>
      <td>${esc(nm[m.id].full)}</td>
      <td><label class="tick"><input type="checkbox" data-bind="absent" aria-label="${esc(nm[m.id].full)}は不参加" data-m="${m.id}" ${m.absent ? 'checked' : ''}></label></td>
      <td>${cnt[m.id] || 0}曲</td>
      <td><button class="ibtn" data-act="delMember" data-v="${m.id}" title="削除" aria-label="${esc(nm[m.id].full)}を削除">${ic('trash')}</button></td></tr>`).join('')}
    </tbody></table></div>` : '<p class="hint">まだいません。</p>'}
  </div></div>`;
}

/* --- 個人別タブ --- */
/* いちばん前の段（席のある段のうち、観客にいちばん近い段） */
const frontRow = p => (p.rows || []).findIndex(r => r.seats.some(s => !s.gap));
const PSORT = { '': '期の順', most: '最前列が多い順', least: '最前列が少ない順' };
function personTable(nm, short) {
  const ps = songList(), F = ps.map(frontRow), info = Object.fromEntries(memberList().map(m => { const at = ps.map(p => seatOfMember(p, m.id)); return [m.id, { at, n: at.filter(Boolean).length, f: at.filter((q, i) => q && q.ri === F[i]).length }]; }));
  const ms = memberList(), dir = { most: -1, least: 1 }[ui.pSort]; if (dir) ms.sort((a, b) => !info[a.id].n - !info[b.id].n || dir * (info[a.id].f - info[b.id].f) || dir * (info[a.id].f / (info[a.id].n || 1) - info[b.id].f / (info[b.id].n || 1)));
  const cell = (q, i) => { const p = ps[i]; if (!q) return '<td class="c no">—</td>'; const r = roleOf(q.s.r); return `<td class="c ${q.ri === F[i] ? 'fr' : ''}">${q.ri + 1}段${q.ci + 1}番${r ? `<span class="tag" style="margin-left:4px"><i style="background:${esc(r.color)}"></i>${short ? '' : esc(partOf(p, r))}</span>` : ''}${q.s.star ? ' <span class="stx">★</span>' : ''}</td>`; };
  return `<table class="tb grid-pers"><thead><tr><th class="nw">名前</th><th class="nw">最前列</th><th class="nw">出る曲</th>${ps.map(p => `<th title="${esc(p.title)}">${esc(pieceName(p))}</th>`).join('')}</tr></thead><tbody>
    ${ms.map(m => { const x = info[m.id]; return `<tr class="${m.absent ? 'abs' : ''}"><td style="white-space:nowrap">${RO() || short ? esc(nm[m.id].full) : `<button class="nmb" data-act="me" data-v="${m.id}" title="この人の出番だけを見る">${esc(nm[m.id].full)}</button>`}${m.absent ? '（不参加）' : ''}</td><td class="c num"><b>${x.f}</b>回</td><td class="c num">${x.n}曲</td>${x.at.map(cell).join('')}</tr>`; }).join('')}
  </tbody></table>`;
}
function personHTML() {
  if (!RO() && S().members[ui.me]) return myHTML(ui.me);
  const nm = nameMap();
  const none = memberList().filter(m => !m.absent && !songList().some(p => seatOfMember(p, m.id)));
  return `<div class="page" style="max-width:none"><div class="panel"><h2>個人別の出番</h2>
    <p class="hint" style="margin-top:0">「2段3番」は、前（観客側）から2段目の、左から3番目の席です。★は着席の基準となる人です。「最前列」は、いちばん前の段に座る曲の数で、その席は黄色で示します。${RO() ? '' : '名前を押すと、その人の席・入退場・運ぶ椅子だけのページが開きます。'}</p>
    <p style="margin:0 0 10px"><label class="srt">並べ方 <select data-psort>${Object.entries(PSORT).map(([k, t]) => `<option value="${k}" ${ui.pSort === k ? 'selected' : ''}>${t}</option>`).join('')}</select></label></p>
    ${none.length && !RO() ? `<p class="warn err">どの曲にも座っていない人：${none.map(m => esc(nm[m.id].full)).join('、')}</p>` : ''}
    <div class="tbw" data-ks="pt">${personTable(nm)}</div>
    <p><button class="btn" data-act="pdfPerson">この表を PDF にする</button></p></div></div>`;
}

/* --- 自分の出番（1 人分のページ。見るだけのリンクでは 1 つのタブ、編集する人は「個人別」の名前から開く） --- */
const seatNo = q => `${q.ri + 1}段目の左から${q.ci + 1}番目`;
/* 曲の並びの小さい図。marks＝目立たせる席 { 席の id: [種類, 中に書く字] } */
function miniMap(p, marks, label) {
  const pos = seatPos(p), rows = (p.rows || []).length, X = Math.max(PITCH * 3, ...Object.values(pos).map(q => Math.abs(q.x))) + SEAT_W / 2 + 6, H = rows * 62 + 4;
  return `<div class="mini"><span class="mw">上手</span><div class="mg"><span class="ma">観客</span><svg viewBox="${-X} -4 ${2 * X} ${H}" style="max-width:${Math.min(460, 2 * X * .62)}px" role="img" aria-label="${esc(label)}"><path class="ml0" d="M0 -4V${H}"/>${allSeats(p).filter(x => !x.s.gap).map(({ s, ri }) => { const m = marks[s.id], x = pos[s.id].x; return `<g class="${m ? m[0] : ''}"><rect x="${x - SEAT_W / 2}" y="${ri * 62}" width="${SEAT_W}" height="46" rx="9"/>${m?.[1] ? `<text x="${x}" y="${ri * 62 + 33}" text-anchor="middle">${m[1]}</text>` : ''}</g>`; }).join('')}</svg></div><span class="mw">下手</span></div>`;
}
/* 1 人が、曲ごとにどこに座り、どう出入りし、曲の間にどの椅子を運ぶか。シミュレーションと同じ計算から取り出す */
function myPlan(mid) {
  const M = simBuild(noMoves() ? 'people' : 'both'), tr = M.segs.filter(g => g.type === 'trans');
  const inFile = fs => { for (const f of fs || []) { const k = f.list.findIndex(e => e.m === mid); if (k >= 0) return { f, k, e: f.list[k] }; } return null; };
  return M.slides.map((sl, i) => {
    const a = tr.find(g => g.to === i), b = tr.find(g => g.from === i), seat = sl.seats.find(q => q.m === mid) || null;
    return { p: sl.p, prev: M.slides[i - 1]?.p || null, seat, seats: sl.seats, in: inFile(a?.in), out: inFile(b?.out), moved: !!a?.move.some(e => e.m === mid), work: (a?.work?.tasks || []).filter(t => t.who === mid), crew: a?.tasks.length ? crewGroups(a.tasks, crewDir(sl.p)).find(q => q.key === mid) : null };
  });
}
function myHTML(mid) {
  const nm = nameMap(), me = nm[mid], N = m => esc(nm[m]?.full || '（削除した部員）'), L = myPlan(mid), own = L.filter(x => x.seat), front = own.filter(x => x.seat.ri === frontRow(x.p)).length, chairs = L.reduce((a, x) => a + x.work.length, 0);
  const flow = (x, K) => {
    const q = K === 'In' ? x.in : x.out, p = x.p, isIn = K === 'In';
    if (!q) return isIn && x.moved ? '前の曲から舞台に残り、<b>席を移る</b>' : `舞台に残る<span class="hint">（${isIn ? '前の曲から続けて出る' : '次の曲にも続けて出る'}）</span>`;
    const { f, k, e } = q, many = new Set(rowNums(p, K, true).filter((_, ri) => p.rows[ri].seats.length && !idleRow(p, ri))).size > 1;
    const sub = [many ? `段の順番${String.fromCodePoint(0x245f + Math.min(20, rowNums(p, K, true)[f.ri]))}` : '', k ? `${k + 1}人目（${N(f.list[k - 1].m)}の次）` : f.list.length > 1 ? '列の先頭' : '', isIn ? (p.sit === 'all' ? '全員そろってから座る' : '着いたら座る') : p.stand === 'each' ? '順番が来たら立つ' : '全員いっせいに立ってから出る'].filter(Boolean).join('・');
    return `<b>${DIR[f.side]}${isIn ? 'から' : 'へ'}</b>${e.auto ? '<span class="hint">（方向は未定。席に近い側）</span>' : ''}<small>${sub}</small>`;
  };
  const song = x => {
    const p = x.p, q = x.seat; if (!q) return `<li class="mys off"><h3>${esc(pieceName(p))}</h3><span class="hint">出番なし</span></li>`;
    const role = roleOf(q.s.r), near = o => x.seats.find(z => z.ri === q.ri && z.ci === q.ci + o), side = [[-1, '左'], [1, '右']].map(([o, t]) => near(o) ? `${t}は${N(near(o).m)}` : '').filter(Boolean).join('、');
    return `<li class="mys"><h3>${esc(pieceName(p))}${p.tuning ? `<span class="tn">${esc(p.tuning)}</span>` : ''}</h3>
      ${miniMap(p, { [q.sid]: ['me', '自分'] }, `席は${seatNo(q)}`)}
      <dl><dt>席</dt><dd><b>${seatNo(q)}</b>${q.ri === frontRow(p) ? '<span class="badge">最前列</span>' : ''}<small>${[role ? `<span class="tag"><i style="background:${esc(role.color)}"></i>${esc(partOf(p, role))}</span>` : '', q.s.star ? '★ 着席の基準' : '', q.s.label ? esc(q.s.label) : '', side ? `となり：${side}` : ''].filter(Boolean).join('・')}</small></dd>
      <dt>入場</dt><dd>${flow(x, 'In')}</dd><dt>退場</dt><dd>${flow(x, 'Out')}</dd></dl></li>`;
  };
  const work = x => {
    if (!x.work.length) return '';
    const at = (p, t) => { const f = findSeat(p, t.id); return f ? seatNo(f) : `${t.ri + 1}段目`; };
    const line = t => !t.from ? `舞台袖から、<b>${at(x.p, t.to)}</b>へ出す` : !t.to ? `<b>${at(x.prev, t.from)}</b>を、舞台袖へ片付ける` : `<b>${at(x.prev, t.from)}</b>を、<b>${at(x.p, t.to)}</b>へ${t.from.ri === t.to.ri ? 'ずらす' : '運ぶ'}`;
    const dn = {}, up = {}; x.work.forEach((t, i) => { if (t.to) dn[t.to.id] = ['add', i + 1]; if (t.from) up[t.from.id] = ['del', i + 1]; });
    const map = (p, m, t) => Object.keys(m).length ? `<figure><figcaption>${t}</figcaption>${miniMap(p, m, t)}</figure>` : '';
    return `<li class="mys chw"><h3>席移動<span class="tn">${esc(pieceName(x.prev))} → ${esc(pieceName(x.p))}</span></h3>
      <p class="lead">椅子を<b>${x.work.length}脚</b>動かします。<b>${TE[x.crew.in]}から入り、${TE[x.crew.out]}へ</b>戻ります。</p><ol>${x.work.map(t => `<li>${line(t)}</li>`).join('')}</ol>
      <div class="mfs">${map(x.prev, up, '持ち上げる椅子（前の曲の並び）')}${map(x.p, dn, '置く場所（次の曲の並び）')}</div></li>`;
  };
  const by = Object.fromEntries(L.map(x => [x.p.id, x])), list = pieceList().map(p => isBreak(p) ? `<li class="mybrk">${esc(pieceName(p))}</li>` : work(by[p.id]) + song(by[p.id])).join('');
  const link = RO() || S().meta?.view;
  return `<div class="page my"><div class="panel myh">
    <div class="myt"><h2>${esc(me.full)}<small>さんの出番</small></h2><button class="btn sm" data-act="me" data-v="">${RO() ? '名前を選び直す' : '個人別の表へ戻る'}</button></div>
    <p class="mysum"><span>出る曲<b>${own.length}</b>曲</span><span>最前列<b>${front}</b>回</span>${noMoves() ? '' : `<span>運ぶ椅子<b>${chairs}</b>脚</span>`}</p>
    <p class="hint">左右は、舞台で客席に向いたときの向きです。左が上手、右が下手です。</p>
    ${link ? `<p style="margin:10px 0 0"><button class="btn sm" data-act="meLink" data-v="${mid}">この人のページのリンクをコピー</button></p>` : '<p class="hint">「設定」で見るだけのリンクを作ると、このページのリンクを本人に送れます。</p>'}</div>
    ${songList().length ? `<ol class="myl">${list}</ol>` : '<div class="empty-hint"><p>まだ曲がありません。</p></div>'}</div>`;
}
/* 名前を選ぶ画面。期ごとに分けて並べる */
function mePickHTML() {
  const nm = nameMap(), on = new Set(songList().flatMap(p => allSeats(p).map(x => x.s.m))), ms = memberList().filter(m => !m.absent || on.has(m.id)), ys = [...new Set(ms.map(m => String(m.year ?? '')))];
  return `<div class="page my"><div class="panel"><h2>自分の名前を選ぶ</h2><p style="margin-top:0">自分の席、入る袖と出る袖、運ぶ椅子だけを、曲順に見られます。選んだ名前は、この端末が覚えます。</p>
    ${ms.length ? ys.map(y => `<h3>${y ? esc(y) + '期' : '期なし'}</h3><div class="roster">${ms.filter(m => String(m.year ?? '') === y).map(m => `<button class="chip" data-act="me" data-v="${m.id}">${esc(nm[m.id].full)}</button>`).join('')}</div>`).join('') : '<p class="hint">まだ部員がいません。</p>'}</div></div>`;
}
const meTab = () => S().members[ui.me] ? myHTML(ui.me) : mePickHTML();

/* --- 点検のタブ：見落としをまとめて探す --- */
/* lv＝fix（直すところ）・todo（決めていないところ）・look（確かめるところ）。l＝1 件ずつ { p, t: 中身, b: ボタンの字, a: ボタンの動き } */
function checks() {
  const nm = nameMap(), songs = songList(), N = m => esc(nm[m]?.full || '（削除した部員）'), out = [];
  const add = (lv, k, title, hint, l) => { if (l.length) out.push({ lv, k, title, hint, l }); };
  const seats = (p, l) => `data-act="ckGo" data-k="seat" data-p="${p.id}" data-v="${l.map(x => x.s.id).join()}"`, go = (k, p) => `data-act="ckGo" data-k="${k}" ${p ? `data-p="${p.id}"` : ''}`;
  const real = p => allSeats(p).filter(x => !x.s.gap), per = f => songs.flatMap((p, i) => f(p, i) || []), rowsT = l => { const n = {}; for (const x of l) n[x.ri + 1] = (n[x.ri + 1] || 0) + 1; return Object.entries(n).map(([k, v]) => `${k}段目に${v}`).join('、'); };
  add('fix', 'dup', '同じ人が2か所に座っている', '', per(p => { const d = [...pieceStats(p).dup]; return d.map(m => ({ p, t: N(m), b: '席を見る', a: seats(p, real(p).filter(x => x.s.m === m)) })); }));
  add('fix', 'abs', '不参加の人が座っている', '', per(p => { const l = real(p).filter(x => S().members[x.s.m]?.absent); return l.length ? { p, t: l.map(x => N(x.s.m)).join('、'), b: '席を見る', a: seats(p, l) } : null; }));
  add('fix', 'gone', '削除した部員の席が残っている', '', per(p => { const l = real(p).filter(x => x.s.m && !S().members[x.s.m]); return l.length ? { p, t: `${l.length}席`, b: '席を見る', a: seats(p, l) } : null; }));
  const plans = noMoves() ? [] : songs.map((p, i) => i ? { p, prev: songs[i - 1], it: planOf(songs[i - 1], p).rows.flatMap(r => r.items.filter(x => x.kind !== 'stay').map(x => ({ ...x, ri: r.ri, m: p.crew?.[x.key] }))) } : null).filter(Boolean);
  const mv = x => ({ p: x.p, name: `${esc(pieceName(x.prev))} → ${esc(pieceName(x.p))}`, b: '席移動を見る', a: go('mv', x.p) });
  add('fix', 'cabs', '不参加の人が椅子を運ぶ担当になっている', '', plans.flatMap(x => { const l = [...new Set(x.it.filter(i => S().members[i.m]?.absent).map(i => i.m))]; return l.length ? [{ ...mv(x), t: l.map(N).join('、') }] : []; }));
  add('fix', 'same', '「増減なし」なのに、席の並びがそろっていない', '', sameOn() && !noMoves() ? [{ t: '「設定」の「そろえ直す」でそろえられます', b: '設定を開く', a: go('same') }] : []);
  const used = p => real(p).some(x => x.s.m);
  add('todo', 'none', 'だれも座っていない曲', '', per(p => used(p) ? null : { p, t: real(p).length ? `${real(p).length}席すべて空席` : '席がまだない', b: '曲を開く', a: go('card', p) }));
  add('todo', 'empty', '空席がある', '', sameOn() ? [] : per(p => { const l = real(p).filter(x => !x.s.m); return used(p) && l.length ? { p, t: `${l.length}席<span class="hint">（${rowsT(l)}）</span>`, b: '席を見る', a: seats(p, l) } : null; }));
  add('todo', 'crew', '椅子を運ぶ担当が決まっていない', '', plans.flatMap(x => { const l = x.it.filter(i => !S().members[i.m]); return l.length ? [{ ...mv(x), t: `${l.length}脚<span class="hint">（${rowsT(l)}）</span>` }] : []; }));
  add('todo', 'dir', '入退場の方向が決まっていない', '決めないままだと、席に近い側から出入りする動きになります。', per(p => { const f = k => { const l = (p.rows || []).map((r, ri) => [r, ri]).filter(([r, ri]) => r.seats.some(q => !q.gap) && !idleRow(p, ri)), no = l.filter(([r]) => !r[k]); return !no.length ? '' : no.length === l.length ? '全部の段' : no.map(([, ri]) => ri + 1).join('・') + '段目'; }, a = f('in'), b = f('out'); return a || b ? { p, t: a === b ? `入場・退場とも${a}` : [a && `入場は${a}`, b && `退場は${b}`].filter(Boolean).join('、'), b: '方向を決める', a: `data-act="flow" data-p="${p.id}"` } : null; }));
  add('todo', 'title', '曲名が入っていない', '', per(p => p.title ? null : { p, t: '', b: '曲名を入れる', a: go('setlist') }));
  const ms = memberList().filter(m => !m.absent), on = new Set(songs.flatMap(p => real(p).map(x => x.s.m))), idle = songs.some(used) ? ms.filter(m => !on.has(m.id)) : [];
  add('look', 'idle', 'どの曲にも座っていない人', '不参加の人は、「部員」で不参加にすると、ここに出なくなります。', idle.length ? [{ t: idle.map(m => N(m.id)).join('、'), b: '部員を開く', a: go('members') }] : []);
  const names = {}; for (const m of ms) (names[nm[m.id].full] ||= []).push(m); const twin = Object.entries(names).filter(([, l]) => l.length > 1);
  add('look', 'twin', '表示が同じで見分けられない人', '「部員」で「区別」の欄に下の名前などを入れると、見分けられます。', twin.map(([n, l]) => ({ t: `${esc(n)}（${l.length}人）`, b: '部員を開く', a: go('members') })));
  add('look', 'cmt', '解決していないコメント', '', per(p => { const n = openComments(p.id).length; return n ? { p, t: `${n}件`, b: 'コメントを読む', a: go('cmt', p) } : null; }));
  return out;
}
const CK_LV = { fix: ['直すところ', 'warn'], todo: ['決めていないところ', 'note'], look: ['確かめるところ', 'cmt'] };
function checkHTML() {
  const l = checks(), n = lv => l.filter(g => g.lv === lv).reduce((a, g) => a + g.l.length, 0);
  if (!songList().length) return '<div class="page"><div class="empty-hint"><p>まだ曲がありません。「設定」の「セトリ」で曲を入れると、ここで見落としを探せます。</p></div></div>';
  const it = x => `<li><span class="ct">${x.name || x.p ? `<b>${x.name || esc(pieceName(x.p))}</b>` : ''}<span>${x.t}</span></span><button class="btn sm" ${x.a} aria-label="${x.name || x.p ? `「${x.name || esc(pieceName(x.p))}」の` : ''}${x.b}">${x.b}</button></li>`;
  const grp = g => { const k = 'ck-' + g.k, open = ui.open[k] ?? g.l.length <= (g.lv === 'fix' ? 6 : 3); return `<details class="ckg" data-open="${k}" ${open ? 'open' : ''}><summary><b>${g.title}</b><span class="badge">${g.l.length}件</span></summary>${g.hint ? `<p class="hint">${g.hint}</p>` : ''}${g.k === 'crew' ? '<p><button class="btn sm" data-act="crewAuto">未定の椅子に、仮の担当をまとめて入れる</button></p>' : ''}<ul>${g.l.map(it).join('')}</ul></details>`; };
  return `<div class="page ck"><div class="panel"><h2>点検</h2>
    ${l.length ? `<p style="margin-top:0">全部の曲から、見落としを探しました。直すと、ここから消えます。</p><p class="mysum">${Object.entries(CK_LV).map(([k, [t]]) => `<span class="n-${k} ${n(k) ? '' : 'zero'}">${t}<b>${n(k)}</b>件</span>`).join('')}</p>` : `<p class="ckok">${ic('check')} 見落としは見つかりませんでした。</p>`}
    <p class="hint" style="margin-bottom:0">調べること：同じ人の重複、不参加・削除した人の席、空席、椅子を運ぶ担当、入退場の方向、曲名、出番のない人、見分けられない名前、コメント。</p></div>
    ${Object.entries(CK_LV).map(([k, [t, i]]) => n(k) ? `<div class="panel ck-${k}"><h2>${ic(i)} ${t}</h2>${l.filter(g => g.lv === k).map(grp).join('')}</div>` : '').join('')}</div>`;
}
/* 点検の「見る」：その場所を開いて、席なら選んだ状態にする */
function checkGo(k, pid, v) {
  const to = (tab, sel, block = 'start') => { ui.tab = tab; LS.set('seat.tab', tab); render(); setTimeout(() => $(sel)?.scrollIntoView({ block }), 80); };
  ui.sel = null; ui.pick = null;
  if (k === 'members') { scrollTo(0, 0); return to('members', '.page'); }
  if (k === 'same') return to('settings', '#same'); if (k === 'setlist') return to('settings', '#setlist');
  ui.act = pid; ui.mv = null;
  if (k === 'mv') { ui.open['mv-' + pid] = true; ui.mv = pid; return to('board', `[data-card="mv-${pid}"]`); }
  if (k === 'cmt') { ui.side = 'comments'; ui.sideMin = false; }
  if (k === 'seat') { const ids = v.split(','); ui.sel = { pid, sids: new Set(ids) }; return to('board', `[data-seat="${ids[0]}"]`, 'center'); }
  to('board', `[data-card="${pid}"]`);
}

/* --- シミュレーションのタブ --- */
/* 曲・段ごとの入退場の方向から、開演の入場 → 各スライド → 最後の退場までを動かして見せる。
   計算は sim.js。動いているあいだは全体を描き直さず、人の位置だけを直接書き換える。 */
let SIM = null, simRaf = 0;
/* 入場・退場で段が動く順番。はじめの設定は前の段（観客側）から */
const ORDERS = { '': '前の段から', back: '後ろの段から', all: '全部の段いっしょに', row: '段ごとに決める' };
const rowRank = (p, K) => (p.rows || []).map((r, ri) => ({ back: -ri, all: 0, row: r['n' + K] || ri + 1 })[p['ord' + K]] ?? ri);
/* 増減なしの公演で、その曲ではだれも座らない段。入・退の印を付けず、順番にも数えない */
const idleRow = (p, ri) => sameOn() && !p.rows[ri].seats.some(s => s.m) && allSeats(p).some(x => x.s.m);
/* 1 から始まる段の順番。席のない段は数えない。shown＝座席表に出す番号 */
const rowNums = (p, K, shown) => { const r = rowRank(p, K), u = [...new Set(r.filter((_, i) => p.rows[i].seats.length && !(shown && idleRow(p, i))))].sort((x, y) => x - y); return r.map(x => Math.max(1, u.indexOf(x) + 1)); };
/* 前の曲との間で全員が袖へはけるか。決めていなければ、はける */
const wingsOf = p => p.wings || 'all';
const SITS = { '': '着いた人から', all: '全員そろって' }, STANDS = { '': '全員いっせいに', each: '出る番の人から' }, WINGS = { all: '全員いったん舞台袖にはける', stay: '続けて出る人は舞台に残る' };
/* 椅子を動かす人の、入る袖・戻る袖 */
const crewDir = p => ({ L: { ...CREW_DIR.L, ...p.crewDir?.L }, R: { ...CREW_DIR.R, ...p.crewDir?.R } });
const TE = { L: '上手', R: '下手' };
const crewDirText = p => { const c = crewDir(p), t = x => `${TE[x.in]}から入り、${TE[x.out]}へ`; return t(c.L) === t(c.R) ? `運ぶ人は全員、${t(c.L)}` : `運ぶ人：上手側は${t(c.L)}／下手側は${t(c.R)}`; };
async function crewDirDialog(pid) {
  const p = songList().find(x => x.id === pid), prev = p && prevPiece(pid); if (!prev) return; const c = crewDir(p), many = songList().length > 2;
  const sel = (g, k, name) => `<td><select data-cd="${g}${k}" aria-label="${TE[g]}に近い人の${name}">${['L', 'R'].map(x => `<option value="${x}" ${c[g][k] === x ? 'selected' : ''}>${TE[x]}${k === 'in' ? 'から' : 'へ'}</option>`).join('')}</select></td>`;
  const v = await modal('椅子を運ぶ人の入退場', `<p class="hint" style="margin-top:0">「${esc(pieceName(prev))} → ${esc(pieceName(p))}」の席移動で、椅子を運ぶ人が出てくる袖と戻る袖です。上手・下手のどちらに近いかは、その人が動かす椅子の場所で決まります。</p>
    <table class="tb flowt"><thead><tr><th>運ぶ人</th><th>入場</th><th>退場</th></tr></thead><tbody>${['L', 'R'].map(g => `<tr><td>${TE[g]}に近い人</td>${sel(g, 'in', '入場')}${sel(g, 'out', '退場')}</tr>`).join('')}</tbody></table>
    <p class="hint">袖から出す椅子は入る側の袖から、片付ける椅子は戻る側の袖へ運びます。図の左が上手、右が下手です。</p>
    ${many ? '<label class="chk"><input type="checkbox" id="cdAll"> ほかの席移動にも同じ設定を使う</label>' : ''}`,
    [{ t: 'キャンセル', v: null }, { t: '決める', v: 'ok', pri: true }], { focus: '[data-cd]', read: () => { const g = k => $(`.modal [data-cd="${k}"]`).value; return { dir: { L: { in: g('Lin'), out: g('Lout') }, R: { in: g('Rin'), out: g('Rout') } }, all: !!$('#cdAll')?.checked }; } });
  if (!v) return; const fn = OP.meta({ crewDir: v.dir });
  if (!v.all) return pieceTx(pid, fn);
  const rs = await commitMany(songList().slice(1).map(q => ['pieces', q.id, x => { if (x) fn(x); return x || undefined; }])); if (!rs.every(x => x.ok)) toast('変えられなかった曲があります。ネットの接続を確かめてください');
}
/* 前の曲からの椅子の動かし方（plan）と、だれがどの椅子を運ぶか（tasks） */
const chairWork = (prev, p) => { const plan = planOf(prev, p), c = p.crew || {}; return { plan, tasks: chairTasks(plan, k => S().members[c[k]] ? c[k] : '') }; };
const simSlides = () => songList().map((p, i, l) => { const pos = seatPos(p); return { p, clear: i > 0 && wingsOf(p) === 'all', sit: p.sit, stand: p.stand, crewDir: crewDir(p), rankIn: rowRank(p, 'In'), rankOut: rowRank(p, 'Out'), ...(i ? chairWork(l[i - 1], p) : {}), half: (p.rows || []).map(r => Math.max(0, ...r.seats.map(s => Math.abs(pos[s.id].x)))), seats: allSeats(p).filter(x => x.s.m).map(({ s, ri, ci }) => ({ sid: s.id, m: s.m, s, x: pos[s.id].x, ri, ci, in: p.rows[ri].in || '', out: p.rows[ri].out || '' })) }; });
const STAGE_Y = TOP + 26; /* 舞台の図では、1段目の前に立つ人の分だけ下げる */
const MODES = { both: '人＋席移動', chairs: '席移動だけ', people: '人だけ' };
/* 椅子が動かない公演では、人の動きだけを見せる */
const simMode = () => noMoves() ? 'people' : ui.sim.mode;
function simBuild(mode = simMode()) {
  const slides = simSlides(), maxX = Math.max(PITCH, ...slides.flatMap(s => Object.values(seatPos(s.p)).map(q => Math.abs(q.x))));
  return { slides, ...buildSim(slides, { pitch: PITCH, rowH: ROW_H, maxX, order: ui.sim.order, mode }) };
}
/* 椅子を動かしている間の、椅子の場所と色。運ばない椅子（stay）と、運ぶ椅子（tasks と同じ並び） */
function workChairs(M, g) {
  const col = i => Object.fromEntries(allSeats(M.slides[i].p).map(({ s }) => [s.id, roleOf(s.r)?.color || '#fff'])), A = col(g.from), B = col(g.to);
  return { stay: M.slides[g.to].plan.rows.flatMap(r => r.items.filter(i => i.kind === 'stay').map(i => ({ x: i.x, y: r.ri * ROW_H, c: A[i.from] }))), move: g.work.tasks.map(e => ({ e, a: A[e.from?.id] || '#fff', b: B[e.to?.id] || '#fff' })) };
}
const workAt = (g, t) => g.work && t >= g.work.t0 && t < g.work.t1 ? g.work : null;
const mmss = t => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
const slideName = (M, i) => i < 0 ? '開演' : i >= M.slides.length ? '終演' : pieceName(M.slides[i].p);
/* 2つの曲の間に入れた休憩など */
const between = (a, b) => { const l = pieceList(), i = l.findIndex(p => p.id === a.id), j = l.findIndex(p => p.id === b.id); return l.slice(i + 1, j).filter(isBreak).map(p => `${pieceName(p)} → `).join(''); };
const segTitle = (M, g) => g.from < 0 ? `はじめの入場 → ${slideName(M, g.to)}` : g.to >= M.slides.length ? `${slideName(M, g.from)} → おわりの退場` : `${slideName(M, g.from)} → ${between(M.slides[g.from].p, M.slides[g.to].p)}${slideName(M, g.to)}`;

function moveListHTML(M, nm, print) {
  const N = m => esc(nm[m]?.full || '（削除した部員）'), at = q => `${q.ri + 1}段${q.ci + 1}番`;
  /* 段の人数が変わると番号だけでは動きが分からないので、同じ段の中の移動は何席ぶんかも書く */
  const by = (a, b) => a.ri === b.ri ? `<span class="hint">（${b.x < a.x ? '左' : '右'}へ${Math.round(Math.abs(b.x - a.x) / PITCH * 2) / 2}席ぶん）</span>` : '';
  const file = (f, isIn) => `<li>${f.ri + 1}段目：<b>${DIR[f.side]}${isIn ? 'から' : 'へ'}</b>${f.auto ? '<span class="hint">（方向は未定。近い側）</span>' : ''} ${f.list.map(e => N(e.m)).join(' → ')}</li>`;
  /* 段の順番と、それを変えるボタン（入場は次のスライド、退場は前のスライドの設定） */
  const ord = (f, si, K) => {
    const p = M.slides[si].p, o = p['ord' + K] || '', many = new Set(f.map(x => x.ri)).size > 1, how = K === 'In' ? (p.sit === 'all' ? '全員そろってから座る' : '着いた人から座る') : p.stand === 'each' ? '出る番の人から立つ' : 'いっせいに立ってから出る', t = (many ? (o === 'row' ? '決めた順番で' : o === 'all' ? '全部の段がいっしょに' : ORDERS[o] + '順に') + '・' : '') + how;
    return `<li class="mord"><span class="hint">${t}</span>${print || RO() ? '' : `<button class="btn sm" data-act="flow" data-p="${p.id}" data-v="${K}" aria-label="「${esc(pieceName(p))}」の入退場の方向・順番を変える">方向・順番を変える</button>`}</li>`;
  };
  /* 椅子を運ぶ人を、通る袖ごとにまとめる */
  const crewList = g => {
    const p = M.slides[g.to].p, by = {}; for (const e of crewGroups(g.tasks, crewDir(p))) (by[e.in + e.out] ||= []).push(e);
    const who = l => { const n = {}; for (const e of l) { const k = e.key[0] === '?' ? '' : e.key; n[k] = (n[k] || 0) + e.list.length; } return Object.entries(n).sort((a, b) => !a[0] - !b[0] || b[1] - a[1]).map(([m, k]) => `${m ? N(m) : '<b>担当未定</b>'} ${k}脚`).join('、'); };
    return `<div class="mk"><span class="kd c">席移動 ${g.tasks.length}脚</span><ul>${print || RO() ? '' : `<li class="mord"><span class="hint">椅子を運ぶ人</span><button class="btn sm" data-act="crewDir" data-p="${p.id}" aria-label="「${esc(pieceName(p))}」の前の席移動で、運ぶ人の方向を変える">方向を変える</button></li>`}${Object.entries(by).map(([k, l]) => `<li><b>${TE[k[0]]}から${TE[k[1]]}へ</b>：${who(l)}</li>`).join('')}</ul></div>`;
  };
  return M.segs.map((g, i) => {
    if (g.type !== 'trans') return '';
    const n = f => f.reduce((a, x) => a + x.list.length, 0), any = g.out.length || g.move.length || g.in.length || g.tasks.length;
    return `<div class="mvseg"><h3>${esc(segTitle(M, g))}${any ? `<span class="hint">　約${Math.max(1, Math.round(g.t1 - g.t0))}秒</span>` : ''}${print || !any ? '' : ` <button class="btn sm" data-act="simSeg" data-v="${g.to}">${ic('play')} 見る</button>`}</h3>
      ${g.out.length ? `<div class="mk"><span class="kd o">退場 ${n(g.out)}人</span><ul>${ord(g.out, g.from, 'Out')}${g.out.map(f => file(f)).join('')}</ul></div>` : ''}
      ${g.tasks.length ? crewList(g) : ''}
      ${g.move.length ? `<div class="mk"><span class="kd m">移動 ${g.move.length}人</span><ul>${g.in.length || print || RO() || g.to >= M.slides.length ? '' : `<li class="mord"><span class="hint">舞台の上で席を移る</span><button class="btn sm" data-act="flow" data-p="${M.slides[g.to].p.id}" aria-label="「${esc(slideName(M, g.to))}」の入退場の方向・順番を変える">方向・順番を変える</button></li>`}${g.move.map(e => `<li>${N(e.m)}：${at(e.a)} → <b>${at(e.b)}</b>${by(e.a, e.b)}</li>`).join('')}</ul></div>` : ''}
      ${g.in.length ? `<div class="mk"><span class="kd i">入場 ${n(g.in)}人</span><ul>${ord(g.in, g.to, 'In')}${g.in.map(f => file(f, true)).join('')}</ul></div>` : ''}
      ${any ? '' : '<p class="hint" style="margin:0">動く人はいません</p>'}</div>`;
  }).join('');
}

const stageSize = M => ({ w: Math.ceil(2 * (M.wing - 28)), h: STAGE_Y + Math.max(1, ...M.slides.map(s => (s.p.rows || []).length)) * ROW_H + 10 });
/* その時刻の題名（曲名か、どの曲からどの曲へ）と、今していること */
function simCaption(M, g, t) {
  return [g.type === 'hold' ? slideName(M, g.slide) : segTitle(M, g), g.type === 'hold' ? '' : t >= M.dur ? 'おわり' : g.phases.filter(p => p.t0 <= t && t < p.t1).map(p => `${{ out: '退場', move: '移動', in: '入場', chair: '席移動' }[p.kind]} ${p.n}人${p.k ? `で${p.k}脚` : ''}`).join('・')];
}
const simSlideAt = (M, g, t) => Math.max(0, Math.min(M.slides.length - 1, g.type === 'hold' ? g.slide : t >= g.tc ? g.to : g.from));
function simHTML() {
  const M = simBuild(), nm = nameMap(), U = ui.sim;
  if (!M.slides.length) { SIM = null; return '<div class="page"><div class="empty-hint"><p>まだ曲がありません。' + (RO() ? '' : '「設定」の「セトリ」で曲を入れて席に人を並べると、ここで入場・退場の動きを見られます。') + '</p></div></div>'; }
  U.t = Math.min(U.t, M.dur);
  const { w, h } = stageSize(M);
  SIM = { model: M, w, h, els: {}, last: {}, slide: null, phase: null };
  const chairs = M.slides.map((sl, i) => { const pos = seatPos(sl.p); return `<div class="chairs" data-sl="${i}" hidden>${allSeats(sl.p).filter(x => !x.s.gap).map(({ s }) => { const q = pos[s.id], c = roleOf(s.r)?.color; return `<div class="chair" style="left:${q.x + w / 2 - SEAT_W / 2}px;top:${STAGE_Y + q.y + LABEL_H}px;${c ? `background:${esc(c)}` : ''}"></div>${s.label ? `<div class="slabel" style="left:${q.x + w / 2 - SEAT_W / 2}px;top:${STAGE_Y + q.y}px">${esc(s.label)}</div>` : ''}`; }).join('')}</div>`; }).join('');
  const men = Object.keys(M.tracks).map(k => { const mid = k.split('#')[0], d = nm[mid], text = d ? d.n : '（削除）', sz = sizeCls(text, d?.s); return `<div class="seat man ${sz}" data-k="${esc(k)}" hidden><span class="star" hidden>★</span><span class="n">${esc(text)}</span>${d?.s ? `<span class="s">(${esc(d.s)})</span>` : ''}</div>`; }).join('');
  const hands = Object.keys(M.crew).map(k => { const d = nm[k], text = d ? d.n : '未定'; return `<div class="seat man crew ${sizeCls(text, d?.s)}" data-k="c:${esc(k)}" hidden><span class="n">${esc(text)}</span>${d?.s ? `<span class="s">(${esc(d.s)})</span>` : ''}</div>`; }).join('');
  const inIt = new Set([...Object.keys(M.tracks), ...Object.keys(M.crew)].map(k => k.split('#')[0]));
  if (U.who && !inIt.has(U.who)) U.who = '';
  const un = RO() || simMode() === 'people' ? 0 : undecided().length, noSide = M.segs.some(g => g.type === 'trans' && [...g.out, ...g.in].some(f => f.auto));
  return `<div class="page simp">
    <div class="panel simtop">
      ${noMoves() ? '' : `<div class="segm" role="group" aria-label="見るもの">${Object.entries(MODES).map(([k, t]) => `<button data-act="simMode" data-v="${k}" class="${U.mode === k ? 'on' : ''}" aria-pressed="${U.mode === k}">${t}</button>`).join('')}</div>`}
      <div class="simcap"><b id="simC"></b><span id="simP"></span></div>
      <div class="bw" data-ks="stage"><div class="board stage" data-w="${w}" data-h="${h}" style="width:${w}px;height:${h}px">
        ${rowLines(Math.max(1, ...M.slides.map(s => (s.p.rows || []).length)), 0, w, STAGE_Y)}<div class="cline" style="left:${w / 2}px"></div><div class="cmark" style="left:${w / 2}px">✚ 観客（中央）</div>
        <div class="wing" style="left:6px">← 上手</div><div class="wing" style="right:6px">下手 →</div>
        ${chairs}<div id="simW"></div>${men}${hands}</div></div>
      <input type="range" id="simT" data-defer min="0" max="${M.dur.toFixed(2)}" step="0.05" value="${U.t}" aria-label="時刻">
      ${un ? `<p class="note">担当が未定の椅子が${un}脚あります。<button class="btn sm" data-act="crewAuto">仮の担当をまとめて入れる</button></p>` : ''}
      <div class="simctl"><button class="btn" data-act="simStep" data-v="-1" title="前の場面へ" aria-label="前の場面へ">${ic('prev')}</button><button class="btn pri" id="simB" data-act="simPlay"></button><button class="btn" data-act="simStep" data-v="1" title="次の場面へ" aria-label="次の場面へ">${ic('next')}</button>
        <span class="hint" id="simN"></span>
        <label>速さ <select data-sim="speed">${[.5, 1, 2, 4].map(x => `<option value="${x}" ${U.speed === x ? 'selected' : ''}>${x}倍</option>`).join('')}</select></label>
        <label>追う人 <select data-sim="who"><option value="">なし</option>${memberList().filter(m => inIt.has(m.id)).map(m => `<option value="${m.id}" ${U.who === m.id ? 'selected' : ''}>${esc(nm[m.id].full)}</option>`).join('')}</select></label>
        <label>動き方 <select data-sim="order"><option value="seq" ${U.order === 'seq' ? 'selected' : ''}>退場→移動→入場</option><option value="same" ${U.order === 'same' ? 'selected' : ''}>いっせいに</option></select></label><button class="btn" data-act="video">動画にする</button><span class="mb1">${fitBtn()}</span></div>
      <div class="simchips">${M.segs.filter(g => g.type === 'hold').map(g => `<button class="btn sm" data-act="simGo" data-v="${g.t0}" data-sl="${g.slide}">${esc(slideName(M, g.slide))}</button>`).join('')}</div>
      <p class="hint" style="margin-bottom:0">枠の色：<b style="color:var(--in)">緑</b>＝入場、<b style="color:var(--accent)">青</b>＝席の移動、<b style="color:var(--out)">橙</b>＝退場。紺の札は、椅子を動かす人です。時間は、席の間隔を約80cm、歩く速さを毎秒約1mとした目安です。${noSide ? `方向が「未定」の段は、席に近い側を通っています${RO() ? '' : '（下の「方向・順番を変える」で決められます）'}。` : ''}</p>
    </div>
    <div class="panel"><h2>入退場の一覧</h2><p class="hint" style="margin-top:0">${RO() ? '' : '曲と曲の間では、続けて出る人も含めて全員がいったん舞台袖にはけます。段の順番、立つ・座るタイミング、舞台に残るかどうかは「方向・順番を変える」で曲ごとに決められます。'}${RO() || noMoves() ? '' : '椅子を運ぶ担当は「座席表」タブの「席移動」の表で、通る袖は「方向を変える」で決めます。'}名前は歩く順です（同じ段の中では、入場は奥の席の人から、退場は出口に近い人から）。</p>${moveListHTML(U.mode === 'chairs' ? simBuild('both') : M, nm)}
      <p style="margin-bottom:0"><button class="btn" data-act="pdfMoves">この一覧を PDF にする</button></p></div></div>`;
}
/* 描き直したあとに、今の時刻の様子に合わせる */
function simMount() {
  if (ui.view !== 'concert' || ui.tab !== 'sim' || !SIM) { ui.sim.playing = false; return; }
  SIM.els = {}; for (const e of $$('.man', app)) SIM.els[e.dataset.k] = e;
  if (!Object.keys(SIM.els).length && !$('.stage', app)) return;
  SIM.slide = SIM.phase = SIM.work = null; SIM.last = {};
  simApply(); if (ui.sim.playing) simPlay(true);
}
function simApply() {
  const M = SIM?.model; if (!M || !$('.stage', app)) return;
  const t = ui.sim.t, g = segAt(M, t), who = ui.sim.who;
  /* 椅子を動かしている間は、曲ごとの椅子の代わりに、1 脚ずつ動く椅子を出す */
  const wk = workAt(g, t), box = $('#simW');
  if (SIM.work !== (wk && g)) {
    SIM.work = wk && g; const L = wk && workChairs(M, g), at = q => `transform:translate(${q.x + SIM.w / 2 - SEAT_W / 2}px,${q.y + STAGE_Y + LABEL_H}px)`;
    box.innerHTML = wk ? L.stay.map(q => `<div class="chair" style="${at(q)};background:${esc(q.c)}"></div>`).join('') + L.move.map(() => '<div class="chair" hidden></div>').join('') : '';
    SIM.mv = wk ? L.move.map((q, i) => ({ ...q, el: box.children[L.stay.length + i], st: -1 })) : [];
  }
  if (wk) for (const q of SIM.mv) {
    const a = chairAt(M, q.e, t), st = a ? a.st : -1;
    if (st !== q.st) { q.st = st; q.el.hidden = !a; q.el.style.background = st === 2 ? q.b : q.a; q.el.classList.toggle('mvg', st === 1); }
    if (a) q.el.style.transform = `translate(${(a.x + SIM.w / 2 - SEAT_W / 2).toFixed(1)}px,${(a.y + STAGE_Y + LABEL_H).toFixed(1)}px)`;
  }
  const sl = wk ? -1 : simSlideAt(M, g, t);
  if (sl !== SIM.slide) { SIM.slide = sl; for (const e of $$('.chairs', app)) e.hidden = +e.dataset.sl !== sl; }
  const [cap, ph] = simCaption(M, g, t);
  if (cap + ph !== SIM.phase) { SIM.phase = cap + ph; $('#simC').textContent = cap; $('#simP').textContent = ph; for (const b of $$('.simchips button', app)) b.classList.toggle('on', g.type === 'hold' && +b.dataset.sl === g.slide); }
  for (const k in SIM.els) {
    const hand = k.startsWith('c:'), id = hand ? k.slice(2) : k, e = SIM.els[k], a = personAt(hand ? M.crew[id] : M.tracks[id], t);
    if (!a) { if (!e.hidden) e.hidden = true; continue; }
    if (e.hidden) e.hidden = false;
    if (hand) { const me = who === id, key = who; if (SIM.last[k] !== key) { SIM.last[k] = key; e.classList.toggle('me', !!who && me); e.classList.toggle('dim', !!who && !me); } }
    else {
    const s = a.w.seat.s, key = s.id + a.w.slide + a.w.kind + a.moving + who;
    if (SIM.last[k] !== key) {
      SIM.last[k] = key; const bg = roleOf(s.r)?.color || '#fff', c = e.classList, me = who && k.split('#')[0] === who;
      e.style.background = bg; e.style.color = onColor(bg); e.firstElementChild.hidden = !s.star || a.moving;
      for (const x of ['in', 'out', 'move']) c.toggle('w' + x, a.moving && a.w.kind === x);
      c.toggle('me', !!me); c.toggle('dim', !!who && !me); e.style.zIndex = me ? 6 : a.moving ? 5 : 3;
    }
    }
    e.style.transform = `translate(${(a.x + SIM.w / 2 - SEAT_W / 2).toFixed(1)}px,${(a.y + STAGE_Y + LABEL_H).toFixed(1)}px) scale(${(1 - .28 * a.k).toFixed(3)})`;
  }
  const r = $('#simT'); if (r && +r.value !== t) r.value = t;
  $('#simN').textContent = `${mmss(t)} / ${mmss(M.dur)}`; r?.setAttribute('aria-valuetext', `${mmss(t)} ${cap}`);
  const B = $('#simB'), bs = ui.sim.playing ? 'pause' : t >= M.dur ? 'again' : 'play'; if (B.dataset.s !== bs) { B.dataset.s = bs; B.innerHTML = `${ic(bs)} ${{ pause: '止める', again: 'もう一度', play: '再生' }[bs]}`; }
}
function simPlay(on) {
  cancelAnimationFrame(simRaf); const U = ui.sim, M = SIM?.model; if (!M) return;
  if (on && U.t >= M.dur) U.t = 0;
  U.playing = on; simApply(); if (!on) return;
  let last = performance.now();
  const step = now => {
    if (!U.playing || !SIM) return;
    U.t = Math.min(SIM.model.dur, U.t + Math.min(.1, (now - last) / 1000) * U.speed); last = now;
    if (U.t >= SIM.model.dur) U.playing = false;
    simApply(); if (U.playing) simRaf = requestAnimationFrame(step);
  };
  simRaf = requestAnimationFrame(step);
}
function simGo(t, play = false) { if (!SIM) return; ui.sim.t = t; simPlay(play); }
/* 前・次のスライドが整ったところへ飛ぶ */
function simStep(d) {
  const M = SIM?.model; if (!M) return;
  const ts = [0, ...M.segs.filter(g => g.type === 'hold').map(g => g.t0), M.dur], t = ui.sim.t;
  simGo(d > 0 ? ts.find(x => x > t + .01) ?? M.dur : [...ts].reverse().find(x => x < t - (ui.sim.playing ? 1 : .01)) ?? 0, ui.sim.playing);
}

/* シミュレーションを動画にする */
const VW = 1280, VTOP = 84;
function simPainter(M) {
  const { w, h } = stageSize(M), k = VW / w, H = Math.max(720, Math.ceil((h * k + VTOP + 12) / 2) * 2), y0 = Math.round(VTOP + Math.max(0, (H - VTOP - 12 - h * k) / 2)), who = ui.sim.who, nm = nameMap(), title = S().meta.title || '', nR = Math.max(1, ...M.slides.map(s => (s.p.rows || []).length));
  const F = (px, wt = 700) => `${wt} ${px}px "Noto Sans JP", "Hiragino Sans", "Yu Gothic UI", sans-serif`, POS = M.slides.map(sl => { const pos = seatPos(sl.p); return allSeats(sl.p).filter(x => !x.s.gap).map(({ s }) => ({ x: pos[s.id].x + w / 2 - SEAT_W / 2, y: STAGE_Y + pos[s.id].y + LABEL_H, c: roleOf(s.r)?.color || '#fff', label: s.label })); });
  const men = Object.keys(M.tracks).map(key => { const mid = key.split('#')[0], d = nm[mid], n = d ? d.n : '（削除）', c = [...n].length; return { t: M.tracks[key], mid, n, s: d?.s ? `(${d.s})` : '', px: c >= 5 ? 12.5 : c === 4 ? 16 : d?.s ? 20 : c === 3 ? 21 : 27 }; });
  const hands = Object.keys(M.crew).map(key => { const d = nm[key], n = d ? d.n : '未定', c = [...n].length; return { t: M.crew[key], mid: key, crew: true, n, s: d?.s ? `(${d.s})` : '', px: c >= 5 ? 12.5 : c === 4 ? 16 : d?.s ? 20 : c === 3 ? 21 : 27 }; });
  const WORK = new Map(M.segs.filter(g => g.work).map(g => [g, workChairs(M, g)])); men.push(...hands);
  const box = (g, x, y, bw, bh, r) => { g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + bw, y, x + bw, y + bh, r); g.arcTo(x + bw, y + bh, x, y + bh, r); g.arcTo(x, y + bh, x, y, r); g.arcTo(x, y, x + bw, y, r); g.closePath(); };
  const EDGE = { in: ['#157a47', 'rgba(27,154,89,.35)'], move: ['#2f6fd6', 'rgba(47,111,214,.35)'], out: ['#b05205', 'rgba(217,115,13,.35)'] };
  const text = (g, s, x, y, max) => g.fillText(s, x, y, max);
  /* 人の位置は画素にぴったり合わせる。にじみが変わらないので、前のコマをずらすだけで済み、画質を落とさずに軽くなる */
  const px = v => Math.round(v * k) / k, at = a => [px(a.x + w / 2), px(a.y + STAGE_Y + LABEL_H + SEAT_H / 2)];
  /* 絵が前のコマと同じかどうかを見分ける文字 */
  const key = t => { const seg = segAt(M, t); return simCaption(M, seg, t).join() + simSlideAt(M, seg, t) + men.map(e => { const a = personAt(e.t, t); return a ? `${at(a)}/${a.k.toFixed(2)}${a.moving ? a.w.kind : a.w.seat.s.id}` : ''; }).join() + (workAt(seg, t) ? seg.work.tasks.map(e => (t >= e.pick) + (t >= e.place)).join('') : ''); };
  const busy = t => men.filter(e => personAt(e.t, t)?.moving).length;
  const draw = (g, t) => {
    const seg = segAt(M, t), [cap, ph] = simCaption(M, seg, t);
    g.setTransform(1, 0, 0, 1, 0, 0); g.globalAlpha = 1; g.fillStyle = '#fbfaf7'; g.fillRect(0, 0, VW, H); g.fillStyle = '#1f2d4f'; g.fillRect(0, 0, VW, VTOP - 8);
    g.textBaseline = 'middle'; g.textAlign = 'left'; g.fillStyle = '#fff'; g.font = F(32); const cw = Math.min(860, g.measureText(cap).width); text(g, cap, 24, 39, 860); g.font = F(26); g.fillStyle = '#ffd98a'; text(g, ph, 24 + cw + 24, 40, 330);
    g.textAlign = 'right'; g.font = F(18, 500); g.fillStyle = '#cfd6e6'; if (cw + g.measureText(title).width + 420 < VW) text(g, title, VW - 24, 40, 300);
    g.setTransform(k, 0, 0, k, 0, y0);
    g.fillStyle = '#cdd4df'; for (let ri = 1; ri < nR; ri++) g.fillRect(0, px(lineY(ri, STAGE_Y)), w, 2 / k); /* 段の境目 */
    g.strokeStyle = 'rgba(224,38,27,.45)'; g.lineWidth = 2; g.setLineDash([7, 5]); g.beginPath(); g.moveTo(w / 2, 20); g.lineTo(w / 2, h); g.stroke(); g.setLineDash([]);
    g.font = F(16); g.textAlign = 'center'; g.fillStyle = '#c71f15'; text(g, '観客', w / 2, 9); g.fillStyle = '#59616f'; g.textAlign = 'left'; text(g, '← 上手', 8, 10); g.textAlign = 'right'; text(g, '下手 →', w - 8, 10);
    const wk = workAt(seg, t) && WORK.get(seg), put = (x, y, c, on) => ({ x: px(x + w / 2) - SEAT_W / 2, y: px(y + STAGE_Y + LABEL_H), c, on });
    const chairs = !wk ? POS[simSlideAt(M, seg, t)] : [...wk.stay.map(q => put(q.x, q.y, q.c)), ...wk.move.map(q => { const a = chairAt(M, q.e, t); return a && put(a.x, a.y, a.st === 2 ? q.b : q.a, a.st === 1); }).filter(Boolean)];
    for (const c of chairs) {
      g.globalAlpha = c.on ? .9 : .38; box(g, c.x + 1, c.y + 1, SEAT_W - 2, SEAT_H - 2, 6); g.fillStyle = c.c; g.fill(); g.strokeStyle = '#999'; g.lineWidth = 2; g.setLineDash([6, 4]); g.stroke(); g.setLineDash([]); g.fillStyle = '#555'; g.fillRect(c.x, c.y + SEAT_H - 6, SEAT_W, 6); g.globalAlpha = 1;
      if (c.label) { g.font = F(14, 500); g.textAlign = 'center'; g.fillStyle = '#bd3d56'; text(g, c.label, c.x + SEAT_W / 2, c.y - 9); }
    }
    const on = []; for (const e of men) { const a = personAt(e.t, t); if (a) on.push([e, a, who === e.mid ? 2 : a.moving ? 1 : 0]); }
    on.sort((p, q) => p[2] - q[2]);
    for (const [e, a] of on) {
      const z = a.w.seat?.s || {}, me = who === e.mid, bg = e.crew ? '#1f2d4f' : roleOf(z.r)?.color || '#fff', sc = 1 - .28 * a.k, ed = a.moving && EDGE[a.w.kind];
      g.save(); g.translate(...at(a)); g.scale(sc, sc); g.globalAlpha = who && !me ? .4 : 1;
      box(g, 1 - SEAT_W / 2, 1 - SEAT_H / 2, SEAT_W - 2, SEAT_H - 2, 6); if (me || ed) { g.strokeStyle = me ? '#ffcf3f' : ed[1]; g.lineWidth = me ? 12 : 8; g.stroke(); }
      g.fillStyle = bg; g.fill(); g.strokeStyle = ed ? ed[0] : '#222'; g.lineWidth = 2; g.stroke();
      g.fillStyle = onColor(bg); g.textAlign = 'center'; g.font = F(e.px); text(g, e.n, 0, e.s ? -7 : 1, SEAT_W - 6); if (e.s) { g.font = F(15, 600); text(g, e.s, 0, 12, SEAT_W - 6); }
      if (z.star && !a.moving) { g.font = F(24); g.lineWidth = 4; g.strokeStyle = '#fff'; g.strokeText('★', -SEAT_W / 2 + 2, -SEAT_H / 2 - 1); g.fillStyle = '#e8201a'; g.fillText('★', -SEAT_W / 2 + 2, -SEAT_H / 2 - 1); }
      g.restore();
    }
  };
  return { width: VW, height: H, draw, key, busy, words: men.map(e => e.n + e.s).join('') + M.segs.map(g => simCaption(M, g, g.t0)[0]).join('') + POS.flat().map(c => c.label || '').join('') + title + '観客上手下手←→★未定で脚席入場退場移動おわり人・0123456789' };
}
async function videoDialog() {
  const M = simBuild(), mode = simMode(); if (!M.slides.length) return;
  const T = M.segs.filter(g => g.type === 'trans' && (mode !== 'chairs' || g.work)), len = s => s < 60 ? `${Math.max(1, Math.round(s))}秒` : `${Math.floor(s / 60)}分${String(Math.round(s % 60)).padStart(2, '0')}秒`.replace('分60秒', '分59秒');
  /* 曲の間は、前の曲の並びから次の曲がそろったところまでを入れる */
  const span = v => { if (v === 'all') return [0, M.dur]; const g = T[+v], i = M.segs.indexOf(g); return [M.segs[i - 1]?.t0 ?? g.t0, M.segs[i + 1]?.t1 ?? g.t1]; };
  const now = segAt(M, ui.sim.t), cur = T.indexOf(now.type === 'trans' ? now : null);
  const v = await modal('動画にする', `${noMoves() ? '' : `<p style="margin:0 0 10px">見るもの：<b>${MODES[mode]}</b><span class="hint">（図の上のボタンで変えられます）</span></p>`}<label class="fld"><span>入れるところ</span><select id="vdR"><option value="all">${mode === 'chairs' ? '全部の席移動' : '全部（はじめの入場 → おわりの退場）'}</option>${T.map((g, i) => `<option value="${i}" ${i === cur ? 'selected' : ''}>${esc(segTitle(M, g))}</option>`).join('')}</select></label>
    <label class="fld"><span>速さ</span><select id="vdS">${[1, 2, 4].map(x => `<option value="${x}" ${x === (ui.sim.speed < 1 ? 1 : ui.sim.speed) ? 'selected' : ''}>${x}倍</option>`).join('')}</select></label>
    <p style="margin:0 0 6px">動画の長さ：<b id="vdL"></b></p><p class="hint" style="margin:0">音は入りません。${ui.sim.who ? `「${esc(nameMap()[ui.sim.who]?.full || '')}」を目立たせたまま作ります（「追う人」の設定）。` : ''}</p>`,
    [{ t: 'キャンセル', v: null }, { t: '動画を作る', v: 'ok', pri: true }], {
      focus: '#vdR', read: () => ({ r: $('#vdR').value, s: +$('#vdS').value }),
      init: bg => { const f = () => { const [a, b] = span($('#vdR', bg).value); $('#vdL', bg).textContent = len((b - a) / +$('#vdS', bg).value); }; f(); for (const e of $$('select', bg)) e.addEventListener('change', f); },
    });
  if (!v) return;
  simPlay(false);
  const [a, b] = span(v.r), sec = (b - a) / v.s, P = simPainter(M), at = t => Math.min(b - .001, a + t * v.s);
  fileDialog({
    head: '動画を作る', name: { both: '入退場と席移動', chairs: '席移動', people: '入退場' }[mode] + (v.r === 'all' ? '' : '_' + segTitle(M, T[+v.r])), ext: 'mp4', type: 'video/mp4', video: true,
    make: async step => {
      await Promise.race([Promise.all([500, 600, 700].map(x => document.fonts?.load(`${x} 20px "Noto Sans JP"`, P.words).catch(() => {}))), new Promise(r => setTimeout(r, 8000))]);
      const r = await makeVideo({ width: P.width, height: P.height, sec, draw: (g, t) => P.draw(g, at(t)), key: t => P.key(at(t)), busy: t => P.busy(at(t)), step: x => step(x, `${Math.round(x * 100)}%`) });
      return r && { blob: r.blob, info: len(sec) };
    },
  });
}

/* --- 版タブ --- */
let snapCache = null, snapLoading = false;
function versionsHTML() {
  if (!snapCache && !snapLoading) { snapLoading = true; store.list('snapshots').then(o => { snapCache = o; snapLoading = false; render(); }).catch(e => { snapLoading = false; snapCache = {}; toast(`版を読み込めませんでした。ネットの接続を確かめて、ページを開き直してください（${e.code || e.message}）`); }); }
  const list = Object.entries(snapCache || {}).map(([id, s]) => ({ ...s, id })).sort((a, b) => (b.at || 0) - (a.at || 0));
  return `<div class="page"><div class="panel"><h2>版を保存する</h2>
    <p class="hint" style="margin-top:0">今の座席表（部員・曲・座席・設定）をまるごと控えておき、あとで戻せます。大きく並べ替える前や、決定版ができたときに保存しておくと安心です。</p>
    <div class="row2"><label class="fld" style="flex:3"><span>版の名前</span><input id="snapLabel" placeholder="例：第12回定演 決定版"></label><div class="fit"><button class="btn pri" data-act="snapSave">保存する</button></div></div></div>
  <div class="panel"><h2>保存した版</h2>${!snapCache ? '<p class="hint">読み込み中…</p>' : list.length ? `<div class="tbw" data-ks="sn"><table class="tb"><thead><tr><th>名前</th><th>日時</th><th>保存した人</th><th><span class="vh">操作</span></th></tr></thead><tbody>
    ${list.map(s => `<tr><td>${esc(s.label || '（名前なし）')}</td><td>${fmtTime(s.at)}</td><td>${esc(s.author || '')}</td><td style="white-space:nowrap"><button class="btn sm" data-act="snapRestore" data-v="${s.id}">この版に戻す</button> <button class="ibtn" data-act="snapDel" data-v="${s.id}" title="削除" aria-label="「${esc(s.label || '名前なし')}」を削除">${ic('trash')}</button></td></tr>`).join('')}
    </tbody></table></div>` : '<p class="hint">まだありません。</p>'}</div></div>`;
}

/* --- 設定タブ --- */
function settingsHTML() {
  const m = S().meta;
  return `<div class="page">
  <div class="panel"><h2>公演</h2>
    <div class="row2"><label class="fld" style="flex:3"><span>公演名</span><input data-defer data-bindmeta="title" value="${esc(m.title || '')}"></label><label class="fld"><span>日付</span><input type="date" data-bindmeta="date" value="${esc(m.date || '')}"></label></div></div>
  <div class="panel" id="same"><h2>曲ごとの座席の増減</h2>${sameHTML()}</div>
  ${setlistHTML()}
  <div class="panel"><h2>席の色とパート名</h2><p class="hint" style="margin-top:0">席の色は次の5つです。パート名は曲ごとに決めます。「座席表」の曲の下にある「パート名」から入れてください。</p>
    <div class="pmeta" style="padding:0">${roles().map(r => `<span class="tag"><i style="background:${r.color}"></i>${r.name}</span>`).join('')}</div></div>
  <div class="panel"><h2>いっしょに編集するリンク</h2>${store.kind === 'F' ? `<p style="margin-top:0">このリンクを知っている人は、だれでもこの公演を見たり直したりできます。編集する人にだけ送ってください。見せるだけなら、下の「見るだけのリンク」を使ってください。</p>
      <pre style="white-space:pre-wrap;word-break:break-all">${esc(shareURL())}</pre><p><button class="btn pri" data-act="copyShare">リンクをコピー</button></p>`
      : `<p style="margin-top:0">今はこの端末だけに保存しています。共有すると、リンクを送った人と同時に編集したり、コメントしたりできます。</p><p><button class="btn pri" data-act="toShared">共有して複数人で編集する</button></p>`}
    <h3>あなたの名前</h3><p style="margin:0">${esc(ME.name || '（未設定）')} <button class="btn sm" data-act="name">変える</button></p></div>
  ${viewPanelHTML()}
  <div class="panel"><h2>控えと複製</h2>
    <p class="hint" style="margin-top:0">この公演の中身を、1つのファイルに控えておけます。</p>
    <div class="acts2"><button class="btn" data-act="export">控えをファイルに保存</button><button class="btn" data-act="import">控えのファイルから戻す</button></div>
    <h3>公演を複製する</h3>
    <div class="acts2"><button class="btn" data-act="dupConcert">複製して新しい公演を作る</button></div>
    <p class="hint">複製では部員・曲・座席の並びをそのまま写します。次の定演の下書きに使えます。</p></div>
  </div>`;
}

/* --- ホーム --- */
function homeHTML() {
  const list = LS.get('seat.recent', []), fb = fbConf();
  return `<header class="top"><h1 class="ttl">座席表メーカー</h1></header>
  <div class="page">
    <div class="panel"><h2>新しい公演を作る</h2>
      <div class="row2"><label class="fld" style="flex:3"><span>公演名</span><input id="nTitle" placeholder="例：第12回 定期演奏会"></label><label class="fld"><span>日付</span><input type="date" id="nDate"></label></div>
      <label class="fld"><span>保存先</span><select id="nKind"><option value="F" ${fb ? 'selected' : ''} ${fb ? '' : 'disabled'}>共有（複数人で同時に編集・コメント）${fb ? '' : '— 先に Firebase の設定が必要'}</option><option value="L" ${fb ? '' : 'selected'}>この端末だけ</option></select></label>
      <div class="acts2"><button class="btn pri" data-act="create">公演を作る</button><button class="btn" data-act="importNew">控えのファイルから作る</button></div></div>
    <div class="panel"><h2>最近開いた公演</h2>${list.length ? `<div class="recent">${list.map((r, i) => `<div class="it"><button class="go" data-act="openRecent" data-v="${i}"><span class="t">${esc(r.title)}</span>${r.date ? `<span class="hint">${esc(r.date)}</span>` : ''}<span class="badge ${r.kind === 'F' ? 'sh' : ''}">${r.kind === 'F' ? '共有' : 'この端末'}</span></button><button class="ibtn" data-act="forget" data-v="${i}" title="一覧から外す" aria-label="「${esc(r.title)}」を一覧から外す">${ic('x')}</button></div>`).join('')}</div>` : '<p class="hint">まだありません。共有のリンクを受け取ったときは、そのリンクを開いてください。</p>'}</div>
    ${SHARED ? '' : `<div class="panel"><h2>共有の設定（Firebase）</h2>
      ${fb ? `<p style="margin-top:0">設定ずみ：プロジェクト <code>${esc(fb.p)}</code></p>` : '<p style="margin-top:0">複数人で同時に編集するには、無料の Firebase に保存場所を作ります。最初に1人（管理する人）が一度だけ設定すれば、ほかの人は共有のリンクを開くだけで使えます。</p>'}
      <button class="btn" data-act="fbSetup">${fb ? '設定を見る・変える' : 'Firebase を設定する'}</button></div>`}
  </div>`;
}

/* ---------- ダイアログ・メニュー ---------- */
function modal(title, body, buttons, o = {}) {
  return new Promise(res => {
    const bg = document.createElement('div'), back = document.activeElement, bk = focusKey(back); bg.className = 'modal-bg';
    bg.innerHTML = `<div class="modal ${o.wide ? 'wide' : ''}" role="dialog" aria-modal="true" aria-labelledby="mdT"><h2 id="mdT">${esc(title)}</h2><div class="mb">${body}</div><div class="mf">${buttons.map((b, i) => `<button class="btn ${b.pri ? 'pri' : ''} ${b.dng ? 'dng' : ''}" data-i="${i}">${esc(b.t)}</button>`).join('')}</div></div>`;
    document.body.append(bg);
    /* 開いているあいだは、うしろの画面を選べないようにする。閉じたら、押したボタンへ戻る */
    const under = $$('.modal-bg').slice(0, -1).concat(app); for (const e of under) e.inert = true;
    const done = v => { bg.remove(); const top = $$('.modal-bg').at(-1); (top || app).inert = false; res(v); if (!top) (back?.isConnected ? back : bk && $(bk.sel, app))?.focus({ preventScroll: true }); };
    bg.addEventListener('click', e => {
      const b = e.target.closest('.mf button');
      if (b) { const bt = buttons[+b.dataset.i]; if (bt.v === 'ok' && o.read) { const v = o.read(); if (v === false) return; done(v); } else done(bt.v); }
      else if (e.target === bg && !o.sticky) done(null);
    });
    /* Esc は、窓の外に出てしまっていても効くようにする。Tab は窓の中で回す。日本語の変換を決める Enter では閉じない */
    const key = e => {
      if (!bg.isConnected) return document.removeEventListener('keydown', key, true);
      if ($$('.modal-bg').at(-1) !== bg || e.isComposing) return;
      if (e.key === 'Escape') { e.stopPropagation(); done(null); }
      else if (e.key === 'Tab') {
        const l = $$('button, a[href], input, select, textarea, summary', bg).filter(x => !x.disabled && x.offsetParent), a = document.activeElement, out = !bg.contains(a);
        if (l.length && (out || a === (e.shiftKey ? l[0] : l.at(-1)))) { e.preventDefault(); (e.shiftKey ? l.at(-1) : l[0]).focus(); }
      }
    };
    document.addEventListener('keydown', key, true);
    bg.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229 && e.target.tagName === 'INPUT' && o.read) { e.preventDefault(); const v = o.read(); if (v !== false) done(v); } });
    o.init?.(bg);
    setTimeout(() => !bg.contains(document.activeElement) && (o.focus ? $(o.focus, bg) : $('.mf .pri', bg) || $('.mf .btn', bg))?.focus(), 30);
  });
}
const confirmBox = (title, msg, ok = 'OK', dng) => modal(title, `<p style="margin:0">${msg}</p>`, [{ t: 'キャンセル', v: false }, { t: ok, v: true, pri: !dng, dng }]);
const promptBox = (title, label, val = '', ph = '') => modal(title, `<label class="fld"><span>${esc(label)}</span><input id="pIn" value="${esc(val)}" placeholder="${esc(ph)}"></label>`, [{ t: 'キャンセル', v: null }, { t: '決める', v: 'ok', pri: true }], { focus: '#pIn', read: () => $('#pIn').value });

function openMenu(btn, items) {
  const m = $('#menu');
  m.innerHTML = items.map((it, i) => it === '-' ? '<hr>' : `<button role="menuitem" data-i="${i}" class="${it.dng ? 'dng' : ''}" ${it.off ? 'disabled' : ''}>${esc(it.t)}</button>`).join('');
  m.hidden = false;
  const r = btn.getBoundingClientRect(), mw = m.offsetWidth, mh = m.offsetHeight;
  m.style.left = Math.max(6, Math.min(innerWidth - mw - 6, r.left)) + 'px';
  m.style.top = (r.bottom + mh + 6 < innerHeight ? r.bottom + 4 : Math.max(6, r.top - mh - 4)) + 'px';
  m.onclick = e => { const b = e.target.closest('button'); if (!b) return; closeMenu(); items[+b.dataset.i].f(); };
  menuBack = focusKey(btn); setTimeout(() => $('button:not(:disabled)', m)?.focus({ preventScroll: true }), 0);
}
let menuBack = null;
function closeMenu() { const m = $('#menu'); if (m.hidden) return false; m.hidden = true; if (menuBack) $(menuBack.sel, app)?.focus({ preventScroll: true }); menuBack = null; return true; }
$('#menu').addEventListener('keydown', e => {
  const l = $$('#menu button:not(:disabled)'), i = l.indexOf(document.activeElement), go = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: l.length - 1 }[e.key];
  if (go != null) { e.preventDefault(); l[(go + l.length) % l.length]?.focus(); }
  else if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); e.stopPropagation(); closeMenu(); }
});
document.addEventListener('pointerdown', e => { const m = $('#menu'); if (!m.hidden && !m.contains(e.target) && !e.target.closest('[data-act$="Menu"]')) m.hidden = true; }, true);

/* ---------- 曲の作成・編集 ---------- */
const TUNINGS = ['C-G-C', 'C#-G#-C#', 'D-A-D'];
const normTuning = t => String(t ?? '').normalize('NFKC').replace(/♯/g, '#').trim().replace(/[\s,、・\-–—]+/g, '-');
async function pieceDialog(p) {
  const songs = songList(), ps = songs, isNew = !p;
  /* 調弦は決まったものから選ぶ。それ以外のときだけ手で入れる（新しい曲は、前の曲と同じ調弦から始める） */
  const t0 = isNew ? (songs.length ? normTuning(songs[songs.length - 1].tuning) : 'C#-G#-C#') : normTuning(p.tuning);
  const sel0 = !t0 ? 'none' : TUNINGS.includes(t0) ? t0 : 'other';
  const body = `<label class="fld"><span>曲名</span><input id="pT" value="${esc(p?.title || '')}" placeholder="例：じょんがら節"></label>
    <label class="fld"><span>調弦</span><select id="pUs">${TUNINGS.map(t => `<option value="${t}" ${sel0 === t ? 'selected' : ''}>${t}</option>`).join('')}<option value="other" ${sel0 === 'other' ? 'selected' : ''}>それ以外（手で入れる）</option><option value="none" ${sel0 === 'none' ? 'selected' : ''}>なし（書かない）</option></select></label>
    <label class="fld" id="pUo" ${sel0 === 'other' ? '' : 'hidden'}><span>調弦（手で入れる）</span><input id="pU" value="${esc(sel0 === 'other' ? (isNew ? '' : p.tuning) : '')}" placeholder="例：C-F-C"></label>
    ${!isNew && p.memo ? `<label class="fld"><span>メモ</span><textarea id="pM" class="grow" rows="2">${esc(p.memo)}</textarea></label>` : ''}
    ${isNew ? `<label class="fld"><span>席の並び</span><select id="pFrom"><option value="">段ごとの人数で作る</option>${ps.map(q => `<option value="${q.id}">「${esc(pieceName(q))}」の並びを写す（人は入れない）</option><option value="${q.id}*">「${esc(pieceName(q))}」の並びと人を写す</option>`).join('')}</select></label>
      <div id="pPat"><label class="fld"><span>人数（入れると、下の並びを自動で決めます）</span><input id="pN" inputmode="numeric" placeholder="例：35"></label><label class="fld"><span>段ごとの席の数（前の段から。「-」で区切る）</span><input id="pR" value="${esc(normPat(defPat()))}" placeholder="例：10-8-8-8"></label>
      <label class="chk"><input type="checkbox" id="pS"> 各段の左半分を青、右半分を赤にする</label></div>
      ${sameOn() && songs.length ? `<p class="hint" style="margin:0">「座席の増減なし」なので、できる席はほかの曲と同じ${chairCount(biggest(songs))}席です。それより多い人数を入れると、全部の曲の席が増えます。</p>` : ''}` : ''}`;
  const v = await modal(isNew ? '曲を追加' : '曲の情報', body, [{ t: 'キャンセル', v: null }, { t: isNew ? '曲を追加' : '保存する', v: 'ok', pri: true }], {
    focus: '#pT', read: () => { const ts = $('#pUs').value; return { title: $('#pT').value.trim(), tuning: ts === 'other' ? $('#pU').value.trim() : ts === 'none' ? '' : ts, memo: $('#pM') ? $('#pM').value.trim() : (p?.memo || ''), from: $('#pFrom')?.value || '', pat: $('#pR')?.value || '', split: $('#pS')?.checked }; },
    init: bg => {
      if (isNew) bindCount($('#pN', bg), $('#pR', bg));
      const m = $('#pM', bg), grow = () => { m.style.height = 'auto'; m.style.height = m.scrollHeight + m.offsetHeight - m.clientHeight + 'px'; };
      if (m) { grow(); m.addEventListener('input', grow); new ResizeObserver(([x], o) => { if (!m.isConnected) o.disconnect(); else if (m.dataset.w !== String(x.contentRect.width)) { m.dataset.w = x.contentRect.width; grow(); } }).observe(m); }
      const sel = $('#pFrom', bg); sel?.addEventListener('change', () => $('#pPat', bg).hidden = !!sel.value);
      const ts = $('#pUs', bg); ts.addEventListener('change', () => { $('#pUo', bg).hidden = ts.value !== 'other'; if (ts.value === 'other') $('#pU', bg).focus(); });
    },
  });
  if (!v) return;
  if (!isNew) { await pieceTx(p.id, OP.meta({ title: v.title, tuning: v.tuning, memo: v.memo })); return; }
  let rows, groups = [], rest = {};
  if (v.from) { const src = S().pieces[v.from.replace('*', '')]; ({ rows, groups, ...rest } = cloneLayout(src, v.from.endsWith('*'))); }
  else { rows = makeRows(normPat(v.pat), v.split); }
  return addPiece({ title: v.title, tuning: v.tuning, memo: v.memo, rows, groups, ...rest });
}
/* 段ごとの入場・退場の方向と、段の順番 */
async function flowDialog(pid) {
  const p = S().pieces[pid], rows = p?.rows || []; if (!rows.length) return toast('先に段を追加してください');
  const many = rows.length > 1, KS = [['in', 'In', '入場'], ['out', 'Out', '退場']];
  const opts = (v, first) => `${first ? `<option value="-">${first}</option>` : ''}<option value="" ${!first && !v ? 'selected' : ''}>未定</option><option value="L" ${v === 'L' ? 'selected' : ''}>左（上手）</option><option value="R" ${v === 'R' ? 'selected' : ''}>右（下手）</option>`;
  /* その順番を、段ごとの 1 から始まる番号にする（同じ番号はいっしょに動く） */
  const nums = (K, o) => rowNums({ ...p, ['ord' + K]: o }, K);
  const prev = prevPiece(pid), sel = (id, list, v) => `<select id="${id}">${Object.entries(list).map(([o, t]) => `<option value="${o}" ${o === v ? 'selected' : ''}>${t}</option>`).join('')}</select>`;
  const cell = (r, ri, [k, , name]) => `<td><select data-f="${k}" aria-label="${ri + 1}段目の${name}の方向">${opts(r[k])}</select>${many ? `<select data-n="${k}" aria-label="${ri + 1}段目の${name}の順番">${rows.map((_, i) => `<option value="${i + 1}">${i + 1}番目</option>`).join('')}</select>` : ''}</td>`;
  const v = await modal('入退場の方向と順番', `
    ${prev ? `<label class="fld"><span>「${esc(pieceName(prev))}」との間</span>${sel('flW', WINGS, wingsOf(p))}</label>` : ''}
    <div class="row2"><label class="fld"><span>入場で座るとき</span>${sel('flS', SITS, p.sit || '')}</label><label class="fld"><span>退場で立つとき</span>${sel('flU', STANDS, p.stand || '')}</label></div>
    ${many ? `<div class="row2">${KS.map(([k, K, name]) => `<label class="fld"><span>${name}の順番</span><select data-o="${k}">${Object.entries(ORDERS).map(([o, t]) => `<option value="${o}" ${(p['ord' + K] || '') === o ? 'selected' : ''}>${t}</option>`).join('')}</select></label>`).join('')}</div>
    <p class="hint" id="flH" style="margin-top:0">同じ番号の段は、いっしょに動きます。</p>` : ''}
    <table class="tb flowt"><thead><tr><th>段</th><th>入場</th><th>退場</th></tr></thead><tbody>
    ${many ? `<tr class="all"><td>方向をまとめて</td>${KS.map(([k, , name]) => `<td><select data-all="${k}" aria-label="全部の段の${name}の方向">${opts('', '選ぶ…')}</select></td>`).join('')}</tr>` : ''}
    ${rows.map((r, ri) => `<tr><td>${ri + 1}段目<span class="hint">（${r.seats.length}席）</span></td>${KS.map(x => cell(r, ri, x)).join('')}</tr>`).join('')}</tbody></table>
    <p class="hint">1段目が、いちばん前（観客側）です。左右は座席表の図の向きで、左が上手、右が下手です。方向が「未定」の段は、席に近い側を通ります。</p>
    ${songList().length > 1 ? '<label class="chk"><input type="checkbox" id="flAll"> ほかの曲にも同じ設定を使う</label>' : ''}`,
    [{ t: 'キャンセル', v: null }, { t: '決める', v: 'ok', pri: true }], {
      read: () => {
        const g = (a, k) => $$(`.modal [data-${a}="${k}"]`).map(e => e.value), a = g('f', 'in'), b = g('f', 'out');
        const ord = many ? { In: g('o', 'in')[0], Out: g('o', 'out')[0], nIn: g('n', 'in').map(Number), nOut: g('n', 'out').map(Number) } : null;
        const w = $('#flW')?.value;
        return { list: a.map((x, i) => ({ in: x, out: b[i] })), ord, more: { sit: $('#flS').value, stand: $('#flU').value }, wings: w == null ? null : w === 'all' ? '' : w, all: !!$('#flAll')?.checked };
      },
      init: bg => {
        $$('[data-all]', bg).forEach(e => e.addEventListener('change', () => { if (e.value !== '-') $$(`[data-f="${e.dataset.all}"]`, bg).forEach(x => { x.value = e.value; }); }));
        const show = () => { $$('[data-n]', bg).forEach(e => { e.hidden = $(`[data-o="${e.dataset.n}"]`, bg).value !== 'row'; }); if (many) $('#flH', bg).hidden = !$$('[data-o]', bg).some(e => e.value === 'row'); };
        for (const e of $$('[data-o]', bg)) {
          const k = e.dataset.o, fill = () => { const l = nums(k === 'in' ? 'In' : 'Out', e.value); $$(`[data-n="${k}"]`, bg).forEach((x, i) => { x.value = l[i]; }); };
          fill();
          /* 「段ごとに決める」を選んだときは、それまでの順番の番号から直せる */
          e.addEventListener('change', () => { if (e.value !== 'row') fill(); show(); });
        }
        show();
      },
    });
  if (!v) return;
  const fn = OP.flow(v.list, v.ord, { ...v.more, ...(v.wings != null ? { wings: v.wings } : {}) });
  if (!v.all) return pieceTx(pid, fn);
  await commitMany(songList().map(q => ['pieces', q.id, x => { if (!x || fn(x) === false) return; return x; }]));
}
async function addPiece(data, afterId) {
  const ps = pieceList(); let order = (ps.length ? Math.max(...ps.map(p => p.order ?? 0)) : 0) + 1;
  if (afterId) { const i = ps.findIndex(p => p.id === afterId); if (i >= 0 && i < ps.length - 1) order = ((ps[i].order ?? 0) + (ps[i + 1].order ?? 0)) / 2; else if (i >= 0) order = (ps[i].order ?? 0) + 1; }
  const id = rid(10), v = { order, title: '', tuning: '', memo: '', rows: [], groups: [], ...data }, ops = sameOn() && !isBreak(data) ? evenOps([v]) : [];
  await commitMany([['pieces', id, () => clone(v)], ...ops]);
  if (isBreak(data)) return;
  ui.act = id; ui.mv = null; render();
  setTimeout(() => glide($(`[data-card="${id}"]`), 'start'), 60);
}
function pieceMenu(btn, pid) {
  const ps = pieceList(), i = ps.findIndex(x => x.id === pid), p = ps[i], brk = isBreak(p); if (!p) return;
  const fix = setFixed(), order = fix ? [{ t: '順番は確定済み', off: true, f: () => {} }] : [{ t: '上へ移動', off: i <= 0, f: () => i > 0 && swapOrder(ps[i], ps[i - 1]) }, { t: '下へ移動', off: i >= ps.length - 1, f: () => i < ps.length - 1 && swapOrder(ps[i], ps[i + 1]) }];
  const del = { t: brk ? '削除' : 'この曲を削除', dng: true, f: async () => { if (await confirmBox(brk ? '削除' : '曲を削除', `「${esc(pieceName(p))}」を削除しますか？（「戻す」で元に戻せます）`, '削除', true)) commit('pieces', pid, () => null); } };
  if (brk) return openMenu(btn, [{ t: '名前を変える', f: async () => { const t = await promptBox('休憩などの名前', '名前', pieceName(p)); if (t != null) pieceTx(pid, OP.meta({ title: t.trim() })); } }, '-', ...order, '-', del]);
  openMenu(btn, [
    { t: '曲の情報を編集', f: () => pieceDialog({ ...p, id: pid }) },
    { t: '入退場の方向・順番', f: () => flowDialog(pid) },
    { t: '色とパート名', f: () => partsDialog(pid) },
    { t: '人数から席を並べ直す', f: () => refitDialog(pid) },
    '-',
    ...order,
    '-',
    { t: 'この曲を複製（人も写す）', f: () => { addPiece({ title: (p.title || '') + '（コピー）', tuning: p.tuning || '', memo: p.memo || '', ...cloneLayout(p, true) }, pid); } },
    { t: '人をすべて空席にする', f: async () => { if (await confirmBox('空席にする', 'この席から人をすべて外します（席の並びは残ります）。')) pieceTx(pid, p => { for (const x of allSeats(p)) x.s.m = null; }); } },
    { t: '星（基準）をすべて外す', f: () => pieceTx(pid, p => { for (const x of allSeats(p)) x.s.star = false; }) },
    '-',
    del,
  ]);
}
const setFixed = () => !!S().meta?.setFix;
function swapOrder(a, b) {
  if (setFixed()) return toast('セトリを確定しているので、曲の順番は動かせません。変えるときは「設定」の「セトリ」で確定を外してください');
  let oa = a.order ?? 0, ob = b.order ?? 0; if (oa === ob) ob += 0.5;
  commitMany([['pieces', a.id, p => p && { ...p, order: ob }], ['pieces', b.id, p => p && { ...p, order: oa }]]);
}
/* スマホでは段の横の印が小さいので、段を選んでから同じ操作を出す */
function rowsMenu(btn, pid) {
  openMenu(btn, S().pieces[pid].rows.map((r, ri) => ({ t: `${ri + 1}段目（${r.seats.length}席）の操作`, f: () => rowMenu(btn, pid, ri) })));
}
function seatMenu(btn) {
  const one = selList().length === 1, go = (act, v) => () => { const b = $(`.insp [data-act="${act}"]${v ? `[data-v="${v}"]` : ''}`); b?.click(); };
  openMenu(btn, [...(one ? [{ t: 'ラベルを付ける', f: go('label') }] : []), { t: '囲む', f: go('group') }, ...(one ? [{ t: '左に席を追加', f: go('ins', '-1') }, { t: '右に席を追加', f: go('ins', '1') }] : []), { t: $('.insp [data-act="gap"]')?.textContent || '', f: go('gap') }, '-', { t: '席を削除', dng: true, f: go('delSeat') }]);
}
function rowMenu(btn, pid, ri) {
  const p = S().pieces[pid], r = p.rows[ri], n = r.seats.length;
  openMenu(btn, [
    { t: '左へ半席ずらす', f: () => chairTx(pid, OP.rowShift(ri, -1)) },
    { t: '右へ半席ずらす', f: () => chairTx(pid, OP.rowShift(ri, 1)) },
    { t: '中央にそろえる', f: () => chairTx(pid, OP.rowShift(ri, 0)) },
    '-',
    { t: '左端に席を追加', f: () => chairTx(pid, OP.rowAddSeat(ri, true, rid(6))) },
    { t: '右端に席を追加', f: () => chairTx(pid, OP.rowAddSeat(ri, false, rid(6))) },
    { t: '入退場の方向・順番', f: () => flowDialog(pid) },
    { t: 'この段の席をすべて選ぶ', f: () => { ui.sel = { pid, sids: new Set(r.seats.map(s => s.id)) }; render(); } },
    '-',
    { t: '前（上）に段を追加', f: () => chairTx(pid, OP.rowAdd(ri, false, Array.from({ length: n || 6 }, () => rid(6)))) },
    { t: '後ろ（下）に段を追加', f: () => chairTx(pid, OP.rowAdd(ri, true, Array.from({ length: n || 6 }, () => rid(6)))) },
    { t: 'この段を削除', dng: true, f: async () => { if (!r.seats.some(s => s.m) || await confirmBox('段を削除', `${ri + 1}段目には人が座っています。削除しますか？`, '削除', true)) chairTx(pid, OP.rowDel(ri)); } },
  ]);
}
async function groupDialog(pid, g) {
  const isNew = !g.id;
  const v = await modal(isNew ? '席を囲む' : '囲みを編集', `<label class="fld"><span>名前（囲みの上に出ます。なくてもかまいません）</span><input id="gL" value="${esc(g.label || '')}" placeholder="例：替手分岐、ソロ"></label>
    <div class="fld"><span>色</span><div class="swatches">${GROUP_COLORS.map((c, i) => `<label style="background:${c}"><input type="radio" name="gc" aria-label="${GROUP_NAMES[i]}" value="${c}" ${c === (g.color || GROUP_COLORS[0]) ? 'checked' : ''}></label>`).join('')}</div></div>`,
    [...(isNew ? [] : [{ t: '囲みを消す', v: 'del', dng: true }]), { t: 'キャンセル', v: null }, { t: isNew ? '囲む' : '保存する', v: 'ok', pri: true }],
    { focus: '#gL', read: () => ({ label: $('#gL').value.trim(), color: $('input[name=gc]:checked')?.value || GROUP_COLORS[0] }) });
  if (!v) return;
  if (v === 'del') return pieceTx(pid, OP.groupDel(g.id));
  if (isNew) return pieceTx(pid, OP.group({ id: rid(6), seats: g.seats, ...v }));
  return pieceTx(pid, OP.groupEdit(g.id, v));
}

/* ---------- 部員 ---------- */
const addRowHTML = (r, i) => `<input class="tin" data-defer data-ar="${i}" data-ak="y" data-fk="ar-y-${i}" value="${esc(r.y)}" inputmode="numeric" placeholder="12" aria-label="期（${i + 1}行目）"><input class="tin" data-defer data-ar="${i}" data-ak="n" data-fk="ar-n-${i}" value="${esc(r.n)}" placeholder="例：小林" aria-label="名前（${i + 1}行目）"><input class="tin" data-defer data-ar="${i}" data-ak="a" data-fk="ar-a-${i}" value="${esc(r.a)}" placeholder="—" aria-label="区別（${i + 1}行目）"><button class="ibtn" data-act="arDel" data-v="${i}" title="この行を消す" aria-label="${i + 1}行目を消す" tabindex="-1">${ic('x')}</button>`;
function addRowDOM(y = '') {
  const i = ui.addRows.length; ui.addRows.push({ y, n: '', a: '' });
  const g = $('#addgrid'); if (g) g.insertAdjacentHTML('beforeend', addRowHTML(ui.addRows[i], i));
  return i;
}
async function addRows() {
  const known = new Set(memberList().map(m => m.name));
  const rows = ui.addRows.map(r => ({ ...splitName(r.n, known), y: normYear(r.y), a: normName(r.a) })).filter(r => r.n);
  if (!rows.length) return toast('名前を入れてください');
  await addMembers(rows);
  const cv = rows.filter(r => r.g);
  ui.addRows = [{ y: '', n: '', a: '' }, { y: '', n: '', a: '' }];
  if (document.activeElement && app.contains(document.activeElement)) document.activeElement.blur();
  render(); toast(`${rows.length}人を追加しました${cv.length ? `。フルネームは名字だけにしました（${cv.slice(0, 3).map(r => `${r.n} ${r.g}→${r.n}`).join('、')}${cv.length > 3 ? ' ほか' : ''}）` : ''}`, cv.length ? 7000 : undefined);
}
function addMembers(rows) {
  const base = memberList().reduce((a, m) => Math.max(a, m.order ?? 0), 0);
  return commitMany(rows.map((r, i) => ['members', rid(10), () => ({ name: r.n, given: r.g || '', year: r.y, alias: r.a || '', absent: false, order: base + i + 1 })]));
}

/* ---------- スプレッドシート・Excel から取り込む ---------- */
const normName = s => String(s ?? '').normalize('NFKC').replace(/\s+/g, ' ').trim();
const normYear = s => normName(s).replace(/期$/, '').trim();
function importPanelHTML() {
  const m = S().meta || {};
  return `<div class="panel"><h2>スプレッドシート・Excel から取り込む</h2>
    <p class="hint" style="margin-top:0">「期」「名前」の列がある表から、まとめて取り込めます。すでにいる人（期と名前が同じ人）は重ねて追加しないので、名簿を直したあとにもう一度取り込めば、増えた人だけが追加されます。</p>
    <h3>Google スプレッドシート</h3>
    <p class="hint" style="margin:0 0 6px">シートの右上の「共有」で、一般的なアクセスを「リンクを知っている全員（閲覧者）」にして、アドレスバーの URL を貼り付けます。下の段のタブ（シート）を開いた状態の URL なら、そのシートを読みます。</p>
    <div class="row2"><label class="fld" style="flex:4;margin:0"><input id="gsUrl" aria-label="Google スプレッドシートの URL" inputmode="url" data-fk="gsUrl" value="${esc(m.sheetUrl || '')}" placeholder="https://docs.google.com/spreadsheets/d/…"></label><div class="fit" style="margin:0"><button class="btn" data-act="gsImport">${m.sheetUrl ? 'シートから更新' : '取り込む'}</button></div></div>
    ${m.sheetUrl && m.sheetAt ? `<p class="hint" style="margin:4px 0 0">前回の取り込み：${fmtTime(m.sheetAt)}${m.sheetBy ? '（' + esc(m.sheetBy) + '）' : ''}</p>` : ''}
    <h3>Excel・CSV のファイル</h3>
    <p style="margin:0"><button class="btn" data-act="fileImport">ファイルを選ぶ</button></p><p class="hint" style="margin:4px 0 0">使えるファイル：.xlsx .xls .csv .ods（Google スプレッドシートの「ファイル」→「ダウンロード」でも作れます）</p>
    <h3>セルをコピーして貼り付け</h3>
    <textarea id="pasteT" aria-label="コピーしたセルを貼り付ける場所" class="tin" style="min-height:64px" placeholder="スプレッドシートや Excel で表のセルを選んでコピーし、ここに貼り付けます"></textarea>
  </div>`;
}
/* 区切り文字の表（CSV・タブ区切り）を2次元の配列にする */
function parseDelimited(text) {
  text = String(text).replace(/^\uFEFF/, '');
  const first = text.split('\n', 1)[0], d = first.includes('\t') ? '\t' : ',';
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"' && cell === '') q = true;
    else if (c === d) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.filter(r => r.some(c => String(c).trim()));
}
function decodeText(buf) {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { }
  try { return new TextDecoder('shift_jis').decode(buf); } catch { return new TextDecoder().decode(buf); }
}
let XLP = null;
const loadXLSX = () => XLP || (XLP = new Promise((res, rej) => { const sc = document.createElement('script'); sc.src = 'xlsx.core.min.js'; sc.onload = () => res(window.XLSX); sc.onerror = () => { XLP = null; rej(new Error('Excel を読む部品を読み込めませんでした。ネットの接続を確かめてください')); }; document.head.append(sc); }));
async function fileImport() {
  const f = await new Promise(res => { const i = document.createElement('input'); i.type = 'file'; i.accept = '.xlsx,.xlsm,.xls,.ods,.csv,.tsv,.txt'; i.onchange = () => res(i.files[0] || null); i.click(); });
  if (!f) return;
  try {
    const buf = await f.arrayBuffer();
    if (/\.(csv|tsv|txt)$/i.test(f.name)) return openImport([{ name: f.name, rows: parseDelimited(decodeText(buf)) }], f.name);
    toast('ファイルを読んでいます…');
    const X = await loadXLSX(), wb = X.read(buf, { type: 'array' });
    const sheets = wb.SheetNames.map(n => ({ name: n, rows: X.utils.sheet_to_json(wb.Sheets[n], { header: 1, raw: false, defval: '', blankrows: false }).map(r => r.map(c => String(c ?? ''))) })).filter(s => s.rows.length);
    if (!sheets.length) return toast('ファイルに表が見つかりませんでした');
    openImport(sheets, f.name);
  } catch (e) { console.error(e); toast('ファイルを読めませんでした：' + (e.message || e), 5000); }
}
function sheetCsvUrls(url) {
  const u = String(url).trim(), gid = /[#&?]gid=(\d+)/.exec(u)?.[1];
  const pub = /\/spreadsheets\/d\/e\/([\w-]+)/.exec(u);
  if (pub) return [`https://docs.google.com/spreadsheets/d/e/${pub[1]}/pub?output=csv${gid ? '&gid=' + gid : ''}`];
  const id = /\/spreadsheets\/d\/([\w-]+)/.exec(u)?.[1];
  if (!id) return null;
  return [`https://docs.google.com/spreadsheets/d/${id}/export?format=csv${gid ? '&gid=' + gid : ''}`, `https://docs.google.com/spreadsheets/d/${id}/gviz/tq?tqx=out:csv${gid ? '&gid=' + gid : ''}`];
}
async function gsImport() {
  const url = $('#gsUrl').value.trim();
  const urls = sheetCsvUrls(url);
  if (!urls) return toast('Google スプレッドシートの URL（https://docs.google.com/spreadsheets/d/… の形）を貼り付けてください', 5000);
  toast('シートを読んでいます…', 8000);
  let text = null, why = '';
  for (const u of urls) {
    try {
      const r = await fetch(u, { credentials: 'omit' });
      const t = await r.text();
      if (r.ok && !/^\s*</.test(t)) { text = t; break; }
      why = 'share';
    } catch (e) { why = why || 'net'; }
  }
  if (text == null) {
    await modal('シートを読めませんでした', why === 'share' || navigator.onLine
      ? '<p style="margin-top:0">シートが公開されていないようです。シートの右上の「共有」→「一般的なアクセス」を「<b>リンクを知っている全員</b>」（役割は閲覧者）にしてから、もう一度押してください。</p><p class="hint">名簿を公開したくないときは、「ファイル」→「ダウンロード」→「Microsoft Excel (.xlsx)」で保存して「ファイルを選ぶ」から読むか、セルをコピーして貼り付けてください。</p>'
      : '<p style="margin:0">ネットにつながっていません。</p>', [{ t: '閉じる', v: 1, pri: true }]);
    return;
  }
  $('#toast').hidden = true;
  const ok = await openImport([{ name: 'Google スプレッドシート', rows: parseDelimited(text) }], 'Google スプレッドシート');
  if (ok) commit('meta', 'main', m => m && { ...m, sheetUrl: url, sheetAt: Date.now(), sheetBy: ME.name || '' }, false);
}
function detectCols(rows) {
  const N1 = /名前|氏名|なまえ|^name$/i, N2 = /名字|苗字|^姓$|^せい$/i, Y = /期|学年|^year$/i, A = /区別|呼び名|表示名|^alias$/i, G = /^名$|下の名前|^めい$|^given/i;
  for (let r = 0; r < Math.min(10, rows.length); r++) {
    const c = rows[r].map(normName);
    let n = c.findIndex(x => N2.test(x)), g = -1;
    if (n >= 0) g = c.findIndex(x => G.test(x)); else n = c.findIndex(x => N1.test(x) && !G.test(x));
    if (n >= 0) return { hdr: r, n, g, y: c.findIndex(x => Y.test(x)), a: c.findIndex(x => A.test(x)) };
  }
  const nc = Math.max(0, ...rows.map(r => r.length)), body = rows.slice(0, 50);
  const ratio = (ci, f) => { const v = body.map(r => normName(r[ci])).filter(Boolean); return v.length ? v.filter(f).length / v.length : 0; };
  let y = -1, n = -1;
  for (let ci = 0; ci < nc; ci++) if (y < 0 && ratio(ci, v => /^\d{1,3}期?$/.test(v)) > 0.6) y = ci;
  for (let ci = 0; ci < nc; ci++) if (n < 0 && ci !== y && ratio(ci, v => !/^[\d.\-\/:]+$/.test(v)) > 0.6) n = ci;
  return { hdr: -1, n, g: -1, y, a: -1 };
}
/* 取り込む前の確認。取り込んだら true */
async function openImport(sheets, source) {
  let si = 0, cfg = detectCols(sheets[0].rows), del = false;
  const colName = (ci) => { const s = sheets[si], h = cfg.hdr >= 0 ? normName(s.rows[cfg.hdr]?.[ci]) : ''; return `${String.fromCharCode(65 + (ci % 26))}${ci >= 26 ? Math.floor(ci / 26) : ''}列${h ? '「' + h + '」' : ''}`; };
  const plan = () => {
    const known = new Set(memberList().map(m => m.name));
    const s = sheets[si], data = s.rows.slice(cfg.hdr + 1).map(r => {
      const raw = cfg.n >= 0 ? normName(r[cfg.n]) : '', gi = cfg.g >= 0 ? normName(r[cfg.g]) : '';
      /* 下の名前の列があればそれを使い、なければフルネームを名字と下の名前に分ける */
      const sp = cfg.g >= 0 ? { n: raw.split(' ')[0], g: gi || raw.split(' ').slice(1).join(' ') } : splitName(raw, known);
      return { n: sp.n, g: sp.g, y: cfg.y >= 0 ? normYear(r[cfg.y]) : '', a: cfg.a >= 0 ? normName(r[cfg.a]) : '' };
    }).filter(r => r.n);
    const key = (n, y) => normName(n) + '|' + normYear(y), pool = {};
    for (const m of memberList()) (pool[key(m.name, m.year)] ||= []).push(m);
    const adds = [], alias = [], givens = [], seen = new Set();
    for (const r of data) {
      /* 期と名字が同じ人のうち、下の名前が同じ人、なければ下の名前が分からない人を同じ人とみなす */
      const cands = (pool[key(r.n, r.y)] || []).filter(m => !seen.has(m.id));
      const m = (r.g && cands.find(x => x.given === r.g)) || cands.find(x => !x.given || !r.g);
      if (m) { seen.add(m.id); r.st = 'same'; if (r.a && !m.alias) alias.push([m.id, r.a]); if (r.g && !m.given) givens.push([m.id, r.g]); }
      else { r.st = 'new'; adds.push(r); }
    }
    const gone = memberList().filter(m => !seen.has(m.id));
    return { data, adds, alias, givens, gone };
  };
  const nm = nameMap();
  const bodyHTML = () => {
    const s = sheets[si], nc = Math.max(0, ...s.rows.map(r => r.length)), P = plan();
    const opt = (sel, none) => `${none ? `<option value="-1" ${sel < 0 ? 'selected' : ''}>なし</option>` : ''}${Array.from({ length: nc }, (_, ci) => `<option value="${ci}" ${ci === sel ? 'selected' : ''}>${esc(colName(ci))}</option>`).join('')}`;
    return `${sheets.length > 1 ? `<label class="fld"><span>シート</span><select id="imS">${sheets.map((x, i) => `<option value="${i}" ${i === si ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select></label>` : ''}
      <div class="row2"><label class="fld"><span>期の列</span><select id="imY">${opt(cfg.y, true)}</select></label><label class="fld"><span>名前（名字）の列</span><select id="imN">${opt(cfg.n, false)}</select></label><label class="fld"><span>下の名前の列</span><select id="imG">${opt(cfg.g, true)}</select></label><label class="fld"><span>区別の列</span><select id="imA">${opt(cfg.a, true)}</select></label></div>
      ${cfg.g < 0 ? '<p class="hint" style="margin:0 0 6px">フルネームは自動で名字と下の名前（灰色）に分けます。違っていたら、取り込んだあとに部員の一覧で直せます。</p>' : ''}
      <label class="fld"><span>見出しの行</span><select id="imH"><option value="-1" ${cfg.hdr < 0 ? 'selected' : ''}>なし（1行目から部員）</option>${s.rows.slice(0, 10).map((r, i) => `<option value="${i}" ${i === cfg.hdr ? 'selected' : ''}>${i + 1}行目：${esc(r.filter(Boolean).slice(0, 4).join('・').slice(0, 30))}</option>`).join('')}</select></label>
      ${cfg.n < 0 ? '<p class="err">名前の列を選んでください。</p>' : `<p style="margin:4px 0 8px"><b>新しく追加：${P.adds.length}人</b>　<span class="hint">すでにいる：${P.data.length - P.adds.length}人${P.alias.length ? `（うち区別を入れる：${P.alias.length}人）` : ''}</span></p>
      <div class="tbw" style="max-height:38vh"><table class="tb"><thead><tr><th>期</th><th>名字 <span class="hint">下の名前</span></th><th>区別</th><th></th></tr></thead><tbody>${P.data.slice(0, 200).map(r => `<tr${r.st === 'same' ? ' class="abs"' : ''}><td>${esc(r.y)}</td><td><b>${esc(r.n)}</b>${r.g ? ` <span class="hint">${esc(r.g)}</span>` : ''}</td><td>${esc(r.a)}</td><td>${r.st === 'new' ? '<span class="badge sh">追加</span>' : '<span class="badge">すでにいる</span>'}</td></tr>`).join('')}</tbody></table></div>
      ${P.gone.length ? `<label class="chk" style="margin-top:10px"><input type="checkbox" id="imDel" ${del ? 'checked' : ''}> 表にいない部員（${P.gone.length}人：${P.gone.slice(0, 8).map(m => esc(nm[m.id].full)).join('、')}${P.gone.length > 8 ? ' ほか' : ''}）を削除する<br><span class="hint">座っている席は空席になります。</span></label>` : ''}`}`;
  };
  const v = await modal(`取り込む（${source}）`, `<div id="imBody">${bodyHTML()}</div>`, [{ t: 'キャンセル', v: null }, { t: '取り込む', v: 'ok', pri: true }], {
    wide: true,
    init: bg => bg.addEventListener('change', e => {
      const t = e.target;
      if (t.id === 'imS') { si = +t.value; cfg = detectCols(sheets[si].rows); }
      else if (t.id === 'imY') cfg.y = +t.value; else if (t.id === 'imN') cfg.n = +t.value; else if (t.id === 'imA') cfg.a = +t.value; else if (t.id === 'imG') cfg.g = +t.value;
      else if (t.id === 'imH') cfg.hdr = +t.value; else if (t.id === 'imDel') { del = t.checked; return; }
      $('#imBody', bg).innerHTML = bodyHTML();
    }),
    read: () => cfg.n < 0 ? false : plan(),
  });
  if (!v) return false;
  const ops = [];
  const base = memberList().reduce((a, m) => Math.max(a, m.order ?? 0), 0);
  v.adds.forEach((r, i) => ops.push(['members', rid(10), () => ({ name: r.n, given: r.g || '', year: r.y, alias: r.a || '', absent: false, order: base + i + 1 })]));
  for (const [id, a] of v.alias) ops.push(['members', id, m => m && !m.alias ? { ...m, alias: a } : undefined]);
  for (const [id, g] of v.givens) ops.push(['members', id, m => m && !m.given ? { ...m, given: g } : undefined]);
  if (del && v.gone.length) {
    const ids = new Set(v.gone.map(m => m.id));
    for (const p of pieceList()) if (allSeats(p).some(x => ids.has(x.s.m))) ops.push(['pieces', p.id, q => { if (!q) return; for (const x of allSeats(q)) if (ids.has(x.s.m)) x.s.m = null; return q; }]);
    for (const id of ids) ops.push(['members', id, () => null]);
  }
  if (!ops.length) { toast('新しく追加する人はいませんでした'); return true; }
  await commitMany(ops);
  toast(`${v.adds.length}人を追加しました${del && v.gone.length ? `（${v.gone.length}人を削除）` : ''}`);
  const pt = $('#pasteT'); if (pt) pt.value = '';
  return true;
}
async function delMember(mid) {
  const nm = nameMap(), ps = pieceList().filter(p => seatOfMember(p, mid));
  if (!await confirmBox('部員を削除', `「${esc(nm[mid].full)}」を削除しますか？${ps.length ? `<br>座っている${ps.length}曲の席は空席になります。` : ''}`, '削除', true)) return;
  await commitMany([...ps.map(p => ['pieces', p.id, q => { if (!q) return; for (const x of allSeats(q)) if (x.s.m === mid) x.s.m = null; return q; }]), ['members', mid, () => null]]);
}

/* ---------- コメント ---------- */
async function needName() { return ME.name || await askName(true); }
async function sendComment() {
  const text = ui.draft.trim(); if (!text) return toast('コメントを書いてください');
  if (!await needName()) return;
  const one = ui.sel?.pid === ui.act && ui.sel.sids.size === 1 ? [...ui.sel.sids][0] : null;
  await store.put('comments', rid(12), { piece: ui.act, seat: one && ui.draftSeat ? one : null, text, author: ME.name, at: Date.now(), resolved: false, parent: null });
  ui.draft = ''; render();
}
async function sendReply(id) {
  const text = ui.replyDraft.trim(); if (!text) return;
  if (!await needName()) return;
  const root = S().comments[id];
  await store.put('comments', rid(12), { piece: root?.piece || ui.act, seat: null, text, author: ME.name, at: Date.now(), resolved: false, parent: id });
  ui.reply = null; ui.replyDraft = ''; render();
}
async function delComment(id) {
  if (!await confirmBox('コメントを削除', 'このコメントを削除しますか？', '削除', true)) return;
  const reps = Object.entries(S().comments).filter(([, c]) => c.parent === id).map(([k]) => k);
  await store.batch([{ op: 'del', coll: 'comments', id }, ...reps.map(k => ({ op: 'del', coll: 'comments', id: k }))]);
}

/* ---------- 版・控え ---------- */
const dump = () => ({ format: 'seating-v1', meta: clone(S().meta), members: clone(S().members), pieces: clone(S().pieces), comments: clone(S().comments) });
async function saveSnap(label, quiet) {
  const d = dump(); delete d.comments;
  const v = { label: label || `${new Date().toLocaleString('ja-JP')} の版`, at: Date.now(), author: ME.name || '', data: JSON.stringify(d) };
  const id = rid(12); await store.put('snapshots', id, v);
  if (snapCache) snapCache[id] = v;
  if (!quiet) toast('版を保存しました');
}
async function loadData(d, withComments) {
  const ops = [{ op: 'put', coll: 'meta', id: 'main', v: { ...S().meta, ...d.meta, same: !!d.meta?.same, createdAt: S().meta?.createdAt || Date.now() } }]; delete ops[0].v.view; if (S().meta?.view) ops[0].v.view = S().meta.view;
  for (const c of withComments ? COLLS : ['members', 'pieces']) {
    const cur = S()[c], nx = d[c] || {};
    for (const id of Object.keys(cur)) if (!nx[id]) ops.push({ op: 'del', coll: c, id });
    for (const [id, v] of Object.entries(nx)) ops.push({ op: 'put', coll: c, id, v });
  }
  await store.batch(ops); UNDO.stack = []; UNDO.redo = [];
}
async function restoreSnap(id) {
  const s = snapCache?.[id]; if (!s) return;
  if (!await confirmBox('この版に戻す', `「${esc(s.label)}」の状態に戻します。今の状態は「戻す前の自動保存」という版で控えておきます。`, '戻す')) return;
  await saveSnap('戻す前の自動保存', true);
  await loadData(JSON.parse(s.data)); toast('版に戻しました'); render();
}
function download(name, text) { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' })); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000); }
function pickFile() { return new Promise(res => { const i = document.createElement('input'); i.type = 'file'; i.accept = '.json,application/json'; i.onchange = async () => { const f = i.files[0]; if (!f) return res(null); try { const d = JSON.parse(await f.text()); if (d.format !== 'seating-v1') throw 0; res(d); } catch { toast('このアプリで保存した控えのファイルではありません。「控えをファイルに保存」で作ったファイルを選んでください'); res(null); } }; i.click(); }); }

/* 新しい公演を作る（data があれば中身を写す） */
async function createConcert(kind, meta, data) {
  const cid = rid(22), fb = fbConf();
  let st;
  if (kind === 'F') { if (!fb) return toast('先に Firebase を設定してください'); st = new FireStore({ c: cid, p: fb.p, k: fb.k, e: fb.e || '' }); await st.init(false); }
  else st = new LocalStore(cid);
  const ops = [{ op: 'put', coll: 'meta', id: 'main', v: { ...(data?.meta || {}), ...meta, createdAt: Date.now() } }]; delete ops[0].v.view; /* 見るだけのリンクは、元の公演のもの */
  if (data) for (const c of COLLS) for (const [id, v] of Object.entries(data[c] || {})) ops.push({ op: 'put', coll: c, id, v });
  try { await st.batch(ops); }
  catch (e) { return toast(e.code === 'resource-exhausted' ? QUOTA : e.code === 'permission-denied' ? 'Firebase のルールで書き込みが止められています。設定の手順を確かめてください' : `作れませんでした。ネットの接続を確かめて、もう一度押してください（${e.code || e.message}）`, 6000); }
  /* 新しく作ったときは、開いて最初にセトリを入れる画面を出す */
  if (!data) try { sessionStorage.setItem('seat.setup', cid); } catch { }
  location.hash = kind === 'F' ? linkHash({ ...fb, cid }) : `l=${cid}`;
}

/* ---------- Firebase の設定 ---------- */
const RULES = `rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    match /concerts/{cid} {
      allow get, create, update: if cid.size() >= 20;
      allow list, delete: if false;
      match /{sub}/{id} {
        allow read, write: if cid.size() >= 20
          && sub in ['members', 'pieces', 'comments', 'presence', 'snapshots'];
      }
    }
  }
}`;
async function fbSetup() {
  const fb = fbConf();
  const body = `<ol class="steps">
    <li><a href="https://console.firebase.google.com/" target="_blank" rel="noopener">Firebase コンソール</a>を開き、Google アカウントでログインして「プロジェクトを作成」を押します（名前は例えば <code>shamisen-seating</code>。Google アナリティクスはオフでかまいません）。</li>
    <li>左のメニューの「構築」→「Firestore Database」→「データベースの作成」を押します。場所は <b>asia-northeast1（東京）</b>、モードは「本番環境モード」を選びます。</li>
    <li>Firestore の「ルール」タブを開き、中身をすべて消して下のルールを貼り付け、「公開」を押します。<pre>${esc(RULES)}</pre><button class="btn sm" data-copyrules>ルールをコピー</button></li>
    <li>左上の歯車 →「プロジェクトの設定」→「マイアプリ」で「&lt;/&gt;（ウェブ）」を押し、アプリを登録します（名前は何でもよく、Hosting は不要）。</li>
    <li>表示される <code>const firebaseConfig = { … }</code> の部分をすべてコピーして、下に貼り付けます。</li></ol>
    <label class="fld"><span>firebaseConfig</span><textarea id="fbC" placeholder="const firebaseConfig = {&#10;  apiKey: &quot;…&quot;,&#10;  projectId: &quot;…&quot;,&#10;  …&#10;};">${fb ? esc(`apiKey: "${fb.k}",\nprojectId: "${fb.p}"`) : ''}</textarea></label>
    <p class="hint">無料（Spark プラン）の範囲で十分に使えます。ここで入れた設定は、この端末に覚えます。共有のリンクにも入るので、ほかの人は設定しなくても使えます。</p>
    <p id="fbMsg" class="err"></p>`;
  const v = await modal('共有の設定（Firebase）', body, [...(fb ? [{ t: '設定を消す', v: 'del', dng: true }] : []), { t: 'キャンセル', v: null }, { t: '保存して確かめる', v: 'ok', pri: true }], {
    wide: true, sticky: true,
    init: bg => $('[data-copyrules]', bg).onclick = () => copyText(RULES),
    read: () => {
      const t = $('#fbC').value, k = /apiKey["']?\s*:\s*["']([^"']+)["']/.exec(t)?.[1], p = /projectId["']?\s*:\s*["']([^"']+)["']/.exec(t)?.[1];
      if (!k || !p) { $('#fbMsg').textContent = 'apiKey と projectId が見つかりません。firebaseConfig の部分をそのまま貼り付けてください'; return false; }
      return { k: k.trim(), p: p.trim() };
    },
  });
  if (v === 'del') { if (await confirmBox('設定を消す', 'この端末の Firebase の設定を消します（共有の公演のデータは消えません）。')) { LS.del('seat.fb'); render(); } return; }
  if (!v) return;
  toast('Firebase につないでいます…', 8000);
  try {
    const st = new FireStore({ c: rid(22), p: v.p, k: v.k, e: fb?.e || '' }); await st.init(false);
    await Promise.race([F.getDoc(st.ref('meta')), new Promise((_, rj) => setTimeout(() => rj({ code: 'timeout' }), 12000))]);
    LS.set('seat.fb', { p: v.p, k: v.k, ...(fb?.e ? { e: fb.e } : {}) }); toast('Firebase につながりました。共有の公演を作れます'); render();
  } catch (e) {
    console.error(e);
    const msg = e.code === 'permission-denied' ? 'ルールで止められました。手順3のルールを貼り付けて「公開」したか確かめてください' : e.code === 'timeout' || e.code === 'unavailable' ? 'Firebase につながりませんでした。手順2で Firestore のデータベースを作ったか、ネットの接続を確かめてください' : (e.code || e.message);
    await modal('つながりませんでした', `<p class="err" style="margin:0">${esc(msg)}</p>`, [{ t: '閉じる', v: 1, pri: true }]);
  }
}

/* ---------- PDF ---------- */
async function pdfDialog() {
  const ps = songList();
  const v = await modal('PDF にする', `<p class="hint" style="margin-top:0">${noMoves() ? '座席表を1つずつ、横長のスライド（16:9）1枚に入れます。' : '座席表と席移動を1つずつ、横長のスライド（16:9）1枚に入れます。順番は「曲 → 席移動 → 次の曲」です。'}</p>
    <div class="fld"><span>入れる曲</span>${ps.map(p => `<label class="chk"><input type="checkbox" class="pdP" value="${p.id}" checked> ${esc(pieceName(p))}</label>`).join('')}</div>
    ${ps.length > 1 && !noMoves() ? '<label class="chk"><input type="checkbox" id="pdCh" checked> 曲と曲の間に「席移動」を入れる</label>' : ''}
    <label class="chk"><input type="checkbox" id="pdPer"> 最後に「個人別の出番」の表を付ける</label>
    <label class="chk"><input type="checkbox" id="pdMv"> 最後に「入退場の一覧」を付ける</label>`,
    [{ t: 'キャンセル', v: null }, { t: 'PDF を作る', v: 'ok', pri: true }], { read: () => ({ ids: $$('.pdP').filter(c => c.checked).map(c => c.value), per: $('#pdPer').checked, mv: $('#pdMv').checked, ch: !!$('#pdCh')?.checked }) });
  if (!v) return;
  if (!v.ids.length && !v.per && !v.mv) return toast('入れる曲を選んでください');
  slidesOut(v.ids, v.per, v.mv, v.ch);
}
/* 指で使う端末（スマホ・タブレット）か。保存のしかたの案内を変えるのに使う */
const byFile = () => matchMedia('(pointer: coarse)').matches;
/* 印刷の画面は通さずに、その場で PDF のファイルを作って、保存・送信のボタンを出す */
const outDoc = (html, name, page) => fileDialog({ head: 'PDF を作る', name, ext: 'pdf', type: 'application/pdf', make: async (step, title) => { const r = await makePDF(html, title, (i, n) => step(i / n, `${Math.min(i + 1, n)} / ${n}ページ`), page); return r && { blob: r.blob, info: `${r.n}ページ` }; } });
/* 端末の中でファイルを作り、保存・ほかのアプリへ送るボタンを出す。make(step, 題名) は { blob, info } を返す（やめたときは null） */
async function fileDialog({ head, name, ext, type, make, video }) {
  const title = `${S().meta.title || '座席表'}_${name}`, fname = title.replace(/[\\/:*?"<>|\s]+/g, '_') + '.' + ext; let stop = false, url = '';
  await modal(head, '<div id="pfB" aria-live="polite"><p style="margin:0">準備しています…</p></div>', [{ t: '閉じる', v: null }], {
    sticky: true,
    init: async bg => {
      const box = $('#pfB', bg), say = h => { box.innerHTML = h; };
      try {
        say('<p style="margin:0 0 10px">作っています… <span id="pfN"></span></p><progress max="1" value="0" aria-label="できた割合"></progress>' + (video ? '<p class="hint" style="margin-bottom:0">できるまで、この画面を開いたままにしてください。</p>' : ''));
        const r = await make((x, t) => { if (stop) return false; $('#pfN', bg).textContent = t; $('progress', bg).value = x; }, title);
        if (!r || stop) return;
        const file = new File([r.blob], fname, { type }), share = !!navigator.canShare?.({ files: [file] }), mb = r.blob.size / 1048576; url = URL.createObjectURL(r.blob);
        /* ホーム画面から開いたときや、LINE などのアプリの中では、ファイルのダウンロードが動かないことがある */
        const inApp = /Line\/|FBA[NV]|Instagram/i.test(navigator.userAgent), phoneVideo = video && share && byFile(), only = share && (inApp || navigator.standalone) && !phoneVideo;
        /* スマホの動画は、共有の画面から「ビデオを保存」で写真に入れるのがいちばん簡単なので、そちらを先にする */
        const save = `<a class="btn ${phoneVideo ? '' : 'pri'}" id="pfS" href="${url}" download="${esc(fname)}">${phoneVideo ? 'ファイルとして保存' : '保存する'}</a>`, send = share ? `<button class="btn ${only || phoneVideo ? 'pri' : ''}" id="pfT">${only || phoneVideo ? '保存・送る' : 'ほかのアプリに送る'}</button>` : '';
        const how = phoneVideo ? '「保存・送る」を押すと、LINE などに送れます。iPhone では「ビデオを保存」を選ぶと「写真」に入ります。' : only ? '次に出る画面で「ファイルに保存」を選ぶと、この端末に保存できます。' : byFile() ? '「保存する」を押すと、「ファイル」アプリの「ダウンロード」などに入ります。' : `「保存する」を押すと、「ダウンロード」のフォルダーに入ります。${share ? '' : 'LINE やメールで送るときは、保存したファイルを添付してください。'}`;
        /* パソコンでは、保存する前に別のタブで見たり、そこから印刷したりできる */
        const view = byFile() || video ? '' : `<a class="btn" id="pfV" href="${url}" target="_blank" rel="noopener">開いて見る・印刷する</a>`;
        say(`<p style="margin:0 0 14px">できました（${r.info}・${mb < .1 ? '0.1' : mb.toFixed(1)}MB）</p>${video ? `<video src="${url}" controls playsinline muted preload="metadata"></video>` : ''}<div class="pfb">${phoneVideo ? send + (inApp ? '' : save) : (only ? '' : save) + send + view}</div>
          <p class="hint" style="margin-bottom:0">${how}${inApp ? '保存できないときは、このページを Safari や Chrome で開いてください。' : ''}</p>`);
        $('#pfT', bg)?.addEventListener('click', () => navigator.share({ files: [file] }).catch(e => { if (e.name !== 'AbortError') toast('送れませんでした。「保存する」を試してください'); }));
        $('.pfb .pri', bg)?.focus({ preventScroll: true });
      } catch (e) { console.error(e); if (!stop) say(`<p class="err" style="margin:0">${esc(e.message || '作れませんでした')}</p>`); }
    },
  });
  stop = true; if (url) setTimeout(() => URL.revokeObjectURL(url), 60000);
}
/* 座席表と席移動を 1 枚ずつスライドにする。どの紙でも中央の線と席の位置・大きさをそろえ、めくると席の動きが分かるようにする */
const SLIDE_W = 1280, SLIDE_H = 720, SLIDE_BOTTOM = 676, SLIDE_SIDE = 152; /* SIDE＝席移動の段の欄を置く、左右の余白 */
function slidesOut(ids, per, mv, ch) {
  const nm = nameMap(), all = songList(), m = S().meta, list = [];
  all.forEach((p, i) => { if (!ids.includes(p.id)) return; if (ch && i) list.push({ p, prev: all[i - 1], plan: planOf(all[i - 1], p) }); list.push({ p, L: layoutOf(p) }); });
  const rowsOf = x => x.L ? (x.p.rows || []).length : Math.max(0, ...x.plan.rows.map(r => r.ri + 1)), nR = Math.max(1, ...list.map(rowsOf)), h = TOP + nR * ROW_H - 12 + BOTTOM;
  const chairs = Math.max(PITCH, ...list.map(x => x.L ? Math.max(0, ...Object.values(x.L.pos).map(q => 2 * Math.abs(q.x) + SEAT_W)) : 2 * planHalf(x.plan)));
  const at = v => v < 0 ? '舞台袖' : `${v + 1}段目`, howOf = P => P.work ? P.moves.map(q => `${at(q.from)}から${at(q.to)}へ<b>${q.n}脚</b>`).join('、') || 'となりへずらすだけです' : '椅子は動かしません';
  /* 見出しの下の文（メモ・椅子の動き）が長い公演では、どの紙も同じだけ下げて、文が切れないようにする */
  const lines = Math.max(1, ...list.map(x => { const t = x.L ? '　'.repeat(6 * roles().filter(r => partName(x.p, r.id)).length) + (x.p.memo || '') : howOf(x.plan).replace(/<[^>]+>/g, ''); return t.split('\n').reduce((a, q) => a + Math.max(1, Math.ceil(q.length / 66)), 0); })), SLIDE_TOP = 100 + 28 * Math.min(lines, 6);
  const sc = Math.min(1.6, (SLIDE_BOTTOM - SLIDE_TOP) / h, (SLIDE_W - 2 * SLIDE_SIDE) / chairs, ...list.filter(x => x.L).map(x => (SLIDE_W - 40) / x.L.w)), y0 = SLIDE_TOP + Math.max(0, (SLIDE_BOTTOM - SLIDE_TOP - h * sc) / 2);
  const total = list.length, day = m.date ? '　' + esc(m.date) : '', foot = i => `<div class="sft"><span>${esc(m.title || '')}${day}</span><span>${i + 1} / ${total}</span></div>`;
  const board = (w, n, inner) => `<div class="sbd" style="left:${SLIDE_W / 2 - w * sc / 2}px;top:${y0}px;width:${w}px;height:${h}px;transform:scale(${sc})">${rowLines(n, w / 2 - (SLIDE_W / 2 - 28) / sc, (SLIDE_W - 56) / sc)}${inner}</div>`;
  const aud = '<span class="aud">観客<div class="cross">✚</div></span>';
  const song = (x, i) => {
    const st = pieceStats(x.p), leg = legendHTML(x.p, st, true);
    return `<div class="pp slide"><div class="shd"><h2>${esc(pieceName(x.p))}${x.p.tuning ? `<small>(${esc(x.p.tuning)})</small>` : ''}</h2>${aud}<span class="snt">${cntHTML(st)}</span></div>
      <div class="ssb">${leg}${x.p.memo ? `<span class="memo">${esc(x.p.memo)}</span>` : ''}</div>${board(x.L.w, rowsOf(x), boardHTML(x.p, nm, { print: true }))}${foot(i)}</div>`;
  };
  const move = (x, i) => {
    const P = x.plan, crew = x.p.crew || {}, who = k => nm[crew[k]] ? crew[k] : '', w = 2 * planHalf(P), over = v => `<span class="ov ${v > 0 ? 'lack' : v < 0 ? 'over' : ''}">${overText(v)}</span>`;
    const chair = (q, ri) => { const d = who(q.key) ? nm[crew[q.key]] : null, sg = q.kind === 'shift' ? (q.dx < 0 ? '←' : '→') : CH[q.kind][0]; return `<div class="ch ${q.kind} ${d ? sizeCls(d.n, d.s) : ''}" style="left:${q.px + w / 2 - SEAT_W / 2}px;top:${TOP + ri * ROW_H + LABEL_H}px">${d ? `<span class="n">${esc(d.n)}</span>${d.s ? `<span class="s">(${esc(d.s)})</span>` : ''}` : `<i>${sg}</i>`}</div>`; };
    /* 段の欄は、その段のいちばん左の椅子の手前まで使う */
    const wide = r => Math.max(118, Math.min(300, SLIDE_W / 2 + (Math.min(0, ...r.items.map(q => q.px)) - SEAT_W / 2) * sc - 40));
    const side = r => { const cnt = {}; for (const q of r.items) if (who(q.key)) cnt[who(q.key)] = (cnt[who(q.key)] || 0) + 1; const e = Object.entries(cnt); return `<div class="srw" style="top:${y0 + (TOP + r.ri * ROW_H + LABEL_H + SEAT_H / 2 - ROW_H / 2) * sc}px;height:${ROW_H * sc}px;width:${wide(r)}px"><div class="srh"><span><b>${r.ri + 1}段目</b> ${r.before}→${r.after}</span>${over(r.diff)}</div>${e.length ? `<div class="scw ${e.length > 4 ? 'many' : ''}">${e.map(([k, n]) => `<span>${esc(nm[k].full)} ${n}</span>`).join('')}</div>` : ''}</div>`; };
    return `<div class="pp slide mvs"><div class="shd"><h2><small>席移動</small>${esc(pieceName(x.prev))} → ${esc(between(x.prev, x.p))}${esc(pieceName(x.p))}</h2>${aud}<span class="snt">${P.before}→${P.after}脚 ${over(P.diff)}</span></div>
      <div class="ssb">${howOf(P)}</div>${board(w, rowsOf(x), `<div class="cline" style="left:${w / 2}px"></div>${P.rows.flatMap(r => r.items.map(q => chair(q, r.ri))).join('')}`)}${P.rows.map(side).join('')}
      <div class="skey"><span><i class="ch add">＋</i>出す</span><span><i class="ch del">−</i>片付ける</span><span><i class="ch shift">→</i>ずらす</span><span><i class="ch"></i>そのまま</span></div>${foot(i)}</div>`;
  };
  let html = list.map((x, i) => (x.L ? song : move)(x, i)).join('');
  const sheet = (t, body) => `<div class="pp sheet"><h2>${t}</h2>${body}</div>`;
  if (per) html += sheet('個人別の出番', personTable(nm, true));
  if (mv) html += sheet('入退場の一覧', moveListHTML(simBuild('both'), nm, true));
  outDoc(html, '座席表', 'slide');
}

/* ---------- 操作（クリック） ---------- */
function setSel(pid, sid, add) {
  if (add && ui.sel?.pid === pid) { const s = new Set(ui.sel.sids); s.has(sid) ? s.delete(sid) : s.add(sid); ui.sel = s.size ? { pid, sids: s } : null; }
  else ui.sel = ui.sel?.pid === pid && ui.sel.sids.size === 1 && ui.sel.sids.has(sid) ? null : { pid, sids: new Set([sid]) };
}
const selList = () => ui.sel ? [...ui.sel.sids] : [];
let skipClick = false;
/* 見るだけのときに使える操作 */
const VIEW_ACTS = ['me', 'meLink', 'tab', 'fit', 'pdf', 'pdfMoves', 'pdfPerson', 'video', 'simPlay', 'simMode', 'simStep', 'simGo', 'simSeg'];

app.addEventListener('click', async e => {
  if (skipClick) { skipClick = false; return; }
  const card = e.target.closest('summary') ? null : e.target.closest('[data-card]'); if (card) setAct(card.dataset.card);
  const seat = e.target.closest('[data-seat]');
  const a = e.target.closest('[data-act]');
  if (seat && !a) {
    const pid = seat.dataset.p, sid = seat.dataset.seat;
    if (ui.pick) { const mid = ui.pick; ui.pick = null; await chairTx(pid, OP.place(sid, mid)); render(); return; }
    setSel(pid, sid, ui.multi || e.shiftKey || e.metaKey || e.ctrlKey); if (!ui.sel) ui.multi = false; render(); showSel = true; return;
  }
  if (!a) { if (e.target.closest('.board') && ui.sel && !ui.multi) { ui.sel = null; render(); } return; }
  const d = a.dataset, v = d.v; if (RO() && !VIEW_ACTS.includes(d.act)) return;
  switch (d.act) {
    case 'tab': ui.sim.playing = false; if (!RO()) ui.me = ''; ui.tab = v; LS.set(RO() ? 'seat.vtab' : 'seat.tab', v); ui.sel = null; ui.pick = null; scrollTo(0, 0); render(); break;
    case 'side': ui.side = v; ui.sideMin = false; render(); break;
    case 'sideMin': ui.sideMin = !ui.sideMin; render(); break;
    case 'undo': undoRedo(true); break;
    case 'redo': undoRedo(false); break;
    case 'fit': ui.fit = !ui.fit; render(); break;
    case 'me': ui.me = v; if (RO()) LS.set('seat.me.' + store.cid, v); else { ui.tab = 'person'; LS.set('seat.tab', 'person'); } scrollTo(0, 0); render(); break;
    case 'meLink': copyText((RO() ? location.href.replace(/&m=[^&]*/, '') : viewURL()) + '&m=' + encodeURIComponent(v)); break;
    case 'ckGo': checkGo(d.k, d.p, v); break;
    case 'pdf': pdfDialog(); break;
    case 'pdfMoves': { const nm = nameMap(), m = S().meta; outDoc(`<div class="pp"><div class="ph"><span>${esc(m.title || '')}</span><span>入退場の一覧</span></div>${moveListHTML(simBuild('both'), nm, true)}</div>`, '入退場の一覧'); break; }
    case 'crew': if (ui.pick && (!v || d.ck)) { const c = songList().find(p => p.id === d.p)?.crew || {}; if (v && c[v] === ui.pick) pieceTx(d.p, OP.crew({ [v]: '' })); else setCrew(d.p, ui.pick, v, +d.r); break; } crewDialog(d.p, +d.r, v); break;
    case 'crewDir': crewDirDialog(d.p); break;
    case 'crewAuto': fillCrew(d.p); break;
    case 'slAdd': addSetlist(); break;
    case 'goSetlist': ui.tab = 'settings'; LS.set('seat.tab', 'settings'); render(); setTimeout(() => glide($('#setlist'), 'start'), 60); break;
    case 'slFix': { const on = !setFixed(); await commit('meta', 'main', m => m && { ...m, setFix: on }); toast(on ? 'セトリを確定しました。曲の順番は動かせません' : '確定を外しました。曲の順番を動かせます'); break; }
    case 'same': await setSame(v === '1'); break;
    case 'slSkip': setupEnd(); ui.tab = 'board'; LS.set('seat.tab', 'board'); render(); break;
    case 'slBreak': addPiece({ kind: 'break', title: '休憩' }); break;
    case 'slUp': case 'slDown': { const l = pieceList(), i = l.findIndex(p => p.id === d.p), o = l[i + (d.act === 'slUp' ? -1 : 1)]; if (i >= 0 && o) swapOrder(l[i], o); break; }
    case 'slOpen': ui.tab = 'board'; LS.set('seat.tab', 'board'); ui.act = d.p; ui.mv = null; render(); setTimeout(() => glide($(`[data-card="${d.p}"]`), 'start'), 60); break;
    case 'flow': flowDialog(d.p); break;
    case 'parts': partsDialog(d.p); break;
    case 'video': videoDialog(); break;
    case 'simPlay': simPlay(!ui.sim.playing); break;
    case 'simMode': ui.sim.mode = v; ui.sim.t = 0; ui.sim.playing = false; render(); break;
    case 'simStep': simStep(+v); break;
    case 'simGo': simGo(+v); break;
    case 'simSeg': simGo(SIM?.model.segs.find(g => g.type === 'trans' && g.to === +v)?.t0 ?? 0, true); glide($('.simtop'), 'start'); break;
    case 'pdfPerson': { const nm = nameMap(), m = S().meta; outDoc(`<div class="pp"><div class="ph"><span>${esc(m.title || '')}</span><span>個人別の出番</span></div>${personTable(nm, true)}</div>`, '個人別の出番'); break; }
    case 'addPiece': pieceDialog(); break;
    case 'pieceMenu': pieceMenu(a, d.p); break;
    case 'rowsMenu': rowsMenu(a, d.p); break;
    case 'seatMenu': seatMenu(a); break;
    case 'rowMenu': rowMenu(a, d.p, +d.r); break;
    case 'rowAddEnd': { const p = S().pieces[d.p], n = p.rows.length ? p.rows[p.rows.length - 1].seats.length : 8; chairTx(d.p, OP.rowAdd(p.rows.length - 1, true, Array.from({ length: n || 8 }, () => rid(6)))); break; }
    case 'comments': ui.act = d.p; ui.mv = null; ui.side = 'comments'; ui.sideMin = false; render(); break;
    case 'pick': ui.pick = v && ui.pick !== v ? v : null; ui.sel = null; render(); break;
    case 'desel': ui.sel = null; ui.multi = false; render(); break;
    case 'multi': ui.multi = !ui.multi; render(); break;
    case 'role': pieceTx(ui.sel.pid, OP.role(selList(), v || null)); break;
    case 'star': { const p = S().pieces[ui.sel.pid], on = !selList().every(s => findSeat(p, s)?.s.star); pieceTx(ui.sel.pid, OP.star(selList(), on)); break; }
    case 'gap': { const p = S().pieces[ui.sel.pid], on = !selList().every(s => findSeat(p, s)?.s.gap); chairTx(ui.sel.pid, OP.gap(selList(), on)); break; }
    case 'label': { const sid = selList()[0], t = findSeat(S().pieces[ui.sel.pid], sid); const pid = ui.sel.pid; const s = await promptBox('ラベル', '席の上に出す文字（例：中ソロ、イントロ。空にすると消えます）', t?.s.label || ''); if (s != null) pieceTx(pid, OP.label(sid, s.trim())); break; }
    case 'group': groupDialog(ui.sel.pid, { seats: selList() }); break;
    case 'groupEdit': { const g = (S().pieces[d.p].groups || []).find(g => g.id === d.g); if (g) groupDialog(d.p, g); break; }
    case 'clear': pieceTx(ui.sel.pid, OP.clear(selList())); break;
    case 'ins': { const nid = rid(6); if (await chairTx(ui.sel.pid, OP.insert(selList()[0], +v, nid))) ui.sel = { pid: ui.sel.pid, sids: new Set([nid]) }; render(); break; }
    case 'delSeat': { const p = S().pieces[ui.sel.pid], pid = ui.sel.pid, ids = selList(); if (ids.some(s => findSeat(p, s)?.s.m) && !await confirmBox('席を削除', '人が座っている席があります。削除しますか？', '削除', true)) break; if (await chairTx(pid, OP.remove(ids))) ui.sel = null; render(); break; }
    case 'selSeat': ui.act = d.p; ui.mv = null; ui.sel = { pid: d.p, sids: new Set([d.s]) }; render(); setTimeout(() => glide($(`[data-seat="${d.s}"]`), 'center'), 50); break;
    case 'cSend': sendComment(); break;
    case 'cReply': ui.reply = v || null; ui.replyDraft = ''; render(); setTimeout(() => $('[data-fk="reply"]')?.focus(), 30); break;
    case 'cReplySend': sendReply(v); break;
    case 'cRes': { const c = S().comments[v]; if (c) store.patch('comments', v, { resolved: !c.resolved }); break; }
    case 'cDel': delComment(v); break;
    case 'showRes': ui.showRes = !ui.showRes; render(); break;
    case 'addRows': addRows(); break;
    case 'srMore': $(`[data-fk="sr-t-${slRowDOM()}"]`)?.focus(); break;
    case 'srDel': { ui.slRows.splice(+v, 1); while (ui.slRows.length < 2) ui.slRows.push(newSlRow()); if (document.activeElement && app.contains(document.activeElement)) document.activeElement.blur(); render(); break; }
    case 'arMore': { const i = addRowDOM(ui.addRows[ui.addRows.length - 1]?.y || ''); $(`[data-fk="ar-y-${i}"]`)?.focus(); break; }
    case 'arDel': { ui.addRows.splice(+v, 1); if (!ui.addRows.length) ui.addRows.push({ y: '', n: '', a: '' }); if (document.activeElement && app.contains(document.activeElement)) document.activeElement.blur(); render(); break; }
    case 'gsImport': gsImport(); break;
    case 'fileImport': fileImport(); break;
    case 'delMember': delMember(v); break;
    case 'snapSave': saveSnap($('#snapLabel').value.trim()).then(render); break;
    case 'snapRestore': restoreSnap(v); break;
    case 'snapDel': if (await confirmBox('版を削除', 'この版を削除しますか？', '削除', true)) { await store.del('snapshots', v); delete snapCache[v]; render(); } break;
    case 'viewMake': a.disabled = true; await makeView(); a.disabled = false; break;
    case 'viewCopy': copyText(viewURL()); break;
    case 'viewPush': pushView().then(() => toast('最新の座席表を送りました'), () => toast('送れませんでした。ネットの接続を確かめてください')); break;
    case 'viewStop': stopView(); break;
    case 'copyShare': copyText(shareURL()); break;
    case 'toShared': if (!fbConf()) { await fbSetup(); if (!fbConf()) break; } if (await confirmBox('共有する', 'この公演を写して、共有の公演を作ります（この端末の公演も残ります）。できたら「設定」のリンクを、いっしょに編集する人へ送ってください。', '共有する')) createConcert('F', {}, dump()); break;
    case 'name': askName(true); break;
    case 'export': download(`${S().meta.title || '座席表'}.json`, JSON.stringify(dump(), null, 1)); break;
    case 'import': { const dd = await pickFile(); if (dd && await confirmBox('読み込む', '今の公演の中身を、ファイルの中身で置き換えます。今の状態は版として控えておきます。', '置き換える')) { await saveSnap('読み込む前の自動保存', true); await loadData(dd, true); toast('読み込みました'); } break; }
    case 'dupConcert': { const t = await promptBox('公演を複製', '新しい公演の名前', (S().meta.title || '') + '（コピー）'); if (t != null) { const dd = dump(); dd.comments = {}; createConcert(store.kind === 'F' && fbConf() ? 'F' : 'L', { title: t.trim(), date: '' }, dd); } break; }
    /* ホーム */
    case 'create': { const t = $('#nTitle').value.trim(); if (!t) { toast('公演名を入れてください'); $('#nTitle').focus(); break; } createConcert($('#nKind').value, { title: t, date: $('#nDate').value }); break; }
    case 'importNew': { const dd = await pickFile(); if (dd) createConcert(fbConf() ? (await modal('保存先', '<p style="margin:0">どこに作りますか？</p>', [{ t: 'この端末だけ', v: 'L' }, { t: '共有', v: 'F', pri: true }])) || 'L' : 'L', {}, dd); break; }
    case 'openRecent': { const r = LS.get('seat.recent', [])[+v]; if (!r) break; location.hash = r.kind === 'F' ? linkHash(r) : `l=${r.cid}`; break; }
    case 'forget': { e.stopPropagation(); const l = LS.get('seat.recent', []), r = l[+v]; if (r?.kind === 'L' && !await confirmBox('一覧から外す', 'この端末だけに保存した公演です。一覧から外すと開けなくなり、データも消えます。', '消す', true)) break; if (r?.kind === 'L') LS.del('seat.L.' + r.cid); l.splice(+v, 1); LS.set('seat.recent', l); render(); break; }
    case 'fbSetup': fbSetup(); break;
  }
});

/* 入力欄 */
app.addEventListener('input', e => {
  const t = e.target;
  if (t.dataset.ar != null) {
    const i = +t.dataset.ar, r = ui.addRows[i]; if (!r) return; r[t.dataset.ak] = t.value;
    /* 期が空の行に名前を入れたら、上の行の期を入れる */
    if (t.dataset.ak === 'n' && t.value.trim() && !r.y && i > 0 && ui.addRows[i - 1]?.y) { r.y = ui.addRows[i - 1].y; const yi = $(`[data-fk="ar-y-${i}"]`); if (yi) yi.value = r.y; }
    if (t.dataset.ak === 'n' && i === ui.addRows.length - 1 && t.value.trim()) addRowDOM(r.y);
    return;
  }
  if (t.id === 'simT') { ui.sim.t = +t.value; simPlay(false); return; }
  if (t.dataset.sr != null) {
    const i = +t.dataset.sr, r = ui.slRows[i], k = t.dataset.sk; if (!r) return;
    if (k === 'u') { const x = t.parentNode.querySelector('.uo'); r.o = t.value === 'other'; r.u = r.o ? '' : t.value; x.value = ''; x.hidden = !r.o; if (r.o) x.focus(); }
    else r[k === 'x' ? 'u' : k] = t.value;
    if (k === 't' && i === ui.slRows.length - 1 && t.value.trim()) slRowDOM();
    slTouch(i); return;
  }
  const k = t.dataset.input; if (!k) return;
  if (k === 'draftSeat') ui.draftSeat = t.checked; else ui[k] = t.value;
  if (k === 'search') render();
  if (k === 'slPat') $('#slPatN').innerHTML = patNote(), $('#slSame').innerHTML = sameNote();
});
app.addEventListener('change', e => {
  const t = e.target;
  if (t.id === 'simT') t.blur();
  else if (t.dataset.psort != null) { ui.pSort = t.value; t.blur(); render(); }
  else if (t.dataset.sim) { ui.sim[t.dataset.sim] = t.dataset.sim === 'speed' ? +t.value : t.value; if (t.dataset.sim === 'order') { ui.sim.t = 0; ui.sim.playing = false; render(); } else simApply(); }
  else if (t.dataset.bind) { const k = t.dataset.bind, mid = t.dataset.m, val = t.type === 'checkbox' ? t.checked : t.value.trim(); commit('members', mid, m => m && m[k] !== val ? { ...m, [k]: val } : undefined); }
  else if (t.dataset.pbind) { const k = t.dataset.pbind, val = t.value.trim(); pieceTx(t.dataset.p, p => (p[k] || '') === val ? false : OP.meta({ [k]: val })(p)); }
  else if (t.dataset.bindmeta) { const k = t.dataset.bindmeta, val = t.value.trim(); commit('meta', 'main', m => m && m[k] !== val ? { ...m, [k]: val } : undefined); }
});

/* 追加の表：Enter で下の行へ。表をまるごと貼り付けたら取り込みの確認を出す */
app.addEventListener('keydown', e => {
  const t = e.target; if (t.dataset?.ar == null || e.key !== 'Enter' || e.isComposing || e.keyCode === 229) return;
  e.preventDefault();
  const i = +t.dataset.ar, k = t.dataset.ak;
  if (i === ui.addRows.length - 1) { if (!ui.addRows[i].n.trim()) { addRows(); return; } addRowDOM(ui.addRows[i].y); }
  $(`[data-fk="ar-${k}-${i + 1}"]`)?.focus();
});
/* セトリの行：Enter で下の行の同じ欄へ。曲順の一覧を曲名の欄に貼り付けたら、行に分けて入れる */
app.addEventListener('keydown', e => {
  const t = e.target; if (t.dataset?.sr == null || t.tagName !== 'INPUT' || e.key !== 'Enter' || e.isComposing || e.keyCode === 229) return;
  e.preventDefault(); const i = +t.dataset.sr; if (i === ui.slRows.length - 1) return;
  $(`[data-fk="sr-${t.dataset.sk === 'x' ? 't' : t.dataset.sk}-${i + 1}"]`)?.focus();
});
app.addEventListener('paste', e => {
  const t = e.target, text = e.clipboardData?.getData('text/plain') || ''; if (t.dataset?.sk !== 't' || !/[\t\n]/.test(text.trim())) return;
  e.preventDefault(); const add = splitSetRows(text).map(x => ({ ...newSlRow(), ...x })); if (!add.length) return;
  const i = +t.dataset.sr, used = r => r.t.trim() || r.u.trim() || r.n.trim();
  ui.slRows = [...ui.slRows.slice(0, i + 1), ...add, ...ui.slRows.slice(i + 1)].filter(used).concat(newSlRow());
  t.blur(); render(); toast(`${add.length}行を入れました`);
});
app.addEventListener('paste', e => {
  const t = e.target; if (t.id !== 'pasteT' && t.dataset?.ar == null) return;
  const text = e.clipboardData?.getData('text/plain') || '';
  if (t.id !== 'pasteT' && !/[\t\n]/.test(text.trim())) return;
  e.preventDefault();
  const rows = parseDelimited(text);
  if (!rows.length) return;
  if (t.id === 'pasteT') t.value = text;
  openImport([{ name: '貼り付け', rows }], '貼り付け');
});

/* キーボード。席は Enter か スペースで選び、操作のボタンへ移る（Esc で席に戻る）。名前を選んだら、最初の空いた席へ移る */
app.addEventListener('keydown', e => {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  const seat = e.target.dataset?.seat, chip = e.target.dataset?.drag === 'member';
  if (!seat && !chip) return;
  e.preventDefault(); if (e.repeat) return;
  const placing = !!ui.pick; e.target.click();
  if (seat && !placing && !ui.multi && ui.sel?.sids.has(seat)) focusNext = '.insp button';
  else if (chip && ui.pick) focusNext = `[data-card="${CSS.escape(ui.act || '')}"] .seat.empty, [data-card="${CSS.escape(ui.act || '')}"] [data-seat]`;
});
app.addEventListener('toggle', e => {
  const k = e.target.dataset?.open; if (!k) return;
  const mv = k.startsWith('mv-') && e.target.open !== (ui.open[k] !== false); ui.open[k] = e.target.open;
  /* 席移動の表は、開いたら選び、閉じたら選ぶのをやめる（描き直しただけのときは何もしない） */
  if (mv) { if (e.target.open) setAct(k); else if (ui.mv === k.slice(3)) { ui.mv = null; ui.pick = null; } fitMoves(); render(); }
}, true);
/* 対象の曲か、席移動の表（mv-…）を選ぶ */
function setAct(k) { if (RO()) return; const mv = k.startsWith('mv-') ? k.slice(3) : null, act = mv || k; if (ui.act === act && ui.mv === mv) return; ui.act = act; ui.mv = mv; ui.reply = null; if (ui.sel && (mv || ui.sel.pid !== act)) dropSel(); render(); }
/* 選んだ曲の外へ行ったら、席の選択を外す */
function dropSel() { ui.sel = null; ui.multi = false; }
document.addEventListener('keydown', e => {
  if (ui.view !== 'concert' || $('.modal-bg')) return;
  const typing = /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName);
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !typing) { e.preventDefault(); undoRedo(!e.shiftKey); return; }
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y' && !typing) { e.preventDefault(); undoRedo(false); return; }
  if (typing) return;
  if (e.key === 'Escape') { if (closeMenu()) return; if (ui.sel && document.activeElement?.closest('.insp')) focusNext = `[data-seat="${[...ui.sel.sids][0]}"]`; ui.sel = null; ui.pick = null; ui.multi = false; render(); }
  if ((e.key === 'Delete' || e.key === 'Backspace') && ui.sel) { e.preventDefault(); pieceTx(ui.sel.pid, OP.clear(selList())); }
});

/* ---------- ドラッグ（マウスでも指でも） ---------- */
let drag = null;
document.addEventListener('pointerdown', e => {
  const el = e.target.closest('[data-drag], [data-seat]'); if (!el || e.button > 0 || !app.contains(el)) return;
  clearTimeout(drag?.hold);
  drag = { el, kind: el.dataset.drag, mid: el.dataset.m, sid: el.dataset.seat, ck: el.dataset.ck, pid: el.dataset.p, x: e.clientX, y: e.clientY, started: false, id: e.pointerId, target: null };
  /* 席を長押しすると、複数選択になる。押したままなぞると、通った席も選ぶ */
  if (el.dataset.seat && !ui.pick) { const d = drag; d.hold = setTimeout(() => { if (drag !== d || d.started) return; d.paint = d.started = true; ui.multi = true; if (ui.sel?.pid !== d.pid) ui.sel = null; if (ui.act !== d.pid || ui.mv) { ui.act = d.pid; ui.mv = null; } paint(d.sid); navigator.vibrate?.(15); }, 450); }
});
/* 描き直さずに、選んだ席の枠だけを付ける（離したときに描き直す） */
function paint(sid) { if (ui.sel?.sids.has(sid)) return; ui.sel = { pid: drag.pid, sids: new Set([...selList(), sid]) }; $(`[data-seat="${CSS.escape(sid)}"]`, app)?.classList.add('sel'); }
app.addEventListener('contextmenu', e => { if (drag && e.target.closest('[data-seat]')) e.preventDefault(); });
document.addEventListener('pointermove', e => {
  if (!drag || e.pointerId !== drag.id) return;
  if (!drag.started) {
    if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) < 7) return;
    clearTimeout(drag.hold); if (!drag.kind) { drag = null; return; } /* 空席は動かせない */
    drag.started = true;
    const g = drag.el.cloneNode(true); g.classList.add('ghost'); g.classList.remove('sel', 'drop', 'placed');
    const r = drag.el.getBoundingClientRect(); g.style.width = r.width + 'px'; g.style.height = r.height + 'px'; g.style.left = e.clientX + 'px'; g.style.top = e.clientY + 'px';
    if (drag.kind === 'seat') g.style.position = 'fixed';
    document.body.append(g); drag.ghost = g; drag.el.style.opacity = .35;
    scrollLoop();
  }
  e.preventDefault();
  if (drag.paint) { const q = document.elementFromPoint(e.clientX, e.clientY)?.closest('[data-seat]'); if (q?.dataset.p === drag.pid) paint(q.dataset.seat); return; }
  drag.cx = e.clientX; drag.cy = e.clientY;
  drag.ghost.style.left = e.clientX + 'px'; drag.ghost.style.top = e.clientY + 'px';
  const under = document.elementFromPoint(e.clientX, e.clientY);
  const t = under?.closest(drag.kind === 'crew' ? '[data-ck]' : drag.kind === 'member' ? '[data-seat], [data-ck], [data-ckrow]' : '[data-seat]') || (drag.kind !== 'member' ? under?.closest('[data-dropzone]') : null);
  if (t !== drag.target) { drag.target?.classList.remove('drop'); drag.target = t; t?.classList.add('drop'); }
}, { passive: false });
function endDrag(drop) {
  const d = drag; drag = null; if (!d) return; clearTimeout(d.hold);
  if (!d.started) return;
  skipClick = true; setTimeout(() => skipClick = false, 50);
  if (d.paint) { showSel = true; return render(); }
  d.ghost.remove(); d.el.style.opacity = ''; d.target?.classList.remove('drop');
  const t = d.target;
  if (drop && t) {
    if (t.dataset.seat) { if (t.dataset.seat !== d.sid) chairTx(t.dataset.p, OP.place(t.dataset.seat, d.mid)); ui.act = t.dataset.p; ui.mv = null; }
    else if (t.dataset.ck) { if (d.kind === 'member') setCrew(t.dataset.p, d.mid, t.dataset.ck); else if (t.dataset.p === d.pid && t.dataset.ck !== d.ck) pieceTx(d.pid, OP.crew({ [t.dataset.ck]: d.mid, [d.ck]: t.dataset.m || '' })); }
    else if (t.dataset.ckrow) setCrew(t.dataset.p, d.mid, '', +t.dataset.ckrow);
    else if (t.dataset.dropzone === 'roster' && d.kind === 'crew') pieceTx(d.pid, OP.crew({ [d.ck]: '' }));
    else if (t.dataset.dropzone === 'roster' && d.kind === 'seat') pieceTx(d.pid, OP.clear([d.sid]));
  }
  render();
}
document.addEventListener('pointerup', e => { if (drag && e.pointerId === drag.id) endDrag(true); });
document.addEventListener('pointercancel', e => { if (drag && e.pointerId === drag.id) endDrag(false); });
function scrollLoop() {
  if (!drag?.started) return;
  const y = drag.cy ?? 0, edge = 50;
  if (y && y < edge + (parseInt(getComputedStyle(document.documentElement).getPropertyValue('--topH')) || 50)) scrollBy(0, -12);
  else if (y > innerHeight - edge) scrollBy(0, 12);
  requestAnimationFrame(scrollLoop);
}

/* 画面をスクロールしたら、見えている曲を対象にする */
let scT = 0;
addEventListener('scroll', () => {
  clearTimeout(scT); scT = setTimeout(() => {
    if (ui.view !== 'concert' || ui.tab !== 'board' || drag) return;
    const cards = $$('[data-card]'); if (!cards.length) return;
    const line = innerHeight * 0.3; let best = null, bd = 1e9;
    for (const c of cards) { const r = c.getBoundingClientRect(); const dd = r.top <= line && r.bottom >= line ? 0 : Math.min(Math.abs(r.top - line), Math.abs(r.bottom - line)); if (dd < bd) { bd = dd; best = c.dataset.card; } }
    /* 選んだ席がまだ見えている間は、その曲のままにする */
    if (ui.sel && best !== ui.sel.pid) { const top = $('.tabs', app)?.getBoundingClientRect().bottom || 0, low = $('.insp', app)?.getBoundingClientRect().top || innerHeight; if (selList().some(x => { const q = $(`[data-seat="${x}"]`, app)?.getBoundingClientRect(); return q && q.bottom > top && q.top < low; })) return; }
    if (best) setAct(best);
  }, 180);
}, { passive: true });

boot();
