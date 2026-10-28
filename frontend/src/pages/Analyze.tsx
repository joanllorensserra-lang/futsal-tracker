import { useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { AnalysisForm, loadSavedSettings } from '../components/AnalysisForm'
import { Icon, ProgressBar, TopBar } from '../components/ui'
import { api, formatBytes } from '../lib/api'

export default function AnalyzePage() {
  const navigate = useNavigate()
  const inputRef = useRef<HTMLInputElement>(null)
  const abortRef = useRef<AbortController | null>(null)
  const [file, setFile] = useState<File | null>(null)
  const [title, setTitle] = useState('')
  const [settings, setSettings] = useState(loadSavedSettings)
  const [uploading, setUploading] = useState(false)
  const [progress, setProgress] = useState(0)
  const [error, setError] = useState<string | null>(null)

  const pick = (f: File | undefined) => {
    if (!f) return
    setFile(f)
    if (!title) setTitle(f.name.replace(/\.[^.]+$/, ''))
  }

  const submit = async () => {
    if (!file) return
    setUploading(true)
    setError(null)
    setProgress(0)
    abortRef.current = new AbortController()
    try {
      const match = await api.uploadFile(file, title, setProgress, abortRef.current.signal)
      await api.analyze(match.id, settings)
      navigate(`/partidos/${match.id}`, { replace: true })
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      setUploading(false)
    }
  }

  return (
    <>
      <TopBar title="Analizar vídeo" />
      <main className="page">
        <div
          className={`dropzone ${file ? 'has-file' : ''}`}
          onClick={() => !uploading && inputRef.current?.click()}
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault()
            pick(e.dataTransfer.files[0])
          }}
        >
          <Icon name="upload" size={32} />
          {file ? (
            <>
              <strong>{file.name}</strong>
              <span className="small muted">{formatBytes(file.size)} · toca para cambiar</span>
            </>
          ) : (
            <>
              <strong>Elige un vídeo del partido</strong>
              <span className="small muted">De la galería del móvil o del ordenador (MP4, MOV, WebM…)</span>
            </>
          )}
          <input ref={inputRef} type="file" accept="video/*" hidden onChange={(e) => pick(e.target.files?.[0])} />
        </div>

        <div className="card">
          <div className="field">
            <label htmlFor="t">Nombre del partido</label>
            <input id="t" type="text" value={title} placeholder="Ej. Jornada 5 vs. Club X"
              onChange={(e) => setTitle(e.target.value)} />
          </div>
        </div>

        <div className="card">
          <h3>Ajustes del seguimiento</h3>
          <AnalysisForm value={settings} onChange={setSettings} />
        </div>

        {error && <div className="error">{error}</div>}

        {uploading ? (
          <div className="card" style={{ display: 'grid', gap: 12 }}>
            <ProgressBar value={progress} label={progress < 1 ? 'Subiendo vídeo' : 'Preparando análisis…'} />
            <button className="btn" onClick={() => abortRef.current?.abort()}>Cancelar</button>
          </div>
        ) : (
          <button className="btn primary block" disabled={!file} onClick={submit}>
            <Icon name="analyze" size={20} /> Subir y analizar
          </button>
        )}
      </main>
    </>
  )
}
