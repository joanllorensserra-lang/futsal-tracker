// Seguimiento del balón a partir de las detecciones (portado de backend/app/pipeline/tracker.py).
//
// El análisis es posterior al partido (sobre el vídeo completo), así que se puede hacer mejor que
// en directo:
// 1. Filtro de puntos estáticos: focos del techo, balones de reserva... que la IA confunde con el
//    balón aparecen siempre en el mismo sitio y se descartan.
// 2. Filtro de Kalman (velocidad constante) con ventana de búsqueda que crece mientras no se ve
//    el balón, y re-adquisición con confirmación cuando se pierde.
// 3. Interpolación de huecos cortos (balón tapado por un jugador).
// 4. Se eliminan las "apariciones" aisladas (falsos positivos).

export interface Detection {
  x: number
  y: number
  w: number
  h: number
  conf: number
}

export type TrackState = 'detected' | 'predicted' | 'interpolated' | 'lost'

export interface TrackPoint {
  state: TrackState
  x: number
  y: number
  size: number
}

const LOST_POINT = (): TrackPoint => ({ state: 'lost', x: 0, y: 0, size: 0 })

export const TRACKER = {
  baseGate: 0.05, // radio de búsqueda base (fracción del ancho)
  gateGrowthPerS: 0.15, // crecimiento del radio por segundo sin ver el balón
  maxGate: 0.35,
  coastS: 0.6, // segundos que se predice la posición antes de darlo por perdido
  acquireConf: 0.2, // confianza mínima para empezar a seguir
  strongConf: 0.45, // con esta confianza se adquiere sin confirmación
  confirmHits: 2,
  interpS: 1.5, // huecos más cortos se interpolan
  staticRatio: 0.25, // una celda con detecciones en >25% del vídeo es estática
  staticMinS: 4,
  staticCell: 0.015,
}

export function unpack(flat: number[] | null): Detection[] | null {
  if (!flat) return null
  const out: Detection[] = []
  for (let i = 0; i + 4 < flat.length; i += 5) {
    out.push({ x: flat[i], y: flat[i + 1], w: flat[i + 2], h: flat[i + 3], conf: flat[i + 4] })
  }
  return out
}

class Kalman2D {
  s: number[]
  P: number[][]
  r: number
  q: number

  constructor(x: number, y: number, posNoise: number, accelNoise: number) {
    this.s = [x, y, 0, 0]
    const v = (20 * posNoise) ** 2
    this.P = [
      [posNoise ** 2, 0, 0, 0],
      [0, posNoise ** 2, 0, 0],
      [0, 0, v, 0],
      [0, 0, 0, v],
    ]
    this.r = posNoise ** 2
    this.q = accelNoise
  }

  predict() {
    const [x, y, vx, vy] = this.s
    this.s = [x + vx, y + vy, vx, vy]
    // P = F P Fᵀ + G Gᵀ q²  con dt = 1 (x e y son independientes: se hace por eje).
    const P = this.P
    const q2 = this.q ** 2
    for (const [p, v] of [[0, 2], [1, 3]]) {
      const pp = P[p][p] + 2 * P[p][v] + P[v][v] + 0.25 * q2
      const pv = P[p][v] + P[v][v] + 0.5 * q2
      const vv = P[v][v] + q2
      P[p][p] = pp
      P[p][v] = P[v][p] = pv
      P[v][v] = vv
    }
  }

  update(zx: number, zy: number) {
    const P = this.P
    for (const [p, v, z] of [[0, 2, zx], [1, 3, zy]]) {
      const S = P[p][p] + this.r
      const kp = P[p][p] / S
      const kv = P[v][p] / S
      const innov = z - this.s[p]
      this.s[p] += kp * innov
      this.s[v] += kv * innov
      const pp = (1 - kp) * P[p][p]
      const pv = (1 - kp) * P[p][v]
      const vv = P[v][v] - kv * P[p][v]
      P[p][p] = pp
      P[p][v] = P[v][p] = pv
      P[v][v] = vv
    }
  }
}

function filterStatic(dets: (Detection[] | null)[], width: number, height: number, fps: number) {
  const p = TRACKER
  const cell = Math.max(4, p.staticCell * width)
  const gw = Math.ceil(width / cell) + 1
  const gh = Math.ceil(height / cell) + 1
  const counts = new Int32Array(gw * gh)
  let evaluated = 0
  const cellOf = (d: Detection) => Math.min(gh - 1, Math.floor(d.y / cell)) * gw + Math.min(gw - 1, Math.floor(d.x / cell))
  for (const frame of dets) {
    if (!frame) continue
    evaluated++
    for (const c of new Set(frame.map(cellOf))) counts[c]++
  }
  if (!evaluated) return dets
  const threshold = Math.max(p.staticRatio * evaluated, p.staticMinS * fps)
  const isStatic = new Uint8Array(gw * gh)
  for (let cy = 0; cy < gh; cy++) {
    for (let cx = 0; cx < gw; cx++) {
      let sum = 0
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const yy = cy + dy
          const xx = cx + dx
          if (yy >= 0 && yy < gh && xx >= 0 && xx < gw) sum += counts[yy * gw + xx]
        }
      }
      if (sum >= threshold) isStatic[cy * gw + cx] = 1
    }
  }
  return dets.map((frame) => (frame ? frame.filter((d) => !isStatic[cellOf(d)]) : null))
}

/** Calcula la trayectoria del balón. `fps` = muestras analizadas por segundo de vídeo. */
export function trackBall(raw: (Detection[] | null)[], width: number, height: number, fps: number): TrackPoint[] {
  const p = TRACKER
  const dets = filterStatic(raw, width, height, fps)
  const coastFrames = Math.max(1, Math.round(p.coastS * fps))
  const baseGate = p.baseGate * width
  const growth = (p.gateGrowthPerS / fps) * width
  const maxGate = p.maxGate * width
  const points: TrackPoint[] = []

  let kf: Kalman2D | null = null
  let sinceSeen = 0
  let lastSize = 0
  let tentative: { x: number; y: number; hits: number; t: number } | null = null

  for (let t = 0; t < dets.length; t++) {
    const frame = dets[t]
    if (kf) {
      kf.predict()
      sinceSeen++
      if (frame && frame.length) {
        const [px, py] = kf.s
        const gate = Math.min(maxGate, baseGate + growth * sinceSeen)
        let best: Detection | null = null
        let bestCost = Infinity
        for (const d of frame) {
          const dist = Math.hypot(d.x - px, d.y - py)
          if (dist > gate) continue
          const cost = dist / gate - 0.3 * d.conf
          if (cost < bestCost) {
            best = d
            bestCost = cost
          }
        }
        if (best) {
          kf.update(best.x, best.y)
          sinceSeen = 0
          lastSize = (best.w + best.h) / 2
          points.push({ state: 'detected', x: best.x, y: best.y, size: lastSize })
          continue
        }
      }
      if (sinceSeen <= coastFrames) {
        const [x, y] = kf.s
        points.push({
          state: 'predicted',
          x: Math.min(Math.max(x, 0), width - 1),
          y: Math.min(Math.max(y, 0), height - 1),
          size: lastSize,
        })
        continue
      }
      kf = null
      tentative = null
    }

    // Sin seguimiento activo: intentar (re)adquirir el balón.
    const cands = (frame ?? []).filter((d) => d.conf >= p.acquireConf)
    if (!cands.length) {
      points.push(LOST_POINT())
      continue
    }
    const d = cands.reduce((a, b) => (b.conf > a.conf ? b : a))
    let hits = 1
    if (tentative) {
      const gap = t - tentative.t
      if (gap <= coastFrames && Math.hypot(d.x - tentative.x, d.y - tentative.y) <= baseGate + growth * gap) {
        hits = tentative.hits + 1
      }
    }
    tentative = { x: d.x, y: d.y, hits, t }
    if (d.conf >= p.strongConf || hits >= p.confirmHits) {
      kf = new Kalman2D(d.x, d.y, Math.max(2, 0.003 * width), (0.004 * width * 30) / fps)
      sinceSeen = 0
      lastSize = (d.w + d.h) / 2
      tentative = null
      points.push({ state: 'detected', x: d.x, y: d.y, size: lastSize })
    } else {
      points.push(LOST_POINT())
    }
  }

  removeIsolated(points)
  interpolateGaps(points, Math.round(p.interpS * fps), maxGate)
  return points
}

function removeIsolated(points: TrackPoint[]) {
  let i = 0
  const n = points.length
  while (i < n) {
    if (points[i].state === 'lost') {
      i++
      continue
    }
    let j = i
    let detected = 0
    while (j < n && points[j].state !== 'lost') {
      if (points[j].state === 'detected') detected++
      j++
    }
    if (detected < 2) for (let k = i; k < j; k++) points[k] = LOST_POINT()
    i = j
  }
}

function interpolateGaps(points: TrackPoint[], maxGap: number, maxJump: number) {
  let last = -1
  points.forEach((pt, t) => {
    if (pt.state !== 'detected') return
    if (last >= 0 && t - last > 1 && t - last <= maxGap + 1) {
      const a = points[last]
      if (Math.hypot(pt.x - a.x, pt.y - a.y) <= maxJump * 2) {
        for (let k = last + 1; k < t; k++) {
          const f = (k - last) / (t - last)
          points[k] = {
            state: 'interpolated',
            x: a.x + (pt.x - a.x) * f,
            y: a.y + (pt.y - a.y) * f,
            size: a.size + (pt.size - a.size) * f,
          }
        }
      }
    }
    last = t
  })
}

export function coverage(points: TrackPoint[]): number {
  if (!points.length) return 0
  return points.filter((p) => p.state !== 'lost').length / points.length
}
