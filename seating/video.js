/* 絵を 1 コマずつ描いて、MP4（H.264）の動画のファイルにする。再生を待たずに、端末が作れる速さで作る。
   ファイルにまとめる部品は mp4-muxer（MIT License）。作るときだけ読み込む。 */
const FPS = 24, GOP = 10; /* GOP＝全体を描き直す間隔（秒） */
const RATE = 1_200_000, LESS = [250_000, 350_000, 500_000, 700_000, 950_000]; /* 1 秒に使うデータの量。RATE が基準の画質 */
const NO = 'この端末のブラウザーでは動画を作れません。iPhone は iOS 16.4 以上の Safari、Android とパソコンは新しい Chrome で開いてください';
const nap = ms => new Promise(r => setTimeout(r, ms));
async function pick(width, height) {
  if (typeof VideoEncoder === 'undefined') throw new Error(NO);
  for (const codec of ['avc1.640028', 'avc1.4d0028', 'avc1.42e028', 'avc1.42001f']) {
    /* contentHint＝文字や図の画面だと伝えて、同じ画質でも小さくしてもらう（使えないブラウザーもある） */
    const c = { codec, width, height, bitrate: RATE, bitrateMode: 'variable', contentHint: 'text', framerate: FPS, avc: { format: 'avc' } };
    const s = await VideoEncoder.isConfigSupported(c).catch(() => null); if (s?.supported) return { cfg: c, hint: !!s.config?.contentHint };
  }
  throw new Error(NO);
}
/* 動画の from 秒から sec 秒ぶんを描いて、out(できたコマ, 情報) に渡す。step が false を返したら、やめて false を返す。
   key(秒数) が前のコマと同じ間は、同じ絵なので入れない（前の絵が出たままになる。止まっていても 1 秒に 1 コマは入れる） */
async function encode({ cfg, cv, ctx, from = 0, sec, draw, key, step, out }) {
  let bad = null, last = null, lastI = 0, keyI = -Infinity;
  const enc = new VideoEncoder({ output: (c, m) => { try { out(c, m); } catch (e) { bad ||= e; } }, error: e => { bad ||= e; } });
  try {
    enc.configure(cfg);
    const n = Math.max(1, Math.round(sec * FPS));
    for (let i = 0; i <= n; i++) {
      if (bad) throw bad;
      if (i % 12 === 0) { if (step(i / n) === false) return false; await nap(0); }
      while (enc.encodeQueueSize > 8 && !bad) await nap(4);
      const k = key(from + i / FPS); if (k === last && i < n && i - lastI < FPS) continue;
      last = k; lastI = i; draw(ctx, from + i / FPS);
      const full = i - keyI >= FPS * GOP; if (full) keyI = i;
      const f = new VideoFrame(cv, { timestamp: Math.round(i * 1e6 / FPS), duration: Math.round(1e6 / FPS) });
      enc.encode(f, { keyFrame: full }); f.close();
    }
    await enc.flush(); if (bad) throw bad;
    return true;
  } finally { if (enc.state !== 'closed') enc.close(); }
}
/* 短い見本を作って戻し、元の絵とのずれ（1画素あたりの誤差の2乗）を測る */
const TRY = 2.5;
async function errorAt(o, bitrate) {
  const chunks = []; let conf = null;
  if (!await encode({ ...o, cfg: { ...o.cfg, bitrate }, sec: TRY, out: (c, m) => { conf ||= m?.decoderConfig; chunks.push(c); } })) return null;
  const { width: w, height: h } = o.cv, cv = document.createElement('canvas'); cv.width = w; cv.height = h; const g = cv.getContext('2d', { willReadFrequently: true });
  let sum = 0, n = 0, no = 0, bad = null;
  const src = document.createElement('canvas'); src.width = w; src.height = h; const sg = src.getContext('2d', { willReadFrequently: true });
  const dec = new VideoDecoder({ error: e => { bad ||= e; }, output: f => {
    if (no++ % 8 === 7) { /* 8 コマに 1 コマだけ比べる */
      g.drawImage(f, 0, 0, w, h); o.draw(sg, o.from + f.timestamp / 1e6); const a = g.getImageData(0, 0, w, h).data, b = sg.getImageData(0, 0, w, h).data;
      for (let i = 1; i < a.length; i += 4) { const d = a[i] - b[i]; sum += d * d; } n += a.length / 4;
    }
    f.close();
  } });
  try { dec.configure({ codec: conf.codec, codedWidth: conf.codedWidth, codedHeight: conf.codedHeight, description: conf.description }); for (const c of chunks) dec.decode(c); await dec.flush(); }
  finally { if (dec.state !== 'closed') dec.close(); cv.width = cv.height = src.width = src.height = 0; }
  if (bad || !n) throw bad || new Error('測れませんでした');
  return sum / n;
}
/* 画質を落とさずに、いちばん軽くできる量を選ぶ。同じ量でも端末によって画質が違うので、その端末で、いちばん動きの多いところを使って測る。
   基準の画質と見分けがつかない（誤差が 1.12 倍＝0.5dB まで）か、もともと十分きれい（42dB 以上）ならよいことにする */
async function lightest(o) {
  try {
    const base = await errorAt(o, RATE); if (base == null) return null;
    const ok = Math.max(base * 1.12, 255 * 255 / 10 ** 4.2);
    let lo = 0, hi = LESS.length; /* hi＝使ってよいと分かったもの */
    while (lo < hi) { const m = (lo + hi) >> 1, e = await errorAt(o, LESS[m]); if (e == null) return null; if (e <= ok) hi = m; else lo = m + 1; }
    return LESS[hi] || RATE;
  } catch { return RATE; }
}
/* draw(ctx, 動画の中の秒数) を sec 秒ぶん呼んで動画にする。busy(秒数)＝動いている人数。
   step(進んだ割合 0〜1) が false を返したらやめて null を返す */
export async function makeVideo({ width, height, sec, draw, key, busy, step }) {
  const { cfg, hint } = await pick(width, height), { Muxer, ArrayBufferTarget } = await import('./mp4-muxer.js');
  const cv = document.createElement('canvas'); cv.width = width; cv.height = height; const ctx = cv.getContext('2d', { alpha: false });
  const target = new ArrayBufferTarget(), mux = new Muxer({ target, video: { codec: 'avc', width, height, frameRate: FPS }, fastStart: 'in-memory' });
  /* 作っている間に画面が消えると止まるので、消えないように頼む（できない端末では何もしない） */
  const lock = await navigator.wakeLock?.request('screen').catch(() => null);
  try {
    if (!hint && sec > TRY * 2) { /* contentHint が使えるブラウザーは、もう十分に小さくなる */
      let from = 0, top = -1; for (let t = 0; t + TRY <= sec; t += TRY / 2) { let b = 0; for (let x = 0; x < TRY; x += .25) b += busy(t + x); if (b > top) { top = b; from = t; } }
      cfg.bitrate = await lightest({ cfg, cv, ctx, from, draw, key, step: () => step(0) }); if (!cfg.bitrate) return null;
    }
    const done = await encode({ cfg, cv, ctx, sec, draw, key, step, out: (chunk, meta) => {
      const d = meta?.decoderConfig; if (d?.colorSpace && !d.colorSpace.primaries) meta = { ...meta, decoderConfig: { codec: d.codec, codedWidth: d.codedWidth, codedHeight: d.codedHeight, description: d.description } };
      mux.addVideoChunk(chunk, meta);
    } });
    if (!done) return null;
    mux.finalize(); return { blob: new Blob([target.buffer], { type: 'video/mp4' }), rate: cfg.bitrate };
  } finally { lock?.release?.().catch(() => {}); cv.width = cv.height = 0; }
}
