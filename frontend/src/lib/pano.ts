// Dos móviles como una sola cámara: las dos imágenes se colocan una al lado de la otra (la derecha
// solapando un poco a la izquierda) formando una panorámica. La cámara virtual se mueve por toda
// la panorámica, así que el encuadre pasa de un móvil al otro siguiendo la jugada.
//
// Unidades: la altura de un fotograma = 1. La imagen izquierda mide `aspectA` de ancho.

import type { Crop } from './camera'
import type { AnalysisData, MatchMeta } from './store'

export interface PanoLayout {
  two: boolean
  aspectA: number
  aspectB: number
  overlap: number // fracción del ancho de la imagen izquierda que se solapa
  dy: number // desplazamiento vertical de la derecha (fracción de la altura)
  offset: number // s: instante t del principal = instante t - offset del derecho
}

export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

export function layoutOf(m: MatchMeta, aspectA = 16 / 9, aspectB = 16 / 9): PanoLayout {
  const s = m.second
  return { two: !!s, aspectA, aspectB, overlap: s?.overlap ?? 0, dy: s?.dy ?? 0, offset: s?.offset ?? 0 }
}

/** Ancho de la panorámica (con alto 1). */
export function panoAspect(l: PanoLayout): number {
  return l.two ? l.aspectA * (1 - l.overlap) + l.aspectB : l.aspectA
}

/** Dónde va cada cámara dentro de la panorámica (normalizado 0..1). */
export function camRects(l: PanoLayout): Rect[] {
  const W = panoAspect(l)
  const a: Rect = { x: 0, y: 0, w: l.aspectA / W, h: 1 }
  if (!l.two) return [a]
  return [a, { x: (l.aspectA * (1 - l.overlap)) / W, y: l.dy, w: l.aspectB / W, h: 1 }]
}

/**
 * Une el análisis de las dos cámaras en coordenadas de la panorámica (en píxeles con la altura
 * del análisis principal), para que el seguimiento trabaje como si fuera una sola imagen.
 */
export function mergeAnalyses(a: AnalysisData, b: AnalysisData | null, l: PanoLayout): AnalysisData {
  if (!l.two || !b) return a
  const H = a.height
  const W = Math.round(panoAspect(l) * H)
  const bx0 = l.aspectA * (1 - l.overlap) * H // inicio de la imagen derecha (px)
  const seam = l.aspectA * (1 - l.overlap / 2) * H // costura: mitad del solape
  const sb = H / b.height // escala de la cámara derecha
  const bw = l.aspectB * H // ancho de la derecha en px de la panorámica

  const mapB = (x: number, y: number): [number, number] => [bx0 + (x / b.width) * bw, (l.dy + y / b.height) * H]

  const detections: (number[] | null)[] = []
  const players: (number[] | null)[] = []
  for (let i = 0; i < a.detections.length; i++) {
    const t = (i + 0.5) / a.sampleFps - l.offset
    const j = Math.floor(t * b.sampleFps)
    const inB = j >= 0 && j < b.detections.length
    const da = a.detections[i]
    const db = inB ? b.detections[j] : null
    const pa = a.players?.[i] ?? null
    const pb = inB ? b.players?.[j] ?? null : null

    if (da === null && db === null) detections.push(null)
    else {
      const out: number[] = []
      for (let k = 0; da && k + 4 < da.length; k += 5) if (da[k] < seam) out.push(da[k], da[k + 1], da[k + 2], da[k + 3], da[k + 4])
      for (let k = 0; db && k + 4 < db.length; k += 5) {
        const [x, y] = mapB(db[k], db[k + 1])
        if (x >= seam) out.push(x, y, db[k + 2] * sb, db[k + 3] * sb, db[k + 4])
      }
      detections.push(out)
    }

    if (pa === null && pb === null) players.push(null)
    else {
      const out: number[] = []
      for (let k = 0; pa && k + 2 < pa.length; k += 3) if (pa[k] < seam) out.push(pa[k], pa[k + 1], pa[k + 2])
      for (let k = 0; pb && k + 2 < pb.length; k += 3) {
        const [x, y] = mapB(pb[k], pb[k + 1])
        if (x >= seam) out.push(x, y, pb[k + 2] * sb)
      }
      players.push(out)
    }
  }
  return { ...a, width: W, height: H, detections, players }
}

/** Dibuja el recorte `c` de la panorámica en el lienzo (con una o dos cámaras). */
export function drawPano(ctx: CanvasRenderingContext2D, videos: (HTMLVideoElement | null)[], l: PanoLayout, c: Crop, outW: number, outH: number) {
  const x0 = c.cx - c.w / 2
  const y0 = c.cy - c.h / 2
  ctx.fillStyle = '#000'
  ctx.fillRect(0, 0, outW, outH)
  camRects(l).forEach((r, i) => {
    const v = videos[i]
    if (!v || !v.videoWidth) return
    // Intersección del recorte con la imagen de esta cámara.
    const ix0 = Math.max(x0, r.x)
    const iy0 = Math.max(y0, r.y)
    const ix1 = Math.min(x0 + c.w, r.x + r.w)
    const iy1 = Math.min(y0 + c.h, r.y + r.h)
    if (ix1 <= ix0 || iy1 <= iy0) return
    const sx = ((ix0 - r.x) / r.w) * v.videoWidth
    const sy = ((iy0 - r.y) / r.h) * v.videoHeight
    const sw = ((ix1 - ix0) / r.w) * v.videoWidth
    const sh = ((iy1 - iy0) / r.h) * v.videoHeight
    const dx = ((ix0 - x0) / c.w) * outW
    const dy = ((iy0 - y0) / c.h) * outH
    const dw = ((ix1 - ix0) / c.w) * outW
    const dh = ((iy1 - iy0) / c.h) * outH
    ctx.drawImage(v, sx, sy, sw, sh, dx, dy, dw, dh)
  })
}

/** Mantiene el vídeo derecho a la par del principal. */
export function syncSecond(main: HTMLVideoElement, second: HTMLVideoElement, offset: number, tolerance = 0.2) {
  const want = main.currentTime - offset
  const dur = Number.isFinite(second.duration) ? second.duration : Infinity
  if (want < 0 || want > dur) {
    if (!second.paused) second.pause()
    return
  }
  if (Math.abs(second.currentTime - want) > tolerance) second.currentTime = want
  if (main.paused && !second.paused) second.pause()
  if (!main.paused && second.paused) void second.play().catch(() => undefined)
}

/** Nombre del archivo que el móvil derecho envía al principal (lleva la hora de inicio). */
export const secondFileName = (pairId: string, startedAt: number) => `futsal_${pairId}_der_${startedAt}`

export function parseSecondFileName(name: string): { pairId: string; startedAt: number } | null {
  const m = /futsal_([a-z0-9]+)_der_(\d{10,})/i.exec(name)
  return m ? { pairId: m[1], startedAt: Number(m[2]) } : null
}

/**
 * Une las dos imágenes automáticamente (como Veo Go): busca el solape y la altura en que la parte
 * derecha de la imagen izquierda coincide con la parte izquierda de la derecha. Compara varios
 * fotogramas (en gris, pequeños y por bordes, para no depender de la luz de cada móvil).
 */
export async function autoAlign(a: HTMLVideoElement, b: HTMLVideoElement, offset: number): Promise<{ overlap: number; dy: number; score: number }> {
  const H = 120
  const wa = Math.round((H * a.videoWidth) / a.videoHeight)
  const wb = Math.round((H * b.videoWidth) / b.videoHeight)
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(wa, wb)
  canvas.height = H
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!

  const seek = (v: HTMLVideoElement, t: number) =>
    new Promise<void>((r) => {
      if (Math.abs(v.currentTime - t) < 0.01) return r()
      v.addEventListener('seeked', () => r(), { once: true })
      v.currentTime = t
    })
  const grab = (v: HTMLVideoElement, w: number) => {
    ctx.drawImage(v, 0, 0, w, H)
    const d = ctx.getImageData(0, 0, w, H).data
    const g = new Float32Array(w * H)
    for (let i = 0; i < w * H; i++) g[i] = d[i * 4] * 0.3 + d[i * 4 + 1] * 0.59 + d[i * 4 + 2] * 0.11
    // Bordes (gradiente): las líneas de la pista y los jugadores coinciden aunque cambie la exposición.
    const e = new Float32Array(w * H)
    for (let y = 1; y < H - 1; y++)
      for (let x = 1; x < w - 1; x++) {
        const i = y * w + x
        e[i] = Math.abs(g[i + 1] - g[i - 1]) + Math.abs(g[i + w] - g[i - w])
      }
    return e
  }

  const wasA = a.currentTime
  const wasB = b.currentTime
  const dur = Math.min(a.duration, b.duration + offset)
  const times = [0.2, 0.45, 0.7].map((f) => f * dur).filter((t) => t - offset > 0)
  const frames: [Float32Array, Float32Array][] = []
  for (const t of times) {
    await seek(a, t)
    await seek(b, t - offset)
    frames.push([grab(a, wa), grab(b, wb)])
  }
  await seek(a, wasA)
  await seek(b, Math.max(0, wasB))

  let best = { overlap: 0.15, dy: 0, score: Infinity }
  const maxDy = Math.round(H * 0.12)
  for (let ovPx = Math.round(wa * 0.03); ovPx <= Math.round(wa * 0.5); ovPx++) {
    for (let dyPx = -maxDy; dyPx <= maxDy; dyPx++) {
      let sum = 0
      let energy = 0
      let n = 0
      for (const [ea, eb] of frames) {
        for (let y = Math.max(2, dyPx + 2); y < Math.min(H - 2, H + dyPx - 2); y += 2) {
          const yb = y - dyPx
          for (let x = 0; x < ovPx; x += 2) {
            const xa = wa - ovPx + x
            const va = ea[y * wa + xa]
            const vb = eb[yb * wb + x]
            sum += Math.abs(va - vb)
            energy += va + vb
            n++
          }
        }
      }
      // Con muy poco solape cualquier cosa "coincide": se exige un mínimo de píxeles comparados.
      if (n < 400) continue
      // Diferencia relativa a cuánto detalle hay: el suelo liso no cuenta como coincidencia.
      const score = sum / (energy + 1)
      if (score < best.score) best = { overlap: ovPx / wa, dy: dyPx / H, score }
    }
  }
  return best
}
