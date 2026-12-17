// Dónde está la jugada en cada momento: el balón si se ve; si no, el centro de los jugadores
// que están dentro de la pista (es lo que hacen las cámaras automáticas cuando pierden el balón).

import type { AnalysisData } from './store'
import { trackBall, unpack, type Detection, type TrackPoint } from './tracker'

export type Court = [number, number][] // esquinas normalizadas 0..1

export interface Target {
  x: number
  y: number
  src: 'ball' | 'players' | 'none'
}

export interface ActionResult {
  points: TrackPoint[] // trayectoria del balón
  targets: Target[]
  ballCoverage: number
  actionCoverage: number // balón o jugadores
  width: number // tamaño de la imagen (o panorámica) en la que están las coordenadas
  height: number
  fps: number
}

function inside(poly: [number, number][], x: number, y: number): boolean {
  let c = false
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i]
    const [xj, yj] = poly[j]
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c
  }
  return c
}

/** Agranda el polígono alrededor de su centro (y hacia arriba, para balones en el aire). */
function expand(poly: [number, number][], f: number, up = 0): [number, number][] {
  const cx = poly.reduce((s, p) => s + p[0], 0) / poly.length
  const cy = poly.reduce((s, p) => s + p[1], 0) / poly.length
  const minY = Math.min(...poly.map((p) => p[1]))
  const maxY = Math.max(...poly.map((p) => p[1]))
  return poly.map(([x, y]) => [cx + (x - cx) * f, cy + (y - cy) * f - (y < cy ? up * (maxY - minY) : 0)])
}

export function computeAction(a: AnalysisData, court: Court | undefined): ActionResult {
  const W = a.width
  const H = a.height
  const poly = court && court.length >= 3 ? court.map(([x, y]) => [x * W, y * H] as [number, number]) : null
  const ballArea = poly ? expand(poly, 1.08, 0.35) : null
  const playerArea = poly ? expand(poly, 1.04) : null

  // 1) Balón: solo detecciones sobre la pista (o en el aire encima de ella).
  const dets = a.detections.map((flat) => {
    const d = unpack(flat)
    return d && ballArea ? d.filter((b: Detection) => inside(ballArea, b.x, b.y)) : d
  })
  const points = trackBall(dets, W, H, a.sampleFps)

  // 2) Jugadores en pista: centro (media recortada) de sus pies, subido medio cuerpo.
  const players: (Target | null)[] = (a.players ?? []).map((flat) => {
    if (!flat) return null
    const ps: { x: number; y: number; h: number }[] = []
    for (let i = 0; i + 2 < flat.length; i += 3) {
      const p = { x: flat[i], y: flat[i + 1], h: flat[i + 2] }
      if (!playerArea || inside(playerArea, p.x, p.y)) ps.push(p)
    }
    if (ps.length < 2) return null
    const trim = (vals: number[]) => {
      const s = [...vals].sort((x, y) => x - y)
      const k = s.length >= 6 ? Math.floor(s.length * 0.15) : 0
      const kept = s.slice(k, s.length - k)
      return kept.reduce((acc, v) => acc + v, 0) / kept.length
    }
    return { x: trim(ps.map((p) => p.x)), y: trim(ps.map((p) => p.y - p.h / 2)), src: 'players' }
  })

  // Los jugadores solo se miran ~2 veces por segundo: se mantiene el último valor un rato.
  const holdPlayers = Math.round(a.sampleFps * 1.5)
  let lastPlayers: Target | null = null
  let age = 999
  const targets: Target[] = points.map((pt, i) => {
    const pl = players[i]
    if (pl) {
      lastPlayers = pl
      age = 0
    } else age++
    if (pt.state !== 'lost') return { x: pt.x, y: pt.y, src: 'ball' }
    if (lastPlayers && age <= holdPlayers) return { ...lastPlayers }
    return { x: W / 2, y: H / 2, src: 'none' }
  })

  const n = Math.max(1, targets.length)
  return {
    points,
    targets,
    ballCoverage: targets.filter((t) => t.src === 'ball').length / n,
    actionCoverage: targets.filter((t) => t.src !== 'none').length / n,
    width: W,
    height: H,
    fps: a.sampleFps,
  }
}
