import { useEffect, useRef, useState, type MouseEvent } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { Icon, TopBar } from '../components/ui'
import { loadDetector } from '../lib/analyzer'
import { ballProfile, makeProfile, type BallProfile } from '../lib/ballprofile'
import { errorText } from '../lib/format'

interface Photo {
  canvas: HTMLCanvasElement
  url: string
}

/** Foto del balón (cámara o galería) para que la IA reconozca mejor el balón de tu liga. */
export default function BallPage() {
  const navigate = useNavigate()
  const [params] = useSearchParams()
  // Solo pantallas de la propia app (un enlace manipulado no puede mandarte a otra web).
  const back = ['/', '/grabar', '/ajustes'].includes(params.get('volver') ?? '') ? params.get('volver')! : '/'
  const cameraRef = useRef<HTMLInputElement>(null)
  const galleryRef = useRef<HTMLInputElement>(null)
  const [current, setCurrent] = useState<BallProfile | null>(null)
  const [photo, setPhoto] = useState<Photo | null>(null)
  const [circle, setCircle] = useState<{ x: number; y: number; r: number } | null>(null)
  const [finding, setFinding] = useState(false)
  const [found, setFound] = useState<boolean | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)

  useEffect(() => {
    void ballProfile.get().then((p) => setCurrent(p ?? null))
  }, [])

  const open = async (file: File) => {
    setError(null)
    setSaved(false)
    setFound(null)
    try {
      // La foto se reduce a 1600 px como mucho: sobra para sacar los colores.
      const url = URL.createObjectURL(file)
      const img = new Image()
      img.src = url
      await img.decode().catch(() => {
        throw new Error('No se puede abrir esta imagen. Prueba con otra foto (JPG o PNG).')
      })
      URL.revokeObjectURL(url)
      const scale = Math.min(1, 1600 / Math.max(img.naturalWidth, img.naturalHeight))
      const canvas = document.createElement('canvas')
      canvas.width = Math.round(img.naturalWidth * scale)
      canvas.height = Math.round(img.naturalHeight * scale)
      canvas.getContext('2d', { willReadFrequently: true })!.drawImage(img, 0, 0, canvas.width, canvas.height)
      const shown = await new Promise<string>((r) => canvas.toBlob((b) => r(URL.createObjectURL(b!)), 'image/jpeg', 0.9))
      setPhoto((old) => {
        if (old) URL.revokeObjectURL(old.url)
        return { canvas, url: shown }
      })
      const { width: w, height: h } = canvas
      setCircle({ x: w / 2, y: h / 2, r: Math.min(w, h) * 0.2 })
      await findBall(canvas)
    } catch (e) {
      setError(errorText(e))
    }
  }

  // La IA busca el balón en la foto para marcarlo sola; si no lo encuentra, lo toca el usuario.
  const findBall = async (canvas: HTMLCanvasElement) => {
    setFinding(true)
    try {
      const s = 640 / Math.max(canvas.width, canvas.height)
      const small = document.createElement('canvas')
      small.width = Math.round(canvas.width * s)
      small.height = Math.round(canvas.height * s)
      const ctx = small.getContext('2d', { willReadFrequently: true })!
      ctx.drawImage(canvas, 0, 0, small.width, small.height)
      const detector = await loadDetector()
      try {
        const { balls } = await detector.detect(ctx, [{ x0: 0, y0: 0, w: small.width, h: small.height }], { conf: 0.1, anySize: true })
        const best = balls.sort((a, b) => b.conf - a.conf)[0]
        if (best) {
          setCircle({ x: best.x / s, y: best.y / s, r: (Math.min(best.w, best.h) / 2) / s })
          setFound(true)
        } else setFound(false)
      } finally {
        detector.release()
      }
    } catch {
      setFound(false)
    } finally {
      setFinding(false)
    }
  }

  const tap = (e: MouseEvent<HTMLDivElement>) => {
    if (!photo || !circle) return
    const r = e.currentTarget.getBoundingClientRect()
    const x = ((e.clientX - r.left) / r.width) * photo.canvas.width
    const y = ((e.clientY - r.top) / r.height) * photo.canvas.height
    setCircle({ ...circle, x, y })
  }

  const save = async () => {
    if (!photo || !circle) return
    try {
      const p = makeProfile(photo.canvas, circle.x, circle.y, circle.r)
      await ballProfile.save(p)
      setCurrent(p)
      setSaved(true)
      setPhoto(null)
    } catch (e) {
      setError(errorText(e))
    }
  }

  const remove = async () => {
    if (!confirm('¿Quitar la foto del balón?')) return
    await ballProfile.remove()
    setCurrent(null)
  }

  const W = photo?.canvas.width ?? 1
  const H = photo?.canvas.height ?? 1

  return (
    <>
      <TopBar title="Foto del balón" back={back} />
      <main className="page">
        <p className="small muted" style={{ margin: 0 }}>
          Con una foto del balón que usáis, la IA aprende sus colores y lo reconoce mejor en el vídeo (y deja de confundirlo
          con focos, zapatillas o marcas del suelo). Hazla en el pabellón, con su luz, con el balón en el suelo y que se vea grande.
        </p>

        {current && !photo && (
          <section className="card row" style={{ gap: 14, flexWrap: 'nowrap' }}>
            <img src={current.thumb} alt="Balón guardado" className="ball-thumb" />
            <div style={{ display: 'grid', gap: 6, flex: 1 }}>
              <b>{saved ? 'Balón guardado ✓' : 'Balón guardado'}</b>
              <span className="small muted">
                Se usará al analizar los partidos{saved ? '. Los que ya estaban analizados, pulsa «Volver a analizar» para aprovecharlo.' : '.'}
              </span>
              <button className="btn small danger" style={{ width: 'fit-content' }} onClick={remove}>Quitar</button>
            </div>
          </section>
        )}

        {photo && circle ? (
          <section className="card" style={{ display: 'grid', gap: 12 }}>
            <div className="ball-photo" onClick={tap} style={{ aspectRatio: `${W} / ${H}` }}>
              <img src={photo.url} alt="Foto del balón" />
              <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none">
                <circle cx={circle.x} cy={circle.y} r={circle.r} />
              </svg>
            </div>
            <p className="small" style={{ margin: 0 }}>
              {finding
                ? 'Buscando el balón en la foto…'
                : found
                  ? 'Balón encontrado. Si el círculo no está bien, toca el centro del balón y ajusta el tamaño.'
                  : 'Toca el centro del balón y ajusta el tamaño del círculo para que lo cubra.'}
            </p>
            <div className="field">
              <label htmlFor="br">Tamaño del círculo</label>
              <input id="br" type="range" min={Math.min(W, H) * 0.02} max={Math.min(W, H) * 0.5} step={1} value={circle.r} onChange={(e) => setCircle({ ...circle, r: Number(e.target.value) })} />
            </div>
            <div className="row">
              <button className="btn primary" onClick={save} disabled={finding}>Usar este balón</button>
              <button className="btn" onClick={() => setPhoto(null)}>Cancelar</button>
            </div>
          </section>
        ) : (
          <div className="row">
            <button className="btn primary" onClick={() => cameraRef.current?.click()}>
              <Icon name="record" size={18} /> Hacer foto
            </button>
            <button className="btn" onClick={() => galleryRef.current?.click()}>
              <Icon name="upload" size={18} /> Elegir de la galería
            </button>
          </div>
        )}
        {error && <div className="error">{error}</div>}
        {saved && back !== '/' && (
          <button className="btn" onClick={() => navigate(back)}>Volver</button>
        )}

        {/* "capture" abre directamente la cámara; sin él, se elige entre galería, cámara o archivos. */}
        <input ref={cameraRef} type="file" accept="image/*" capture="environment" hidden onChange={(e) => {
          const f = e.target.files?.[0]
          e.target.value = ''
          if (f) void open(f)
        }} />
        <input ref={galleryRef} type="file" accept="image/*" hidden onChange={(e) => {
          const f = e.target.files?.[0]
          e.target.value = ''
          if (f) void open(f)
        }} />
      </main>
    </>
  )
}
