// Todo se guarda en el propio móvil (IndexedDB, en disco): los vídeos, el análisis y los ajustes.
// No hay servidor: la app funciona sin conexión una vez abierta.
//
// Los vídeos se guardan en trozos (los que va dando MediaRecorder cada pocos segundos). Así una
// grabación nunca se pierde aunque se cierre la app a mitad: lo grabado hasta ese momento queda.

import type { Moment } from './highlights'

const DB_NAME = 'futsal-local'
const DB_VERSION = 1

export interface MatchMeta {
  id: string
  title: string
  createdAt: number
  mime: string
  chunks: number
  bytes: number
  /** Duración en segundos (la de la grabación o la del archivo importado). 0 si no se sabe. */
  duration: number
  width: number
  height: number
  source: 'recorded' | 'imported'
  /** false mientras se graba (o si la grabación se interrumpió). */
  finished: boolean
  analysis: AnalysisSummary | null
  /** Esquinas de la pista (0..1 de la imagen completa, o de la panorámica si hay 2 cámaras). */
  court?: [number, number][]
  /** Las 2 primeras esquinas son las de una portería (así se sabe dónde están las porterías). */
  courtOrder?: 'goals-first'
  /** Ruido ambiente (dB cada step s): los gritos del público ayudan a encontrar los goles. */
  loudness?: { step: number; db: number[] }
  /** Momentos del resumen (detectados y/o añadidos a mano). null = aún sin calcular. */
  moments?: Moment[]
  /** Hora (reloj del móvil, ms) en que empezó la grabación: sirve para sincronizar 2 móviles. */
  startedAt?: number
  /** Grabación con 2 móviles: identificador común y lado de este móvil. */
  pair?: { id: string; side: 'izq' | 'der' }
  /** Vídeo de la segunda cámara (la derecha), ya en este móvil. */
  second?: SecondCam
}

export interface SecondCam {
  mime: string
  chunks: number
  bytes: number
  name: string
  /** Hora de inicio de su grabación (ms) si se conoce. */
  startedAt: number | null
  /** Desfase en segundos: instante t del vídeo principal = instante t - offset del derecho. */
  offset: number
  /** Parte de la anchura de cada imagen que se solapa en el centro (0..0,5). */
  overlap: number
  /** Desplazamiento vertical de la imagen derecha (fracción de la altura). */
  dy: number
  analysis: AnalysisSummary | null
}

/** Clave de los trozos de vídeo / análisis de cada cámara. */
export const camKey = (id: string, cam: 'main' | 'second') => (cam === 'main' ? id : `${id}~R`)

export interface AnalysisSummary {
  status: 'running' | 'paused' | 'done'
  progress: number // 0..1
  sampleFps: number
  /** Porcentaje de muestras con el balón localizado (tras el seguimiento). */
  coverage?: number
  seconds?: number // tiempo que tardó
  model: string
}

/** Resultado bruto del detector: por cada muestra, lista plana [x, y, w, h, conf, ...] o null si no se analizó. */
export interface AnalysisData {
  id: string
  sampleFps: number
  width: number // tamaño del fotograma analizado (coordenadas de las detecciones)
  height: number
  quality: Quality
  model: string
  detections: (number[] | null)[]
  /** Por muestra: personas como lista plana [x, yPies, alto, ...] (solo en las búsquedas en toda la pista). */
  players: (number[] | null)[]
}

export type Quality = 'normal' | 'alta'

export interface Settings {
  zoom: number // 1.4 .. 3
  sampleFps: number // 3 .. 10
  quality: Quality
  bitrate: number // bits/s de la grabación
}

export const DEFAULT_SETTINGS: Settings = { zoom: 2, sampleFps: 5, quality: 'normal', bitrate: 6_000_000 }

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION)
    req.onupgradeneeded = () => {
      const db = req.result
      db.createObjectStore('matches', { keyPath: 'id' })
      db.createObjectStore('chunks')
      db.createObjectStore('analysis', { keyPath: 'id' })
      db.createObjectStore('kv')
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

let dbPromise: Promise<IDBDatabase> | null = null
const db = () => (dbPromise ??= open())

function tx<T>(stores: string[], mode: IDBTransactionMode, fn: (t: IDBTransaction) => IDBRequest<T> | void) {
  return db().then(
    (d) =>
      new Promise<T>((resolve, reject) => {
        const t = d.transaction(stores, mode)
        const req = fn(t)
        t.oncomplete = () => resolve(req ? req.result : (undefined as T))
        t.onerror = () => reject(t.error)
        t.onabort = () => reject(t.error ?? new Error('No queda espacio en el móvil para guardar el vídeo'))
      }),
  )
}

const chunkKey = (id: string, index: number) => `${id}:${String(index).padStart(6, '0')}`
const chunkRange = (id: string) => IDBKeyRange.bound(`${id}:`, `${id}:￿`)

export const store = {
  saveMatch: (m: MatchMeta) => tx(['matches'], 'readwrite', (t) => t.objectStore('matches').put(m)),
  getMatch: (id: string) => tx<MatchMeta | undefined>(['matches'], 'readonly', (t) => t.objectStore('matches').get(id)),
  async listMatches(): Promise<MatchMeta[]> {
    const all = await tx<MatchMeta[]>(['matches'], 'readonly', (t) => t.objectStore('matches').getAll())
    return all.sort((a, b) => b.createdAt - a.createdAt)
  },
  async updateMatch(id: string, patch: Partial<MatchMeta>): Promise<MatchMeta> {
    const m = await store.getMatch(id)
    if (!m) throw new Error('Partido no encontrado')
    const next = { ...m, ...patch }
    await store.saveMatch(next)
    return next
  },

  putChunk: (id: string, index: number, blob: Blob) =>
    tx(['chunks'], 'readwrite', (t) => t.objectStore('chunks').put(blob, chunkKey(id, index))),
  /** El vídeo completo como un único Blob (no se copia en memoria: Safari lo lee del disco). */
  async getVideo(m: MatchMeta, cam: 'main' | 'second' = 'main'): Promise<Blob> {
    const key = camKey(m.id, cam)
    const mime = cam === 'main' ? m.mime : m.second?.mime ?? 'video/mp4'
    const parts = await tx<Blob[]>(['chunks'], 'readonly', (t) => t.objectStore('chunks').getAll(chunkRange(key)))
    if (!parts.length) throw new Error(cam === 'main' ? 'El vídeo de este partido no está en el móvil' : 'Falta el vídeo de la segunda cámara')
    return new Blob(parts, { type: mime.split(';')[0] })
  },
  async removeVideo(key: string): Promise<void> {
    await tx(['chunks', 'analysis'], 'readwrite', (t) => {
      t.objectStore('chunks').delete(chunkRange(key))
      t.objectStore('analysis').delete(key)
    })
  },

  getAnalysis: (id: string) =>
    tx<AnalysisData | undefined>(['analysis'], 'readonly', (t) => t.objectStore('analysis').get(id)),
  saveAnalysis: (a: AnalysisData) => tx(['analysis'], 'readwrite', (t) => t.objectStore('analysis').put(a)),
  deleteAnalysis: (id: string) => tx(['analysis'], 'readwrite', (t) => t.objectStore('analysis').delete(id)),

  async removeMatch(id: string): Promise<void> {
    await tx(['chunks', 'matches', 'analysis'], 'readwrite', (t) => {
      t.objectStore('chunks').delete(chunkRange(id))
      t.objectStore('chunks').delete(chunkRange(camKey(id, 'second')))
      t.objectStore('matches').delete(id)
      t.objectStore('analysis').delete(id)
      t.objectStore('analysis').delete(camKey(id, 'second'))
    })
  },

  getKV: <T>(key: string) => tx<T | undefined>(['kv'], 'readonly', (t) => t.objectStore('kv').get(key)),
  setKV: (key: string, value: unknown) => tx(['kv'], 'readwrite', (t) => t.objectStore('kv').put(value, key)),
  deleteKV: (key: string) => tx(['kv'], 'readwrite', (t) => t.objectStore('kv').delete(key)),

  async getSettings(): Promise<Settings> {
    return { ...DEFAULT_SETTINGS, ...((await store.getKV<Partial<Settings>>('settings')) ?? {}) }
  },
  saveSettings: (s: Settings) => store.setKV('settings', s),

  async estimate(): Promise<{ usage: number; quota: number } | null> {
    if (!navigator.storage?.estimate) return null
    const e = await navigator.storage.estimate()
    return { usage: e.usage ?? 0, quota: e.quota ?? 0 }
  },

  /** Pide al navegador que no borre los vídeos aunque el móvil vaya justo de espacio. */
  async persist(): Promise<boolean> {
    try {
      return (await navigator.storage?.persist?.()) ?? false
    } catch {
      return false
    }
  },
}

export const newId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`
