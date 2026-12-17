// Detección del balón con YOLO dentro del propio móvil (ONNX Runtime Web).
//
// - Usa la GPU del móvil (WebGPU) si el navegador la ofrece; si no, la CPU con WebAssembly.
// - Modelo por defecto: YOLO11n de COCO (clase 32, "sports ball"). Se puede cargar un modelo
//   propio entrenado con fotogramas de tus partidos (Ajustes), que acierta mucho más.
// - El balón ocupa muy pocos píxeles en un plano de toda la pista, así que el fotograma se
//   divide en teselas de 640 px que se analizan a resolución completa (en un solo lote).

import * as ort from 'onnxruntime-web'
import wasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.jsep.wasm?url'
import type { Detection } from './tracker'

export const DEFAULT_MODEL_URL = `${import.meta.env.BASE_URL}models/yolo11n.onnx`
const TILE = 640
const OVERLAP = 64
const PERSON_CONF = 0.35

export interface FrameDetections {
  balls: Detection[]
  /** Personas (jugadores, público...): sirven para seguir la jugada cuando no se ve el balón. */
  persons: Detection[]
}

ort.env.wasm.wasmPaths = { wasm: wasmUrl }
ort.env.wasm.numThreads = globalThis.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 2) : 1

export interface Tile {
  x0: number
  y0: number
  w: number
  h: number
}

/** Teselas que cubren un fotograma de `width`×`height` (solapadas para no perder un balón en el borde). */
export function tileGrid(width: number, height: number): Tile[] {
  const axis = (len: number, size: number) => {
    if (len <= size) return [{ start: 0, size: len }]
    const n = Math.ceil((len - OVERLAP) / (size - OVERLAP))
    const step = (len - size) / (n - 1)
    return Array.from({ length: n }, (_, i) => ({ start: Math.round(i * step), size }))
  }
  // Si el fotograma es poco alto, una sola fila con toda la altura (el modelo acepta tamaños variables).
  const rows = height <= 768 ? [{ start: 0, size: height }] : axis(height, TILE)
  const cols = axis(width, TILE)
  return rows.flatMap((r) => cols.map((c) => ({ x0: c.start, y0: r.start, w: c.size, h: r.size })))
}

/** Tesela de TILE×TILE centrada en (x, y), dentro del fotograma. */
export function tileAround(x: number, y: number, width: number, height: number): Tile {
  const w = Math.min(TILE, width)
  const h = Math.min(TILE, height)
  const x0 = Math.round(Math.min(Math.max(x - w / 2, 0), width - w))
  const y0 = Math.round(Math.min(Math.max(y - h / 2, 0), height - h))
  return { x0, y0, w, h }
}

function nms(dets: Detection[], iouThr = 0.4): Detection[] {
  const sorted = [...dets].sort((a, b) => b.conf - a.conf)
  const keep: Detection[] = []
  for (const d of sorted) {
    const overlaps = keep.some((k) => {
      const ix = Math.max(0, Math.min(d.x + d.w / 2, k.x + k.w / 2) - Math.max(d.x - d.w / 2, k.x - k.w / 2))
      const iy = Math.max(0, Math.min(d.y + d.h / 2, k.y + k.h / 2) - Math.max(d.y - d.h / 2, k.y - k.h / 2))
      const inter = ix * iy
      const union = d.w * d.h + k.w * k.h - inter
      return union > 0 && inter / union > iouThr
    })
    if (!overlaps) keep.push(d)
  }
  return keep
}

export class BallDetector {
  private constructor(
    private session: ort.InferenceSession,
    readonly backend: 'webgpu' | 'wasm',
    readonly modelName: string,
    private conf: number,
  ) {}

  static async load(model: { name: string; data: ArrayBuffer | string }, conf = 0.15): Promise<BallDetector> {
    const bytes = typeof model.data === 'string' ? await fetchModel(model.data) : new Uint8Array(model.data)
    const cpu = await ort.InferenceSession.create(bytes.slice(), { executionProviders: ['wasm'], graphOptimizationLevel: 'all' })
    const hasWebGPU = 'gpu' in navigator && !!(await (navigator as Navigator & { gpu: { requestAdapter(): Promise<unknown> } }).gpu.requestAdapter().catch(() => null))
    if (hasWebGPU) {
      // La GPU no siempre es más rápida (depende del móvil y del navegador): se miden las dos.
      try {
        const gpu = await ort.InferenceSession.create(bytes, { executionProviders: ['webgpu'] })
        const [tGpu, tCpu] = [await benchmark(gpu), await benchmark(cpu)]
        if (tGpu < tCpu) {
          void cpu.release()
          return new BallDetector(gpu, 'webgpu', model.name, conf)
        }
        void gpu.release()
      } catch (e) {
        console.warn('WebGPU no disponible, se usa la CPU', e)
      }
    }
    return new BallDetector(cpu, 'wasm', model.name, conf)
  }

  /**
   * Detecta balones (y personas) en las teselas indicadas de la imagen del lienzo `ctx` (coordenadas del lienzo).
   * Todas las teselas de una llamada deben tener el mismo tamaño (se analizan en un lote).
   */
  async detect(ctx: CanvasRenderingContext2D, tiles: Tile[], opts: { conf?: number; anySize?: boolean } = {}): Promise<FrameDetections> {
    if (!tiles.length) return { balls: [], persons: [] }
    const tw = Math.ceil(tiles[0].w / 32) * 32
    const th = Math.ceil(tiles[0].h / 32) * 32
    const plane = tw * th
    const input = new Float32Array(tiles.length * 3 * plane).fill(114 / 255)
    tiles.forEach((t, b) => {
      const px = ctx.getImageData(t.x0, t.y0, t.w, t.h).data
      const base = b * 3 * plane
      for (let y = 0; y < t.h; y++) {
        for (let x = 0; x < t.w; x++) {
          const si = (y * t.w + x) * 4
          const di = y * tw + x
          input[base + di] = px[si] / 255
          input[base + plane + di] = px[si + 1] / 255
          input[base + 2 * plane + di] = px[si + 2] / 255
        }
      }
    })
    const feeds = { [this.session.inputNames[0]]: new ort.Tensor('float32', input, [tiles.length, 3, th, tw]) }
    const results = await this.session.run(feeds)
    const out = results[this.session.outputNames[0]]
    const [, channels, anchors] = out.dims as number[]
    const data = out.data as Float32Array
    const nc = channels - 4
    // COCO (80 clases): "sports ball" es la 32 y "person" la 0. Modelo propio: todas sus clases son balón.
    const coco = nc === 80
    const classes = coco ? [32] : Array.from({ length: nc }, (_, i) => i)
    const maxSide = 0.08 * Math.max(ctx.canvas.width, ctx.canvas.height)
    const balls: Detection[] = []
    const persons: Detection[] = []
    tiles.forEach((t, b) => {
      const base = b * channels * anchors
      for (let a = 0; a < anchors; a++) {
        const x = data[base + a] + t.x0
        const y = data[base + anchors + a] + t.y0
        if (x - t.x0 > t.w || y - t.y0 > t.h) continue // en el relleno
        const w = data[base + 2 * anchors + a]
        const h = data[base + 3 * anchors + a]
        if (coco) {
          const p = data[base + 4 * anchors + a]
          if (p >= PERSON_CONF) persons.push({ x, y, w, h, conf: p })
        }
        let score = 0
        for (const c of classes) score = Math.max(score, data[base + (4 + c) * anchors + a])
        if (score < (opts.conf ?? this.conf)) continue
        // Un balón es pequeño y más o menos redondo (salvo en una foto del balón de cerca).
        if (!opts.anySize && (w > maxSide || h > maxSide)) continue
        const ratio = w / Math.max(h, 1e-6)
        if (ratio < 0.4 || ratio > 2.5) continue
        balls.push({ x, y, w, h, conf: score })
      }
    })
    out.dispose?.()
    return { balls: nms(balls), persons: nms(persons, 0.5) }
  }

  release() {
    void this.session.release().catch(() => undefined)
  }
}

/** ms de una inferencia de 640×640 (tras una de calentamiento). */
async function benchmark(s: ort.InferenceSession): Promise<number> {
  const x = new ort.Tensor('float32', new Float32Array(3 * TILE * TILE).fill(0.45), [1, 3, TILE, TILE])
  const once = async () => {
    const t0 = performance.now()
    const r = await s.run({ [s.inputNames[0]]: x })
    await r[s.outputNames[0]].getData()
    return performance.now() - t0
  }
  await once()
  return Math.min(await once(), await once())
}

async function fetchModel(url: string): Promise<Uint8Array> {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`No se pudo descargar el modelo de IA (${res.status})`)
  return new Uint8Array(await res.arrayBuffer())
}
