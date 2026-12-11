// Darkroom service worker. The server fills in the version below, so every new
// release changes this file; the browser then installs the new worker and the
// page reloads itself (see "updates" in app.js).
const VERSION = '{{VERSION}}';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

// Only page loads are handled: always from the network (Darkroom needs the
// server anyway), with a short notice instead of the browser error when offline.
self.addEventListener('fetch', (e) => {
  if (e.request.mode !== 'navigate') return;
  e.respondWith(fetch(e.request).catch(() => new Response(
    `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Darkroom</title><style>body{background:#0d1119;color:#dce3ee;font:15px system-ui,sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;text-align:center}
button{font:inherit;margin-top:16px;padding:8px 18px;border-radius:18px;border:0;background:linear-gradient(100deg,#8b6cff,#28beff);color:#fff;font-weight:600}</style></head>
<body><div><b>Darkroom ist gerade nicht erreichbar.</b><br><span style="color:#8691a5">Prüfe die Verbindung zum Server.</span><br>
<button onclick="location.reload()">Erneut versuchen</button></div></body></html>`,
    { headers: { 'content-type': 'text/html; charset=utf-8' } },
  )));
});

self.addEventListener('message', (e) => { if (e.data === 'version') e.source?.postMessage({ version: VERSION }); });
