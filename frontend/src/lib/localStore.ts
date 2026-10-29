// Copia local de las grabaciones en IndexedDB (en disco, no en RAM).
//
// Cada trozo que genera MediaRecorder se guarda aquí ANTES de enviarlo al servidor. Así:
//  - el original nunca se pierde aunque se caiga la Wi-Fi del pabellón,
//  - se puede descargar al móvil al terminar,
//  - si se cierra la app a mitad, la grabación se puede recuperar y subir después.

import { saveChunks } from './platform'

const DB_NAME = 'futsal-recordings'
const DB_VERSION = 1

export interface RecordingMeta {
  key: string // id local
  title: string
  mime: string
  createdAt: number
  chunks: number
  bytes: number
  serverId: string | null
  uploadedChunks: number
  finished: boolean // la grabación terminó (no siguen llegando trozos)
  completed: boolean // el servidor confirmó el vídeo completo
}

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION)
    req.onupgradeneeded = () => {
      const db = req.result
      db.createObjectStore('recordings', { keyPath: 'key' })
      db.createObjectStore('chunks')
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
        t.onabort = () => reject(t.error ?? new Error('Sin espacio para guardar la grabación en el dispositivo'))
      }),
  )
}

const chunkKey = (key: string, index: number) => `${key}:${String(index).padStart(6, '0')}`

export const localStore = {
  saveMeta: (m: RecordingMeta) => tx(['recordings'], 'readwrite', (t) => t.objectStore('recordings').put(m)),
  getMeta: (key: string) =>
    tx<RecordingMeta | undefined>(['recordings'], 'readonly', (t) => t.objectStore('recordings').get(key)),
  listMeta: () => tx<RecordingMeta[]>(['recordings'], 'readonly', (t) => t.objectStore('recordings').getAll()),
  putChunk: (key: string, index: number, blob: Blob) =>
    tx(['chunks'], 'readwrite', (t) => t.objectStore('chunks').put(blob, chunkKey(key, index))),
  getChunk: (key: string, index: number) =>
    tx<Blob | undefined>(['chunks'], 'readonly', (t) => t.objectStore('chunks').get(chunkKey(key, index))),

  /** Guarda la copia local en el dispositivo (descarga en la web, menú compartir en la app). */
  async saveCopy(key: string): Promise<void> {
    const meta = await localStore.getMeta(key)
    if (!meta) throw new Error('Grabación no encontrada')
    async function* parts() {
      for (let i = 0; i < meta!.chunks; i++) {
        const c = await localStore.getChunk(key, i)
        if (c) yield c
      }
    }
    await saveChunks(parts(), `${meta.title}.${extensionFor(meta.mime)}`, meta.mime.split(';')[0])
  },

  async remove(key: string): Promise<void> {
    const range = IDBKeyRange.bound(`${key}:`, `${key}:￿`)
    await tx(['chunks', 'recordings'], 'readwrite', (t) => {
      t.objectStore('chunks').delete(range)
      t.objectStore('recordings').delete(key)
    })
  },

  async estimate(): Promise<{ usage: number; quota: number } | null> {
    if (!navigator.storage?.estimate) return null
    const e = await navigator.storage.estimate()
    return { usage: e.usage ?? 0, quota: e.quota ?? 0 }
  },
}

export function extensionFor(mime: string): string {
  if (mime.includes('webm')) return 'webm'
  if (mime.includes('quicktime')) return 'mov'
  return 'mp4'
}
