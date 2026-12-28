/* セトリの文字（1 行に 1 曲）を、曲と休憩などに分ける。画面には触らない。
   「1.転(C#-G#-C#)」→ { title:'転', tuning:'C#-G#-C#' }、「休憩」→ { title:'休憩', brk:true }。「転 35人」「転(35人)」のように人数があれば n に入れる */
const NOTE = '[A-Ga-g][#♯b♭]?', SEP = '[\\s,、・\\-–—]*';
const TUNE = new RegExp(`^${NOTE}(?:${SEP}${NOTE}){2}(?:\\s*[,、/]\\s*${NOTE}(?:${SEP}${NOTE}){2})*$`);
const BREAK = /^(休憩|MC|転換|幕間|換気|挨拶|あいさつ|ごあいさつ|開会|閉会|アナウンス)/i;
const half = s => s.replace(/[！-～]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).replace(/　/g, ' ');
const tune = s => s.split(/\s*[,、/]\s*(?=[A-Ga-g][#♯b♭]?[^,、/]*[A-Ga-g])/).map(x => (x.match(new RegExp(NOTE, 'g')) || []).map(n => n[0].toUpperCase() + n.slice(1).replace('♯', '#').replace('b', '♭')).join('-')).join(',');
export function parseSetlist(text) {
  const out = []; let n = 0;
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    let s = raw.replace(/\t+/g, ' ').trim(); if (!s) continue;
    const brk0 = BREAK.test(half(s));
    /* 頭の番号や点を外す。「1 転」のような空白だけの区切りは、順番どおりの数のときだけ番号とみなす（曲名の数字を消さないため） */
    s = s.replace(/^[・•●○◯\-*＊]\s*/, '').replace(/^(?:[①-⑳]|(?:[MＭ]\s*)?[0-9０-９]{1,2}\s*(?:[.．、。)）:：]|曲目[.．、:：]?))\s*/, '');
    const sp = /^([0-9０-９]{1,2})[\s　]+(?=\S)/.exec(s); if (sp && +half(sp[1]) === n + 1) s = s.slice(sp[0].length);
    if (brk0 || BREAK.test(half(s))) { out.push({ title: s, tuning: '', brk: true }); continue; }
    let num = 0; const people = () => {
      const q = /^(.+?)([\s　]+|[\s　]*[(（]\s*|)([0-9０-９]{1,3})\s*[人名]\s*[)）]?$/.exec(s);
      if (!num && q && (q[2] || /[)）]$/.test(q[1])) && +half(q[3])) { num = +half(q[3]); s = q[1]; }
    }; people();
    let tuning = ''; const m = /[\s　]*[(（]([^()（）]*)[)）]\s*$/.exec(s);
    if (m) { const t = half(m[1]).trim(); if (!t) s = s.slice(0, m.index); else if (TUNE.test(t)) { tuning = tune(t); s = s.slice(0, m.index); } }
    else { const m2 = /[\s　]+(\S+(?:\s*[-–—]\s*\S+)*)$/.exec(s), t = m2 && half(m2[1]); if (t && TUNE.test(t)) { tuning = tune(t); s = s.slice(0, m2.index); } }
    s = s.trim(); people(); if (!s) continue;
    n++; out.push({ title: s, tuning, brk: false, ...(num ? { n: num } : {}) });
  }
  return out;
}
