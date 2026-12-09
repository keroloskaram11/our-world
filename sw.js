// OUR WORLD service worker — app shell offline + تحديث تلقائي لكل نسخة جديدة.
// VERSION بيتغير مع كل بيلد، فأي نشر جديد بيعمل كاش جديد ويمسح القديم.
const VERSION = 'v1796856827909';
const CACHE = 'ourworld-' + VERSION;
const BASE = new URL('./', self.location).pathname;
const SHELL = [BASE, BASE + 'index.html', BASE + 'manifest.json'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((c) => c.addAll(SHELL).catch(() => {}))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  if (event.data === 'skip-waiting') self.skipWaiting();
});

function put(req, res) {
  if (!res || !res.ok || res.type === 'opaque') return res;
  const copy = res.clone();
  caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
  return res;
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // الصفحة نفسها: الشبكة الأول دايمًا (بدون كاش HTTP)، والكاش للأوفلاين بس.
  if (req.mode === 'navigate' || url.pathname === BASE || url.pathname === BASE + 'index.html') {
    event.respondWith(
      fetch(req.url, { cache: 'no-store', credentials: 'same-origin' })
        .then((res) => put(req, res))
        .catch(() =>
          caches.match(req)
            .then((hit) => hit || caches.match(BASE + 'index.html'))
            .then((hit) => hit || caches.match(BASE))
        )
    );
    return;
  }

  // ملفات ثابتة (manifest/أيقونات): الكاش الأول.
  event.respondWith(
    caches.match(req).then((hit) =>
      hit || fetch(req).then((res) => put(req, res)).catch(() => hit)
    )
  );
});
