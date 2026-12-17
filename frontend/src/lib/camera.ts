// Cámara virtual (portada de backend/app/pipeline/camera.py): qué recorte del vídeo se muestra
// en cada momento. El móvil no se mueve; el "movimiento de cámara" es un recorte que se desplaza.
//
// Como el análisis es posterior al partido se suaviza con un filtro de fase cero: el encuadre
// anticipa los movimientos en lugar de ir por detrás, como haría un buen cámara. Después se
// limitan la velocidad y la aceleración para que no haya tirones.

import type { Target } from './action'

export interface CameraParams {
  zoom: number // 1 = todo el plano; 2 = la mitad de alto
  aspect: number
  smoothingS: number
  maxSpeed: number // anchos de recorte por segundo
  maxAccel: number // anchos de recorte por segundo²
  verticalFollow: number // 0 = altura fija; 1 = sigue la altura del balón
  leadS: number
  holdS: number // al perder el balón se mantiene el encuadre este tiempo y luego se abre el plano
}

export const DEFAULT_CAMERA: CameraParams = {
  zoom: 2,
  aspect: 16 / 9,
  smoothingS: 0.6,
  maxSpeed: 1.2,
  maxAccel: 3,
  verticalFollow: 0.75,
  leadS: 0.15,
  holdS: 2,
}

/** Recorte en coordenadas normalizadas (0..1) del fotograma: centro y tamaño. */
export interface Crop {
  cx: number
  cy: number
  w: number
  h: number
}

/** Trayectoria de la cámara muestreada a `fps` (las mismas muestras que el análisis). */
export interface CameraPath {
  fps: number
  cx: Float32Array
  cy: Float32Array
  w: Float32Array
  h: Float32Array
}

export function cropSize(width: number, height: number, zoom: number, aspect: number): [number, number] {
  let ch = height / Math.max(zoom, 1e-3)
  let cw = ch * aspect
  if (cw > width) {
    cw = width
    ch = cw / aspect
  }
  if (ch > height) {
    ch = height
    cw = ch * aspect
  }
  return [cw, ch]
}

function gaussianSmooth(values: Float64Array, sigma: number): Float64Array {
  const n = values.length
  if (sigma <= 0 || n < 3) return values.slice()
  const radius = Math.max(1, Math.floor(3 * sigma))
  const k = new Float64Array(2 * radius + 1)
  let sum = 0
  for (let i = -radius; i <= radius; i++) {
    k[i + radius] = Math.exp(-0.5 * (i / sigma) ** 2)
    sum += k[i + radius]
  }
  const out = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    let acc = 0
    for (let j = -radius; j <= radius; j++) {
      const idx = Math.min(n - 1, Math.max(0, i + j)) // borde: se repite el extremo
      acc += values[idx] * k[j + radius]
    }
    out[i] = acc / sum
  }
  return out
}

function limitMotion(values: Float64Array, maxStep: number, maxAccelStep: number): Float64Array {
  const out = values.slice()
  if (!values.length) return out
  let pos = values[0]
  let vel = 0
  const a = maxAccelStep
  for (let i = 0; i < values.length; i++) {
    const targetVel = i ? values[i] - values[i - 1] : 0
    const err = values[i] - pos
    // Velocidad máxima que aún permite frenar a tiempo.
    const brake = (-a + Math.sqrt(a * a + 8 * a * Math.abs(err))) / 2
    const desired = Math.max(-maxStep, Math.min(maxStep, targetVel + Math.sign(err) * Math.min(Math.abs(err), brake)))
    vel += Math.max(-a, Math.min(a, desired - vel))
    pos += vel
    out[i] = pos
  }
  return out
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

export function computeCameraPath(
  targets: Target[],
  width: number,
  height: number,
  fps: number,
  params: Partial<CameraParams> = {},
): CameraPath {
  const p = { ...DEFAULT_CAMERA, ...params }
  const n = targets.length
  const holdFrames = Math.round(p.holdS * fps)
  // Siguiendo a los jugadores (sin balón) se abre un poco el plano para no dejar fuera la jugada.
  const playersZoom = Math.max(1, p.zoom * 0.8)

  // 1) Objetivo: el balón o la jugada; si no hay nada, la última posición conocida.
  const tx = new Float64Array(n)
  const ty = new Float64Array(n)
  const tz = new Float64Array(n)
  const first = targets.find((t) => t.src !== 'none')
  let lastX = first ? first.x : width / 2
  let lastY = first ? first.y : height / 2
  let lostFor = 0
  for (let i = 0; i < n; i++) {
    const t = targets[i]
    if (t.src !== 'none') {
      lastX = t.x
      lastY = t.y
      lostFor = 0
      tz[i] = t.src === 'ball' ? p.zoom : playersZoom
    } else {
      lostFor++
      tz[i] = lostFor > holdFrames ? 1 : p.zoom
    }
    tx[i] = lastX
    ty[i] = lastY
  }

  // 2) Anticipación en la dirección del movimiento.
  let ax = tx
  if (p.leadS > 0 && n > 2) {
    const lead = p.leadS * fps
    const sm = gaussianSmooth(tx, Math.max(1, fps * 0.2))
    ax = new Float64Array(n)
    for (let i = 0; i < n; i++) {
      const v = i === 0 ? sm[1] - sm[0] : i === n - 1 ? sm[i] - sm[i - 1] : (sm[i + 1] - sm[i - 1]) / 2
      ax[i] = tx[i] + v * lead
    }
  }

  // 3) Suavizado de fase cero.
  const sigma = p.smoothingS * fps
  let sx = gaussianSmooth(ax, sigma)
  const sy = gaussianSmooth(ty, sigma * 2)
  const sz = gaussianSmooth(tz, Math.max(sigma, fps * 0.8))

  // 4) Límite de velocidad y aceleración (antes se limita el objetivo a la zona alcanzable).
  const [cwRef] = cropSize(width, height, p.zoom, p.aspect)
  for (let i = 0; i < n; i++) sx[i] = clamp(sx[i], cwRef / 2, width - cwRef / 2)
  sx = gaussianSmooth(sx, Math.max(1, sigma / 2))
  sx = limitMotion(sx, (p.maxSpeed * cwRef) / fps, (p.maxAccel * cwRef) / fps ** 2)

  // 5) Recorte final dentro de la imagen, normalizado a 0..1.
  const path: CameraPath = {
    fps,
    cx: new Float32Array(n),
    cy: new Float32Array(n),
    w: new Float32Array(n),
    h: new Float32Array(n),
  }
  for (let i = 0; i < n; i++) {
    const [cw, ch] = cropSize(width, height, sz[i], p.aspect)
    const cyTarget = height / 2 + p.verticalFollow * (sy[i] - height / 2)
    path.cx[i] = clamp(sx[i], cw / 2, width - cw / 2) / width
    path.cy[i] = clamp(cyTarget, ch / 2, height - ch / 2) / height
    path.w[i] = cw / width
    path.h[i] = ch / height
  }
  return path
}

/** Recorte en el instante `t` (segundos), interpolando entre muestras. */
export function cropAt(path: CameraPath | null, t: number): Crop {
  if (!path || !path.cx.length) return { cx: 0.5, cy: 0.5, w: 1, h: 1 }
  const n = path.cx.length
  const f = clamp(t * path.fps, 0, n - 1)
  const i = Math.floor(f)
  const j = Math.min(n - 1, i + 1)
  const a = f - i
  const lerp = (arr: Float32Array) => arr[i] + (arr[j] - arr[i]) * a
  return { cx: lerp(path.cx), cy: lerp(path.cy), w: lerp(path.w), h: lerp(path.h) }
}
