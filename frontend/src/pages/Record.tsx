import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Icon, ProgressBar } from '../components/ui'
import { formatBytes, formatDuration } from '../lib/api'
import { downloadBlob, extensionFor, localStore, type RecordingMeta } from '../lib/localStore'
import { ChunkUploader, MatchRecorder, pendingRecordings } from '../lib/recorder'

type Phase = 'preview' | 'recording' | 'finishing' | 'failed'

const defaultTitle = () =>
  `Partido ${new Date().toLocaleDateString('es-ES', { day: '2-digit', month: '2-digit' })} ${new Date().toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' })}`

export default function RecordPage() {
  const navigate = useNavigate()
  const videoRef = useRef<HTMLVideoElement>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const recorderRef = useRef<MatchRecorder | null>(null)
  const wakeLockRef = useRef<{ release: () => Promise<void> } | null>(null)

  const [phase, setPhase] = useState<Phase>('preview')
  const [error, setError] = useState<string | null>(null)
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([])
  const [deviceId, setDeviceId] = useState<string>('')
  const [trackInfo, setTrackInfo] = useState('')
  const [title, setTitle] = useState(defaultTitle)
  const [showSettings, setShowSettings] = useState(false)
  const [startedAt, setStartedAt] = useState(0)
  const [now, setNow] = useState(Date.now())
  const [, force] = useState(0)
  const [portrait, setPortrait] = useState(() => window.matchMedia('(orientation: portrait)').matches)
  const [pending, setPending] = useState<RecordingMeta[]>([])
  const [resuming, setResuming] = useState<string | null>(null)

  const rerender = useCallback(() => force((n) => n + 1), [])

  // --- Cámara -----------------------------------------------------------------------------
  const startCamera = useCallback(async (id: string) => {
    streamRef.current?.getTracks().forEach((t) => t.stop())
    setError(null)
    if (!navigator.mediaDevices?.getUserMedia) {
      setError(
        window.isSecureContext
          ? 'Este navegador no permite acceder a la cámara.'
          : 'La cámara solo funciona en HTTPS. Abre la app con https:// (ver README).',
      )
      return
    }
    const video: MediaTrackConstraints = {
      width: { ideal: 1920 },
      height: { ideal: 1080 },
      frameRate: { ideal: 30 },
      ...(id ? { deviceId: { exact: id } } : { facingMode: { ideal: 'environment' } }),
    }
    let stream: MediaStream
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video, audio: true })
    } catch (e) {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video, audio: false }) // sin micrófono
      } catch {
        setError(`No se pudo abrir la cámara: ${e instanceof Error ? e.message : e}`)
        return
      }
    }
    streamRef.current = stream
    if (videoRef.current) {
      videoRef.current.srcObject = stream
      await videoRef.current.play().catch(() => undefined)
    }
    const s = stream.getVideoTracks()[0]?.getSettings()
    if (s) setTrackInfo(`${s.width}×${s.height} · ${Math.round(s.frameRate ?? 0)} fps`)
    // Tras conceder permiso ya se conocen los nombres (p. ej. "Cámara ultra gran angular trasera").
    const all = await navigator.mediaDevices.enumerateDevices()
    setDevices(all.filter((d) => d.kind === 'videoinput'))
  }, [])

  useEffect(() => {
    void startCamera(deviceId)
  }, [deviceId, startCamera])

  useEffect(() => {
    const mq = window.matchMedia('(orientation: portrait)')
    const onChange = () => setPortrait(mq.matches)
    mq.addEventListener('change', onChange)
    pendingRecordings().then(setPending, () => undefined)
    return () => {
      mq.removeEventListener('change', onChange)
      streamRef.current?.getTracks().forEach((t) => t.stop())
      recorderRef.current?.uploader?.stop()
      void wakeLockRef.current?.release().catch(() => undefined)
    }
  }, [])

  useEffect(() => {
    if (phase !== 'recording') return
    const t = setInterval(() => setNow(Date.now()), 500)
    const warn = (e: BeforeUnloadEvent) => e.preventDefault()
    window.addEventListener('beforeunload', warn)
    return () => {
      clearInterval(t)
      window.removeEventListener('beforeunload', warn)
    }
  }, [phase])

  // --- Grabación ----------------------------------------------------------------------------
  const start = async () => {
    const stream = streamRef.current
    if (!stream) return
    setError(null)
    try {
      const rec = new MatchRecorder(stream, rerender)
      await rec.start(title.trim() || defaultTitle())
      recorderRef.current = rec
      setStartedAt(Date.now())
      setNow(Date.now())
      setPhase('recording')
      setShowSettings(false)
      try {
        wakeLockRef.current = await (navigator as Navigator & {
          wakeLock?: { request: (t: 'screen') => Promise<{ release: () => Promise<void> }> }
        }).wakeLock?.request('screen') ?? null
      } catch {
        /* sin wake lock: la pantalla puede apagarse */
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  const stop = async () => {
    const rec = recorderRef.current
    if (!rec) return
    setPhase('finishing')
    await rec.stop()
    void wakeLockRef.current?.release().catch(() => undefined)
    wakeLockRef.current = null
    streamRef.current?.getTracks().forEach((t) => t.stop())
    try {
      const match = await rec.uploader!.finish()
      navigate(`/partidos/${match.id}`, { replace: true })
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      setPhase('failed')
    }
  }

  const downloadLocal = async (key: string) => {
    const meta = await localStore.getMeta(key)
    if (!meta) return
    const blob = await localStore.assemble(key)
    downloadBlob(blob, `${meta.title}.${extensionFor(meta.mime)}`)
  }

  const resume = async (meta: RecordingMeta) => {
    setResuming(meta.key)
    setError(null)
    try {
      const up = new ChunkUploader({ ...meta, finished: true }, rerender)
      const match = await up.finish()
      navigate(`/partidos/${match.id}`)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setResuming(null)
    }
  }

  const discard = async (key: string) => {
    if (!confirm('¿Borrar la copia guardada en este móvil? Si no se subió al servidor se perderá.')) return
    await localStore.remove(key)
    setPending(await pendingRecordings())
  }

  const rec = recorderRef.current
  const st = rec?.state
  const elapsed = phase === 'recording' ? (now - startedAt) / 1000 : 0

  return (
    <div className="recorder">
      <video ref={videoRef} playsInline muted autoPlay />

      <div className="rec-top">
        {phase === 'preview' && (
          <button className="icon-btn" onClick={() => navigate('/')} aria-label="Salir">
            <Icon name="close" />
          </button>
        )}
        {phase === 'recording' ? (
          <span className="pill"><span className="dot rec" /> REC {formatDuration(elapsed)}</span>
        ) : (
          <span className="pill">{trackInfo || 'Cámara'}</span>
        )}
        {st && phase === 'recording' && (
          <span className="pill">
            {st.retrying ? '⚠ Sin conexión, guardando en el móvil' : `Subido ${st.uploadedChunks}/${st.recordedChunks}`}
          </span>
        )}
        <div style={{ flex: 1 }} />
        {phase === 'preview' && (
          <button className="icon-btn" onClick={() => setShowSettings((v) => !v)} aria-label="Ajustes">
            <Icon name="settings" />
          </button>
        )}
      </div>

      {showSettings && phase === 'preview' && (
        <div className="rec-settings card">
          <div className="form-grid" style={{ gridTemplateColumns: '1fr' }}>
            <div className="field">
              <label htmlFor="title">Nombre del partido</label>
              <input id="title" type="text" value={title} onChange={(e) => setTitle(e.target.value)} />
            </div>
            {devices.length > 1 && (
              <div className="field">
                <label htmlFor="cam">Cámara (usa la gran angular si cabe toda la pista)</label>
                <select id="cam" value={deviceId} onChange={(e) => setDeviceId(e.target.value)}>
                  <option value="">Trasera (por defecto)</option>
                  {devices.map((d, i) => (
                    <option key={d.deviceId || i} value={d.deviceId}>{d.label || `Cámara ${i + 1}`}</option>
                  ))}
                </select>
              </div>
            )}
            {pending.length > 0 && (
              <div className="field">
                <label>Grabaciones guardadas en este móvil sin subir</label>
                {pending.map((p) => (
                  <div key={p.key} className="row" style={{ justifyContent: 'space-between' }}>
                    <span className="small">{p.title} · {formatBytes(p.bytes)}</span>
                    <div className="row">
                      <button className="btn small primary" disabled={!!resuming} onClick={() => resume(p)}>
                        {resuming === p.key ? 'Subiendo…' : 'Subir'}
                      </button>
                      <button className="btn small" onClick={() => downloadLocal(p.key)} aria-label="Descargar">
                        <Icon name="download" size={18} />
                      </button>
                      <button className="btn small danger" onClick={() => discard(p.key)} aria-label="Borrar">
                        <Icon name="trash" size={18} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {portrait && phase === 'preview' && (
        <div className="portrait-hint">
          <span className="pill">↻ Gira el móvil en horizontal para captar toda la pista</span>
        </div>
      )}

      <div className="rec-bottom">
        {error && <div className="error" style={{ maxWidth: 520 }}>{error}</div>}

        {phase === 'finishing' && st && (
          <div className="card" style={{ width: '100%', maxWidth: 420 }}>
            <ProgressBar
              value={st.recordedChunks ? st.uploadedChunks / st.recordedChunks : 0}
              label={st.retrying ? 'Esperando conexión…' : 'Terminando de subir el vídeo'}
              detail={formatBytes(st.recordedBytes)}
            />
            <p className="small muted" style={{ marginBottom: 0 }}>
              El vídeo original está guardado también en este móvil.
            </p>
          </div>
        )}

        {phase === 'failed' && rec?.meta && (
          <div className="card" style={{ width: '100%', maxWidth: 420, display: 'grid', gap: 10 }}>
            <p className="small" style={{ margin: 0 }}>
              La grabación está a salvo en este móvil ({formatBytes(rec.meta.bytes)}). Puedes descargarla o subirla más
              tarde desde Ajustes ⚙ en esta pantalla.
            </p>
            <button className="btn primary" onClick={() => downloadLocal(rec.meta!.key)}>
              <Icon name="download" size={18} /> Descargar al móvil
            </button>
            <button className="btn" onClick={() => resume(rec.meta!)} disabled={!!resuming}>
              {resuming ? 'Subiendo…' : 'Reintentar subida'}
            </button>
            <button className="btn" onClick={() => navigate('/')}>Volver al inicio</button>
          </div>
        )}

        {(phase === 'preview' || phase === 'recording') && (
          <div className="rec-controls">
            <div className="rec-side">
              {st && phase === 'recording' && <span className="pill small">{formatBytes(st.recordedBytes)}</span>}
            </div>
            <button
              className={`shutter ${phase === 'recording' ? 'on' : ''}`}
              onClick={phase === 'recording' ? stop : start}
              disabled={!streamRef.current && phase === 'preview'}
              aria-label={phase === 'recording' ? 'Detener grabación' : 'Empezar a grabar'}
            >
              <span />
            </button>
            <div className="rec-side" />
          </div>
        )}
        {phase === 'recording' && (
          <span className="small muted">No salgas de la app ni bloquees el móvil mientras grabas.</span>
        )}
      </div>
    </div>
  )
}
