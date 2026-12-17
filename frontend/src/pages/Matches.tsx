import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { Icon, TopBar } from '../components/ui'
import { formatBytes, formatDuration } from '../lib/format'
import { store, type MatchMeta } from '../lib/store'

export function AnalysisBadge({ m, running = false }: { m: MatchMeta; running?: boolean }) {
  const a = m.analysis
  if (running) return <span className="badge processing">Analizando</span>
  if (!m.finished) return <span className="badge error">Grabación interrumpida</span>
  if (!a) return <span className="badge">Sin analizar</span>
  if (a.status === 'done') return <span className="badge done">Analizado</span>
  return <span className="badge processing">Analizado {Math.round(a.progress * 100)}%</span>
}

export default function MatchesPage() {
  const [matches, setMatches] = useState<MatchMeta[] | null>(null)

  useEffect(() => {
    store.listMatches().then(setMatches, () => setMatches([]))
  }, [])

  return (
    <>
      <TopBar title="Mis partidos" />
      <main className="page">
        {matches && matches.length === 0 && (
          <div className="empty">
            <p>Todavía no hay partidos en este móvil.</p>
            <Link to="/grabar" className="btn primary">Grabar partido</Link>
          </div>
        )}
        <div className="match-list">
          {matches?.map((m) => (
            <Link key={m.id} to={`/partidos/${m.id}`} className="match-card">
              <div className="thumb" style={{ display: 'grid', placeItems: 'center' }}>
                <Icon name="ball" size={28} />
              </div>
              <div className="info">
                <span className="title">{m.title}</span>
                <span className="small muted">
                  {new Date(m.createdAt).toLocaleDateString('es-ES')}
                  {m.duration ? ` · ${formatDuration(m.duration)}` : ''} · {formatBytes(m.bytes)}
                </span>
                <AnalysisBadge m={m} />
              </div>
            </Link>
          ))}
        </div>
      </main>
    </>
  )
}
