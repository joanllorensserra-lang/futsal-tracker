// Foto del balón: la app aprende sus colores (su "huella" de color) para reconocerlo mejor.
//
// La IA genérica ve "algo redondo" en muchos sitios (focos, zapatillas, marcas del suelo). Con la
// huella del balón de tu liga, en el análisis se aceptan candidatos más dudosos de la IA pero solo
// si su color se parece al de tu balón, y se descartan los que no se parecen.
//
// Huella = histograma de color: 12 tonos × 3 saturaciones para los píxeles con color, más 4 niveles
// de gris (blanco, gris claro, gris oscuro, negro) para los que no lo tienen. Así funciona tanto con
// balones de colores como con los blancos y negros.

import { store } from './store'

export interface BallProfile {
  hist: number[]
  /** Foto pequeña del balón, para enseñarla en la app. */
  thumb: string
  createdAt: number
}

const HUES = 12
const SATS = 3
const GRAYS = 4
export const BINS = HUES * SATS + GRAYS

function binOf(r: number, g: number, b: number): number {
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const v = max / 255
  const s = max === 0 ? 0 : (max - min) / max
  if (s < 0.22 || v < 0.18) {
    // Sin color: por brillo.
    return HUES * SATS + Math.min(GRAYS - 1, Math.floor(v * GRAYS))
  }
  let h: number
  const d = max - min
  if (max === r) h = ((g - b) / d + 6) % 6
  else if (max === g) h = (b - r) / d + 2
  else h = (r - g) / d + 4
  const hi = Math.min(HUES - 1, Math.floor((h / 6) * HUES))
  const si = Math.min(SATS - 1, Math.floor(((s - 0.22) / 0.78) * SATS))
  return hi * SATS + si
}

/** Histograma de los píxeles dentro del círculo (cx, cy, r) de una imagen. */
export function histInCircle(px: Uint8ClampedArray, w: number, h: number, cx: number, cy: number, r: number): number[] | null {
  const hist = new Array(BINS).fill(0)
  const r2 = r * r
  const step = Math.max(1, Math.floor(r / 12)) // como mucho ~500 píxeles: rápido
  let n = 0
  for (let y = Math.max(0, Math.floor(cy - r)); y <= Math.min(h - 1, Math.ceil(cy + r)); y += step) {
    for (let x = Math.max(0, Math.floor(cx - r)); x <= Math.min(w - 1, Math.ceil(cx + r)); x += step) {
      if ((x - cx) ** 2 + (y - cy) ** 2 > r2) continue
      const i = (y * w + x) * 4
      hist[binOf(px[i], px[i + 1], px[i + 2])]++
      n++
    }
  }
  if (n < 4) return null
  return hist.map((v) => v / n)
}

/** Parecido entre dos huellas: 0 (nada) a 1 (iguales). */
export function similarity(a: number[], b: number[]): number {
  let s = 0
  for (let i = 0; i < BINS; i++) s += Math.sqrt(a[i] * b[i])
  return s
}

/** Huella de un balón marcado en una foto (círculo en píxeles de la foto). */
export function makeProfile(img: CanvasImageSource & { width: number; height: number }, cx: number, cy: number, r: number): BallProfile {
  // Se trabaja con el balón a ~120 px: los detalles finos no importan, los colores sí.
  const scale = Math.min(1, 60 / r)
  const size = Math.ceil(2 * r * scale)
  const c = document.createElement('canvas')
  c.width = size
  c.height = size
  const ctx = c.getContext('2d', { willReadFrequently: true })!
  ctx.drawImage(img, cx - r, cy - r, 2 * r, 2 * r, 0, 0, size, size)
  const px = ctx.getImageData(0, 0, size, size).data
  // Un poco hacia dentro: el borde del balón se mezcla con el fondo.
  const hist = histInCircle(px, size, size, size / 2, size / 2, size * 0.42)
  if (!hist) throw new Error('El balón marcado es demasiado pequeño')
  const t = document.createElement('canvas')
  t.width = 96
  t.height = 96
  t.getContext('2d')!.drawImage(img, cx - r, cy - r, 2 * r, 2 * r, 0, 0, 96, 96)
  return { hist, thumb: t.toDataURL('image/jpeg', 0.8), createdAt: Date.now() }
}

export const ballProfile = {
  get: () => store.getKV<BallProfile>('ball-profile'),
  save: (p: BallProfile) => store.setKV('ball-profile', p),
  remove: () => store.setKV('ball-profile', null),
}

/**
 * Vuelve a puntuar los balones que propone la IA según el color. Con una huella se aceptan
 * candidatos más dudosos de la IA (desde 0,05) pero solo si se parecen al balón de la foto.
 */
export function rescoreBalls<T extends { x: number; y: number; w: number; h: number; conf: number }>(
  balls: T[],
  ctx: CanvasRenderingContext2D,
  profile: BallProfile,
): T[] {
  const W = ctx.canvas.width
  const H = ctx.canvas.height
  const out: T[] = []
  for (const b of balls) {
    const r = Math.max(2, Math.min(b.w, b.h) / 2)
    const pad = Math.ceil(r) + 1
    const x0 = Math.max(0, Math.floor(b.x - pad))
    const y0 = Math.max(0, Math.floor(b.y - pad))
    const x1 = Math.min(W, Math.ceil(b.x + pad))
    const y1 = Math.min(H, Math.ceil(b.y + pad))
    if (x1 - x0 < 2 || y1 - y0 < 2) continue
    const px = ctx.getImageData(x0, y0, x1 - x0, y1 - y0).data
    const hist = histInCircle(px, x1 - x0, y1 - y0, b.x - x0, b.y - y0, r * 0.8)
    if (!hist) continue
    const s = similarity(hist, profile.hist)
    // Poco parecido: fuera (aunque la IA esté bastante segura, salvo que lo esté mucho).
    if (s < 0.45 && !(b.conf >= 0.5 && s >= 0.3)) continue
    const conf = Math.min(1, b.conf * (0.4 + 1.6 * s))
    if (conf < 0.12) continue
    out.push({ ...b, conf })
  }
  return out
}
