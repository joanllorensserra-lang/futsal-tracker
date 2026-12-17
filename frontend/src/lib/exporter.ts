// Exporta el vídeo con la cámara que sigue el balón, dentro del móvil.
//
// Se reproduce el vídeo original y cada fotograma se recorta y se dibuja en un lienzo que se
// graba con MediaRecorder (el audio original va incluido). Tarda lo mismo que dura el tramo.

import { cropAt, type CameraPath } from './camera'
import { drawPano, syncSecond, type PanoLayout } from './pano'

export interface ExportOptions {
  from: number
  to: number
  outHeight: number // 720 o 1080
  onProgress: (frac: number) => void
}

export class FollowExporter {
  private stopped = false
  private video: HTMLVideoElement | null = null

  constructor(
    private source: Blob,
    private path: CameraPath,
    private layout: PanoLayout,
    private secondSource: Blob | null = null,
  ) {}

  stop() {
    this.stopped = true
    this.video?.pause()
  }

  async run(o: ExportOptions): Promise<Blob> {
    const makeVideo = (blob: Blob) => {
      const v = document.createElement('video')
      v.playsInline = true
      v.preload = 'auto'
      v.src = URL.createObjectURL(blob)
      // El elemento tiene que estar en la página para que iOS lo reproduzca de forma fiable.
      Object.assign(v.style, { position: 'fixed', width: '2px', height: '2px', opacity: '0', pointerEvents: 'none', left: '0', top: '0' })
      document.body.appendChild(v)
      return v
    }
    const video = makeVideo(this.source)
    const url = video.src
    this.video = video
    const second = this.layout.two && this.secondSource ? makeVideo(this.secondSource) : null
    if (second) second.muted = true

    const outH = o.outHeight
    const outW = Math.round((outH * 16) / 9 / 2) * 2
    const canvas = document.createElement('canvas')
    canvas.width = outW
    canvas.height = outH
    const ctx = canvas.getContext('2d')!

    let audioCtx: AudioContext | null = null
    try {
      await new Promise<void>((resolve, reject) => {
        video.addEventListener('loadedmetadata', () => resolve(), { once: true })
        video.addEventListener('error', () => reject(new Error('No se puede leer el vídeo')), { once: true })
      })
      const stream = canvas.captureStream(30)
      // Audio original: Web Audio -> pista de audio del vídeo exportado (sin sonar por el altavoz).
      try {
        const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
        audioCtx = new AC()
        const src = audioCtx.createMediaElementSource(video)
        const dest = audioCtx.createMediaStreamDestination()
        src.connect(dest)
        dest.stream.getAudioTracks().forEach((t) => stream.addTrack(t))
        await audioCtx.resume()
      } catch {
        video.muted = true // sin audio si el navegador no lo permite
      }

      const mime = ['video/mp4;codecs=avc1,mp4a.40.2', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm'].find((m) =>
        MediaRecorder.isTypeSupported(m),
      )
      const recorder = new MediaRecorder(stream, { ...(mime ? { mimeType: mime } : {}), videoBitsPerSecond: outH >= 1080 ? 8_000_000 : 5_000_000 })
      const parts: Blob[] = []
      recorder.ondataavailable = (e) => e.data.size && parts.push(e.data)

      video.currentTime = o.from
      await new Promise((r) => video.addEventListener('seeked', r, { once: true }))
      if (second) {
        await new Promise((r) => (second.readyState >= 1 ? r(null) : second.addEventListener('loadedmetadata', r, { once: true })))
        second.currentTime = Math.max(0, o.from - this.layout.offset)
        await new Promise((r) => second.addEventListener('seeked', r, { once: true }))
      }

      const draw = () => {
        const t = video.currentTime
        if (second) syncSecond(video, second, this.layout.offset, 0.12)
        drawPano(ctx, [video, second], this.layout, cropAt(this.path, t), outW, outH)
        o.onProgress(Math.min(1, (t - o.from) / Math.max(0.1, o.to - o.from)))
      }
      draw()
      recorder.start(1000)
      await video.play()

      await new Promise<void>((resolve) => {
        const rvfc = (video as HTMLVideoElement & { requestVideoFrameCallback?: (cb: () => void) => number }).requestVideoFrameCallback?.bind(video)
        const tick = () => {
          if (this.stopped || video.ended || video.currentTime >= o.to) {
            resolve()
            return
          }
          draw()
          if (rvfc) rvfc(tick)
          else requestAnimationFrame(tick)
        }
        if (rvfc) rvfc(tick)
        else requestAnimationFrame(tick)
        video.addEventListener('ended', () => resolve(), { once: true })
      })
      video.pause()
      second?.pause()
      await new Promise<void>((resolve) => {
        recorder.addEventListener('stop', () => resolve(), { once: true })
        recorder.stop()
      })
      if (this.stopped) throw new Error('Exportación cancelada')
      return new Blob(parts, { type: recorder.mimeType || mime || 'video/mp4' })
    } finally {
      void audioCtx?.close().catch(() => undefined)
      video.remove()
      URL.revokeObjectURL(url)
      if (second) {
        URL.revokeObjectURL(second.src)
        second.remove()
      }
    }
  }
}

function safeName(name: string) {
  return name.replace(/[\\/:*?"<>|]+/g, '_').trim() || 'video'
}

export function extensionFor(mime: string): string {
  return mime.includes('webm') ? 'webm' : mime.includes('quicktime') ? 'mov' : 'mp4'
}

/** Guarda un vídeo: en iPhone abre el menú Compartir ("Guardar vídeo" lo mete en Fotos). */
export async function saveVideo(blob: Blob, title: string): Promise<void> {
  const name = `${safeName(title)}.${extensionFor(blob.type)}`
  const file = new File([blob], name, { type: blob.type.split(';')[0] || 'video/mp4' })
  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title })
      return
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return // el usuario cerró el menú
    }
  }
  const url = URL.createObjectURL(file)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 120_000)
}
