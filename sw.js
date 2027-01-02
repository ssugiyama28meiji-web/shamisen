/* 三味線譜エディタ：オフラインで使うための仕組み */
const CACHE = 'shamifu-306e19e659';
const BPC = 'shamifu-bp-1'; /* AIのモデル（大きいので、アプリを更新しても消さない） */
const CORE = ['./', './index.html', './sim3d.js', './manifest.webmanifest', './icons/icon-192.png', './icons/icon-512.png', './icons/apple-touch-icon.png', './icons/favicon-32.png', './icons/icon.svg'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(CORE)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k.startsWith('shamifu-') && k !== CACHE && k !== BPC).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  /* 座席表メーカー（seating/）は別のアプリ。いつもネットから読む（三味線譜エディタの保存分を上書きしないように） */
  if (url.origin === location.origin && url.pathname.startsWith(new URL('./seating/', self.registration.scope).pathname)) return;
  /* ページ本体：ネットにつながっていれば最新、なければ保存しておいたもの */
  /* （説明書の PDF などページ以外のファイルを開いたときは、下の「同じサイトのファイル」として扱う） */
  if (req.mode === 'navigate' && url.origin === location.origin && /\/(index\.html)?$/.test(url.pathname)) {
    e.respondWith(fetch(req).then(r => { const cp = r.clone(); caches.open(CACHE).then(c => c.put('./index.html', cp)); return r; })
      .catch(() => caches.match('./index.html')));
    return;
  }
  /* AIのモデル：一度読み込んだら保存しておく */
  if (url.origin === location.origin && url.pathname.includes('/bp/')) {
    e.respondWith(caches.open(BPC).then(c => c.match(req).then(hit => hit || fetch(req).then(r => { if (r.ok) c.put(req, r.clone()); return r; }))));
    return;
  }
  /* 同じサイトのファイルと Google Fonts：保存しておいたものを先に使い、裏で新しくする */
  if (url.origin === location.origin || /fonts\.(googleapis|gstatic)\.com$/.test(url.hostname)) {
    e.respondWith(caches.match(req).then(hit => {
      const net = fetch(req).then(r => { if (r.ok || r.type === 'opaque') { const cp = r.clone(); caches.open(CACHE).then(c => c.put(req, cp)); } return r; });
      return hit || net;
    }));
  }
});
