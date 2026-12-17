import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import qrcode from 'qrcode-generator'
import { Icon } from '../components/ui'
import { errorText, formatBytes, formatDuration } from '../lib/format'
import { LOUD_STEP, LiveLoudness } from '../lib/loudness'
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
  // Grabación con 2 móviles: el principal (izquierda) muestra un QR; el otro lo escanea y abre
  // esta misma pantalla como cámara derecha (?par=ID&lado=der).
  const [params] = useSearchParams()
  const joinedPair = params.get('par')
  const isRight = !!joinedPair && params.get('lado') === 'der'
  const [pairId, setPairId] = useState<string | null>(joinedPair)
  const [showQr, setShowQr] = useState(false)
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
  const [title, setTitle] = useState(() => params.get('t') || defaultTitle())
  const [showSettings, setShowSettings] = useState(false)
  const loudRef = useRef<LiveLoudness | null>(null)
  // Horas de grabación que caben en el móvil (como Veo Go, que pide ~6 GB por hora y móvil).
  const [hoursLeft, setHoursLeft] = useState<number | null>(null)
  useEffect(() => {
    void (async () => {
      const [e, s] = await Promise.all([store.estimate(), store.getSettings()])
      if (!e || !e.quota) return
      const bytesPerHour = ((s.bitrate + 128_000) / 8) * 3600
      setHoursLeft(Math.max(0, e.quota - e.usage) / bytesPerHour)
    })()
  }, [])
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
    // El medidor de ruido se crea ya, dentro del toque (si no, el navegador no lo deja arrancar).
    let live: LiveLoudness | null = null
    try {
      if (stream.getAudioTracks().length) live = new LiveLoudness(stream)
    } catch {
      live = null
    }
    loudRef.current = live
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
        ...(pairId ? { pair: { id: pairId, side: isRight ? ('der' as const) : ('izq' as const) } } : {}),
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
            if (live) meta.loudness = { step: LOUD_STEP, db: live.db }
            await store.saveMatch(meta)
            setBytes(meta.bytes)
          } catch (err) {
            setError(`No se pudo guardar en el móvil: ${errorText(err)}`)
          }
        })
      }
      // Hora exacta de inicio (reloj del móvil, sincronizado por internet): sirve para unir 2 móviles.
      recorder.addEventListener('start', () => {
        meta.startedAt = Date.now()
        void store.saveMatch(meta)
      }, { once: true })
      recorder.start(CHUNK_MS)
      recorderRef.current = recorder
      setStartedAt(t0)
      setNow(t0)
      setBytes(0)
      setPhase('recording')
      setShowSettings(false)
      setShowQr(false)
      releaseScreen.current = await keepScreenOn()
    } catch (e) {
      live?.stop()
      loudRef.current = null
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
    if (loudRef.current) {
      meta.loudness = { step: LOUD_STEP, db: loudRef.current.db }
      loudRef.current.stop()
      loudRef.current = null
    }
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
        {pairId && <span className="pill">{isRight ? 'Cámara DERECHA' : 'Cámara IZQUIERDA'}</span>}
        <div style={{ flex: 1 }} />
        {phase === 'preview' && !isRight && (
          <button
            className={`pill-btn ${pairId ? 'on' : ''}`}
            onClick={() => {
              if (pairId) {
                setShowQr((v) => !v)
              } else {
                setPairId(newId())
                setShowQr(true)
              }
            }}
          >
            2 móviles
          </button>
        )}
        {phase === 'preview' && (
          <button className="icon-btn" onClick={() => setShowSettings((v) => !v)} aria-label="Ajustes">
            <Icon name="settings" />
          </button>
        )}
      </div>

      {showQr && pairId && phase === 'preview' && !isRight && (
        <div className="rec-settings card pair-card">
          <PairQr url={`${location.origin}${import.meta.env.BASE_URL}grabar?par=${pairId}&lado=der&t=${encodeURIComponent(title)}`} />
          <div style={{ display: 'grid', gap: 8 }}>
            <b>Grabar con 2 móviles</b>
            <ol className="small" style={{ margin: 0, paddingLeft: 18, display: 'grid', gap: 4 }}>
              <li>Con el otro móvil abre la <b>Cámara</b>, apunta a este código y toca el enlace.</li>
              <li>Pon los dos móviles <b>juntos en el trípode</b>, en horizontal, en alto y en el medio campo: <b>este</b> a la <b>mitad izquierda</b>, el otro a la derecha, con un poco de pista repetida en el centro.</li>
              <li>Comprueba que entre los dos se ve <b>toda la pista</b> (no hace falta que se vean las líneas).</li>
              <li>Dale a grabar en los dos (da igual el orden) y <b>no muevas el trípode</b> hasta el final.</li>
              <li>Al acabar, el otro móvil te envía su vídeo por AirDrop y la app une las dos imágenes sola.</li>
            </ol>
            <div className="row">
              <button className="btn small" onClick={() => setShowQr(false)}>Ocultar</button>
              <button className="btn small" onClick={() => { setPairId(null); setShowQr(false) }}>Volver a 1 móvil</button>
            </div>
          </div>
        </div>
      )}

      {isRight && phase === 'preview' && (
        <div className="portrait-hint" style={{ bottom: 200 }}>
          <span className="pill">Cámara derecha de «{title}»: apunta a la mitad derecha de la pista y pulsa grabar</span>
        </div>
      )}

      {showSettings && phase === 'preview' && (
        <div className="rec-settings card">
          <div className="form-grid" style={{ gridTemplateColumns: '1fr' }}>
            <button className="btn small" style={{ width: 'fit-content' }} onClick={() => navigate('/balon?volver=/grabar')}>
              <Icon name="ball" size={16} /> Foto del balón (mejora la detección)
            </button>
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
        {phase === 'preview' && hoursLeft != null && hoursLeft < 2 && (
          <span className="pill" style={{ background: 'rgba(180,40,40,.8)' }}>
            Poco espacio: caben ~{hoursLeft < 1 ? `${Math.round(hoursLeft * 60)} min` : `${hoursLeft.toFixed(1)} h`} de vídeo. Libera espacio o baja la calidad en Ajustes.
          </span>
        )}
        {phase === 'preview' && (
          <span className="small muted" style={{ textAlign: 'center', maxWidth: 520 }}>
            Coloca el móvil en alto (trípode o grada), en la línea de medio campo, con toda la pista a la vista.
          </span>
        )}
        {phase === 'recording' && (
          <span className="small muted">No bloquees el móvil, no cambies de app y no muevas el trípode.</span>
        )}
      </div>
    </div>
  )
}

/** Código QR (SVG) con el enlace para que el segundo móvil se una como cámara derecha. */
function PairQr({ url }: { url: string }) {
  const qr = qrcode(0, 'M')
  qr.addData(url)
  qr.make()
  const n = qr.getModuleCount()
  const cells: string[] = []
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) cells.push(`M${c},${r}h1v1h-1z`)
  return (
    <svg className="pair-qr" viewBox={`-2 -2 ${n + 4} ${n + 4}`} role="img" aria-label="Código QR para el segundo móvil">
      <rect x={-2} y={-2} width={n + 4} height={n + 4} fill="#fff" />
      <path d={cells.join('')} fill="#000" />
    </svg>
  )
}