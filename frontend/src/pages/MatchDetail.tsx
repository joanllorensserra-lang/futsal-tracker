import { useEffect, useRef, useState } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { AnalysisForm, loadSavedSettings } from '../components/AnalysisForm'
import { Icon, ProgressBar, StatusBadge, TopBar } from '../components/ui'
import { api, formatBytes, formatDuration, type Match, type MediaKind, type TrackData } from '../lib/api'
import { localStore, type RecordingMeta } from '../lib/localStore'
import { saveRemoteFile } from '../lib/platform'

const VIEWS: { kind: MediaKind; label: string }[] = [
  { kind: 'tracked', label: 'Seguimiento' },
  { kind: 'annotated', label: 'Balón detectado' },
  { kind: 'original', label: 'Original' },
]

const STATE_COLORS: Record<string, string> = {
  detected: '#3cdc50',
  interpolated: '#ffc800',
  predicted: '#ff8c00',
  lost: '#2a3240',
}

function Timeline({ track, onSeek }: { track: TrackData; onSeek: (t: number) => void }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const c = ref.current
    if (!c) return
    const w = (c.width = c.clientWidth * devicePixelRatio)
    const h = (c.height = c.clientHeight * devicePixelRatio)
    const ctx = c.getContext('2d')!
    const n = track.points.length
    for (let px = 0; px < w; px++) {
      const i = Math.min(n - 1, Math.floor((px / w) * n))
      ctx.fillStyle = STATE_COLORS[track.points[i][0]]
      ctx.fillRect(px, 0, 1, h)
    }
  }, [track])
  return (
    <canvas
      ref={ref}
      className="timeline"
      onClick={(e) => {
        const r = e.currentTarget.getBoundingClientRect()
        onSeek(((e.clientX - r.left) / r.width) * (track.points.length / track.fps))
      }}
    />
  )
}

function DownloadButton({ url, filename, label, disabled, primary }: {
  url: string
  filename: string
  label: string
  disabled?: boolean
  primary?: boolean
}) {
  const [progress, setProgress] = useState<number | null>(null)
  const [failed, setFailed] = useState(false)
  const run = async () => {
    setFailed(false)
    setProgress(0)
    try {
      await saveRemoteFile(url, filename, setProgress)
    } catch (e) {
      // Cerrar el menú de compartir sin elegir nada no es un error.
      if (!/cancel/i.test(String(e))) setFailed(true)
    } finally {
      setProgress(null)
    }
  }
  return (
    <button className={`btn ${primary ? 'primary' : ''}`} disabled={disabled || progress !== null} onClick={run}>
      <Icon name="download" size={18} />
      {progress !== null ? `Descargando ${Math.round(progress * 100)}%` : failed ? 'Error, reintentar' : label}
    </button>
  )
}

export default function MatchDetail() {
  const { id = '' } = useParams()
  const navigate = useNavigate()
  const videoRef = useRef<HTMLVideoElement>(null)
  const [match, setMatch] = useState<Match | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [view, setView] = useState<MediaKind>('tracked')
  const [title, setTitle] = useState('')
  const [settings, setSettings] = useState(loadSavedSettings)
  const [showSettings, setShowSettings] = useState(false)
  const [track, setTrack] = useState<TrackData | null>(null)
  const [localCopy, setLocalCopy] = useState<RecordingMeta | null>(null)

  const busy = match?.status === 'queued' || match?.status === 'processing'

  useEffect(() => {
    let alive = true
    let timer: ReturnType<typeof setTimeout>
    const load = async () => {
      try {
        const m = await api.getMatch(id)
        if (!alive) return
        setMatch(m)
        setTitle((t) => t || m.title)
        if (m.status === 'queued' || m.status === 'processing') timer = setTimeout(load, 1000)
      } catch (e) {
        if (alive) setError(e instanceof Error ? e.message : String(e))
      }
    }
    void load()
    localStore.listMeta().then((all) => setLocalCopy(all.find((r) => r.serverId === id) ?? null), () => undefined)
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [id, busy])

  useEffect(() => {
    if (match?.status === 'done') api.track(id).then(setTrack, () => setTrack(null))
  }, [id, match?.status, match?.analyzed_at])

  useEffect(() => {
    if (match && !match.files[view]) setView(match.files.tracked ? 'tracked' : 'original')
  }, [match, view])

  // Al terminar un análisis se muestra directamente el vídeo con seguimiento.
  const prevStatus = useRef(match?.status)
  useEffect(() => {
    if (prevStatus.current && prevStatus.current !== 'done' && match?.status === 'done') setView('tracked')
    prevStatus.current = match?.status
  }, [match?.status])

  if (!match) {
    return (
      <>
        <TopBar title="Partido" back="/partidos" />
        <main className="page">{error ? <div className="error">{error}</div> : <p className="muted">Cargando…</p>}</main>
      </>
    )
  }

  const saveTitle = async () => {
    if (title.trim() && title !== match.title) setMatch(await api.rename(id, title.trim()))
  }

  const analyze = async () => {
    setError(null)
    try {
      setMatch(await api.analyze(id, settings))
      setShowSettings(false)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  const remove = async () => {
    if (!confirm('¿Borrar el partido del servidor, con el vídeo original y los resultados?')) return
    await api.remove(id)
    navigate('/partidos', { replace: true })
  }

  const a = match.analysis
  const version = match.analyzed_at ?? match.created_at

  return (
    <>
      <TopBar title={match.title} back="/partidos" right={<StatusBadge status={match.status} />} />
      <main className="page">
        <input className="title-input" value={title} onChange={(e) => setTitle(e.target.value)} onBlur={saveTitle}
          onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} aria-label="Nombre del partido" />

        <div className="tabs">
          {VIEWS.filter((v) => match.files[v.kind]).map((v) => (
            <button key={v.kind} className={`btn small ${view === v.kind ? 'primary' : ''}`} onClick={() => setView(v.kind)}>
              {v.label}
            </button>
          ))}
        </div>

        <div className="player">
          {match.files[view] && (
            <video
              ref={videoRef}
              key={`${view}-${version}`}
              src={api.mediaUrl(id, view, { v: version })}
              poster={match.files.thumb ? api.mediaUrl(id, 'thumb') : undefined}
              controls
              playsInline
              preload="metadata"
            />
          )}
        </div>

        {track && view !== 'original' && (
          <div style={{ display: 'grid', gap: 8 }}>
            <Timeline track={track} onSeek={(t) => videoRef.current && (videoRef.current.currentTime = t)} />
            <div className="legend">
              <span><i style={{ background: STATE_COLORS.detected }} />Detectado</span>
              <span><i style={{ background: STATE_COLORS.interpolated }} />Interpolado</span>
              <span><i style={{ background: STATE_COLORS.predicted }} />Predicho</span>
              <span><i style={{ background: STATE_COLORS.lost }} />Sin balón</span>
            </div>
          </div>
        )}

        {error && <div className="error">{error}</div>}
        {match.status === 'error' && match.error && <div className="error">{match.error}</div>}

        {busy && (
          <div className="card" style={{ display: 'grid', gap: 12 }}>
            <ProgressBar value={match.progress} label={match.stage || 'En cola'} />
            <button className="btn" onClick={() => api.cancel(id)}>Cancelar análisis</button>
          </div>
        )}

        {!busy && (match.status === 'ready' || match.status === 'error' || showSettings) && (
          <div className="card">
            <h3>{a ? 'Volver a analizar' : 'Analizar partido'}</h3>
            <AnalysisForm value={settings} onChange={setSettings} />
            <p className="small muted">
              Si solo cambias zoom, suavidad o calidad, se reutiliza la detección anterior y es mucho más rápido.
            </p>
            <button className="btn primary block" onClick={analyze}>
              <Icon name="ball" size={20} /> {a ? 'Reanalizar' : 'Detectar y seguir el balón'}
            </button>
          </div>
        )}

        {a && (
          <div className="card">
            <div className="row" style={{ justifyContent: 'space-between', marginBottom: 12 }}>
              <h3 style={{ margin: 0 }}>Resultado del análisis</h3>
              {!busy && !showSettings && (
                <button className="btn small" onClick={() => setShowSettings(true)}>Ajustar y reanalizar</button>
              )}
            </div>
            <div className="stats">
              <div className="stat"><b>{Math.round(a.stats.detected * 100)}%</b><span>fotogramas con balón detectado</span></div>
              <div className="stat"><b>{Math.round(a.stats.interpolated * 100)}%</b><span>interpolado (tapado)</span></div>
              <div className="stat"><b>{Math.round(a.stats.lost * 100)}%</b><span>sin balón</span></div>
              <div className="stat"><b>{formatDuration(a.timing.total_s)}</b><span>tiempo de análisis{a.timing.detection_cached ? ' (detección reutilizada)' : ''}</span></div>
            </div>
            <p className="small muted" style={{ marginBottom: 0 }}>
              Procesado a {a.processing.width}×{a.processing.height} · {a.processing.fps} fps · zoom {a.settings.zoom}× ·
              modelo {a.settings.model}
              {a.removed_static_detections > 0 && ` · ${a.removed_static_detections} falsos positivos fijos descartados`}
            </p>
          </div>
        )}

        <div className="card">
          <h3>Descargar</h3>
          <div className="downloads">
            <DownloadButton url={api.mediaUrl(id, 'original', { download: true })}
              filename={`${match.title} - original${match.original.slice(match.original.lastIndexOf('.'))}`}
              label="Vídeo original" />
            <DownloadButton url={api.mediaUrl(id, 'annotated', { download: true, v: version })}
              filename={`${match.title} - balon.mp4`} label="Con balón identificado" disabled={!match.files.annotated} />
            <DownloadButton url={api.mediaUrl(id, 'tracked', { download: true, v: version })}
              filename={`${match.title} - seguimiento.mp4`} label="Con seguimiento" disabled={!match.files.tracked}
              primary={match.files.tracked} />
          </div>
          {match.video && (
            <p className="small muted" style={{ marginBottom: 0 }}>
              Original: {match.video.width}×{match.video.height} · {match.video.fps} fps · {formatDuration(match.video.duration)} ·
              {' '}{match.video.codec.toUpperCase()}{match.video.has_audio ? ' · con audio' : ' · sin audio'}
            </p>
          )}
        </div>

        {localCopy && (
          <div className="card">
            <h3>Copia en este móvil</h3>
            <p className="small muted">
              La grabación original también está guardada en este dispositivo ({formatBytes(localCopy.bytes)}).
            </p>
            <div className="row">
              <button className="btn small" onClick={() => localStore.saveCopy(localCopy.key).catch((e) => setError(String(e)))}>
                <Icon name="download" size={18} /> Guardar en el móvil
              </button>
              <button className="btn small" onClick={async () => {
                await localStore.remove(localCopy.key)
                setLocalCopy(null)
              }}>
                Liberar espacio
              </button>
            </div>
          </div>
        )}

        <button className="btn danger" onClick={remove} disabled={busy}>
          <Icon name="trash" size={18} /> Borrar partido
        </button>
      </main>
    </>
  )
}
