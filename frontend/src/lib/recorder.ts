// Grabación con MediaRecorder + copia local en IndexedDB + subida por trozos al servidor.
import { api, type Match } from './api'
import { localStore, type RecordingMeta } from './localStore'

const CHUNK_MS = 4000 // un trozo cada 4 s (~4 MB a 8 Mbps)

// Orden de preferencia: MP4/H.264 se reproduce en todos los dispositivos (Safari solo graba MP4;
// Chrome Android graba MP4 desde la versión 126, y WebM en versiones anteriores).
const MIME_CANDIDATES = [
  'video/mp4;codecs=avc1.640028,mp4a.40.2',
  'video/mp4;codecs=avc1,mp4a.40.2',
  'video/mp4',
  'video/webm;codecs=vp9,opus',
  'video/webm;codecs=vp8,opus',
  'video/webm',
]

export function pickMimeType(): string {
  if (typeof MediaRecorder === 'undefined') throw new Error('Este navegador no permite grabar vídeo (MediaRecorder)')
  const found = MIME_CANDIDATES.find((m) => MediaRecorder.isTypeSupported(m))
  return found ?? ''
}

export interface UploadState {
  recordedChunks: number
  recordedBytes: number
  uploadedChunks: number
  uploadedBytes: number
  retrying: boolean
  lastError: string | null
}

/** Sube en orden los trozos guardados en IndexedDB, reintentando indefinidamente con espera creciente. */
export class ChunkUploader {
  private running = false
  private stopped = false
  private wake: (() => void) | null = null
  uploadedBytes = 0
  retrying = false
  lastError: string | null = null
  serverClosed = false

  constructor(
    public meta: RecordingMeta,
    private onChange: () => void,
  ) {}

  kick() {
    this.wake?.()
    if (!this.running) void this.loop()
  }

  stop() {
    this.stopped = true
    this.wake?.()
  }

  private sleep(ms: number) {
    return new Promise<void>((resolve) => {
      const t = setTimeout(() => {
        this.wake = null
        resolve()
      }, ms)
      this.wake = () => {
        clearTimeout(t)
        this.wake = null
        resolve()
      }
    })
  }

  private async loop() {
    this.running = true
    let backoff = 1000
    try {
      while (!this.stopped && !this.serverClosed) {
        const m = this.meta
        if (m.uploadedChunks >= m.chunks) {
          if (m.finished) break
          await this.sleep(CHUNK_MS)
          continue
        }
        try {
          if (!m.serverId) {
            m.serverId = (await api.startUpload(m.title, m.mime)).id
            await localStore.saveMeta(m)
          }
          const blob = await localStore.getChunk(m.key, m.uploadedChunks)
          if (!blob) throw new Error(`Falta el trozo ${m.uploadedChunks} en el dispositivo`)
          const next = await api.putChunk(m.serverId, m.uploadedChunks, blob)
          if (next === null) {
            this.serverClosed = true
            break
          }
          if (next > m.uploadedChunks) this.uploadedBytes += blob.size
          m.uploadedChunks = next
          await localStore.saveMeta(m)
          this.retrying = false
          this.lastError = null
          backoff = 1000
        } catch (e) {
          this.retrying = true
          this.lastError = e instanceof Error ? e.message : String(e)
          this.onChange()
          await this.sleep(backoff)
          backoff = Math.min(backoff * 2, 15000)
        }
        this.onChange()
      }
    } finally {
      this.running = false
      this.onChange()
    }
  }

  /** Espera a que se suban todos los trozos y cierra la subida en el servidor. */
  async finish(): Promise<Match> {
    this.meta.finished = true
    await localStore.saveMeta(this.meta)
    this.kick()
    while (this.meta.uploadedChunks < this.meta.chunks && !this.serverClosed) {
      if (this.stopped) throw new Error('Subida detenida')
      await new Promise((r) => setTimeout(r, 300))
      if (!this.running) this.kick()
    }
    if (!this.meta.serverId) throw new Error('La grabación está vacía')
    const match = await api.completeUpload(this.meta.serverId)
    this.meta.completed = true
    await localStore.saveMeta(this.meta)
    return match
  }
}

export class MatchRecorder {
  private recorder: MediaRecorder | null = null
  private writeChain: Promise<void> = Promise.resolve()
  meta: RecordingMeta | null = null
  uploader: ChunkUploader | null = null
  storageError: string | null = null

  constructor(
    private stream: MediaStream,
    private onChange: () => void,
  ) {}

  get state(): UploadState {
    const m = this.meta
    return {
      recordedChunks: m?.chunks ?? 0,
      recordedBytes: m?.bytes ?? 0,
      uploadedChunks: m?.uploadedChunks ?? 0,
      uploadedBytes: this.uploader?.uploadedBytes ?? 0,
      retrying: this.uploader?.retrying ?? false,
      lastError: this.storageError ?? this.uploader?.lastError ?? null,
    }
  }

  async start(title: string, bitrate = 8_000_000) {
    const mime = pickMimeType()
    const recorder = new MediaRecorder(this.stream, {
      ...(mime ? { mimeType: mime } : {}),
      videoBitsPerSecond: bitrate,
      audioBitsPerSecond: 128_000,
    })
    const meta: RecordingMeta = {
      key: `rec-${Date.now()}`,
      title,
      mime: recorder.mimeType || mime || 'video/mp4',
      createdAt: Date.now(),
      chunks: 0,
      bytes: 0,
      serverId: null,
      uploadedChunks: 0,
      finished: false,
      completed: false,
    }
    await localStore.saveMeta(meta)
    this.meta = meta
    this.uploader = new ChunkUploader(meta, this.onChange)

    recorder.ondataavailable = (e) => {
      if (!e.data || e.data.size === 0) return
      const blob = e.data
      // Encadenado para conservar el orden de los trozos.
      this.writeChain = this.writeChain.then(async () => {
        try {
          await localStore.putChunk(meta.key, meta.chunks, blob)
          meta.chunks += 1
          meta.bytes += blob.size
          await localStore.saveMeta(meta)
          this.uploader?.kick()
        } catch (err) {
          this.storageError = `No se pudo guardar en el dispositivo: ${err instanceof Error ? err.message : err}`
        }
        this.onChange()
      })
    }
    recorder.start(CHUNK_MS)
    this.recorder = recorder
  }

  /** Detiene la grabación y espera a que el último trozo quede guardado localmente. */
  async stop(): Promise<void> {
    const r = this.recorder
    if (!r) return
    if (r.state !== 'inactive') {
      await new Promise<void>((resolve) => {
        r.addEventListener('stop', () => resolve(), { once: true })
        r.stop()
      })
    }
    await this.writeChain
  }
}

/** Grabaciones locales que no llegaron a completarse en el servidor (para recuperarlas). */
export async function pendingRecordings(): Promise<RecordingMeta[]> {
  const all = await localStore.listMeta()
  return all.filter((m) => !m.completed && m.chunks > 0).sort((a, b) => b.createdAt - a.createdAt)
}
