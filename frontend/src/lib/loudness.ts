// Ruido ambiente del partido (dB cada medio segundo). Los goles suelen ir con un grito del
// público y del banquillo, así que sirve para dar más confianza a los goles detectados.

export const LOUD_STEP = 0.5

type AC = typeof AudioContext
const AudioCtx = (): AC => window.AudioContext ?? (window as unknown as { webkitAudioContext: AC }).webkitAudioContext

function rmsDb(an: AnalyserNode, buf: Float32Array): number {
  an.getFloatTimeDomainData(buf)
  let s = 0
  for (let i = 0; i < buf.length; i++) s += buf[i] * buf[i]
  return 10 * Math.log10(s / buf.length + 1e-10)
}

/** Rellena los huecos (medias sin medida) con el valor anterior. */
function fill(db: number[]): number[] {
  let last = NaN
  const out = db.map((v) => (Number.isFinite(v) ? (last = v) : last))
  const first = out.find((v) => Number.isFinite(v)) ?? -60
  return out.map((v) => (Number.isFinite(v) ? Math.round(v * 10) / 10 : first))
}

/** Mientras se graba: mide el micrófono. Hay que crearlo dentro del toque en "Grabar". */
export class LiveLoudness {
  private ctx: AudioContext
  private timer = 0
  private sums: number[] = []
  private counts: number[] = []
  private t0 = 0

  constructor(stream: MediaStream) {
    this.ctx = new (AudioCtx())()
    const an = this.ctx.createAnalyser()
    an.fftSize = 2048
    this.ctx.createMediaStreamSource(stream).connect(an)
    const buf = new Float32Array(an.fftSize)
    void this.ctx.resume()
    this.t0 = performance.now()
    this.timer = window.setInterval(() => {
      const i = Math.floor((performance.now() - this.t0) / 1000 / LOUD_STEP)
      this.sums[i] = (this.sums[i] ?? 0) + rmsDb(an, buf)
      this.counts[i] = (this.counts[i] ?? 0) + 1
    }, 100)
  }

  get db(): number[] {
    return fill(Array.from({ length: this.sums.length }, (_, i) => (this.counts[i] ? this.sums[i] / this.counts[i] : NaN)))
  }

  stop() {
    clearInterval(this.timer)
    void this.ctx.close().catch(() => undefined)
  }
}

/**
 * Para un vídeo ya grabado o importado: reproduce solo el audio, acelerado y sin que se oiga, y
 * lo mide. Tiene que empezar dentro de un toque del usuario (los navegadores lo exigen).
 */
export class FileLoudness {
  private ctx: AudioContext
  private audio: HTMLAudioElement
  private stopped = false
  readonly done: Promise<number[] | null>

  constructor(blob: Blob, onProgress?: (f: number) => void, rate = 3) {
    const ctx = new (AudioCtx())()
    this.ctx = ctx
    const audio = new Audio()
    this.audio = audio
    audio.src = URL.createObjectURL(blob)
    audio.preload = 'auto'
    audio.playbackRate = rate
    audio.defaultPlaybackRate = rate
    ;(audio as HTMLAudioElement & { preservesPitch?: boolean }).preservesPitch = false
    const an = this.ctx.createAnalyser()
    an.fftSize = 4096
    // Sin conectar a la salida: se analiza pero no suena.
    this.ctx.createMediaElementSource(audio).connect(an)
    const buf = new Float32Array(an.fftSize)
    void this.ctx.resume()
    const playing = audio.play()

    this.done = (async () => {
      const sums: number[] = []
      const counts: number[] = []
      try {
        await playing
        await new Promise<void>((resolve) => {
          const timer = window.setInterval(() => {
            if (this.stopped) {
              clearInterval(timer)
              return resolve()
            }
            const i = Math.floor(audio.currentTime / LOUD_STEP)
            sums[i] = (sums[i] ?? 0) + rmsDb(an, buf)
            counts[i] = (counts[i] ?? 0) + 1
            if (Number.isFinite(audio.duration)) onProgress?.(audio.currentTime / audio.duration)
          }, 40)
          audio.addEventListener('ended', () => {
            clearInterval(timer)
            resolve()
          })
          audio.addEventListener('error', () => {
            clearInterval(timer)
            resolve()
          })
        })
        if (this.stopped || !sums.length) return null
        const db = fill(Array.from({ length: sums.length }, (_, i) => (counts[i] ? sums[i] / counts[i] : NaN)))
        // Si todo es silencio (el navegador no dejó oírlo), no sirve.
        return Math.max(...db) - Math.min(...db) < 3 ? null : db
      } catch {
        return null
      } finally {
        audio.pause()
        URL.revokeObjectURL(audio.src)
        void ctx.close().catch(() => undefined)
      }
    })()
  }

  stop() {
    this.stopped = true
    this.audio.pause()
  }
}
