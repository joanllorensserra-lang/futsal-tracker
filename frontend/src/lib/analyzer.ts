// Análisis del partido en el propio móvil: recorre el vídeo, detecta el balón y guarda el
// resultado poco a poco (si se interrumpe, se continúa donde se quedó).
//
// Para ir rápido no se buscan balones en todo el fotograma cada vez: si en la muestra anterior
// se vio el balón, se mira solo una tesela alrededor; si ahí no está, se analiza todo.

import { BallDetector, DEFAULT_MODEL_URL, tileAround, tileGrid, type FrameDetections, type Tile } from './detector'
import { Background } from './background'
import { ballProfile, rescoreBalls } from './ballprofile'
import { camKey, store, type AnalysisData, type AnalysisSummary, type MatchMeta, type Quality } from './store'
import type { Detection } from './tracker'

export interface AnalyzeProgress {
  progress: number
  done: number
  total: number
  backend: string
  etaS: number | null
  /** ms medios por muestra: saltar en el vídeo / IA */
  msSeek: number
  msDetect: number
}

const ANALYSIS_WIDTH: Record<Quality, number> = { normal: 1280, alta: 1920 }

export async function loadDetector(): Promise<BallDetector> {
  const custom = await store.getKV<{ name: string; data: ArrayBuffer }>('custom-model')
  if (custom) return BallDetector.load(custom)
  return BallDetector.load({ name: 'yolo11n (genérico)', data: DEFAULT_MODEL_URL })
}

function waitFor(el: HTMLMediaElement, event: string, timeoutMs = 15000): Promise<void> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => {
      cleanup()
      reject(new Error(`El vídeo no responde (${event})`))
    }, timeoutMs)
    const ok = () => {
      cleanup()
      resolve()
    }
    const fail = () => {
      cleanup()
      reject(new Error('No se puede leer el vídeo'))
    }
    const cleanup = () => {
      clearTimeout(t)
      el.removeEventListener(event, ok)
      el.removeEventListener('error', fail)
    }
    el.addEventListener(event, ok, { once: true })
    el.addEventListener('error', fail, { once: true })
  })
}

/** Abre el vídeo en un elemento oculto listo para saltar a cualquier instante. */
export async function openVideo(blob: Blob): Promise<{ video: HTMLVideoElement; url: string; duration: number }> {
  const url = URL.createObjectURL(blob)
  const video = document.createElement('video')
  video.muted = true
  video.playsInline = true
  video.preload = 'auto'
  video.src = url
  await waitFor(video, 'loadedmetadata')
  let duration = video.duration
  // Los vídeos grabados en trozos a veces no indican la duración hasta llegar al final.
  if (!Number.isFinite(duration)) {
    video.currentTime = 1e7
    await waitFor(video, 'seeked').catch(() => undefined)
    duration = video.duration
    video.currentTime = 0
  }
  // En iOS hay que "despertar" el decodificador para poder copiar fotogramas.
  await video.play().catch(() => undefined)
  video.pause()
  return { video, url, duration }
}

async function seek(video: HTMLVideoElement, t: number) {
  if (Math.abs(video.currentTime - t) < 1e-3) return
  const p = waitFor(video, 'seeked')
  video.currentTime = t
  await p
}

export class MatchAnalyzer {
  private cancelled = false

  private key: string

  constructor(
    private match: MatchMeta,
    private onProgress: (p: AnalyzeProgress) => void,
    private cam: 'main' | 'second' = 'main',
  ) {
    this.key = camKey(match.id, cam)
  }

  cancel() {
    this.cancelled = true
  }

  async run(opts: { sampleFps: number; quality: Quality }): Promise<AnalysisData> {
    const blob = await store.getVideo(this.match, this.cam)
    const { video, url, duration } = await openVideo(blob)
    const detector = await loadDetector()
    // Con foto del balón: candidatos más dudosos de la IA, filtrados por el color del balón.
    const profile = await ballProfile.get()
    const modelName = profile ? `${detector.modelName}+foto-${profile.createdAt}` : detector.modelName
    try {
      if (!Number.isFinite(duration) || duration <= 0) throw new Error('No se sabe la duración del vídeo')
      const vw = video.videoWidth
      const vh = video.videoHeight
      const scale = Math.min(1, ANALYSIS_WIDTH[opts.quality] / Math.max(vw, vh))
      const width = Math.round(vw * scale)
      const height = Math.round(vh * scale)
      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      const ctx = canvas.getContext('2d', { willReadFrequently: true })!
      const grid = tileGrid(width, height)
      // Fondo (lo que no se mueve): descarta marcas del suelo, focos o reflejos que parecen el balón.
      const background = new Background(width, height)
      const total = Math.floor(duration * opts.sampleFps)

      // Continuar un análisis a medias si es compatible.
      const prev = await store.getAnalysis(this.key)
      const data: AnalysisData =
        prev && prev.sampleFps === opts.sampleFps && prev.width === width && prev.quality === opts.quality && prev.model === modelName
          ? prev
            : { id: this.key, sampleFps: opts.sampleFps, width, height, quality: opts.quality, model: modelName, detections: [], players: [] }
      data.players ??= []
      data.detections.length = Math.min(data.detections.length, total)
      data.players.length = data.detections.length

      await this.setSummary({ status: 'running', progress: data.detections.length / total, sampleFps: opts.sampleFps, model: modelName })

      let last: Detection | null = null
      let lastAge = 99
      const started = performance.now()
      const startIndex = data.detections.length
      let lastSave = performance.now()
      let tSeek = 0
      let tDetect = 0
      let measured = 0
      const lostStride = Math.max(1, Math.round(opts.sampleFps / 2))

      for (let i = data.detections.length; i < total; i++) {
        if (this.cancelled) break
        const tracking = !!last && lastAge <= 2
        // Con el balón perdido se busca en toda la pista solo ~2 veces por segundo (es lo más caro).
        if (!tracking && i % lostStride !== 0) {
          lastAge++
          data.detections[i] = null
          data.players[i] = null
        } else {
          const t0 = performance.now()
          await seek(video, (i + 0.5) / opts.sampleFps)
          ctx.drawImage(video, 0, 0, width, height)
          background.update(canvas)
          const t1 = performance.now()

          data.players[i] = null
          let dets: Detection[] = []
          const ballConf = profile ? { conf: 0.05 } : {}
          const pick = (b: Detection[]) => {
            const moving = b.filter((d) => !background.isBackground(d))
            return profile ? rescoreBalls(moving, ctx, profile) : moving
          }
          if (tracking && last) dets = pick((await detector.detect(ctx, [tileAround(last.x, last.y, width, height)], ballConf)).balls)
          if (!dets.length) {
            const full = await this.detectGrid(detector, ctx, grid, ballConf)
            dets = pick(full.balls)
            // Jugadores: posición de los pies (centro abajo de la caja), para seguir la jugada.
            data.players[i] = full.persons.flatMap((p) => [Math.round(p.x), Math.round(p.y + p.h / 2), Math.round(p.h)])
          }
          if (dets.length) {
            last = dets.reduce((a, b) => (b.conf > a.conf ? b : a))
            lastAge = 0
          } else {
            lastAge++
          }
          tSeek += t1 - t0
          tDetect += performance.now() - t1
          measured++
          data.detections[i] = dets.flatMap((d) => [d.x, d.y, d.w, d.h, d.conf].map((v) => Math.round(v * 1000) / 1000))
        }

        const doneNow = i + 1 - startIndex
        const elapsed = (performance.now() - started) / 1000
        this.onProgress({
          progress: (i + 1) / total,
          done: i + 1,
          total,
          backend: detector.backend === 'webgpu' ? 'GPU' : 'CPU',
          etaS: doneNow > 5 ? (elapsed / doneNow) * (total - i - 1) : null,
          msSeek: tSeek / Math.max(1, measured),
          msDetect: tDetect / Math.max(1, measured),
        })
        if (performance.now() - lastSave > 5000) {
          await this.save(data, (i + 1) / total, 'running')
          lastSave = performance.now()
        }
      }

      const complete = data.detections.length >= total
      await this.save(data, data.detections.length / total, complete ? 'done' : 'paused', (performance.now() - started) / 1000)
      return data
    } finally {
      detector.release()
      video.removeAttribute('src')
      video.load()
      URL.revokeObjectURL(url)
    }
  }

  private async detectGrid(detector: BallDetector, ctx: CanvasRenderingContext2D, grid: Tile[], opts: { conf?: number } = {}) {
    // Las teselas del mismo tamaño van en un lote (normalmente todas).
    const groups = new Map<string, Tile[]>()
    for (const t of grid) {
      const k = `${t.w}x${t.h}`
      groups.set(k, [...(groups.get(k) ?? []), t])
    }
    const out: FrameDetections = { balls: [], persons: [] }
    for (const tiles of groups.values()) {
      const r = await detector.detect(ctx, tiles, opts)
      out.balls.push(...r.balls)
      out.persons.push(...r.persons)
    }
    // Las teselas se solapan: una persona en el borde puede salir dos veces.
    out.persons = out.persons.filter((p, i) => !out.persons.some((q, j) => j < i && Math.hypot(p.x - q.x, p.y - q.y) < Math.max(8, p.h * 0.3)))
    return out
  }

  private async save(data: AnalysisData, progress: number, status: 'running' | 'paused' | 'done', seconds?: number) {
    await store.saveAnalysis(data)
    await this.setSummary({ status, progress, sampleFps: data.sampleFps, model: data.model, ...(seconds ? { seconds } : {}) })
  }

  private async setSummary(s: AnalysisSummary) {
    const m = await store.getMatch(this.match.id)
    if (!m) return
    if (this.cam === 'main') await store.saveMatch({ ...m, analysis: { ...m.analysis, ...s } })
    else if (m.second) await store.saveMatch({ ...m, second: { ...m.second, analysis: { ...m.second.analysis, ...s } } })
  }
}
