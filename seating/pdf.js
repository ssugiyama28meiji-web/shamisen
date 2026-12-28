/* 印刷の画面を通さずに、PDF のファイルを作る。
   紙用の中身（.pp が 1 ページ）を、画面の外の枠に並べて絵にし、A4 かスライド（16:9）の PDF に 1 ページずつ入れる。
   絵にする部品は html2canvas（MIT License）。使うときだけ読み込む。 */
const MM = 72 / 25.4;
/* w・h＝中身を並べる大きさ（px）、pw・ph＝紙（pt）、mx・my＝余白（pt）、sc＝絵の細かさ */
const PAGES = {
  a4: { w: 726, h: 1054, pw: 210 * MM, ph: 297 * MM, mx: 9 * MM, my: 9 * MM, sc: 2.6 }, /* A4 から余白 9mm を引いた大きさ（96dpi） */
  slide: { w: 1280, h: 720, pw: 960, ph: 540, mx: 0, my: 0, sc: 2 }, /* パワーポイントの 16:9 と同じ */
};
let lib;
const loadLib = () => lib ||= new Promise((ok, ng) => { const s = document.createElement('script'); s.src = 'html2canvas.min.js'; s.onload = () => ok(window.html2canvas); s.onerror = () => { lib = null; s.remove(); ng(new Error('PDF を作る部品を読み込めませんでした。ネットの接続を確かめてください')); }; document.head.append(s); });

/* 画面用の指定（スマホの幅・指で使う端末向け）を除いた、紙用の見た目 */
function paperCSS(W) {
  let css = '';
  for (const sh of document.styleSheets) if (/\/style\.css/.test(sh.href || '')) for (const r of sh.cssRules) if (!r.media || !/screen|print/.test(r.media.mediaText)) css += r.cssText + '\n';
  return css + `html, body { background: #fff; margin: 0; } #print { display: block; width: ${W}px; } .pp { width: ${W}px; background: #fff; overflow: hidden; }`;
}
/* 1 ページに入らない表や一覧は、行・かたまりの切れ目で次のページへ送る（表の見出しは各ページに付ける） */
function paginate(root, W, H) {
  for (let pp = root.querySelector('.pp'); pp; pp = pp.nextElementSibling) {
    /* 紙より横に長い表は、その幅のまま並べて、ページに入れるときに縮める */
    const wide = Math.max(W, pp.scrollWidth); if (wide > pp.offsetWidth) pp.style.width = wide + 'px';
    const max = H * wide / W - parseFloat(getComputedStyle(pp).paddingBottom || 0); if (pp.classList.contains('slide')) continue; if (pp.scrollHeight <= max) continue;
    for (const th of pp.querySelectorAll('thead th')) th.style.width = th.offsetWidth + 'px'; /* 分けたあとも列の幅をそろえる */
    const pick = e => { const l = e.querySelectorAll('.mvseg'); return [...(l.length ? l : e.querySelectorAll('tbody > tr'))]; }, items = pick(pp), top = pp.getBoundingClientRect().top;
    const k = items.findIndex((e, i) => i && e.getBoundingClientRect().bottom - top > max);
    if (k < 1) continue; /* 分けられないときは、縮めて入れる */
    const nx = pp.cloneNode(true), copy = pick(nx);
    items.slice(k).forEach(e => e.remove()); copy.slice(0, k).forEach(e => e.remove()); pp.after(nx);
  }
}
/* JPEG を 1 ページに 1 枚ずつ入れた PDF（上にそろえ、左右は中央） */
function pack(pages, title, G) {
  const enc = new TextEncoder(), parts = [], at = []; let len = 0;
  const put = x => { const b = typeof x === 'string' ? enc.encode(x) : x; parts.push(b); len += b.length; }, obj = (n, f) => { at[n] = len; put(`${n} 0 obj\n`); f(); put('\nendobj\n'); };
  const utf16 = '<FEFF' + [...Array(title.length).keys()].map(i => title.charCodeAt(i).toString(16).padStart(4, '0')).join('') + '>';
  put('%PDF-1.4\n'); put(new Uint8Array([37, 226, 227, 207, 211, 10]));
  obj(1, () => put('<< /Type /Catalog /Pages 2 0 R >>'));
  obj(2, () => put(`<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${4 + i * 3} 0 R`).join(' ')}] >>`));
  obj(3, () => put(`<< /Title ${utf16} >>`));
  pages.forEach((p, i) => {
    const n = 4 + i * 3, k = Math.min((G.pw - 2 * G.mx) / p.w, (G.ph - 2 * G.my) / p.h), w = p.w * k, h = p.h * k, c = `q ${w.toFixed(2)} 0 0 ${h.toFixed(2)} ${((G.pw - w) / 2).toFixed(2)} ${(G.ph - G.my - h).toFixed(2)} cm /I Do Q`;
    obj(n, () => put(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${G.pw.toFixed(2)} ${G.ph.toFixed(2)}] /Resources << /XObject << /I ${n + 2} 0 R >> >> /Contents ${n + 1} 0 R >>`));
    obj(n + 1, () => put(`<< /Length ${c.length} >>\nstream\n${c}\nendstream`));
    obj(n + 2, () => { put(`<< /Type /XObject /Subtype /Image /Width ${p.w} /Height ${p.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${p.jpg.length} >>\nstream\n`); put(p.jpg); put('\nendstream'); });
  });
  const xref = len; put(`xref\n0 ${at.length}\n0000000000 65535 f \n`); for (let i = 1; i < at.length; i++) put(`${String(at[i]).padStart(10, '0')} 00000 n \n`);
  put(`trailer\n<< /Size ${at.length} /Root 1 0 R /Info 3 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Blob(parts, { type: 'application/pdf' });
}
/* html＝#print に入れるのと同じ中身。step(できた数, 全部の数) が false を返したらやめる */
export async function makePDF(html, title, step, page = 'a4') {
  const G = PAGES[page], W = G.w, H = G.h;
  const h2c = await loadLib(), fr = document.createElement('iframe');
  fr.setAttribute('aria-hidden', 'true'); fr.tabIndex = -1; fr.style.cssText = `position:fixed;left:-9999px;top:0;width:${W}px;height:${H}px;border:0;pointer-events:none`;
  const base = new URL('.', location.href).href.replace(/"/g, '%22');
  fr.srcdoc = `<!DOCTYPE html><html lang="ja"><head><meta charset="utf-8"><base href="${base}"><link rel="stylesheet" href="fonts/fonts.css"><style>${paperCSS(W)}</style></head><body><div id="print">${html}</div></body></html>`;
  try {
    await new Promise(r => { fr.onload = r; document.body.append(fr); });
    const doc = fr.contentDocument, root = doc.getElementById('print'), text = root.textContent;
    /* 日本語の書体は、枠の中と、絵にするこちらの画面の両方で読み終えておく */
    await Promise.race([Promise.all([document, doc].map(d => d.fonts?.load('15px "Noto Sans JP"', text).catch(() => {}))), new Promise(r => setTimeout(r, 8000))]);
    paginate(root, W, H);
    const pps = [...root.querySelectorAll('.pp')], pages = [];
    for (const [i, pp] of pps.entries()) {
      if (step(i, pps.length) === false) return null;
      const w = pp.offsetWidth, h = Math.max(1, pp.scrollHeight), cv = await h2c(pp, { scale: Math.min(G.sc, Math.sqrt(15e6 / (w * h))), backgroundColor: '#fff', logging: false, windowWidth: w, windowHeight: H, width: w, height: h });
      const blob = await new Promise(r => cv.toBlob(r, 'image/jpeg', .92)); if (!blob) throw new Error('絵にできませんでした。「入れるもの」を減らして試してください');
      pages.push({ w: cv.width, h: cv.height, jpg: new Uint8Array(await blob.arrayBuffer()) }); cv.width = cv.height = 0;
    }
    step(pps.length, pps.length);
    return { blob: pack(pages, title, G), n: pages.length };
  } finally { fr.remove(); }
}
