/* 金融證照刷題站 Service Worker：預先快取全部 App 檔案與題庫，離線冷啟動 */
// <precache> 由 tools/gen-sw-manifest.mjs 產生，請勿手改
const VERSION = '818f0cd35b79';
const PRECACHE = [
  "./",
  "css/app.css",
  "data/banks/ethics-original.json",
  "data/banks/ethics-sfi113-ethics.json",
  "data/banks/ethics-sfi116-market.json",
  "data/banks/life-moex111.json",
  "data/banks/life-moex112.json",
  "data/banks/life-moex113-broker.json",
  "data/banks/life-moex113.json",
  "data/banks/life-moex114-broker.json",
  "data/banks/life-moex114.json",
  "data/banks/life-moex115-broker.json",
  "data/banks/life-moex115.json",
  "data/banks/life-original.json",
  "data/banks/trust-original.json",
  "data/banks/trust-tabf61.json",
  "data/banks/trust-tabf62.json",
  "data/banks/trust-tabf63.json",
  "data/catalog.json",
  "data/cheatsheets.json",
  "data/essays.json",
  "icons/apple-touch-icon.png",
  "icons/icon-192.png",
  "icons/icon-512.png",
  "icons/icon-maskable-512.png",
  "index.html",
  "js/app.js",
  "js/db.js",
  "js/schema.js",
  "manifest.webmanifest",
  "samples/import-sample.csv",
  "samples/import-sample.json"
];
// </precache>
const CACHE = `fin-quiz-${VERSION}`;

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    // 逐一下載並略過暫時性錯誤，避免單一檔案失敗導致整體安裝失敗
    for (const url of PRECACHE) {
      try {
        const res = await fetch(new Request(url, { cache: 'reload' }));
        if (res.ok) await cache.put(url, res);
      } catch (e) { /* 稍後 STATUS 會回報缺少的檔案，並於下次開啟補下載 */ }
    }
    // 第一次安裝時沒有舊版，瀏覽器會直接啟用；更新時則保持 waiting，
    // 等使用者在頁面上按「重新載入」（SKIP_WAITING）或關閉所有分頁後才切換，避免新舊檔案混用。
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k.startsWith('fin-quiz-') && k !== CACHE).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

async function missing() {
  const cache = await caches.open(CACHE);
  const out = [];
  for (const url of PRECACHE) if (!(await cache.match(url))) out.push(url);
  return out;
}

self.addEventListener('message', (event) => {
  const msg = event.data || {};
  if (msg.type === 'SKIP_WAITING') self.skipWaiting();
  if (msg.type === 'STATUS') {
    event.waitUntil((async () => {
      let miss = await missing();
      if (miss.length) {
        const cache = await caches.open(CACHE);
        for (const url of miss) { try { const r = await fetch(url, { cache: 'reload' }); if (r.ok) await cache.put(url, r); } catch (e) {} }
        miss = await missing();
      }
      const reply = { version: VERSION, total: PRECACHE.length, cached: PRECACHE.length - miss.length, ready: miss.length === 0, missing: miss };
      if (event.ports && event.ports[0]) event.ports[0].postMessage(reply);
    })());
  }
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    if (req.mode === 'navigate') {
      const hit = await cache.match('index.html');
      if (hit) return hit;
      try { return await fetch(req); } catch (e) { return new Response('離線中，且尚未完成首次下載。', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } }); }
    }
    const hit = await cache.match(req, { ignoreSearch: true });
    if (hit) return hit;
    try {
      const res = await fetch(req);
      if (res.ok && res.type === 'basic') cache.put(req, res.clone());
      return res;
    } catch (e) {
      return new Response('', { status: 504, statusText: 'offline' });
    }
  })());
});
