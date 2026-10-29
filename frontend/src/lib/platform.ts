// Diferencias entre la versión web (PWA) y la app nativa (Capacitor, Android/iOS).
//
// - Web: la app la sirve el propio servidor, así que la API está en el mismo origen.
// - Nativa: la app va empaquetada dentro del móvil y hay que decirle dónde está el servidor
//   (se configura una vez escaneando el QR que muestra el ordenador).
// - Las descargas con <a download> no funcionan dentro de una app: se descarga el archivo y se
//   abre el menú de compartir del sistema ("Guardar vídeo", Archivos, WhatsApp...).
import { Capacitor } from '@capacitor/core'

export const isNative = Capacitor.isNativePlatform()

const SERVER_KEY = 'futsal-server-url'

export function normalizeServerUrl(input: string): string {
  let url = input.trim()
  if (!url) return ''
  if (!/^https?:\/\//i.test(url)) url = `http://${url}`
  const u = new URL(url)
  if (!u.port && u.protocol === 'http:') u.port = '8000'
  return u.origin
}

export function getServerUrl(): string {
  if (!isNative) return (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/$/, '') ?? ''
  try {
    return localStorage.getItem(SERVER_KEY) ?? ''
  } catch {
    return ''
  }
}

export function setServerUrl(url: string) {
  localStorage.setItem(SERVER_KEY, url)
}

export function needsServerSetup(): boolean {
  return isNative && !getServerUrl()
}

// --- Pantalla encendida durante la grabación ---------------------------------------------------

type WakeLock = { release: () => Promise<void> }

export async function keepScreenOn(): Promise<() => void> {
  if (isNative) {
    const { KeepAwake } = await import('@capacitor-community/keep-awake')
    await KeepAwake.keepAwake().catch(() => undefined)
    return () => void KeepAwake.allowSleep().catch(() => undefined)
  }
  try {
    const lock = await (navigator as Navigator & { wakeLock?: { request: (t: 'screen') => Promise<WakeLock> } })
      .wakeLock?.request('screen')
    return () => void lock?.release().catch(() => undefined)
  } catch {
    return () => undefined
  }
}

// --- Guardar archivos ----------------------------------------------------------------------------

function safeName(name: string) {
  return name.replace(/[\\/:*?"<>|]+/g, '_').trim() || 'video'
}

async function shareFile(uri: string, title: string) {
  const { Share } = await import('@capacitor/share')
  await Share.share({ title, files: [uri], dialogTitle: 'Guardar o compartir el vídeo' })
}

/** Descarga un archivo del servidor y lo guarda (web) o abre el menú de compartir (app nativa). */
export async function saveRemoteFile(url: string, filename: string, onProgress?: (frac: number) => void) {
  if (!isNative) {
    const a = document.createElement('a')
    a.href = url
    a.download = filename
    document.body.appendChild(a)
    a.click()
    a.remove()
    return
  }
  const { Filesystem, Directory } = await import('@capacitor/filesystem')
  const { FileTransfer } = await import('@capacitor/file-transfer')
  const name = safeName(filename)
  const { uri } = await Filesystem.getUri({ directory: Directory.Cache, path: name })
  const listener = onProgress
    ? await FileTransfer.addListener('progress', (p) => p.lengthComputable && onProgress(p.bytes / p.contentLength))
    : null
  try {
    await FileTransfer.downloadFile({ url, path: uri, progress: !!onProgress })
  } finally {
    await listener?.remove()
  }
  await shareFile(uri, name)
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result).split(',', 2)[1] ?? '')
    r.onerror = () => reject(r.error)
    r.readAsDataURL(blob)
  })
}

/**
 * Guarda un vídeo formado por varios trozos (la copia local de una grabación).
 * En la app se escribe trozo a trozo en disco para no cargar todo el vídeo en memoria.
 */
export async function saveChunks(parts: AsyncIterable<Blob>, filename: string, mime: string) {
  if (!isNative) {
    const all: Blob[] = []
    for await (const p of parts) all.push(p)
    const url = URL.createObjectURL(new Blob(all, { type: mime }))
    const a = document.createElement('a')
    a.href = url
    a.download = filename
    document.body.appendChild(a)
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 60_000)
    return
  }
  const { Filesystem, Directory } = await import('@capacitor/filesystem')
  const path = safeName(filename)
  let first = true
  for await (const p of parts) {
    const data = await blobToBase64(p)
    if (first) await Filesystem.writeFile({ directory: Directory.Cache, path, data })
    else await Filesystem.appendFile({ directory: Directory.Cache, path, data })
    first = false
  }
  const { uri } = await Filesystem.getUri({ directory: Directory.Cache, path })
  await shareFile(uri, path)
}
