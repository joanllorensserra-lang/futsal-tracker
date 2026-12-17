import { useEffect, useRef, useState } from 'react'
import { TopBar } from '../components/ui'
import { BallDetector } from '../lib/detector'
import { errorText, formatBytes } from '../lib/format'
import { store, type Settings } from '../lib/store'

export default function SettingsPage() {
  const [s, setS] = useState<Settings | null>(null)
  const [model, setModel] = useState<{ name: string; size: number } | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    store.getSettings().then(setS)
    store.getKV<{ name: string; data: ArrayBuffer }>('custom-model').then((m) => m && setModel({ name: m.name, size: m.data.byteLength }))
  }, [])

  const update = async (patch: Partial<Settings>) => {
    if (!s) return
    const next = { ...s, ...patch }
    setS(next)
    await store.saveSettings(next)
  }

  const loadModel = async (file: File) => {
    setError(null)
    setMsg(null)
    try {
      if (!file.name.toLowerCase().endsWith('.onnx')) throw new Error('El modelo tiene que ser un archivo .onnx')
      const data = await file.arrayBuffer()
      // Se prueba antes de guardarlo.
      const det = await BallDetector.load({ name: file.name, data: data.slice(0) })
      det.release()
      await store.setKV('custom-model', { name: file.name, data })
      setModel({ name: file.name, size: data.byteLength })
      setMsg('Modelo cargado. Se usará en los próximos análisis.')
    } catch (e) {
      setError(`No se pudo cargar el modelo: ${errorText(e)}`)
    }
  }

  if (!s) return null

  return (
    <>
      <TopBar title="Ajustes" />
      <main className="page">
        <section className="card form-grid">
          <h3 style={{ margin: 0 }}>Análisis</h3>
          <div className="field">
            <label>Precisión</label>
            <div className="segmented">
              <button className={s.quality === 'normal' ? 'active' : ''} onClick={() => update({ quality: 'normal' })}>Normal (rápido)</button>
              <button className={s.quality === 'alta' ? 'active' : ''} onClick={() => update({ quality: 'alta' })}>Alta (balón lejano)</button>
            </div>
          </div>
          <div className="field">
            <label htmlFor="fps">Fotogramas analizados por segundo <output>{s.sampleFps}</output></label>
            <input id="fps" type="range" min={3} max={10} step={1} value={s.sampleFps} onChange={(e) => update({ sampleFps: Number(e.target.value) })} />
            <span className="small muted">Más = sigue mejor los pases rápidos, pero tarda más.</span>
          </div>
          <div className="field">
            <label htmlFor="zoom">Zoom de la cámara virtual <output>{s.zoom.toFixed(1)}×</output></label>
            <input id="zoom" type="range" min={1.3} max={3} step={0.1} value={s.zoom} onChange={(e) => update({ zoom: Number(e.target.value) })} />
          </div>
        </section>

        <section className="card form-grid">
          <h3 style={{ margin: 0 }}>Grabación</h3>
          <div className="field">
            <label>Calidad del vídeo</label>
            <div className="segmented">
              {[
                [4_000_000, 'Ahorro'],
                [6_000_000, 'Normal'],
                [10_000_000, 'Alta'],
              ].map(([b, label]) => (
                <button key={b} className={s.bitrate === b ? 'active' : ''} onClick={() => update({ bitrate: b as number })}>{label}</button>
              ))}
            </div>
            <span className="small muted">Un partido de 40 min ocupa ~{formatBytes((s.bitrate / 8) * 2400)}.</span>
          </div>
        </section>

        <section className="card form-grid">
          <h3 style={{ margin: 0 }}>Modelo de IA</h3>
          <p className="small muted" style={{ margin: 0 }}>
            {model
              ? `Usando tu modelo: ${model.name} (${formatBytes(model.size)}).`
              : 'Usando el modelo genérico (YOLO11n). Reconoce balones, pero en fútbol sala se confunde a menudo. Un modelo entrenado con fotogramas de tus partidos (ver docs/ENTRENAMIENTO.md) acierta mucho más.'}
          </p>
          <div className="row">
            <button className="btn" onClick={() => fileRef.current?.click()}>Cargar modelo (.onnx)</button>
            {model && (
              <button className="btn danger" onClick={async () => {
                await store.deleteKV('custom-model')
                setModel(null)
                setMsg('Se vuelve a usar el modelo genérico.')
              }}>Quitar</button>
            )}
          </div>
          <input ref={fileRef} type="file" accept=".onnx,application/octet-stream" hidden onChange={(e) => {
            const f = e.target.files?.[0]
            e.target.value = ''
            if (f) void loadModel(f)
          }} />
          {msg && <div className="notice">{msg}</div>}
          {error && <div className="error">{error}</div>}
        </section>
      </main>
    </>
  )
}
