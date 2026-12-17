// Service worker de Futsal Tracker.
//
// 1. Guarda la app (y el modelo de IA) en el móvil para que funcione sin conexión, p. ej. en un
//    pabellón sin cobertura.
// 2. Añade las cabeceras COOP/COEP: así la página queda "aislada" y la IA puede usar varios
//    núcleos del procesador (GitHub Pages no permite configurar estas cabeceras).

const CACHE = 'futsal-v1'
const scope = self.registration.scope // https://.../futsal-tracker/

self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (e) => {
  e.waitUntil(
    (async () => {
      for (const k of await caches.keys()) if (k !== CACHE) await caches.delete(k)
      await self.clients.claim()
    })(),
  )
})

function isolate(res) {
  if (!res || res.status === 0 || res.type === 'opaque') return res
  const headers = new Headers(res.headers)
  headers.set('Cross-Origin-Opener-Policy', 'same-origin')
  headers.set('Cross-Origin-Embedder-Policy', 'require-corp')
  headers.set('Cross-Origin-Resource-Policy', 'same-origin')
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers })
}

self.addEventListener('fetch', (e) => {
  const req = e.request
  if (req.method !== 'GET' || !req.url.startsWith(scope) || req.headers.has('range')) return
  const url = new URL(req.url)
  const immutable = url.pathname.includes('/assets/') || url.pathname.includes('/models/')

  e.respondWith(
    (async () => {
      const cache = await caches.open(CACHE)
      if (req.mode === 'navigate') {
        // Páginas: primero la red (para recibir actualizaciones), si no hay, la copia guardada.
        try {
          const res = await fetch(req)
          if (res.ok) await cache.put(scope, res.clone())
          return isolate(res.ok ? res : (await cache.match(scope)) ?? res)
        } catch {
          const cached = await cache.match(scope)
          if (cached) return isolate(cached)
          throw new Error('Sin conexión')
        }
      }
      if (immutable) {
        const cached = await cache.match(req)
        if (cached) return isolate(cached)
      }
      try {
        const res = await fetch(req)
        if (res.ok) await cache.put(req, res.clone())
        return isolate(res)
      } catch (err) {
        const cached = await cache.match(req)
        if (cached) return isolate(cached)
        throw err
      }
    })(),
  )
})
