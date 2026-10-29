import jsQR from 'jsqr'
import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Icon, TopBar } from '../components/ui'
import type { Health } from '../lib/api'
import { getServerUrl, normalizeServerUrl, setServerUrl } from '../lib/platform'

async function checkServer(url: string): Promise<Health> {
  const ctrl = new AbortController()
  const t = setTimeout(() => ctrl.abort(), 6000)
  try {
    const res = await fetch(`${url}/api/health`, { signal: ctrl.signal })
    if (!res.ok) throw new Error(`Error ${res.status}`)
    const h = (await res.json()) as Health
    if (!h.ok) throw new Error('Respuesta inesperada')
    return h
  } catch {
    throw new Error(
      `No se puede conectar con ${url}. Comprueba que el servidor está en marcha en el ordenador y que el móvil está en la misma Wi-Fi.`,
    )
  } finally {
    clearTimeout(t)
  }
}

export default function ServerPage() {
  const navigate = useNavigate()
  const [input, setInput] = useState(() => getServerUrl().replace(/^http:\/\//, ''))
  const [scanning, setScanning] = useState(false)
  const [checking, setChecking] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const videoRef = useRef<HTMLVideoElement>(null)

  const connect = async (raw: string) => {
    setError(null)
    let url: string
    try {
      url = normalizeServerUrl(raw)
    } catch {
      setError('Dirección no válida. Ejemplo: 192.168.1.35:8000')
      return
    }
    if (!url) return
    setChecking(true)
    try {
      await checkServer(url)
      setServerUrl(url)
      navigate('/', { replace: true })
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      setInput(url.replace(/^http:\/\//, ''))
    } finally {
      setChecking(false)
    }
  }

  // Lector de QR con la cámara (jsQR analiza los fotogramas; funciona igual en iPhone y Android).
  useEffect(() => {
    if (!scanning) return
    let stream: MediaStream | null = null
    let raf = 0
    let stopped = false
    const canvas = document.createElement('canvas')
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!
    const tick = () => {
      const v = videoRef.current
      if (stopped || !v) return
      if (v.readyState >= 2 && v.videoWidth) {
        const scale = Math.min(1, 640 / v.videoWidth)
        canvas.width = Math.round(v.videoWidth * scale)
        canvas.height = Math.round(v.videoHeight * scale)
        ctx.drawImage(v, 0, 0, canvas.width, canvas.height)
        const img = ctx.getImageData(0, 0, canvas.width, canvas.height)
        const code = jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' })
        if (code?.data && /^https?:\/\//.test(code.data)) {
          setScanning(false)
          void connect(code.data)
          return
        }
      }
      raf = requestAnimationFrame(tick)
    }
    navigator.mediaDevices
      .getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false })
      .then(async (s) => {
        stream = s
        if (stopped) return s.getTracks().forEach((t) => t.stop())
        if (videoRef.current) {
          videoRef.current.srcObject = s
          await videoRef.current.play().catch(() => undefined)
        }
        raf = requestAnimationFrame(tick)
      })
      .catch(() => {
        setError('No se pudo abrir la cámara para leer el QR. Escribe la dirección a mano.')
        setScanning(false)
      })
    return () => {
      stopped = true
      cancelAnimationFrame(raf)
      stream?.getTracks().forEach((t) => t.stop())
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scanning])

  return (
    <>
      <TopBar title="Conectar con el ordenador" />
      <main className="page">
        <div className="card">
          <h3>¿Para qué?</h3>
          <p className="small muted" style={{ margin: 0 }}>
            La IA que detecta el balón funciona en tu ordenador. Arranca allí Futsal Tracker (doble clic en
            «iniciar») y escanea el código QR que aparece en la ventana. El móvil y el ordenador deben estar en la
            misma Wi-Fi.
          </p>
        </div>

        {scanning ? (
          <div className="card" style={{ display: 'grid', gap: 12 }}>
            <div className="player" style={{ aspectRatio: '1' }}>
              <video ref={videoRef} playsInline muted autoPlay />
            </div>
            <button className="btn" onClick={() => setScanning(false)}>Cancelar</button>
          </div>
        ) : (
          <button className="btn primary block" onClick={() => setScanning(true)} disabled={checking}>
            <Icon name="analyze" size={20} /> Escanear código QR
          </button>
        )}

        <div className="card" style={{ display: 'grid', gap: 12 }}>
          <div className="field">
            <label htmlFor="srv">O escribe la dirección que muestra el ordenador</label>
            <input id="srv" type="text" inputMode="url" autoCapitalize="off" autoCorrect="off"
              placeholder="192.168.1.35:8000" value={input} onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && connect(input)} />
          </div>
          <button className="btn block" onClick={() => connect(input)} disabled={checking || !input.trim()}>
            {checking ? 'Conectando…' : 'Conectar'}
          </button>
        </div>

        {error && <div className="error">{error}</div>}
      </main>
    </>
  )
}
