/* StandBy Clock v3.40 — Full Offline Service Worker (with MP4 Range support) */
'use strict';

const CACHE_NAME = 'standby-clock-offline-v3';
const VIDEO_ASSET = './topographic_loop_1440p_slower.mp4';
const DEFAULT_PAGES = [
  './',
  './index.html',
  './New%20Standbyclock%20redes.html'
];

function stripHash(urlStr) {
  try {
    const u = new URL(urlStr, self.registration.scope);
    u.hash = '';
    return u.href;
  } catch (e) {
    return urlStr;
  }
}

async function putIfOk(cache, urlStr) {
  const cleanUrl = stripHash(urlStr);
  try {
    const resp = await fetch(new Request(cleanUrl, { cache: 'reload' }));
    if (resp && resp.ok && resp.status === 200) {
      await cache.put(cleanUrl, resp.clone());
      return true;
    }
  } catch (e) {}
  return false;
}

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    const targets = [VIDEO_ASSET, ...DEFAULT_PAGES];
    await Promise.allSettled(targets.map((url) => putIfOk(cache, url)));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(
      keys
        .filter((k) => k.startsWith('standby-clock-offline-') && k !== CACHE_NAME)
        .map((k) => caches.delete(k))
    );
    await self.clients.claim();
  })());
});

self.addEventListener('message', (event) => {
  const data = event.data;
  if (!data) return;
  if (data.type === 'SKIP_WAITING') {
    self.skipWaiting();
    return;
  }
  if (data.type !== 'CACHE_ASSETS' || !Array.isArray(data.urls)) return;
  const replyPort = event.ports && event.ports[0];
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    const results = {};
    for (const rawUrl of data.urls) {
      const cleanUrl = stripHash(rawUrl);
      const ok = await putIfOk(cache, cleanUrl);
      if (ok && cleanUrl === cachedVideoBlobUrl) {
        cachedVideoBlobUrl = null;
        cachedVideoBlob = null;
      }
      results[rawUrl] = ok;
    }
    if (replyPort) replyPort.postMessage({ ok: true, results });
  })());
});

let cachedVideoBlobUrl = null;
let cachedVideoBlob = null;

async function serveRangeFromBlob(blob, contentType, rangeHeader) {
  const total = blob.size;
  const match = /bytes=(\d*)-(\d*)/i.exec(rangeHeader || '');
  if (!match) {
    return new Response(blob, {
      status: 200,
      headers: {
        'Content-Type': contentType,
        'Content-Length': String(total),
        'Accept-Ranges': 'bytes'
      }
    });
  }

  let start;
  let end;
  if (match[1] === '' && match[2] !== '') {
    const suffix = parseInt(match[2], 10);
    start = Math.max(0, total - suffix);
    end = total - 1;
  } else {
    start = match[1] ? parseInt(match[1], 10) : 0;
    end = match[2] ? Math.min(parseInt(match[2], 10), total - 1) : total - 1;
  }

  if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= total) {
    return new Response(null, {
      status: 416,
      headers: { 'Content-Range': `bytes */${total}` }
    });
  }

  const sliced = blob.slice(start, end + 1, contentType);
  return new Response(sliced, {
    status: 206,
    statusText: 'Partial Content',
    headers: {
      'Content-Type': contentType,
      'Content-Length': String(sliced.size),
      'Content-Range': `bytes ${start}-${end}/${total}`,
      'Accept-Ranges': 'bytes'
    }
  });
}

async function handleVideoRequest(request) {
  const cache = await caches.open(CACHE_NAME);
  const cleanUrl = stripHash(request.url);
  const rangeHeader = request.headers.get('range');

  if (cachedVideoBlob && cachedVideoBlobUrl === cleanUrl) {
    return rangeHeader
      ? serveRangeFromBlob(cachedVideoBlob, cachedVideoBlob.type || 'video/mp4', rangeHeader)
      : new Response(cachedVideoBlob, {
          status: 200,
          headers: {
            'Content-Type': cachedVideoBlob.type || 'video/mp4',
            'Content-Length': String(cachedVideoBlob.size),
            'Accept-Ranges': 'bytes'
          }
        });
  }

  let cached = await cache.match(cleanUrl);
  if (!cached) {
    try {
      const fullResp = await fetch(cleanUrl, { credentials: 'same-origin' });
      if (fullResp && ok200(fullResp)) {
        await cache.put(cleanUrl, fullResp.clone());
        cached = fullResp;
      } else {
        return fetch(request);
      }
    } catch (e) {
      return new Response('Offline video unavailable', { status: 503 });
    }
  }

  const contentType = cached.headers.get('Content-Type') || 'video/mp4';
  const blob = await cached.blob();
  cachedVideoBlobUrl = cleanUrl;
  cachedVideoBlob = blob.type ? blob : blob.slice(0, blob.size, contentType);

  if (rangeHeader) {
    return serveRangeFromBlob(cachedVideoBlob, contentType, rangeHeader);
  }
  return new Response(cachedVideoBlob, {
    status: 200,
    headers: {
      'Content-Type': contentType,
      'Content-Length': String(cachedVideoBlob.size),
      'Accept-Ranges': 'bytes'
    }
  });
}

function ok200(resp) {
  return Boolean(resp && resp.ok && resp.status === 200);
}

async function handleFontRequest(request) {
  const cache = await caches.open(CACHE_NAME);
  const cached = await cache.match(request);
  if (cached) return cached;
  try {
    const resp = await fetch(request);
    if (resp && (resp.ok || resp.type === 'opaque')) {
      await cache.put(request, resp.clone());
    }
    return resp;
  } catch (e) {
    return new Response('', { status: 503 });
  }
}

async function handleNavigationRequest(request) {
  const cache = await caches.open(CACHE_NAME);
  const cleanUrl = stripHash(request.url);
  try {
    const networkResp = await fetch(request);
    if (ok200(networkResp)) {
      await cache.put(cleanUrl, networkResp.clone());
    }
    return networkResp;
  } catch (e) {
    const exact = await cache.match(cleanUrl);
    if (exact) return exact;
    const byReq = await cache.match(request, { ignoreSearch: true });
    if (byReq) return byReq;
    for (const fallback of DEFAULT_PAGES) {
      const f = await cache.match(stripHash(fallback));
      if (f) return f;
    }
    return new Response('StandBy Clock is offline and this page has not been cached yet.', {
      status: 503,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' }
    });
  }
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  let url;
  try {
    url = new URL(req.url);
  } catch (e) {
    return;
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') return;

  // Never intercept live weather, geocoding, or YouTube streaming traffic
  const host = url.hostname.toLowerCase();
  if (
    host.includes('open-meteo.com') ||
    host.includes('youtube.com') ||
    host.includes('youtube-nocookie.com') ||
    host.includes('ytimg.com') ||
    host.includes('googlevideo.com')
  ) {
    return;
  }

  if (host === 'fonts.googleapis.com' || host === 'fonts.gstatic.com') {
    event.respondWith(handleFontRequest(req));
    return;
  }

  const sameOrigin = url.origin === self.location.origin;
  if (!sameOrigin) return;

  if (req.mode === 'navigate' || (req.headers.get('accept') || '').includes('text/html')) {
    event.respondWith(handleNavigationRequest(req));
    return;
  }

  if (url.pathname.toLowerCase().endsWith('.mp4') || req.destination === 'video') {
    event.respondWith(handleVideoRequest(req));
    return;
  }

  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    const cleanUrl = stripHash(req.url);
    const cached = await cache.match(cleanUrl);
    try {
      const netResp = await fetch(req);
      if (ok200(netResp)) await cache.put(cleanUrl, netResp.clone());
      return netResp;
    } catch (e) {
      return cached || new Response('', { status: 503 });
    }
  })());
});
