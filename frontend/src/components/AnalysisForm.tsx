import { useEffect, useState } from 'react'
import { api, type AnalysisSettings } from '../lib/api'

const PRESETS: Record<string, { label: string; hint: string; settings: AnalysisSettings }> = {
  fast: {
    label: 'Rápido',
    hint: 'Detecta 1 de cada 2 fotogramas. Ideal sin GPU.',
    settings: { imgsz: 960, detect_every: 2, tiles: 1 },
  },
  balanced: {
    label: 'Equilibrado',
    hint: 'Todos los fotogramas a 1280 px.',
    settings: { imgsz: 1280, detect_every: 1, tiles: 1 },
  },
  max: {
    label: 'Máxima',
    hint: 'Divide la imagen en 2 para ver balones muy pequeños. Lento.',
    settings: { imgsz: 1280, detect_every: 1, tiles: 2 },
  },
}

export const DEFAULT_SETTINGS: AnalysisSettings = {
  ...PRESETS.balanced.settings,
  zoom: 2,
  smoothing: 0.6,
  vertical_follow: 0.4,
  zoom_out_when_lost: true,
  output_height: 720,
  conf: 0.15,
}

const STORAGE_KEY = 'futsal-analysis-settings'

export function loadSavedSettings(): AnalysisSettings {
  try {
    return { ...DEFAULT_SETTINGS, ...JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') }
  } catch {
    return DEFAULT_SETTINGS
  }
}

export function AnalysisForm({ value, onChange }: { value: AnalysisSettings; onChange: (s: AnalysisSettings) => void }) {
  const [models, setModels] = useState<string[]>([])
  const [defaultModel, setDefaultModel] = useState('')

  useEffect(() => {
    api.health().then((h) => {
      setModels(h.custom_models)
      setDefaultModel(h.default_model)
    }, () => undefined)
  }, [])

  const set = (patch: AnalysisSettings) => {
    const next = { ...value, ...patch }
    onChange(next)
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
    } catch {
      /* almacenamiento no disponible */
    }
  }

  const preset = Object.entries(PRESETS).find(([, p]) =>
    Object.entries(p.settings).every(([k, v]) => value[k as keyof AnalysisSettings] === v),
  )?.[0]

  return (
    <div className="form-grid">
      <div className="field" style={{ gridColumn: '1 / -1' }}>
        <label>Precisión de la detección</label>
        <div className="segmented">
          {Object.entries(PRESETS).map(([k, p]) => (
            <button key={k} type="button" className={preset === k ? 'active' : ''} onClick={() => set(p.settings)}>
              {p.label}
            </button>
          ))}
        </div>
        <span className="small muted">{preset ? PRESETS[preset].hint : 'Configuración personalizada'}</span>
      </div>

      <div className="field">
        <label htmlFor="zoom">Zoom del seguimiento <output>{value.zoom?.toFixed(1)}×</output></label>
        <input id="zoom" type="range" min={1} max={4} step={0.1} value={value.zoom}
          onChange={(e) => set({ zoom: Number(e.target.value) })} />
      </div>

      <div className="field">
        <label htmlFor="smooth">Suavidad del movimiento <output>{value.smoothing?.toFixed(1)} s</output></label>
        <input id="smooth" type="range" min={0.2} max={2} step={0.1} value={value.smoothing}
          onChange={(e) => set({ smoothing: Number(e.target.value) })} />
      </div>

      <div className="field">
        <label htmlFor="vfollow">Seguir también en vertical <output>{Math.round((value.vertical_follow ?? 0) * 100)}%</output></label>
        <input id="vfollow" type="range" min={0} max={1} step={0.05} value={value.vertical_follow}
          onChange={(e) => set({ vertical_follow: Number(e.target.value) })} />
      </div>

      <div className="field">
        <label htmlFor="outh">Calidad del vídeo con seguimiento</label>
        <select id="outh" value={value.output_height} onChange={(e) => set({ output_height: Number(e.target.value) })}>
          <option value={540}>540p</option>
          <option value={720}>720p (HD)</option>
          <option value={1080}>1080p (Full HD)</option>
        </select>
      </div>

      <label className="row small" style={{ gridColumn: '1 / -1' }}>
        <input type="checkbox" checked={value.zoom_out_when_lost}
          onChange={(e) => set({ zoom_out_when_lost: e.target.checked })} />
        Abrir el plano si el balón se pierde más de 2 s
      </label>

      <details style={{ gridColumn: '1 / -1' }}>
        <summary>Opciones avanzadas</summary>
        <div className="form-grid" style={{ marginTop: 12 }}>
          <div className="field">
            <label htmlFor="model">Modelo de IA</label>
            <select id="model" value={value.model ?? ''} onChange={(e) => set({ model: e.target.value || undefined })}>
              <option value="">{defaultModel ? `${defaultModel} (COCO, genérico)` : 'Por defecto'}</option>
              {models.map((m) => <option key={m} value={m}>{m}</option>)}
            </select>
          </div>
          <div className="field">
            <label htmlFor="conf">Confianza mínima <output>{value.conf?.toFixed(2)}</output></label>
            <input id="conf" type="range" min={0.05} max={0.6} step={0.01} value={value.conf}
              onChange={(e) => set({ conf: Number(e.target.value) })} />
          </div>
          <div className="field">
            <label htmlFor="imgsz">Resolución de la red <output>{value.imgsz}px</output></label>
            <input id="imgsz" type="range" min={640} max={1920} step={32} value={value.imgsz}
              onChange={(e) => set({ imgsz: Number(e.target.value) })} />
          </div>
          <div className="field">
            <label htmlFor="tiles">Teselas horizontales <output>{value.tiles}</output></label>
            <input id="tiles" type="range" min={1} max={4} step={1} value={value.tiles}
              onChange={(e) => set({ tiles: Number(e.target.value) })} />
          </div>
          <div className="field">
            <label htmlFor="every">Detectar 1 de cada <output>{value.detect_every}</output> fotogramas</label>
            <input id="every" type="range" min={1} max={6} step={1} value={value.detect_every}
              onChange={(e) => set({ detect_every: Number(e.target.value) })} />
          </div>
        </div>
      </details>
    </div>
  )
}
