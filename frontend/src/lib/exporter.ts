// Exporta el vídeo con la cámara que sigue el balón, dentro del móvil.
//
// Se reproduce el vídeo original y cada fotograma se recorta y se dibuja en un lienzo que se
// graba con MediaRecorder (el audio original va incluido). Tarda lo mismo que dura el tramo.

import { cropAt, type CameraPath } from './camera'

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
  ) {}

  stop() {
    this.stopped = true
    this.video?.pause()
  }

  async run(o: ExportOptions): Promise<Blob> {
    const url = URL.createObjectURL(this.source)
    const video = document.createElement('video')
    this.video = video
    video.playsInline = true
    video.preload = 'auto'
    video.src = url
    // El elemento tiene que estar en la página para que iOS lo reproduzca de forma fiable.
    Object.assign(video.style, { position: 'fixed', width: '2px', height: '2px', opacity: '0', pointerEvents: 'none', left: '0', top: '0' })
    document.body.appendChild(video)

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

      const draw = () => {
        const t = video.currentTime
        const c = cropAt(this.path, t)
        const vw = video.videoWidth
        const vh = video.videoHeight
        ctx.drawImage(video, (c.cx - c.w / 2) * vw, (c.cy - c.h / 2) * vh, c.w * vw, c.h * vh, 0, 0, outW, outH)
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
