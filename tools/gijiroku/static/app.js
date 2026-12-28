'use strict';
const $ = id => document.getElementById(id);
const STEP = 8 * 1024 * 1024;
let timer = null, dirty = false, rec = null, view = 0;

/* 要素を作る。文字は必ず textContent で入れる（会議の内容が HTML として動かないように） */
function el(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'cls') e.className = v;
    else if (k === 'label') e.setAttribute('aria-label', v);
    else e[k] = v;
  }
  e.append(...kids.filter(k => k !== null && k !== undefined));
  return e;
}
async function api(path, method = 'GET', body) {
  const raw = body instanceof Blob;
  let r;
  try {
    r = await fetch('/api/' + path, { method, headers: { 'X-Gijiroku': '1', ...(body && !raw ? { 'Content-Type': 'application/json' } : {}) }, body: body && !raw ? JSON.stringify(body) : body });
  } catch { throw new Error('アプリ本体とつながりません。起動用の窓が閉じていないか確かめてください。'); }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(data.error || 'うまくいきませんでした'), { status: r.status });
  return data;
}
function say(text) { $('alert').hidden = !text; $('alert').textContent = text || ''; if (text) scrollTo(0, 0); }
const act = fn => async ev => { say(''); const b = ev?.currentTarget; if (b instanceof HTMLButtonElement) b.disabled = true; try { await fn(ev); } catch (e) { say(e.message); } finally { if (b instanceof HTMLButtonElement) b.disabled = false; } };
const clock = s => { s = Math.floor(s); const p = n => String(n).padStart(2, '0'); return (s >= 3600 ? Math.floor(s / 3600) + ':' : '') + p(Math.floor(s / 60) % 60) + ':' + p(s % 60); };
const leave = () => !dirty || confirm('保存していない直しがあります。捨ててもよいですか？');
function show(id) { view++; clearTimeout(timer); dirty = false; for (const m of document.querySelectorAll('main')) m.hidden = m.id !== id; $('player').pause(); $('player').hidden = true; say(''); }

/* ---- 一覧 ---- */
function stateText(m) {
  return { recording: '録音の途中', waiting: '順番待ち', working: `${m.step}中 ${m.progress}%`, done: 'PDF あり', error: '止まりました' }[m.state] || '';
}
async function list() {
  show('list');
  const mine = view, s = await api('status');
  if (!s.whisper) say('文字起こしのモデルがありません。起動用のファイルから開き直してください。');
  else if (!s.models) say('要約用の AI（Ollama）が動いていません。録音はできますが、議事録を作る前に Ollama を開いてください。');
  else if (!s.models.includes(s.settings.llm)) say(`要約用の AI のモデル ${s.settings.llm} がありません。設定で選び直してください。`);
  const tick = async () => {
    const all = await api('meetings');
    if (mine !== view) return;
    $('meetings').replaceChildren(...all.map(m => el('li', {}, el('button', { onclick: act(() => open(m.id)) },
      el('span', { cls: 'when', textContent: m.date }), el('b', { textContent: m.title }), el('span', { cls: 'state ' + m.state, textContent: stateText(m) })))));
    if (!all.length) $('meetings').append(el('li', { cls: 'hint', textContent: 'まだありません' }));
    if (all.some(m => ['waiting', 'working'].includes(m.state))) timer = setTimeout(() => tick().catch(e => say(e.message)), 3000);
  };
  await tick();
}
const today = () => day(new Date());
const form = () => Object.fromEntries(new FormData($('new')));
function resetForm() { $('new').reset(); $('new').elements.date.value = today(); dateTouched = false; }

/* ---- 録音をアプリ本体へ送る（少しずつ保存するので、途中で落ちてもそこまでは残る） ---- */
async function send(id, ext, blob, offset, tries = 6) {
  for (let i = 1; ; i++) {
    try { return (await api(`meetings/${id}/audio?ext=${ext}&offset=${offset}`, 'POST', blob)).size; }
    catch (e) { if (i >= tries || (e.status && e.status < 500)) throw e; await new Promise(r => setTimeout(r, 1000 * i)); }
  }
}
let dateTouched = false, sending = false;
$('new').elements.date.oninput = () => { dateTouched = true; };
const day = d => new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
/* 録音した日。ファイル名にあればそれを、なければ更新日を使う（あとで本体が、録音アプリの記録した日時も見る） */
function recordedOn(f) {
  for (const [, y, m, d] of f.name.matchAll(/(?<!\d)(20\d\d)[-_.年 ]?(\d{1,2})[-_.月 ]?(\d{1,2})(?=\D|\d{4}(?:\d\d)?(?:\D|$))/g)) {
    const at = new Date(+y, m - 1, +d);
    if (at.getMonth() === m - 1 && at.getDate() === +d && at <= new Date()) return { date: day(at), date_auto: 'name' };
  }
  return { date: day(new Date(Math.min(f.lastModified, Date.now()))), date_auto: 'file' };
}
async function sendFiles(files) {
  if (sending || rec || !files.length) return;
  sending = true;
  $('pick').disabled = true;
  const base = form(), many = files.length > 1, done = [], failed = [];
  try {
    for (const [i, f] of files.entries()) {
      const name = f.name.replace(/\.[^.]*$/, ''), ext = f.name.split('.').pop().toLowerCase();
      const meta = { ...base, ...(dateTouched && base.date ? {} : recordedOn(f)), title: base.title ? base.title + (many ? `（${name}）` : '') : name };
      let id = null;
      try {
        if (!f.size) throw new Error('中身が空です');
        id = (await api('meetings', 'POST', meta)).id;
        for (let at = 0; at < f.size;) {
          $('sendNote').textContent = `読み込んでいます ${i + 1}/${files.length}（${Math.floor(100 * at / f.size)}%）`;
          at = await send(id, ext, f.slice(at, at + STEP), at);
        }
        await api(`meetings/${id}/start`, 'POST');
        done.push(id);
      } catch (e) {
        if (id) await api('meetings/' + id, 'DELETE').catch(() => {});
        failed.push(`${f.name}：${e.message}`);
      }
    }
  } finally { sending = false; $('pick').disabled = false; $('sendNote').textContent = ''; }
  if (done.length) resetForm();
  if (done.length === 1 && !failed.length) await open(done[0]); else if (done.length) await list();
  if (failed.length) say('読み込めなかったファイルがあります\n' + failed.join('\n'));
}
$('pick').onclick = () => $('file').click();
$('file').onchange = act(async () => { const files = [...$('file').files]; $('file').value = ''; await sendFiles(files); });
/* 画面のどこに置いてもよい。一覧以外では、ブラウザがファイルを開いてしまうのだけ防ぐ */
addEventListener('dragover', e => { e.preventDefault(); $('list').classList.toggle('drop', !$('list').hidden); });
addEventListener('dragleave', e => { if (!e.relatedTarget) $('list').classList.remove('drop'); });
addEventListener('drop', e => { e.preventDefault(); $('list').classList.remove('drop'); if (!$('list').hidden) sendFiles([...e.dataTransfer.files]).catch(x => say(x.message)); });

/* ---- 録音 ---- */
$('new').onsubmit = ev => { ev.preventDefault(); if (!rec && !sending) startRec().catch(e => { say(e.message); }); };
async function startRec() {
  say('');
  if (rec) return;
  rec = { starting: true };
  let stream;
  try {
    try {
      // 会議用：部屋全体の声を拾えるよう、通話向けの加工は切る
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: true } });
    } catch { throw new Error('マイクを使えません。ブラウザのアドレス欄の横から、マイクを許可してください。'); }
    const type = ['audio/webm;codecs=opus', 'audio/mp4'].find(t => MediaRecorder.isTypeSupported(t));
    if (!type) throw new Error('このブラウザでは録音できません。Chrome・Edge・Safari で開いてください。');
    const meta = form(), { id } = await api('meetings', 'POST', meta);
    const media = new MediaRecorder(stream, { mimeType: type, audioBitsPerSecond: 64000 });
    rec = { id, stream, media, ext: type.includes('webm') ? 'webm' : 'm4a', offset: 0, wait: [], busy: null, sec: 0, last: performance.now(), quiet: 0, broken: false };
  } catch (e) { stream?.getTracks().forEach(t => t.stop()); rec = null; throw e; }
  const r = rec;
  r.media.ondataavailable = e => { if (e.data.size) { r.wait.push(e.data); flush(r); } };
  r.media.onstop = () => { r.ended = true; if (!r.finishing) finish(); };   // マイクが抜けたときも、そこまでで作る
  r.media.start(5000);
  r.ctx = new AudioContext();
  r.meter = r.ctx.createAnalyser();
  r.ctx.createMediaStreamSource(r.stream).connect(r.meter);
  show('rec');
  $('recTitle').textContent = form().title || '会議';
  $('pause').textContent = '一時停止';
  $('stop').disabled = false;
  stayAwake();
  r.loop = setInterval(draw, 100);
}
async function stayAwake() { try { rec.lock = await navigator.wakeLock?.request('screen'); } catch { /* 使えないブラウザもある */ } }
document.addEventListener('visibilitychange', () => { if (rec?.media && !document.hidden) stayAwake(); });
function flush(r) {
  r.busy ||= (async () => {
    try {
      while (r.wait.length) {
        const part = new Blob(r.wait), n = r.wait.length;
        // 長い間保存できなかったときも、1 回に送る量を抑える
        let end = r.offset;
        for (let at = 0; at < part.size; at += STEP) end = await send(r.id, r.ext, part.slice(at, at + STEP), end, 3);
        r.offset = end;   // 全部送れてから進める（途中で失敗したら、同じ所から書き直す）
        r.wait.splice(0, n);
      }
      r.broken = false;
    } catch { r.broken = true; } finally { r.busy = null; }
  })();
  return r.busy;
}
function draw() {
  const now = performance.now(), on = rec.media.state === 'recording';
  if (on) rec.sec += (now - rec.last) / 1000;
  const buf = new Float32Array(rec.meter.fftSize);
  rec.meter.getFloatTimeDomainData(buf);
  const db = 20 * Math.log10(Math.sqrt(buf.reduce((a, v) => a + v * v, 0) / buf.length) + 1e-9);
  rec.quiet = on && db < -65 ? rec.quiet + (now - rec.last) / 1000 : 0;
  rec.last = now;
  $('clock').textContent = clock(rec.sec);
  $('level').style.width = on ? Math.max(0, Math.min(100, (db + 65) * 1.8)) + '%' : '0';
  const bad = rec.broken || rec.quiet > 15;
  $('recNote').classList.toggle('loud', bad);
  $('recNote').textContent = rec.broken ? '録音を保存できていません。起動用の窓が閉じていないか確かめてください（自動でやり直しています）'
    : rec.quiet > 15 ? '音が入っていないようです。マイクを確かめてください' : on ? '録音しています' : '止めています';
}
$('pause').onclick = () => { const m = rec.media; if (m.state === 'recording') { m.pause(); $('pause').textContent = '続ける'; } else { m.resume(); $('pause').textContent = '一時停止'; } };
async function finish() {
  const r = rec;
  if (!r || r.finishing) return;
  r.finishing = true;
  $('stop').disabled = true;
  try {
    if (!r.ended) await new Promise(ok => { r.media.onstop = ok; r.media.stop(); });
    r.ended = true;
    r.stream.getTracks().forEach(t => t.stop());
    await flush(r);
    if (r.wait.length) await flush(r);
    if (r.wait.length) throw new Error('録音の最後を保存できませんでした。この画面を閉じずに、もう一度「終わって議事録を作る」を押してください。');
    await api(`meetings/${r.id}/start`, 'POST');
  } catch (e) { r.finishing = false; $('stop').disabled = false; say(e.message); return; }
  clearInterval(r.loop); r.ctx.close(); r.lock?.release().catch(() => {});
  rec = null;
  resetForm();
  await open(r.id).catch(e => say(e.message));
}
$('stop').onclick = finish;
addEventListener('beforeunload', e => { if (rec || dirty || sending) e.preventDefault(); });

/* ---- 会議 1 つ ---- */
async function open(id) {
  const d = await api('meetings/' + id), m = d.meeting;
  show('detail');
  const mine = view;
  scrollTo(0, 0);
  if (['waiting', 'working'].includes(m.state)) return working(id, mine, m);
  const box = $('detail'), parts = [];
  const danger = el('div', { cls: 'row' },
    d.audio ? el('button', { cls: 'btn dng', textContent: '録音だけ消す', onclick: act(async () => { if (confirm('録音を消します。元に戻せません。議事録と文字起こしは残ります。')) { await api(`meetings/${id}/audio`, 'DELETE'); await open(id); } }) }) : null,
    el('button', { cls: 'btn dng', textContent: 'この会議をすべて消す', onclick: act(async () => { if (confirm(`「${m.title}」の録音・文字起こし・議事録をすべて消します。元に戻せません。`)) { await api('meetings/' + id, 'DELETE'); await list(); } }) }));
  if (!d.minutes) {
    box.replaceChildren(el('section', { cls: 'card' }, el('h1', { textContent: m.title }),
      el('p', { textContent: m.state === 'error' ? `止まりました：${m.error}` : d.audio ? '録音が途中で終わっています。残っている所までで議事録を作れます。' : '録音がありません。' }),
      d.audio || d.transcript ? el('div', { cls: 'row' }, el('button', { cls: 'btn pri', textContent: m.state === 'error' ? 'もう一度' : 'ここまでの録音で作る', onclick: act(async () => { await api(`meetings/${id}/start`, 'POST'); await open(id); }) })) : null, danger));
    return;
  }
  dirty = false;
  const touch = () => { dirty = true; saveNote.textContent = '直した内容は、まだ保存していません'; };
  const play = t => d.player && t !== null && t !== undefined ? el('button', { cls: 'icon', textContent: '▶ ' + clock(t), label: `${clock(t)} から録音を聞く`, onclick: () => {
    const p = $('player'), src = `/api/meetings/${id}/play`;
    if (p.dataset.id !== id) { p.src = src; p.dataset.id = id; }
    p.hidden = false; p.currentTime = Math.max(0, t - 2); p.play().catch(e => say('録音を再生できません：' + e.message));
  } }) : el('span');

  const head = {};
  const field = (o, k, label, type = 'text') => { o[k] = el('input', { value: m[k] || '', type, oninput: touch }); return el('label', {}, label, o[k]); };
  parts.push(el('section', { cls: 'card' }, el('div', { cls: 'grid' }, field(head, 'title', '会議の名前'), field(head, 'date', '日付', 'date'), field(head, 'place', '場所'),
    el('div', { cls: 'wide' }, field(head, 'attendees', '出席者'))),
    el('p', { cls: 'hint', textContent: 'AI の聞き取りとまとめには間違いがあります。▶ で元の発言を聞きながら、名前と日付は特に確かめてください。' }),
    m.date_auto ? el('p', { cls: 'hint loud', textContent: '会議の日付は、録音ファイルから自動で入れました。違うときは直して保存し、「議事録だけ作り直す」を押してください（「来週」などの期限の計算に使います）。' }) : null));

  const summary = el('textarea', { value: d.minutes.summary, rows: 3, oninput: touch, label: 'まとめ' });
  parts.push(el('section', { cls: 'card' }, el('h2', { textContent: 'まとめ' }), summary));

  /* 行を足したり消したりできる欄。read() で今の内容を返す */
  function rows(title, items, fields, note) {
    const area = el('div'), live = new Set();
    const add = x => {
      const boxes = {}, many = fields.length > 1;
      const inputs = fields.map(([k, label, type]) => {
        boxes[k] = el(type === 'lines' || k === fields[0][0] ? 'textarea' : 'input', { value: type === 'lines' ? (x[k] || []).join('\n') : x[k] || '', oninput: touch, label });
        if (boxes[k].tagName === 'TEXTAREA') boxes[k].rows = type === 'lines' ? Math.max(2, (x[k] || []).length) : 1; else boxes[k].type = type || 'text';
        return many ? el('label', type === 'lines' ? { cls: 'wide' } : {}, label, boxes[k]) : boxes[k];
      });
      const entry = { read: () => ({ ...x, ...Object.fromEntries(fields.map(([k, , type]) => [k, type === 'lines' ? boxes[k].value.split('\n') : boxes[k].value])) }) };
      const row = el('div', { cls: 'item' + (many ? ' many' : '') + (x.check ? ' check' : '') }, many ? el('div', { cls: 'fields' }, ...inputs) : inputs[0], play(x.t),
        el('button', { cls: 'icon', textContent: '✕', label: 'この行を消す', onclick: () => { live.delete(entry); row.remove(); touch(); } }));
      live.add(entry); area.append(row);
      return boxes[fields[0][0]];
    };
    items.forEach(add);
    parts.push(el('section', { cls: 'card' }, el('h2', { textContent: title }), note ? el('p', { cls: 'hint', textContent: note }) : null, area,
      el('button', { cls: 'btn', textContent: '＋ 足す', onclick: () => { add({}).focus(); touch(); } })));
    return () => [...live].map(e => e.read());
  }
  const warn = list => list.some(x => x.check) ? '黄色の行は、日付と「発言での言い方」が合っていないかもしれません。どちらかを直して保存すると、印が消えます。' : '';
  const read = {
    decisions: rows('決まったこと', d.minutes.decisions, [['text', '決まったこと']]),
    todos: rows('やること', d.minutes.todos, [['what', '内容'], ['who', '担当'], ['date', '期限', 'date'], ['when', '発言での言い方']], warn(d.minutes.todos) || '日付が空のときは、「発言での言い方」が PDF に出ます。'),
    schedule: rows('今後のスケジュール', d.minutes.schedule, [['what', '予定'], ['date', '日付', 'date'], ['time', '時刻'], ['place', '場所'], ['when', '発言での言い方']], warn(d.minutes.schedule)),
    pending: rows('持ち越し・次回に決めること', d.minutes.pending, [['text', '持ち越し']]),
    topics: rows('話し合いの内容', d.minutes.topics, [['title', '議題'], ['points', '要点（1行に1つ）', 'lines']]),
  };
  parts.push(el('section', { cls: 'card' }, el('details', {}, el('summary', { textContent: '文字起こしを見る' }),
    ...(d.transcript || []).map(r => el('div', { cls: 'line' }, play(r.t), el('span', { cls: r.unsure ? 'unsure' : '', textContent: r.text }))))));
  const remake = (from, text) => el('button', { cls: 'btn', textContent: text, onclick: act(async () => { if (confirm('AI がもう一度作り直します。ここで直した内容は消えます。')) { await api(`meetings/${id}/remake?from=${from}`, 'POST'); await open(id); } }) });
  parts.push(el('section', { cls: 'card' }, el('details', {}, el('summary', { textContent: '作り直す・消す' }),
    el('div', { cls: 'row' }, remake('text', '議事録だけ作り直す'), d.audio ? remake('audio', '文字起こしから作り直す') : null), danger)));

  const saveNote = el('span', { cls: 'hint' });
  const save = async () => {
    await api('meetings/' + id, 'PUT', { meeting: Object.fromEntries(Object.entries(head).map(([k, e]) => [k, e.value])),
      minutes: { summary: summary.value, ...Object.fromEntries(Object.entries(read).map(([k, f]) => [k, f()])) } });
    dirty = false; saveNote.textContent = '保存して、PDF を作り直しました';
  };
  const pdf = download => act(async () => {
    if (dirty) await save();
    const a = el('a', { href: `/api/meetings/${id}/pdf${download ? '?download=1' : ''}` });
    if (!download) { a.target = '_blank'; a.rel = 'noopener'; }
    document.body.append(a); a.click(); a.remove();
  });
  parts.push(el('div', { cls: 'row savebar' }, el('button', { cls: 'btn pri', textContent: '直した内容を保存', onclick: act(save) }),
    el('button', { cls: 'btn', textContent: 'PDF を見る', onclick: pdf(false) }), el('button', { cls: 'btn', textContent: 'PDF をダウンロード', onclick: pdf(true) }), saveNote));
  box.replaceChildren(...parts);
}
function working(id, mine, m) {
  const text = el('p', { role: 'status' }), bar = el('progress', { max: 100 });
  const put = x => { text.textContent = x.state === 'waiting' ? '順番を待っています' : x.step === '文字起こし' ? `1/2 録音を文字にしています（${x.progress}%）` : `2/2 議事録にまとめています（${x.progress}%）`; bar.value = x.progress; };
  put(m);
  $('detail').replaceChildren(el('section', { cls: 'card' }, el('h1', { textContent: m.title }), text, bar,
    el('p', { cls: 'hint', textContent: '起動用の窓を閉じず、PC をスリープさせないでください。閉じても、次に開いたときに続きから作ります。' }),
    el('div', { cls: 'row' }, el('button', { cls: 'btn dng', textContent: 'やめて、この会議を消す', onclick: act(async () => { if (confirm('録音も含めて消します。元に戻せません。')) { await api('meetings/' + id, 'DELETE'); await list(); } }) }))));
  const tick = async () => {
    try {
      const now = (await api('meetings/' + id)).meeting;
      if (mine !== view) return;
      if (!['waiting', 'working'].includes(now.state)) return await open(id);
      put(now);
    } catch (e) { if (mine !== view) return; say(e.message); }
    timer = setTimeout(tick, 2000);
  };
  timer = setTimeout(tick, 2000);
}

/* ---- 設定 ---- */
$('openSettings').onclick = act(async () => {
  const s = await api('status'), f = $('settings').querySelector('form').elements;
  const names = [...new Set([s.settings.llm, ...(s.models || [])])];
  f.llm.replaceChildren(...names.map(n => el('option', { value: n, textContent: n + (s.models?.includes(n) ? '' : '（この PC にありません）') })));
  for (const k of ['club', 'terms', 'pdf_password', 'llm']) f[k].value = s.settings[k];
  $('folder').textContent = s.folder;
  $('settings').returnValue = '';
  $('settings').showModal();
});
$('settings').onclose = act(async () => {
  if ($('settings').returnValue !== 'save') return;
  await api('settings', 'PUT', Object.fromEntries(new FormData($('settings').querySelector('form'))));
  if (!rec && !$('list').hidden) await list();
});
$('home').onclick = act(async () => { if (rec) return say('録音を終えてから移ってください'); if (sending) return; if (leave()) await list(); });
resetForm();
list().catch(e => say(e.message));
