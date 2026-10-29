// Cliente del backend de análisis. En la web usa el mismo origen (/api), que en desarrollo Vite
// reenvía al servidor Python; en la app nativa, la dirección del servidor configurada por el usuario.
import { getServerUrl } from './platform'

const base = () => getServerUrl()

export type MatchStatus = 'uploading' | 'ready' | 'queued' | 'processing' | 'done' | 'error'

export interface VideoInfo {
  width: number
  height: number
  fps: number
  duration: number
  codec: string
  has_audio: boolean
  frame_count: number
}

export interface AnalysisSettings {
  model?: string
  imgsz?: number
  conf?: number
  tiles?: number
  detect_every?: number
  zoom?: number
  smoothing?: number
  vertical_follow?: number
  zoom_out_when_lost?: boolean
  output_height?: number
}

export interface AnalysisResult {
  settings: Required<AnalysisSettings>
  processing: { fps: number; width: number; height: number; frames: number; output: [number, number] }
  stats: { detected: number; interpolated: number; predicted: number; lost: number; frames_with_detection: number }
  static_cells: number
  removed_static_detections: number
  timing: { detection_s: number; total_s: number; detection_cached: boolean }
}

export interface Match {
  id: string
  title: string
  source: 'recording' | 'upload'
  created_at: number
  analyzed_at?: number
  original: string
  status: MatchStatus
  progress: number
  stage: string
  error: string | null
  video: VideoInfo | null
  analysis: AnalysisResult | null
  files: { original: boolean; annotated: boolean; tracked: boolean; thumb: boolean }
}

export interface Health {
  ok: boolean
  device: string
  default_model: string
  custom_models: string[]
}

export type TrackState = 'detected' | 'interpolated' | 'predicted' | 'lost'
export interface TrackData {
  fps: number
  width: number
  height: number
  points: ([TrackState] | [TrackState, number, number, number, number])[]
  camera: [number, number, number, number][]
  stats: AnalysisResult['stats']
}

export type MediaKind = 'original' | 'annotated' | 'tracked' | 'thumb'

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response
  try {
    res = await fetch(base() + path, init)
  } catch {
    throw new Error('No se puede conectar con el servidor de análisis')
  }
  if (!res.ok) {
    let msg = `Error ${res.status}`
    try {
      const body = await res.json()
      const d = body?.detail
      if (d) msg = typeof d === 'string' ? d : (d.message ?? JSON.stringify(d))
    } catch {
      /* respuesta sin JSON */
    }
    throw new Error(msg)
  }
  return res.json() as Promise<T>
}

const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
})

export const api = {
  health: () => request<Health>('/api/health'),
  listMatches: () => request<Match[]>('/api/matches'),
  getMatch: (id: string) => request<Match>(`/api/matches/${id}`),
  rename: (id: string, title: string) => request<Match>(`/api/matches/${id}`, json('PATCH', { title })),
  remove: (id: string) => request<{ ok: boolean }>(`/api/matches/${id}`, { method: 'DELETE' }),
  analyze: (id: string, settings: AnalysisSettings) =>
    request<Match>(`/api/matches/${id}/analyze`, json('POST', settings)),
  cancel: (id: string) => request<{ ok: boolean }>(`/api/matches/${id}/cancel`, { method: 'POST' }),
  track: (id: string) => request<TrackData>(`/api/matches/${id}/track`),

  mediaUrl: (id: string, kind: MediaKind, opts: { download?: boolean; v?: number } = {}) => {
    const q = new URLSearchParams()
    if (opts.download) q.set('download', 'true')
    if (opts.v) q.set('v', String(Math.round(opts.v)))
    const qs = q.toString()
    return `${base()}/api/matches/${id}/media/${kind}${qs ? `?${qs}` : ''}`
  },

  // Subida de un archivo completo con progreso (fetch no informa del progreso de subida).
  uploadFile: (file: File, title: string, onProgress: (frac: number) => void, signal?: AbortSignal) =>
    new Promise<Match>((resolve, reject) => {
      const xhr = new XMLHttpRequest()
      const form = new FormData()
      form.append('file', file)
      form.append('title', title)
      xhr.open('POST', `${base()}/api/matches`)
      xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total)
      xhr.onload = () => {
        let body: { detail?: string } & Partial<Match> = {}
        try {
          body = JSON.parse(xhr.responseText)
        } catch {
          /* ignore */
        }
        if (xhr.status >= 200 && xhr.status < 300) resolve(body as Match)
        else reject(new Error(body.detail ?? `Error ${xhr.status} al subir el vídeo`))
      }
      xhr.onerror = () => reject(new Error('Se perdió la conexión durante la subida'))
      xhr.onabort = () => reject(new Error('Subida cancelada'))
      signal?.addEventListener('abort', () => xhr.abort())
      xhr.send(form)
    }),

  // Subida por trozos durante la grabación.
  startUpload: (title: string, mime: string) => request<{ id: string }>('/api/uploads', json('POST', { title, mime })),
  // Devuelve el siguiente índice que espera el servidor (o null si la subida ya estaba cerrada).
  putChunk: async (id: string, index: number, blob: Blob): Promise<number | null> => {
    const res = await fetch(`${base()}/api/uploads/${id}/chunks/${index}`, { method: 'PUT', body: blob })
    if (res.status === 409) {
      const body = await res.json().catch(() => ({}))
      if (body?.detail?.closed) return null
      if (typeof body?.detail?.next_chunk === 'number') return body.detail.next_chunk
      throw new Error('Conflicto en la subida')
    }
    if (!res.ok) throw new Error(`Error ${res.status}`)
    return ((await res.json()) as { next_chunk: number }).next_chunk
  },
  completeUpload: (id: string) => request<Match>(`/api/uploads/${id}/complete`, { method: 'POST' }),
}

export function formatDuration(s: number): string {
  const total = Math.max(0, Math.round(s))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const sec = total % 60
  const mm = h ? String(m).padStart(2, '0') : String(m)
  return `${h ? `${h}:` : ''}${mm}:${String(sec).padStart(2, '0')}`
}

export function formatBytes(b: number): string {
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(0)} KB`
  if (b < 1024 * 1024 * 1024) return `${(b / 1024 / 1024).toFixed(1)} MB`
  return `${(b / 1024 / 1024 / 1024).toFixed(2)} GB`
}
