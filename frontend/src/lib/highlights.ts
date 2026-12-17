// Resúmenes automáticos (como los "highlights" de Veo), sin un modelo extra: se aprovecha lo que
// ya sabe el análisis (dónde está la jugada y dónde están los jugadores en cada instante).
//
// - Ocasión: la jugada llega a la zona de uno de los dos porterías.
// - Gol probable: una ocasión seguida de un saque desde el centro. En fútbol sala, tras un gol
//   siempre se saca del centro (y solo entonces, salvo al empezar cada parte): jugadores
//   repartidos en su campo, quietos, y la jugada en el medio. Si hay grabación del ruido del
//   público y hay un pico justo después de la ocasión, suma confianza.
//
// La pista que marca el usuario (4 esquinas) da la perspectiva: así cada punto se pasa a
// coordenadas reales de la pista (u = a lo largo, de portería a portería; v = a lo ancho).

import type { ActionResult, Court } from './action'
import type { AnalysisData } from './store'

export type MomentKind = 'gol' | 'ocasion' | 'manual'

export interface Moment {
  id: string
  kind: MomentKind
  /** Instante clave (s): el remate. */
  t: number
  /** Tramo del vídeo para el resumen (s). */
  from: number
  to: number
  /** Portería en la que pasa: la 1 (la primera que se marcó) o la 2. */
  side: 1 | 2 | null
  score: number
  /** Por qué se ha detectado (se enseña al usuario). */
  why: string
}

export interface HighlightParams {
  /** Parte de la pista, desde cada portería, que cuenta como zona de peligro. */
  dangerZone: number
  minDangerS: number
  /** Ventana para buscar el saque del centro después de la ocasión (s). */
  kickoffMinS: number
  kickoffMaxS: number
  kickoffHoldS: number
  /** Subida de ruido (dB sobre lo normal) que cuenta como grito, y como grito de gol. */
  shoutDb: number
  roarDb: number
}

export const DEFAULT_HIGHLIGHTS: HighlightParams = {
  dangerZone: 0.22,
  minDangerS: 1,
  kickoffMinS: 6,
  kickoffMaxS: 90,
  kickoffHoldS: 2,
  shoutDb: 6,
  roarDb: 9,
}

// ---------------------------------------------------------------- perspectiva de la pista

type H = number[] // homografía 3x3 por filas

function solve(A: number[][], b: number[]): number[] | null {
  const n = b.length
  const M = A.map((r, i) => [...r, b[i]])
  for (let c = 0; c < n; c++) {
    let p = c
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r
    if (Math.abs(M[p][c]) < 1e-12) return null
    ;[M[c], M[p]] = [M[p], M[c]]
    for (let r = 0; r < n; r++) {
      if (r === c) continue
      const f = M[r][c] / M[c][c]
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k]
    }
  }
  return M.map((r, i) => r[n] / r[i])
}

/**
 * Homografía de la imagen a la pista: u va de la portería 1 (u = 0) a la 2 (u = 1).
 * Las esquinas se marcan dando la vuelta a la pista. Si se empezó por las 2 de una portería
 * (`goalsFirst`), ya se sabe dónde están; si no, se toman como porterías los dos lados opuestos
 * que se ven más cortos (la pista mide 40 × 20 m).
 */
export function courtHomography(court: Court, goalsFirst = false): H | null {
  if (court.length !== 4) return null
  let c = court
  if (!goalsFirst) {
    const d = (i: number, j: number) => Math.hypot(c[i][0] - c[j][0], c[i][1] - c[j][1])
    if (d(0, 1) + d(2, 3) > d(1, 2) + d(3, 0)) c = [c[1], c[2], c[3], c[0]]
  }
  const dst = [
    [0, 0],
    [0, 1],
    [1, 1],
    [1, 0],
  ]
  const A: number[][] = []
  const b: number[] = []
  for (let i = 0; i < 4; i++) {
    const [x, y] = c[i]
    const [u, v] = dst[i]
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y])
    b.push(u)
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y])
    b.push(v)
  }
  const h = solve(A, b)
  return h ? [...h, 1] : null
}
export function toCourt(h: H, x: number, y: number): [number, number] {
  const w = h[6] * x + h[7] * y + h[8]
  return [(h[0] * x + h[1] * y + h[2]) / w, (h[3] * x + h[4] * y + h[5]) / w]
}

// ---------------------------------------------------------------- detección

function median(a: number[]): number {
  if (!a.length) return NaN
  const s = [...a].sort((x, y) => x - y)
  return s[Math.floor(s.length / 2)]
}

/**
 * Ruido sostenido: media de la potencia en ventanas de `windowS`. Un gol es un grito que dura
 * varios segundos; un pitido o un balonazo contra la valla, aunque suenen fuerte, duran muy poco.
 */
export function sustained(db: number[], step: number, windowS = 6): number[] {
  const half = Math.max(1, Math.round(windowS / step / 2))
  const pw = db.map((v) => Math.pow(10, v / 10))
  const acc = new Float64Array(pw.length + 1)
  for (let i = 0; i < pw.length; i++) acc[i + 1] = acc[i] + pw[i]
  return pw.map((_, i) => {
    const a = Math.max(0, i - half)
    const b = Math.min(pw.length, i + half + 1)
    return 10 * Math.log10((acc[b] - acc[a]) / (b - a) + 1e-12)
  })
}

/** Ruido del público: picos (dB sobre lo normal en ese rato) en una ventana de tiempo. */
function loudnessPeak(loud: number[] | undefined, stepS: number, from: number, to: number): number | null {
  if (!loud?.length) return null
  const i0 = Math.max(0, Math.floor(from / stepS))
  const i1 = Math.min(loud.length - 1, Math.ceil(to / stepS))
  if (i1 <= i0) return null
  const b0 = Math.max(0, Math.floor((from - 60) / stepS))
  const b1 = Math.min(loud.length, Math.ceil((to + 30) / stepS))
  const base = median(loud.slice(b0, b1))
  let peak = -Infinity
  for (let i = i0; i <= i1; i++) peak = Math.max(peak, loud[i])
  return peak - base
}

export interface FrameStats {
  /** Posición de la jugada a lo largo de la pista (NaN si no se sabe). */
  au: Float32Array
  /** Jugadores (solo en las muestras con escaneo completo): centro, cuántos y a cada lado. */
  pu: Float32Array
  count: Uint8Array
  left: Uint8Array
  right: Uint8Array
  hasPlayers: Uint8Array
}

export function frameStats(merged: AnalysisData, action: ActionResult, h: H): FrameStats {
  const n = action.targets.length
  const W = merged.width
  const Hh = merged.height
  const s: FrameStats = {
    au: new Float32Array(n).fill(NaN),
    pu: new Float32Array(n).fill(NaN),
    count: new Uint8Array(n),
    left: new Uint8Array(n),
    right: new Uint8Array(n),
    hasPlayers: new Uint8Array(n),
  }
  for (let i = 0; i < n; i++) {
    const t = action.targets[i]
    if (t.src !== 'none') s.au[i] = toCourt(h, t.x / W, t.y / Hh)[0]
    const p = merged.players?.[i]
    if (!p) continue
    s.hasPlayers[i] = 1
    const us: number[] = []
    for (let k = 0; k + 2 < p.length; k += 3) {
      const [u, v] = toCourt(h, p[k] / W, p[k + 1] / Hh)
      if (u > -0.03 && u < 1.03 && v > -0.05 && v < 1.1) us.push(u)
    }
    s.count[i] = Math.min(255, us.length)
    s.left[i] = us.filter((u) => u < 0.47).length
    s.right[i] = us.filter((u) => u > 0.53).length
    if (us.length) s.pu[i] = us.reduce((a, b) => a + b, 0) / us.length
  }
  // La jugada se suaviza 1 s para que un salto suelto no cuente como ocasión.
  const win = Math.max(1, Math.round(merged.sampleFps / 2))
  const sm = new Float32Array(n).fill(NaN)
  for (let i = 0; i < n; i++) {
    let sum = 0
    let c = 0
    for (let j = Math.max(0, i - win); j <= Math.min(n - 1, i + win); j++) if (!Number.isNaN(s.au[j])) (sum += s.au[j]), c++
    if (c) sm[i] = sum / c
  }
  s.au = sm
  return s
}

/** ¿Hay un saque de centro empezando en la muestra i? Devuelve el instante (muestra) o -1. */
function findKickoff(s: FrameStats, fps: number, from: number, to: number, p: HighlightParams): number {
  const hold = Math.max(2, Math.round(p.kickoffHoldS * fps))
  for (let i = Math.max(0, from); i < Math.min(s.au.length - hold, to); i++) {
    let ok = 0
    let seen = 0
    let cuMin = Infinity
    let cuMax = -Infinity
    for (let j = i; j < i + hold; j++) {
      if (!s.hasPlayers[j]) continue
      seen++
      const centred = Math.abs(s.pu[j] - 0.5) < 0.1
      const spread = s.left[j] >= 2 && s.right[j] >= 2 && s.count[j] >= 5
      const action = Number.isNaN(s.au[j]) || Math.abs(s.au[j] - 0.5) < 0.15
      if (centred && spread && action) ok++
      if (!Number.isNaN(s.pu[j])) (cuMin = Math.min(cuMin, s.pu[j])), (cuMax = Math.max(cuMax, s.pu[j]))
    }
    // Colocados y quietos: el centro de los jugadores apenas se mueve mientras esperan el saque.
    if (seen >= 2 && ok / seen >= 0.75 && cuMax - cuMin < 0.06) return i
  }
  return -1
}

export function findMoments(
  merged: AnalysisData,
  action: ActionResult,
  court: Court | undefined,
  goalsFirst: boolean,
  loudness?: { step: number; db: number[] },
  p: HighlightParams = DEFAULT_HIGHLIGHTS,
): Moment[] {
  if (!court || court.length !== 4) return []
  const h = courtHomography(court, goalsFirst)
  if (!h) return []
  const fps = merged.sampleFps
  const s = frameStats(merged, action, h)
  const loud6 = loudness?.db.length ? { step: loudness.step, db: sustained(loudness.db, loudness.step) } : undefined
  const n = s.au.length

  // 1) Tramos de peligro: la jugada cerca de una portería.
  type Seg = { a: number; b: number; side: 1 | 2; peak: number }
  const segs: Seg[] = []
  let cur: Seg | null = null
  const gap = Math.round(2 * fps)
  for (let i = 0; i < n; i++) {
    const u = s.au[i]
    const side = Number.isNaN(u) ? null : u < p.dangerZone ? 1 : u > 1 - p.dangerZone ? 2 : null
    if (side) {
      if (cur && cur.side === side && i - cur.b <= gap) {
        cur.b = i
        const deeper = side === 1 ? u < s.au[cur.peak] : u > s.au[cur.peak]
        if (deeper) cur.peak = i
      } else {
        if (cur) segs.push(cur)
        cur = { a: i, b: i, side, peak: i }
      }
    }
  }
  if (cur) segs.push(cur)
  const dangers = segs.filter((g) => (g.b - g.a + 1) / fps >= p.minDangerS)

  // 2) Gol probable: tras la ocasión, saque de centro (sin otra ocasión larga entre medias).
  const moments: Moment[] = []
  dangers.forEach((g, k) => {
    const end = g.b / fps
    const next = dangers[k + 1]
    const limit = Math.min(g.b + p.kickoffMaxS * fps, next ? next.a : n)
    const ko = findKickoff(s, fps, g.b + Math.round(p.kickoffMinS * fps), limit, p)
    const shot = g.peak / fps
    const audio = loud6 ? loudnessPeak(loud6.db, loud6.step, shot - 2, end + 8) : null
    const loud = audio != null && audio > p.shoutDb
    const roar = audio != null && audio > p.roarDb
    const len = (g.b - g.a + 1) / fps
    // Gol: saque de centro después, o un grito muy fuerte (en un pabellón, un gol es lo que más se oye).
    const isGoal = ko >= 0 || roar
    // Lo cerca de la portería que llegó (0 = borde de la zona de peligro, 1 = en la línea de gol).
    const pu = s.au[g.peak]
    const depth = Math.max(0, Math.min(1, g.side === 1 ? 1 - pu / p.dangerZone : (pu - (1 - p.dangerZone)) / p.dangerZone))
    const score = (ko >= 0 ? 0.6 : roar ? 0.5 : 0.2) + (loud ? 0.25 : 0) + 0.1 * depth
    const shout = roar ? ', con un grito muy fuerte del público' : loud ? ', con grito del público' : ''
    const why =
      ko >= 0
        ? `Llegada a portería y saque de centro ${Math.round(ko / fps - end)} s después${shout}`
        : `Llegada a portería (${Math.round(len)} s)${shout}`
    moments.push({
      id: `${isGoal ? 'g' : 'o'}${Math.round(shot * 10)}`,
      kind: isGoal ? 'gol' : 'ocasion',
      t: shot,
      // Clip de unos 20 s como mucho, centrado en el momento más cerca de la portería.
      from: Math.max(0, shot - (isGoal ? 12 : 10), Math.min(g.a / fps - 3, shot - 7)),
      to: Math.min(n / fps, shot + (isGoal ? 8 : 6), Math.max(end, shot) + 3),
      side: g.side,
      score,
      why,
    })
  })
  // 3) Gritos muy fuertes sin ocasión detectada cerca (la jugada en el fondo a veces se pierde).
  if (loud6) {
    const st = loud6.step
    const db = loud6.db
    const win = Math.round(60 / st)
    for (let i = 0; i < db.length; i++) {
      const base = median(db.slice(Math.max(0, i - win), Math.min(db.length, i + win)))
      const rise = db[i] - base
      if (rise < p.roarDb) continue
      // Máximo local en ±10 s.
      const lo = Math.max(0, i - Math.round(10 / st))
      const hi = Math.min(db.length - 1, i + Math.round(10 / st))
      let isMax = true
      for (let j = lo; j <= hi && isMax; j++) if (db[j] > db[i]) isMax = false
      if (!isMax) continue
      const ts = i * st
      if (moments.some((m) => ts >= m.from - 4 && ts <= m.to + 8)) continue
      moments.push({
        id: `a${Math.round(ts * 10)}`,
        kind: 'ocasion',
        // La jugada fue justo antes del grito.
        t: Math.max(0, ts - 2),
        from: Math.max(0, ts - 12),
        to: ts + 3,
        side: null,
        score: 0.4 + Math.min(0.3, (rise - p.roarDb) / 20),
        why: `Grito muy fuerte del público (+${Math.round(rise)} dB)`,
      })
    }
  }
  // No se enseñan todas las llegadas: serían demasiadas. Siempre los goles y las ocasiones con
  // grito; del resto, las más claras (más o menos una cada 2 minutos de partido).
  const keep = new Set(moments.filter((m) => m.kind === 'gol' || m.score >= 0.4).map((m) => m.id))
  const rest = moments.filter((m) => !keep.has(m.id)).sort((a, b) => b.score - a.score)
  rest.slice(0, Math.round(n / fps / 120)).forEach((m) => keep.add(m.id))
  return moments.filter((m) => keep.has(m.id)).sort((a, b) => a.t - b.t)
}

/** Une los tramos que se pisan (para el vídeo resumen). */
export function mergeRanges(ranges: { from: number; to: number }[]): { from: number; to: number }[] {
  const s = [...ranges].sort((a, b) => a.from - b.from)
  const out: { from: number; to: number }[] = []
  for (const r of s) {
    const last = out[out.length - 1]
    if (last && r.from <= last.to + 0.5) last.to = Math.max(last.to, r.to)
    else out.push({ ...r })
  }
  return out
}
