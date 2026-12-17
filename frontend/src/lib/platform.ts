// Diferencias entre la web (Safari / Chrome) y la app nativa (Capacitor).
import { Capacitor } from '@capacitor/core'

export const isNative = Capacitor.isNativePlatform()

type WakeLock = { release: () => Promise<void> }

/** Mantiene la pantalla encendida (al grabar o analizar). Devuelve la función para liberarla. */
export async function keepScreenOn(): Promise<() => void> {
  if (isNative) {
    const { KeepAwake } = await import('@capacitor-community/keep-awake')
    await KeepAwake.keepAwake().catch(() => undefined)
    return () => void KeepAwake.allowSleep().catch(() => undefined)
  }
  const wl = (navigator as Navigator & { wakeLock?: { request: (t: 'screen') => Promise<WakeLock> } }).wakeLock
  if (!wl) return () => undefined
  let lock: WakeLock | null = null
  let active = true
  const acquire = async () => {
    try {
      lock = await wl.request('screen')
    } catch {
      lock = null
    }
  }
  // Safari suelta el bloqueo al cambiar de app: se vuelve a pedir al volver.
  const onVisible = () => active && document.visibilityState === 'visible' && void acquire()
  document.addEventListener('visibilitychange', onVisible)
  await acquire()
  return () => {
    active = false
    document.removeEventListener('visibilitychange', onVisible)
    void lock?.release().catch(() => undefined)
  }
}

export const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)

export const isStandalone =
  window.matchMedia?.('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true
