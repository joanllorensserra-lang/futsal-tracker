import { useEffect, useMemo, useRef, useState, type MouseEvent } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { Icon, ProgressBar, TopBar } from '../components/ui'
import { computeAction, type ActionResult, type Court } from '../lib/action'
import { MatchAnalyzer, type AnalyzeProgress } from '../lib/analyzer'
import { computeCameraPath, cropAt, type CameraPath } from '../lib/camera'
import { FollowExporter, saveVideo } from '../lib/exporter'
import { errorText, formatDuration, parseDuration } from '../lib/format'
import { keepScreenOn } from '../lib/platform'
import { store, type AnalysisData, type MatchMeta, type Settings } from '../lib/store'
import { AnalysisBadge } from './Matches'

type View = 'follow' | 'full'

export default function MatchView() {
  const { id = '' } = useParams()
  const navigate = useNavigate()
  const [match, setMatch] = useState<MatchMeta | null>(null)
  const [video, setVideo] = useState<Blob | null>(null)
  const [videoUrl, setVideoUrl] = useState('')
  const [analysis, setAnalysis] = useState<AnalysisData | null>(null)
  const [settings, setSettings] = useState<Settings | null>(null)
  const [view, setView] = useState<View>('follow')
  const [showBall, setShowBall] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  // Marcar la pista: se tocan sus 4 esquinas sobre la imagen completa.
  const [editingCourt, setEditingCourt] = useState<Court | null>(null)

  const [progress, setProgress] = useState<AnalyzeProgress | null>(null)
  const analyzerRef = useRef<MatchAnalyzer | null>(null)

  const [exportProgress, setExportProgress] = useState<number | null>(null)
  const [exported, setExported] = useState<Blob | null>(null)
  const exporterRef = useRef<FollowExporter | null>(null)
  const [range, setRange] = useState({ from: '0:00', to: '' })
  const [outHeight, setOutHeight] = useState(720)

  const reload = async () => {
    const m = await store.getMatch(id)
    if (!m) {
      setError('Partido no encontrado')
      return
    }
    setMatch(m)
    setAnalysis((await store.getAnalysis(id)) ?? null)
  }

  useEffect(() => {
    let url = ''
    ;(async () => {
      try {
        let m = await store.getMatch(id)
        if (!m) throw new Error('Partido no encontrado')
        if (m.analysis?.status === 'running') m = await store.updateMatch(id, { analysis: { ...m.analysis, status: 'paused' } })
        // Si el móvil suele ponerse en el mismo sitio, se reutiliza la pista del último partido.
        if (!m.court) {
          const last = await store.getKV<Court>('last-court')
          if (last) {
            m = await store.updateMatch(id, { court: last })
            setNotice('Se ha usado la pista marcada en el último partido. Si el móvil estaba en otro sitio, vuelve a marcarla.')
          }
        }
        setMatch(m)
        setSettings(await store.getSettings())
        setAnalysis((await store.getAnalysis(id)) ?? null)
        const blob = await store.getVideo(m)
        url = URL.createObjectURL(blob)
        setVideo(blob)
        setVideoUrl(url)
      } catch (e) {
        setError(errorText(e))
      }
    })()
    return () => {
      analyzerRef.current?.cancel()
      exporterRef.current?.stop()
      if (url) URL.revokeObjectURL(url)
    }
  }, [id])

  // Jugada (balón o jugadores) y cámara virtual; se recalcula al cambiar el zoom o la pista.
  const track = useMemo<{ action: ActionResult; path: CameraPath } | null>(() => {
    if (!analysis || !settings || !analysis.detections.length) return null
    const action = computeAction(analysis, match?.court)
    const path = computeCameraPath(action.targets, analysis.width, analysis.height, analysis.sampleFps, { zoom: settings.zoom })
    return { action, path }
  }, [analysis, settings, match?.court])

  const analyze = async () => {
    if (!match || !settings) return
    setError(null)
    const release = await keepScreenOn()
    const a = new MatchAnalyzer(match, setProgress)
    analyzerRef.current = a
    try {
      setProgress({ progress: match.analysis?.progress ?? 0, done: 0, total: 0, backend: '…', etaS: null, msSeek: 0, msDetect: 0 })
      const data = await a.run({ sampleFps: settings.sampleFps, quality: settings.quality })
      const m = await store.getMatch(id)
      if (m?.analysis) await store.saveMatch({ ...m, analysis: { ...m.analysis, coverage: computeAction(data, m.court).ballCoverage } })
    } catch (e) {
      setError(errorText(e))
    } finally {
      release()
      analyzerRef.current = null
      setProgress(null)
      await reload()
    }
  }

  const changeZoom = async (zoom: number) => {
    if (!settings) return
    const s = { ...settings, zoom }
    setSettings(s)
    await store.saveSettings(s)
  }

  const saveCourt = async (court: Court | null) => {
    setEditingCourt(null)
    setNotice(null)
    if (!court) return
    setMatch(await store.updateMatch(id, { court }))
    await store.setKV('last-court', court)
  }

  const exportFollowed = async () => {
    if (!video || !track || !match) return
    const from = parseDuration(range.from) || 0
    const to = range.to ? parseDuration(range.to) : match.duration
    if (!Number.isFinite(to) || to <= from) {
      setError('Revisa el tramo: el final tiene que ser después del inicio')
      return
    }
    setError(null)
    setExported(null)
    const release = await keepScreenOn()
    const ex = new FollowExporter(video, track.path)
    exporterRef.current = ex
    setExportProgress(0)
    try {
      setExported(await ex.run({ from, to, outHeight, onProgress: setExportProgress }))
    } catch (e) {
      setError(errorText(e))
    } finally {
      release()
      exporterRef.current = null
      setExportProgress(null)
    }
  }

  const remove = async () => {
    if (!confirm('¿Borrar este partido del móvil? No se puede deshacer.')) return
    await store.removeMatch(id)
    navigate('/partidos', { replace: true })
  }

  const rename = async (title: string) => {
    if (!match || !title.trim() || title === match.title) return
    setMatch(await store.updateMatch(id, { title: title.trim() }))
  }

  const onMetadata = async (el: HTMLVideoElement) => {
    if (!match) return
    const patch: Partial<MatchMeta> = {}
    if (!match.width && el.videoWidth) Object.assign(patch, { width: el.videoWidth, height: el.videoHeight })
    if (!match.duration && Number.isFinite(el.duration)) patch.duration = el.duration
    if (Object.keys(patch).length) setMatch(await store.updateMatch(id, patch))
  }

  if (error && !match) {
    return (
      <>
        <TopBar title="Partido" back="/partidos" />
        <main className="page"><div className="error">{error}</div></main>
      </>
    )
  }
  if (!match) return null

  const a = match.analysis
  const running = !!progress
  const editing = !!editingCourt
  const showFull = view === 'full' || editing || !track

  return (
    <>
      <TopBar
        title=""
        back="/partidos"
        right={
          <button className="btn small danger" onClick={remove} aria-label="Borrar partido">
            <Icon name="trash" size={18} />
          </button>
        }
      />
      <main className="page">
        <input className="title-input" defaultValue={match.title} onBlur={(e) => void rename(e.target.value)} />
        <div className="row">
          <AnalysisBadge m={match} running={running} />
          <span className="small muted">
            {new Date(match.createdAt).toLocaleString('es-ES', { dateStyle: 'short', timeStyle: 'short' })}
            {match.duration ? ` · ${formatDuration(match.duration)}` : ''}
          </span>
        </div>

        {videoUrl && (
          <FollowPlayer
            url={videoUrl}
            path={showFull ? null : track?.path ?? null}
            action={showBall ? track?.action ?? null : null}
            analysis={analysis}
            court={editing ? editingCourt : showFull ? match.court ?? null : null}
            editingCourt={editing}
            onFrameTap={(x, y) => editingCourt && editingCourt.length < 4 && setEditingCourt([...editingCourt, [x, y]])}
            onMetadata={onMetadata}
          />
        )}

        {editing ? (
          <div className="card" style={{ display: 'grid', gap: 10 }}>
            <p className="small" style={{ margin: 0 }}>
              Toca las <b>4 esquinas de la pista</b> en orden ({editingCourt.length}/4). Así la app no tiene en cuenta al público ni a los banquillos.
            </p>
            <div className="row">
              <button className="btn primary" disabled={editingCourt.length < 4} onClick={() => void saveCourt(editingCourt)}>Guardar pista</button>
              <button className="btn" onClick={() => setEditingCourt([])}>Empezar de nuevo</button>
              <button className="btn" onClick={() => void saveCourt(null)}>Cancelar</button>
            </div>
          </div>
        ) : (
          <div className="row" style={{ flexWrap: 'nowrap' }}>
            {track && (
              <div className="segmented" style={{ flex: 1 }}>
                <button className={view === 'follow' ? 'active' : ''} onClick={() => setView('follow')}>Sigue la jugada</button>
                <button className={view === 'full' ? 'active' : ''} onClick={() => setView('full')}>Pista completa</button>
              </div>
            )}
            <button className="btn small" onClick={() => setEditingCourt([])}>{match.court ? 'Cambiar pista' : 'Marcar la pista'}</button>
          </div>
        )}

        {notice && <div className="notice">{notice}</div>}
        {!match.court && !editing && (
          <div className="notice">Marca las 4 esquinas de la pista: así la cámara sigue a los jugadores y no al público.</div>
        )}
        {error && <div className="error">{error}</div>}

        <section className="card" style={{ display: 'grid', gap: 12 }}>
          <h3 style={{ margin: 0 }}>Seguimiento</h3>
          {running ? (
            <>
              <ProgressBar
                value={progress.progress}
                label={`Analizando con la ${progress.backend} del móvil`}
                detail={progress.etaS != null ? `${Math.round(progress.progress * 100)}% · quedan ~${formatDuration(progress.etaS)}` : `${Math.round(progress.progress * 100)}%`}
              />
              <p className="small muted" style={{ margin: 0 }}>
                Deja la app abierta y el móvil cargando. Si la cierras, el análisis sigue donde se quedó.
              </p>
              <button className="btn" onClick={() => analyzerRef.current?.cancel()}>Pausar</button>
            </>
          ) : (
            <>
              {track ? (
                <p className="small muted" style={{ margin: 0 }}>
                  Balón localizado el {Math.round(track.action.ballCoverage * 100)}% del tiempo; el resto la cámara sigue a los jugadores
                  ({Math.round(track.action.actionCoverage * 100)}% del partido con la jugada localizada).
                  {track.action.ballCoverage < 0.4 && ' Para que siga el balón de verdad hace falta un modelo entrenado con tus partidos (Ajustes).'}
                </p>
              ) : (
                <p className="small muted" style={{ margin: 0 }}>
                  La IA busca el balón y a los jugadores en todo el vídeo, en este móvil. Tarda más que el propio partido: déjalo cargando.
                </p>
              )}
              {a?.status !== 'done' && (
                <button className="btn primary" onClick={analyze} disabled={!settings || editing}>
                  <Icon name="analyze" size={18} /> {a && a.progress > 0 ? `Continuar análisis (${Math.round(a.progress * 100)}%)` : 'Analizar partido'}
                </button>
              )}
              {track && settings && (
                <div className="field">
                  <label htmlFor="zoom">Zoom de la cámara <output>{settings.zoom.toFixed(1)}×</output></label>
                  <input id="zoom" type="range" min={1.3} max={3} step={0.1} value={settings.zoom} onChange={(e) => void changeZoom(Number(e.target.value))} />
                </div>
              )}
              {track && (
                <label className="row small" style={{ gap: 8 }}>
                  <input type="checkbox" checked={showBall} onChange={(e) => setShowBall(e.target.checked)} /> Mostrar lo que sigue la cámara
                </label>
              )}
              {a?.status === 'done' && (
                <button className="btn small" onClick={async () => {
                  if (!confirm('¿Repetir el análisis desde el principio?')) return
                  await store.deleteAnalysis(id)
                  await store.updateMatch(id, { analysis: null })
                  await reload()
                }}>Volver a analizar</button>
              )}
            </>
          )}
        </section>

        <section className="card" style={{ display: 'grid', gap: 12 }}>
          <h3 style={{ margin: 0 }}>Guardar en el móvil</h3>
          {track && (
            <>
              <div className="form-grid" style={{ gridTemplateColumns: '1fr 1fr 1fr' }}>
                <div className="field">
                  <label htmlFor="from">Desde</label>
                  <input id="from" type="text" inputMode="numeric" value={range.from} onChange={(e) => setRange({ ...range, from: e.target.value })} />
                </div>
                <div className="field">
                  <label htmlFor="to">Hasta</label>
                  <input id="to" type="text" inputMode="numeric" placeholder={formatDuration(match.duration)} value={range.to} onChange={(e) => setRange({ ...range, to: e.target.value })} />
                </div>
                <div className="field">
                  <label htmlFor="q">Calidad</label>
                  <select id="q" value={outHeight} onChange={(e) => setOutHeight(Number(e.target.value))}>
                    <option value={720}>720p</option>
                    <option value={1080}>1080p</option>
                  </select>
                </div>
              </div>
              {exportProgress != null ? (
                <>
                  <ProgressBar value={exportProgress} label="Creando el vídeo con la cámara que sigue la jugada" />
                  <p className="small muted" style={{ margin: 0 }}>Tarda lo mismo que dura el tramo. No cambies de app.</p>
                  <button className="btn" onClick={() => exporterRef.current?.stop()}>Cancelar</button>
                </>
              ) : (
                <button className="btn primary" onClick={exportFollowed} disabled={running}>
                  <Icon name="ball" size={18} /> Crear vídeo con seguimiento
                </button>
              )}
              {exported && (
                <button className="btn primary" onClick={() => void saveVideo(exported, `${match.title} (seguimiento)`)}>
                  <Icon name="download" size={18} /> Guardar vídeo con seguimiento
                </button>
              )}
            </>
          )}
          <button className="btn" onClick={() => video && void saveVideo(video, match.title)} disabled={!video}>
            <Icon name="download" size={18} /> Guardar vídeo original (pista completa)
          </button>
        </section>
      </main>
    </>
  )
}

/** Reproductor que recorta el vídeo según la cámara virtual en cada fotograma. */
function FollowPlayer({
  url,
  path,
  action,
  analysis,
  court,
  editingCourt,
  onFrameTap,
  onMetadata,
}: {
  url: string
  path: CameraPath | null
  action: ActionResult | null
  analysis: AnalysisData | null
  court: Court | null
  editingCourt: boolean
  onFrameTap: (x: number, y: number) => void
  onMetadata: (v: HTMLVideoElement) => void
}) {
  const boxRef = useRef<HTMLDivElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const videoRef = useRef<HTMLVideoElement>(null)
  const markRef = useRef<HTMLDivElement>(null)
  const [playing, setPlaying] = useState(false)
  const [time, setTime] = useState(0)
  const [duration, setDuration] = useState(0)

  useEffect(() => {
    const v = videoRef.current
    const box = boxRef.current
    const stage = stageRef.current
    if (!v || !box || !stage) return
    let raf = 0
    const frame = () => {
      const bw = box.clientWidth
      const bh = box.clientHeight
      const vw = v.videoWidth || 16
      const vh = v.videoHeight || 9
      let c = cropAt(path, v.currentTime)
      if (!path) {
        // Pista completa: todo el fotograma dentro del recuadro.
        const fit = Math.min(bw / vw, bh / vh)
        c = { cx: 0.5, cy: 0.5, w: bw / (vw * fit), h: bh / (vh * fit) }
      }
      // El "escenario" (vídeo + marcas) se dibuja más grande que el recuadro y desplazado.
      const elW = bw / c.w
      const elH = bh / c.h
      stage.style.width = `${elW}px`
      stage.style.height = `${elH}px`
      stage.style.transform = `translate(${-(c.cx - c.w / 2) * elW}px, ${-(c.cy - c.h / 2) * elH}px)`
      const mark = markRef.current
      if (mark) {
        const t = action && analysis ? action.targets[Math.min(action.targets.length - 1, Math.floor(v.currentTime * analysis.sampleFps))] : null
        if (t && t.src !== 'none' && analysis) {
          mark.style.display = 'block'
          mark.style.left = `${(t.x / analysis.width) * 100}%`
          mark.style.top = `${(t.y / analysis.height) * 100}%`
          mark.className = `track-mark ${t.src}`
        } else mark.style.display = 'none'
      }
      raf = requestAnimationFrame(frame)
    }
    raf = requestAnimationFrame(frame)
    return () => cancelAnimationFrame(raf)
  }, [path, action, analysis])

  const toggle = () => {
    const v = videoRef.current
    if (!v) return
    if (v.paused) void v.play()
    else v.pause()
  }

  const onTap = (e: MouseEvent) => {
    if (!editingCourt) {
      toggle()
      return
    }
    const r = stageRef.current!.getBoundingClientRect()
    const x = (e.clientX - r.left) / r.width
    const y = (e.clientY - r.top) / r.height
    if (x >= 0 && x <= 1 && y >= 0 && y <= 1) onFrameTap(x, y)
  }

  return (
    <div>
      <div className={`follow-box ${editingCourt ? 'editing' : ''}`} ref={boxRef} onClick={onTap}>
        <div className="stage" ref={stageRef}>
          <video
            ref={videoRef}
            src={url}
            playsInline
            preload="metadata"
            onLoadedMetadata={(e) => {
              const v = e.currentTarget
              if (Number.isFinite(v.duration)) setDuration(v.duration)
              onMetadata(v)
            }}
            onDurationChange={(e) => Number.isFinite(e.currentTarget.duration) && setDuration(e.currentTarget.duration)}
            onTimeUpdate={(e) => setTime(e.currentTarget.currentTime)}
            onPlay={() => setPlaying(true)}
            onPause={() => setPlaying(false)}
          />
          {court && court.length > 0 && (
            <svg className="court" viewBox="0 0 1 1" preserveAspectRatio="none">
              <polygon points={court.map(([x, y]) => `${x},${y}`).join(' ')} />
              {editingCourt && court.map(([x, y], i) => <circle key={i} cx={x} cy={y} r={0.012} />)}
            </svg>
          )}
          <div className="track-mark" ref={markRef} />
        </div>
        {!playing && !editingCourt && <div className="play-overlay"><span>▶</span></div>}
      </div>
      <div className="row" style={{ marginTop: 8, flexWrap: 'nowrap' }}>
        <button className="btn small" onClick={toggle}>{playing ? '❚❚' : '▶'}</button>
        <input
          type="range"
          style={{ flex: 1 }}
          min={0}
          max={duration || 1}
          step={0.1}
          value={time}
          onChange={(e) => {
            if (videoRef.current) videoRef.current.currentTime = Number(e.target.value)
          }}
        />
        <span className="small muted" style={{ fontVariantNumeric: 'tabular-nums' }}>
          {formatDuration(time)} / {formatDuration(duration)}
        </span>
      </div>
    </div>
  )
}
