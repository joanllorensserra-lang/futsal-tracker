import { useEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { Icon, ProgressBar, TopBar } from '../components/ui'
import { computeAction, type ActionResult, type Court } from '../lib/action'
import { MatchAnalyzer, type AnalyzeProgress } from '../lib/analyzer'
import { computeCameraPath, cropAt, type CameraPath } from '../lib/camera'
import { FollowExporter, saveVideo, type Segment } from '../lib/exporter'
import { findMoments, type Moment } from '../lib/highlights'
import { FileLoudness, LOUD_STEP } from '../lib/loudness'
import { errorText, formatDuration, parseDuration } from '../lib/format'
import { autoAlign, camRects, layoutOf, mergeAnalyses, panoAspect, parseSecondFileName, secondFileName, syncSecond, type PanoLayout } from '../lib/pano'
import { keepScreenOn } from '../lib/platform'
import { camKey, store, type AnalysisData, type MatchMeta, type Settings } from '../lib/store'
import { AnalysisBadge } from './Matches'

type View = 'follow' | 'full'

export default function MatchView() {
  const { id = '' } = useParams()
  const navigate = useNavigate()
  const [match, setMatch] = useState<MatchMeta | null>(null)
  const [video, setVideo] = useState<Blob | null>(null)
  const [videoUrl, setVideoUrl] = useState('')
  const [video2, setVideo2] = useState<Blob | null>(null)
  const [video2Url, setVideo2Url] = useState('')
  const [aspects, setAspects] = useState<[number, number]>([16 / 9, 16 / 9])
  const [analysis, setAnalysis] = useState<AnalysisData | null>(null)
  const [analysis2, setAnalysis2] = useState<AnalysisData | null>(null)
  const [settings, setSettings] = useState<Settings | null>(null)
  const [view, setView] = useState<View>('follow')
  const [showBall, setShowBall] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [adjusting, setAdjusting] = useState(false)
  const [aligning, setAligning] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)

  // Marcar la pista: se tocan sus 4 esquinas sobre la imagen completa.
  const [editingCourt, setEditingCourt] = useState<Court | null>(null)

  const [progress, setProgress] = useState<(AnalyzeProgress & { cam: string }) | null>(null)
  const analyzerRef = useRef<MatchAnalyzer | null>(null)
  const cancelledRef = useRef(false)

  const [exportProgress, setExportProgress] = useState<number | null>(null)
  const [exported, setExported] = useState<Blob | null>(null)
  const exporterRef = useRef<FollowExporter | null>(null)
  const [range, setRange] = useState({ from: '0:00', to: '' })
  const [outHeight, setOutHeight] = useState(720)
  const [summaryName, setSummaryName] = useState<string | null>(null)
  const loudRef = useRef<FileLoudness | null>(null)
  const [loudProgress, setLoudProgress] = useState<number | null>(null)
  const controlRef = useRef<PlayerControl | null>(null)

  const reload = async () => {
    const m = await store.getMatch(id)
    if (!m) {
      setError('Partido no encontrado')
      return
    }
    setMatch(m)
    setAnalysis((await store.getAnalysis(id)) ?? null)
    setAnalysis2((await store.getAnalysis(camKey(id, 'second'))) ?? null)
  }

  const loadSecond = async (m: MatchMeta) => {
    if (!m.second) {
      setVideo2(null)
      setVideo2Url((u) => (u && URL.revokeObjectURL(u), ''))
      return
    }
    const blob = await store.getVideo(m, 'second')
    setVideo2(blob)
    setVideo2Url((u) => (u && URL.revokeObjectURL(u), URL.createObjectURL(blob)))
  }

  useEffect(() => {
    let url = ''
    ;(async () => {
      try {
        let m = await store.getMatch(id)
        if (!m) throw new Error('Partido no encontrado')
        const fix = (s: MatchMeta['analysis']) => (s?.status === 'running' ? { ...s, status: 'paused' as const } : s)
        if (m.analysis?.status === 'running' || m.second?.analysis?.status === 'running') {
          m = await store.updateMatch(id, { analysis: fix(m.analysis), ...(m.second ? { second: { ...m.second, analysis: fix(m.second.analysis) } } : {}) })
        }
        // Si el móvil suele ponerse en el mismo sitio, se reutiliza la pista del último partido.
        if (!m.court && m.pair?.side !== 'der') {
          const last = await store.getKV<Court>('last-court')
          if (last) {
            const goalsFirst = await store.getKV<boolean>('last-court-goals-first')
            m = await store.updateMatch(id, { court: last, ...(goalsFirst ? { courtOrder: 'goals-first' as const } : {}) })
            setNotice('Se ha usado la pista marcada en el último partido. Si el móvil estaba en otro sitio, vuelve a marcarla.')
          }
        }
        setMatch(m)
        setSettings(await store.getSettings())
        setAnalysis((await store.getAnalysis(id)) ?? null)
        setAnalysis2((await store.getAnalysis(camKey(id, 'second'))) ?? null)
        const blob = await store.getVideo(m)
        url = URL.createObjectURL(blob)
        setVideo(blob)
        setVideoUrl(url)
        await loadSecond(m)
      } catch (e) {
        setError(errorText(e))
      }
    })()
    return () => {
      cancelledRef.current = true
      analyzerRef.current?.cancel()
      exporterRef.current?.stop()
      loudRef.current?.stop()
      if (url) URL.revokeObjectURL(url)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id])

  useEffect(() => () => void (video2Url && URL.revokeObjectURL(video2Url)), [video2Url])

  const layout: PanoLayout | null = useMemo(() => (match ? layoutOf(match, aspects[0], aspects[1]) : null), [match, aspects])

  // Jugada (balón o jugadores) y cámara virtual; se recalcula al cambiar el zoom, la pista o la unión.
  const track = useMemo<{ action: ActionResult; path: CameraPath; merged: AnalysisData } | null>(() => {
    if (!analysis || !settings || !layout || !analysis.detections.length) return null
    const b = layout.two ? analysis2 ?? { ...analysis, detections: [], players: [] } : null
    const merged = mergeAnalyses(analysis, b, layout)
    const action = computeAction(merged, match?.court)
    const path = computeCameraPath(action.targets, merged.width, merged.height, merged.sampleFps, { zoom: settings.zoom })
    return { action, path, merged }
  }, [analysis, analysis2, settings, layout, match?.court])

  // Momentos del resumen: los detectados, salvo que el usuario ya los haya retocado (se guardan).
  const autoMoments = useMemo<Moment[]>(() => {
    if (!track || !match?.court) return []
    return findMoments(track.merged, track.action, match.court, match.courtOrder === 'goals-first', match.loudness)
  }, [track, match?.court, match?.courtOrder, match?.loudness])
  const moments = match?.moments ?? autoMoments

  const analyze = async () => {
    if (!match || !settings) return
    setError(null)
    cancelledRef.current = false
    // El ruido del público se mide a la vez. Tiene que arrancar aquí mismo, dentro del toque.
    if (!match.loudness) startLoudness()
    const release = await keepScreenOn()
    try {
      const cams: ('main' | 'second')[] = match.second ? ['main', 'second'] : ['main']
      for (const cam of cams) {
        if (cancelledRef.current) break
        const m = (await store.getMatch(id))!
        const summary = cam === 'main' ? m.analysis : m.second?.analysis
        if (summary?.status === 'done') continue
        const label = match.second ? (cam === 'main' ? 'cámara izquierda' : 'cámara derecha') : ''
        const a = new MatchAnalyzer(m, (p) => setProgress({ ...p, cam: label }), cam)
        analyzerRef.current = a
        setProgress({ progress: summary?.progress ?? 0, done: 0, total: 0, backend: '…', etaS: null, msSeek: 0, msDetect: 0, cam: label })
        await a.run({ sampleFps: settings.sampleFps, quality: settings.quality })
      }
    } catch (e) {
      setError(errorText(e))
    } finally {
      release()
      analyzerRef.current = null
      setProgress(null)
      await reload()
    }
  }

  // Ruido del público: solo el audio, acelerado y sin que suene. Llamar dentro de un toque.
  const startLoudness = () => {
    if (!video || loudRef.current) return
    try {
      const fl = new FileLoudness(video, (f) => setLoudProgress(f))
      loudRef.current = fl
      setLoudProgress(0)
      void fl.done.then(async (db) => {
        loudRef.current = null
        setLoudProgress(null)
        if (db) setMatch(await store.updateMatch(id, { loudness: { step: LOUD_STEP, db } }))
        else if (!cancelledRef.current) setNotice('No se pudo medir el sonido del vídeo (¿no tiene audio?). Los goles se detectan igual, solo con la imagen.')
      })
    } catch {
      loudRef.current = null
      setLoudProgress(null)
    }
  }

  const pause = () => {
    cancelledRef.current = true
    analyzerRef.current?.cancel()
    loudRef.current?.stop()
  }

  const saveMoments = async (list: Moment[] | undefined) => {
    setMatch(await store.updateMatch(id, { moments: list }))
  }

  const addMoment = async () => {
    const t = controlRef.current?.time() ?? 0
    const m: Moment = { id: `m${Math.round(t * 10)}`, kind: 'manual', t, from: Math.max(0, t - 8), to: t + 4, side: null, score: 1, why: 'Añadida a mano' }
    await saveMoments([...moments, m].sort((a, b) => a.t - b.t))
  }

  const exportSummary = async (kinds: Moment['kind'][]) => {
    if (!video || !track || !layout) return
    const chosen = moments.filter((m) => kinds.includes(m.kind))
    if (!chosen.length) return
    const label = (m: Moment) => `${m.kind === 'gol' ? 'GOL' : m.kind === 'ocasion' ? 'OCASIÓN' : 'JUGADA'} · ${formatDuration(m.t)}`
    // Los tramos que se pisan se unen (con el rótulo del primero).
    const segments: Segment[] = []
    for (const m of chosen) {
      const last = segments[segments.length - 1]
      if (last && m.from <= last.to + 0.5) last.to = Math.max(last.to, m.to)
      else segments.push({ from: m.from, to: m.to, label: label(m) })
    }
    setError(null)
    setExported(null)
    setSummaryName(kinds.includes('ocasion') ? 'resumen' : 'goles')
    const release = await keepScreenOn()
    const ex = new FollowExporter(video, track.path, layout, video2)
    exporterRef.current = ex
    setExportProgress(0)
    try {
      setExported(await ex.run({ segments, outHeight, onProgress: setExportProgress }))
    } catch (e) {
      setError(errorText(e))
    } finally {
      release()
      exporterRef.current = null
      setExportProgress(null)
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
    // Se marcan empezando por las 2 esquinas de una portería: así se sabe dónde están.
    setMatch(await store.updateMatch(id, { court, courtOrder: 'goals-first', moments: undefined }))
    await store.setKV('last-court', court)
    await store.setKV('last-court-goals-first', true)
  }

  const addSecond = async (file: File) => {
    if (!match) return
    setError(null)
    try {
      const info = parseSecondFileName(file.name)
      if (info && match.pair && info.pairId !== match.pair.id) {
        if (!confirm('Este vídeo parece de otro partido. ¿Añadirlo igualmente?')) return
      }
      const key = camKey(id, 'second')
      await store.removeVideo(key)
      await store.putChunk(key, 0, file)
      const offset = info && match.startedAt ? (info.startedAt - match.startedAt) / 1000 : 0
      const m = await store.updateMatch(id, {
        second: { mime: file.type || 'video/mp4', chunks: 1, bytes: file.size, name: file.name, startedAt: info?.startedAt ?? null, offset, overlap: 0.15, dy: 0, analysis: null },
      })
      setMatch(m)
      await loadSecond(m)
      setAnalysis2(null)
      setAdjusting(true)
      setView('full')
      if (video) await runAutoAlign(m, video, file)
      if (!(info && match.startedAt)) setNotice('No se sabe la hora de inicio del segundo vídeo (¿se le cambió el nombre?): ajusta el "Desfase" mirando una jugada clara.')
    } catch (e) {
      setError(errorText(e))
    }
  }

  // Unión automática: se abren los dos vídeos aparte y se busca dónde encajan.
  const runAutoAlign = async (m: MatchMeta, a: Blob, b: Blob) => {
    if (!m.second) return
    setAligning(true)
    const open = async (blob: Blob) => {
      const v = document.createElement('video')
      v.muted = true
      v.playsInline = true
      v.preload = 'auto'
      v.src = URL.createObjectURL(blob)
      await new Promise<void>((r, j) => {
        v.addEventListener('loadeddata', () => r(), { once: true })
        v.addEventListener('error', () => j(new Error('No se pudo abrir el vídeo')), { once: true })
      })
      return v
    }
    let va: HTMLVideoElement | null = null
    let vb: HTMLVideoElement | null = null
    try {
      va = await open(a)
      vb = await open(b)
      const r = await autoAlign(va, vb, m.second.offset)
      const cur = (await store.getMatch(id))!
      if (cur.second) setMatch(await store.updateMatch(id, { second: { ...cur.second, overlap: r.overlap, dy: r.dy } }))
      setNotice(`Imágenes unidas automáticamente (solape del ${Math.round(r.overlap * 100)}%). Si en el centro algo no encaja, corrígelo con los controles.`)
    } catch (e) {
      setError(errorText(e))
    } finally {
      for (const v of [va, vb]) if (v) URL.revokeObjectURL(v.src)
      setAligning(false)
    }
  }

  const updateSecond = async (patch: Partial<NonNullable<MatchMeta['second']>>) => {
    if (!match?.second) return
    setMatch(await store.updateMatch(id, { second: { ...match.second, ...patch } }))
  }

  const removeSecond = async () => {
    if (!confirm('¿Quitar el vídeo de la segunda cámara?')) return
    await store.removeVideo(camKey(id, 'second'))
    const m = await store.updateMatch(id, { second: undefined })
    setMatch(m)
    setAnalysis2(null)
    await loadSecond(m)
    setAdjusting(false)
  }

  const exportFollowed = async () => {
    if (!video || !track || !match || !layout) return
    const from = parseDuration(range.from) || 0
    const to = range.to ? parseDuration(range.to) : match.duration
    if (!Number.isFinite(to) || to <= from) {
      setError('Revisa el tramo: el final tiene que ser después del inicio')
      return
    }
    setError(null)
    setExported(null)
    const release = await keepScreenOn()
    const ex = new FollowExporter(video, track.path, layout, video2)
    exporterRef.current = ex
    setExportProgress(0)
    try {
      setSummaryName(null)
      setExported(await ex.run({ segments: [{ from, to }], outHeight, onProgress: setExportProgress }))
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

  const onMetadata = async (el: HTMLVideoElement, cam: 0 | 1) => {
    if (el.videoWidth) setAspects((a) => (cam === 0 ? [el.videoWidth / el.videoHeight, a[1]] : [a[0], el.videoWidth / el.videoHeight]))
    if (!match || cam === 1) return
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
  if (!match || !layout) return null

  const isRightPhone = match.pair?.side === 'der'
  const mainDone = match.analysis?.status === 'done'
  const allDone = mainDone && (!match.second || match.second.analysis?.status === 'done')
  const partial = Math.round(((match.analysis?.progress ?? 0) + (match.second ? match.second.analysis?.progress ?? 0 : 0)) / (match.second ? 2 : 1) * 100)
  const running = !!progress
  const editing = !!editingCourt
  const showFull = view === 'full' || editing || adjusting || !track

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
          {match.second && <span className="badge">2 cámaras</span>}
          {isRightPhone && <span className="badge">Cámara derecha</span>}
          <span className="small muted">
            {new Date(match.createdAt).toLocaleString('es-ES', { dateStyle: 'short', timeStyle: 'short' })}
            {match.duration ? ` · ${formatDuration(match.duration)}` : ''}
          </span>
        </div>

        {isRightPhone && (
          <section className="card" style={{ display: 'grid', gap: 10 }}>
            <h3 style={{ margin: 0 }}>Envía este vídeo al móvil principal</h3>
            <p className="small muted" style={{ margin: 0 }}>
              Pulsa el botón, elige <b>AirDrop</b> y el otro iPhone (o guárdalo en Archivos / iCloud Drive). En el móvil principal,
              abre el partido y pulsa <b>Añadir vídeo de la cámara derecha</b>. No le cambies el nombre al archivo: lleva la hora para sincronizar.
            </p>
            <button className="btn primary" disabled={!video} onClick={() => video && void saveVideo(video, secondFileName(match.pair!.id, match.startedAt ?? match.createdAt))}>
              <Icon name="upload" size={18} /> Enviar vídeo
            </button>
          </section>
        )}

        {videoUrl && (
          <FollowPlayer
            url={videoUrl}
            url2={video2Url}
            layout={layout}
            path={showFull ? null : track?.path ?? null}
            action={showBall ? track?.action ?? null : null}
            court={editing ? editingCourt : showFull ? match.court ?? null : null}
            editingCourt={editing}
            onFrameTap={(x, y) => editingCourt && editingCourt.length < 4 && setEditingCourt([...editingCourt, [x, y]])}
            controlRef={controlRef}
            onMetadata={onMetadata}
          />
        )}

        {editing ? (
          <div className="card" style={{ display: 'grid', gap: 10 }}>
            <p className="small" style={{ margin: 0 }}>
              Toca primero las <b>2 esquinas de una portería</b> y después las otras 2, dando la vuelta a la pista ({editingCourt.length}/4). Así la app sabe dónde están las porterías (para los goles) y no tiene en cuenta al público ni a los banquillos.
            </p>
            <div className="row">
              <button className="btn primary" disabled={editingCourt.length < 4} onClick={() => void saveCourt(editingCourt)}>Guardar pista</button>
              <button className="btn" onClick={() => setEditingCourt([])}>Empezar de nuevo</button>
              <button className="btn" onClick={() => void saveCourt(null)}>Cancelar</button>
            </div>
          </div>
        ) : !isRightPhone && (
          <div className="row" style={{ flexWrap: 'nowrap' }}>
            {track && !adjusting && (
              <div className="segmented" style={{ flex: 1 }}>
                <button className={view === 'follow' ? 'active' : ''} onClick={() => setView('follow')}>Sigue la jugada</button>
                <button className={view === 'full' ? 'active' : ''} onClick={() => setView('full')}>Pista completa</button>
              </div>
            )}
            <button className="btn small" onClick={() => setEditingCourt([])}>{match.court ? 'Cambiar pista' : 'Marcar la pista'}</button>
          </div>
        )}

        {notice && <div className="notice">{notice}</div>}
        {!match.court && !editing && !isRightPhone && (
          <div className="notice">Marca las 4 esquinas de la pista: así la cámara sigue a los jugadores y no al público.</div>
        )}
        {error && <div className="error">{error}</div>}

        {!isRightPhone && (
          <section className="card" style={{ display: 'grid', gap: 12 }}>
            <h3 style={{ margin: 0 }}>Dos móviles (panorámica)</h3>
            {!match.second ? (
              <>
                <p className="small muted" style={{ margin: 0 }}>
                  {match.pair
                    ? 'Este partido se grabó con 2 móviles. Cuando te llegue el vídeo del otro móvil (AirDrop → Archivos), añádelo aquí.'
                    : 'Si grabaste con un segundo móvil apuntando a la otra mitad de la pista, añade su vídeo para unirlos en una sola imagen.'}
                </p>
                <button className="btn" onClick={() => fileRef.current?.click()} disabled={running}>
                  <Icon name="upload" size={18} /> Añadir vídeo de la cámara derecha
                </button>
              </>
            ) : (
              <>
                <p className="small muted" style={{ margin: 0 }}>Cámara derecha: {match.second.name}</p>
                {adjusting ? (
                  <>
                    <div className="field">
                      <label htmlFor="ov">Solape en el centro <output>{Math.round(match.second.overlap * 100)}%</output></label>
                      <input id="ov" type="range" min={0} max={0.5} step={0.005} value={match.second.overlap} onChange={(e) => void updateSecond({ overlap: Number(e.target.value) })} />
                    </div>
                    <div className="field">
                      <label htmlFor="dy">Altura de la imagen derecha <output>{Math.round(match.second.dy * 100)}%</output></label>
                      <input id="dy" type="range" min={-0.15} max={0.15} step={0.005} value={match.second.dy} onChange={(e) => void updateSecond({ dy: Number(e.target.value) })} />
                    </div>
                    <div className="field">
                      <label htmlFor="off">Desfase <output>{match.second.offset.toFixed(2)} s</output></label>
                      <input id="off" type="range" min={match.second.offset - 2} max={match.second.offset + 2} step={0.02} value={match.second.offset} onChange={(e) => void updateSecond({ offset: Number(e.target.value) })} />
                      <span className="small muted">Pausa en un momento claro (un pase, un chut) y mueve hasta que las dos imágenes coincidan.</span>
                    </div>
                    <div className="row">
                      <button className="btn primary" onClick={() => { setAdjusting(false); setView('follow'); setNotice(null) }} disabled={aligning}>Listo</button>
                      <button className="btn" disabled={aligning || !video || !video2} onClick={() => video && video2 && void runAutoAlign(match, video, video2)}>
                        {aligning ? 'Uniendo…' : 'Unir automáticamente'}
                      </button>
                    </div>
                  </>
                ) : (
                  <div className="row">
                    <button className="btn small" onClick={() => { setAdjusting(true); setView('full') }}>Ajustar la unión</button>
                    <button className="btn small danger" onClick={removeSecond} disabled={running}>Quitar</button>
                  </div>
                )}
              </>
            )}
            <input ref={fileRef} type="file" accept="video/*" hidden onChange={(e) => {
              const f = e.target.files?.[0]
              e.target.value = ''
              if (f) void addSecond(f)
            }} />
          </section>
        )}

        {!isRightPhone && (
          <section className="card" style={{ display: 'grid', gap: 12 }}>
            <h3 style={{ margin: 0 }}>Seguimiento</h3>
            {running ? (
              <>
                <ProgressBar
                  value={progress.progress}
                  label={`Analizando${progress.cam ? ` la ${progress.cam}` : ''} con la ${progress.backend} del móvil`}
                  detail={progress.etaS != null ? `${Math.round(progress.progress * 100)}% · quedan ~${formatDuration(progress.etaS)}` : `${Math.round(progress.progress * 100)}%`}
                />
                <p className="small muted" style={{ margin: 0 }}>
                  Deja la app abierta y el móvil cargando. Si la cierras, el análisis sigue donde se quedó.
                </p>
                <button className="btn" onClick={pause}>Pausar</button>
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
                {!allDone && (
                  <button className="btn primary" onClick={analyze} disabled={!settings || editing}>
                    <Icon name="analyze" size={18} /> {partial > 0 ? `Continuar análisis (${partial}%)` : 'Analizar partido'}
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
                {mainDone && (
                  <button className="btn small" onClick={async () => {
                    if (!confirm('¿Repetir el análisis desde el principio?')) return
                    await store.deleteAnalysis(id)
                    await store.deleteAnalysis(camKey(id, 'second'))
                    await store.updateMatch(id, { analysis: null, ...(match.second ? { second: { ...match.second, analysis: null } } : {}) })
                    await reload()
                  }}>Volver a analizar</button>
                )}
              </>
            )}
          </section>
        )}

        {track && !isRightPhone && (
          <section className="card" style={{ display: 'grid', gap: 12 }}>
            <h3 style={{ margin: 0 }}>Resumen: goles y ocasiones</h3>
            {!match.court ? (
              <p className="small muted" style={{ margin: 0 }}>Marca la pista (empezando por una portería) para que la app encuentre los goles.</p>
            ) : (
              <>
                <p className="small muted" style={{ margin: 0 }}>
                  {plural(moments.filter((m) => m.kind === 'gol').length, 'gol probable', 'goles probables')} y {plural(moments.filter((m) => m.kind === 'ocasion').length, 'ocasión', 'ocasiones')}.
                  {' '}Detectados por cómo se mueve el juego (llegada a portería y saque de centro después{match.loudness ? ', y el grito del público' : ''}): revísalos, quita los que no lo sean y añade los que falten.
                  {match.courtOrder !== 'goals-first' && ' Para acertar con las porterías, vuelve a marcar la pista empezando por las esquinas de una portería.'}
                </p>
                {moments.length > 0 && (
                  <ul className="moments">
                    {moments.map((m) => (
                      <li key={m.id} className={m.kind}>
                        <button className="moment-main" onClick={() => controlRef.current?.seek(Math.max(0, m.t - 5))}>
                          <span className="moment-time">{formatDuration(m.t)}</span>
                          <span className={`badge ${m.kind === 'gol' ? 'done' : ''}`}>{m.kind === 'gol' ? 'Gol' : m.kind === 'ocasion' ? 'Ocasión' : 'Jugada'}</span>
                          <span className="small muted">{m.why}</span>
                        </button>
                        {m.kind !== 'manual' && (
                          <button className="btn small" title={m.kind === 'gol' ? 'No fue gol' : 'Fue gol'} onClick={() => void saveMoments(moments.map((x) => (x.id === m.id ? { ...x, kind: x.kind === 'gol' ? 'ocasion' : 'gol' } : x)))}>
                            {m.kind === 'gol' ? 'No fue gol' : 'Fue gol'}
                          </button>
                        )}
                        <button className="btn small danger" aria-label="Quitar" onClick={() => void saveMoments(moments.filter((x) => x.id !== m.id))}>✕</button>
                      </li>
                    ))}
                  </ul>
                )}
                {!match.loudness && (
                  loudProgress != null ? (
                    <ProgressBar value={loudProgress} label="Escuchando el partido (gritos del público)" />
                  ) : (
                    !running && <button className="btn small" onClick={startLoudness}>Escuchar el sonido del partido (encuentra mejor los goles)</button>
                  )
                )}
                <div className="row">
                  <button className="btn small" onClick={() => void addMoment()}>+ Añadir jugada en este momento</button>
                  {match.moments && <button className="btn small" onClick={() => void saveMoments(undefined)}>Volver a detectar</button>}
                </div>
                {exportProgress == null && (
                  <div className="row">
                    <button className="btn primary" disabled={running || !moments.some((m) => m.kind !== 'ocasion')} onClick={() => void exportSummary(['gol', 'manual'])}>
                      <Icon name="ball" size={18} /> Vídeo de los goles
                    </button>
                    <button className="btn" disabled={running || !moments.length} onClick={() => void exportSummary(['gol', 'ocasion', 'manual'])}>
                      Resumen con ocasiones
                    </button>
                  </div>
                )}
              </>
            )}
          </section>
        )}

        <section className="card" style={{ display: 'grid', gap: 12 }}>
          <h3 style={{ margin: 0 }}>Guardar en el móvil</h3>
          {track && !isRightPhone && (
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
                <button className="btn primary" onClick={() => void saveVideo(exported, `${match.title} (${summaryName ?? 'seguimiento'})`)}>
                  <Icon name="download" size={18} /> {summaryName === 'goles' ? 'Guardar vídeo de los goles' : summaryName ? 'Guardar resumen' : 'Guardar vídeo con seguimiento'}
                </button>
              )}
            </>
          )}
          <button className="btn" onClick={() => video && void saveVideo(video, match.title)} disabled={!video}>
            <Icon name="download" size={18} /> Guardar vídeo original{match.second ? ' (cámara izquierda)' : ' (pista completa)'}
          </button>
        </section>
      </main>
    </>
  )
}

interface PlayerControl {
  seek: (t: number) => void
  time: () => number
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/** Reproductor que recorta la imagen (una cámara o la panorámica de dos) según la cámara virtual. */
function FollowPlayer({
  url,
  url2,
  layout,
  path,
  action,
  court,
  editingCourt,
  onFrameTap,
  onMetadata,
  controlRef,
}: {
  url: string
  url2: string
  layout: PanoLayout
  path: CameraPath | null
  action: ActionResult | null
  court: Court | null
  editingCourt: boolean
  onFrameTap: (x: number, y: number) => void
  onMetadata: (v: HTMLVideoElement, cam: 0 | 1) => void
  controlRef: React.MutableRefObject<PlayerControl | null>
}) {
  const boxRef = useRef<HTMLDivElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const videoRef = useRef<HTMLVideoElement>(null)
  const video2Ref = useRef<HTMLVideoElement>(null)
  const markRef = useRef<HTMLDivElement>(null)
  const [playing, setPlaying] = useState(false)
  const [time, setTime] = useState(0)
  const [duration, setDuration] = useState(0)
  useEffect(() => {
    controlRef.current = {
      seek: (t: number) => {
        if (videoRef.current) videoRef.current.currentTime = t
      },
      time: () => videoRef.current?.currentTime ?? 0,
    }
  }, [controlRef])
  const two = layout.two && !!url2
  const rects = camRects(two ? layout : { ...layout, two: false })
  const aspect = panoAspect(two ? layout : { ...layout, two: false })

  useEffect(() => {
    const v = videoRef.current
    const box = boxRef.current
    const stage = stageRef.current
    if (!v || !box || !stage) return
    let raf = 0
    const frame = () => {
      const bw = box.clientWidth
      const bh = box.clientHeight
      let c = cropAt(path, v.currentTime)
      if (!path) {
        // Imagen completa (o panorámica) dentro del recuadro.
        const fit = Math.min(bw / aspect, bh)
        c = { cx: 0.5, cy: 0.5, w: bw / (aspect * fit), h: bh / fit }
      }
      // El "escenario" (vídeos + marcas) se dibuja más grande que el recuadro y desplazado.
      const elW = bw / c.w
      const elH = bh / c.h
      stage.style.width = `${elW}px`
      stage.style.height = `${elH}px`
      stage.style.transform = `translate(${-(c.cx - c.w / 2) * elW}px, ${-(c.cy - c.h / 2) * elH}px)`
      if (two && video2Ref.current) syncSecond(v, video2Ref.current, layout.offset)
      const mark = markRef.current
      if (mark) {
        const t = action ? action.targets[Math.min(action.targets.length - 1, Math.floor(v.currentTime * action.fps))] : null
        if (t && t.src !== 'none' && action) {
          // Las coordenadas de la jugada están en píxeles de la panorámica (alto = alto del análisis).
          const H = action.height
          mark.style.display = 'block'
          mark.style.left = `${(t.x / (aspect * H)) * 100}%`
          mark.style.top = `${(t.y / H) * 100}%`
          mark.className = `track-mark ${t.src}`
        } else mark.style.display = 'none'
      }
      raf = requestAnimationFrame(frame)
    }
    raf = requestAnimationFrame(frame)
    return () => cancelAnimationFrame(raf)
  }, [path, action, two, aspect, layout.offset])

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

  const place = (i: number) => ({
    left: `${rects[i].x * 100}%`,
    top: `${rects[i].y * 100}%`,
    width: `${rects[i].w * 100}%`,
    height: `${rects[i].h * 100}%`,
  })

  return (
    <div>
      <div className={`follow-box ${editingCourt ? 'editing' : ''}`} ref={boxRef} onClick={onTap}>
        <div className="stage" ref={stageRef}>
          <video
            ref={videoRef}
            src={url}
            playsInline
            preload="metadata"
            style={place(0)}
            onLoadedMetadata={(e) => {
              const v = e.currentTarget
              // Sin esto Safari (y Chrome) no pintan el primer fotograma hasta darle a play.
              if (v.currentTime === 0) v.currentTime = 0.01
              if (Number.isFinite(v.duration)) setDuration(v.duration)
              onMetadata(v, 0)
            }}
            onDurationChange={(e) => Number.isFinite(e.currentTarget.duration) && setDuration(e.currentTarget.duration)}
            onTimeUpdate={(e) => setTime(e.currentTarget.currentTime)}
            onPlay={() => setPlaying(true)}
            onPause={() => setPlaying(false)}
          />
          {two && (
            <video
              ref={video2Ref}
              src={url2}
              playsInline
              muted
              preload="metadata"
              className="second"
              style={{ ...place(1), '--ov': `${(layout.overlap * layout.aspectA) / layout.aspectB}` } as CSSProperties}
              onLoadedMetadata={(e) => {
                if (e.currentTarget.currentTime === 0) e.currentTarget.currentTime = 0.01
                onMetadata(e.currentTarget, 1)
              }}
            />
          )}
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
