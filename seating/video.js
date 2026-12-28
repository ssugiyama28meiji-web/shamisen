/* 絵を 1 コマずつ描いて、MP4（H.264）の動画のファイルにする。再生を待たずに、端末が作れる速さで作る。
   ファイルにまとめる部品は mp4-muxer（MIT License）。作るときだけ読み込む。 */
const FPS = 24;
const NO = 'この端末のブラウザーでは動画を作れません。iPhone は iOS 16.4 以上の Safari、Android とパソコンは新しい Chrome で開いてください';
const nap = ms => new Promise(r => setTimeout(r, ms));
async function pick(width, height) {
  if (typeof VideoEncoder === 'undefined') throw new Error(NO);
  for (const codec of ['avc1.640028', 'avc1.4d0028', 'avc1.42e028', 'avc1.42001f']) {
    const c = { codec, width, height, bitrate: 1_200_000, framerate: FPS, avc: { format: 'avc' } };
    if ((await VideoEncoder.isConfigSupported(c).catch(() => null))?.supported) return c;
  }
  throw new Error(NO);
}
/* draw(ctx, 動画の中の秒数) を sec 秒ぶん呼ぶ。step(進んだ割合 0〜1) が false を返したらやめて null を返す */
export async function makeVideo({ width, height, sec, draw, step }) {
  const cfg = await pick(width, height), { Muxer, ArrayBufferTarget } = await import('./mp4-muxer.js');
  const cv = document.createElement('canvas'); cv.width = width; cv.height = height; const ctx = cv.getContext('2d', { alpha: false });
  const target = new ArrayBufferTarget(), mux = new Muxer({ target, video: { codec: 'avc', width, height, frameRate: FPS }, fastStart: 'in-memory' });
  let bad = null;
  const enc = new VideoEncoder({
    output: (chunk, meta) => { try { const d = meta?.decoderConfig; if (d?.colorSpace && !d.colorSpace.primaries) meta = { ...meta, decoderConfig: { codec: d.codec, codedWidth: d.codedWidth, codedHeight: d.codedHeight, description: d.description } }; mux.addVideoChunk(chunk, meta); } catch (e) { bad ||= e; } },
    error: e => { bad ||= e; },
  });
  /* 作っている間に画面が消えると止まるので、消えないように頼む（できない端末では何もしない） */
  const lock = await navigator.wakeLock?.request('screen').catch(() => null);
  try {
    enc.configure(cfg);
    const n = Math.max(1, Math.round(sec * FPS));
    for (let i = 0; i <= n; i++) {
      if (bad) throw bad;
      if (i % 12 === 0) { if (step(i / n) === false) return null; await nap(0); }
      while (enc.encodeQueueSize > 8 && !bad) await nap(4);
      draw(ctx, i / FPS);
      const f = new VideoFrame(cv, { timestamp: Math.round(i * 1e6 / FPS), duration: Math.round(1e6 / FPS) });
      enc.encode(f, { keyFrame: i % (FPS * 4) === 0 }); f.close();
    }
    await enc.flush(); if (bad) throw bad;
    mux.finalize(); return { blob: new Blob([target.buffer], { type: 'video/mp4' }) };
  } finally { if (enc.state !== 'closed') enc.close(); lock?.release?.().catch(() => {}); cv.width = cv.height = 0; }
}
