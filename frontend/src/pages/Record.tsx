import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Icon } from '../components/ui'
import { errorText, formatBytes, formatDuration } from '../lib/format'
import { keepScreenOn } from '../lib/platform'
import { newId, store, type MatchMeta } from '../lib/store'

type Phase = 'preview' | 'recording' | 'finishing'

const CHUNK_MS = 4000

const MIME_CANDIDATES = [
  'video/mp4;codecs=avc1.640028,mp4a.40.2',
  'video/mp4;codecs=avc1,mp4a.40.2',
  'video/mp4',
  'video/webm;codecs=vp9,opus',
  'video/webm',
]

const defaultTitle = () =>
  `Partido ${new Date().toLocaleDateString('es-ES', { day: '2-digit', month: '2-digit' })} ${new Date().toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' })}`

// iOS llama a la ultra gran angular "Cámara ultra gran angular trasera" / "Back Ultra Wide Camera".
const isUltraWide = (d: MediaDeviceInfo) => /ultra/i.test(d.label)
const isBack = (d: MediaDeviceInfo) => /(trasera|back|rear|posterior|environment)/i.test(d.label)

export default function RecordPage() {
  const navigate = useNavigate()
  const videoRef = useRef<HTMLVideoElement>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const recorderRef = useRef<MediaRecorder | null>(null)
  const metaRef = useRef<MatchMeta | null>(null)
  const writeChain = useRef<Promise<void>>(Promise.resolve())
  const releaseScreen = useRef<(() => void) | null>(null)
  const autoPicked = useRef(false)

  const [phase, setPhase] = useState<Phase>('preview')
  const [error, setError] = useState<string | null>(null)
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([])
  const [deviceId, setDeviceId] = useState('')
  const [trackInfo, setTrackInfo] = useState('')
  const [title, setTitle] = useState(defaultTitle)
  const [showSettings, setShowSettings] = useState(false)
  const [startedAt, setStartedAt] = useState(0)
  const [now, setNow] = useState(Date.now())
  const [bytes, setBytes] = useState(0)
  const [portrait, setPortrait] = useState(() => window.matchMedia('(orientation: portrait)').matches)

  const startCamera = useCallback(async (id: string) => {
    streamRef.current?.getTracks().forEach((t) => t.stop())
    setError(null)
    if (!navigator.mediaDevices?.getUserMedia) {
      setError(window.isSecureContext ? 'Este navegador no permite usar la cámara.' : 'La cámara solo funciona con https://')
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
        stream = await navigator.mediaDevices.getUserMedia({ video, audio: false })
      } catch {
        setError(`No se pudo abrir la cámara: ${errorText(e)}`)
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
    // Tras dar permiso ya se ven los nombres de las cámaras: se elige la ultra gran angular.
    const cams = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput')
    setDevices(cams)
    if (!autoPicked.current) {
      autoPicked.current = true
      const ultra = cams.find((d) => isUltraWide(d) && (isBack(d) || !/front|frontal|delantera/i.test(d.label)))
      if (ultra && ultra.deviceId && ultra.deviceId !== s?.deviceId) setDeviceId(ultra.deviceId)
    }
  }, [])

  useEffect(() => {
    void startCamera(deviceId)
  }, [deviceId, startCamera])

  useEffect(() => {
    const mq = window.matchMedia('(orientation: portrait)')
    const onChange = () => setPortrait(mq.matches)
    mq.addEventListener('change', onChange)
    return () => {
      mq.removeEventListener('change', onChange)
      streamRef.current?.getTracks().forEach((t) => t.stop())
      if (recorderRef.current?.state === 'recording') recorderRef.current.stop()
      releaseScreen.current?.()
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

  const start = async () => {
    const stream = streamRef.current
    if (!stream) return
    setError(null)
    try {
      if (typeof MediaRecorder === 'undefined') throw new Error('Este navegador no permite grabar vídeo')
      await store.persist()
      const settings = await store.getSettings()
      const mime = MIME_CANDIDATES.find((m) => MediaRecorder.isTypeSupported(m)) ?? ''
      const recorder = new MediaRecorder(stream, {
        ...(mime ? { mimeType: mime } : {}),
        videoBitsPerSecond: settings.bitrate,
        audioBitsPerSecond: 128_000,
      })
      const s = stream.getVideoTracks()[0]?.getSettings()
      const meta: MatchMeta = {
        id: newId(),
        title: title.trim() || defaultTitle(),
        createdAt: Date.now(),
        mime: recorder.mimeType || mime || 'video/mp4',
        chunks: 0,
        bytes: 0,
        duration: 0,
        width: s?.width ?? 0,
        height: s?.height ?? 0,
        source: 'recorded',
        finished: false,
        analysis: null,
      }
      await store.saveMatch(meta)
      metaRef.current = meta
      const t0 = Date.now()
      recorder.ondataavailable = (e) => {
        if (!e.data?.size) return
        const blob = e.data
        // Encadenado para conservar el orden de los trozos.
        writeChain.current = writeChain.current.then(async () => {
          try {
            await store.putChunk(meta.id, meta.chunks, blob)
            meta.chunks += 1
            meta.bytes += blob.size
            meta.duration = (Date.now() - t0) / 1000
            await store.saveMatch(meta)
            setBytes(meta.bytes)
          } catch (err) {
            setError(`No se pudo guardar en el móvil: ${errorText(err)}`)
          }
        })
      }
      recorder.start(CHUNK_MS)
      recorderRef.current = recorder
      setStartedAt(t0)
      setNow(t0)
      setBytes(0)
      setPhase('recording')
      setShowSettings(false)
      releaseScreen.current = await keepScreenOn()
    } catch (e) {
      setError(errorText(e))
    }
  }

  const stop = async () => {
    const r = recorderRef.current
    const meta = metaRef.current
    if (!r || !meta) return
    setPhase('finishing')
    const duration = (Date.now() - startedAt) / 1000
    if (r.state !== 'inactive') {
      await new Promise<void>((resolve) => {
        r.addEventListener('stop', () => resolve(), { once: true })
        r.stop()
      })
    }
    await writeChain.current
    releaseScreen.current?.()
    releaseScreen.current = null
    streamRef.current?.getTracks().forEach((t) => t.stop())
    meta.finished = true
    meta.duration = duration
    await store.saveMatch(meta)
    navigate(`/partidos/${meta.id}`, { replace: true })
  }

  const elapsed = phase === 'recording' ? (now - startedAt) / 1000 : 0
  const current = devices.find((d) => d.deviceId === deviceId)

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
          <span className="pill">{current && isUltraWide(current) ? 'Gran angular 0,5× · ' : ''}{trackInfo || 'Cámara'}</span>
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
                <label htmlFor="cam">Cámara (la ultra gran angular capta toda la pista)</label>
                <select id="cam" value={deviceId} onChange={(e) => setDeviceId(e.target.value)}>
                  <option value="">Trasera (por defecto)</option>
                  {devices.map((d, i) => (
                    <option key={d.deviceId || i} value={d.deviceId}>{d.label || `Cámara ${i + 1}`}</option>
                  ))}
                </select>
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
        {phase === 'finishing' && <span className="pill">Guardando…</span>}
        {(phase === 'preview' || phase === 'recording') && (
          <div className="rec-controls">
            <div className="rec-side">
              {phase === 'recording' && <span className="pill small">{formatBytes(bytes)}</span>}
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
        {phase === 'preview' && (
          <span className="small muted" style={{ textAlign: 'center', maxWidth: 520 }}>
            Coloca el móvil en alto (trípode o grada), en la línea de medio campo, con toda la pista a la vista.
          </span>
        )}
        {phase === 'recording' && (
          <span className="small muted">No bloquees el móvil ni cambies de app: se cortaría la grabación.</span>
        )}
      </div>
    </div>
  )
}
