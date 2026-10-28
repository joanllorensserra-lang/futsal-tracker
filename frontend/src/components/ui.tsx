import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import type { MatchStatus } from '../lib/api'

export function TopBar({ title, back = '/', right }: { title: string; back?: string; right?: ReactNode }) {
  return (
    <header className="topbar">
      <Link to={back} className="back" aria-label="Volver">
        <Icon name="back" />
      </Link>
      <h1>{title}</h1>
      {right}
    </header>
  )
}

export function ProgressBar({ value, label, detail }: { value: number; label?: string; detail?: string }) {
  const pct = Math.round(Math.max(0, Math.min(1, value)) * 100)
  return (
    <div>
      {(label || detail) && (
        <div className="progress-label">
          <span>{label}</span>
          <span className="muted">{detail ?? `${pct}%`}</span>
        </div>
      )}
      <div className="progress" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
        <div style={{ width: `${pct}%` }} />
      </div>
    </div>
  )
}

const STATUS_LABEL: Record<MatchStatus, string> = {
  uploading: 'Subiendo',
  ready: 'Sin analizar',
  queued: 'En cola',
  processing: 'Analizando',
  done: 'Analizado',
  error: 'Error',
}

export function StatusBadge({ status }: { status: MatchStatus }) {
  return <span className={`badge ${status}`}>{STATUS_LABEL[status]}</span>
}

const PATHS: Record<string, ReactNode> = {
  back: <path d="M15 18l-6-6 6-6" />,
  record: <circle cx="12" cy="12" r="6" fill="currentColor" stroke="none" />,
  list: (
    <>
      <path d="M8 6h13M8 12h13M8 18h13" />
      <circle cx="3.5" cy="6" r="1" />
      <circle cx="3.5" cy="12" r="1" />
      <circle cx="3.5" cy="18" r="1" />
    </>
  ),
  analyze: (
    <>
      <circle cx="11" cy="11" r="7" />
      <path d="M21 21l-4.3-4.3M11 8v6M8 11h6" />
    </>
  ),
  upload: <path d="M12 16V4m0 0l-5 5m5-5l5 5M4 20h16" />,
  download: <path d="M12 4v12m0 0l-5-5m5 5l5-5M4 20h16" />,
  trash: <path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" />,
  settings: (
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.6 1.6 0 00.3 1.8l.1.1a2 2 0 11-2.8 2.8l-.1-.1a1.6 1.6 0 00-1.8-.3 1.6 1.6 0 00-1 1.5V21a2 2 0 11-4 0v-.1a1.6 1.6 0 00-1-1.5 1.6 1.6 0 00-1.8.3l-.1.1a2 2 0 11-2.8-2.8l.1-.1a1.6 1.6 0 00.3-1.8 1.6 1.6 0 00-1.5-1H3a2 2 0 110-4h.1a1.6 1.6 0 001.5-1 1.6 1.6 0 00-.3-1.8l-.1-.1a2 2 0 112.8-2.8l.1.1a1.6 1.6 0 001.8.3H9a1.6 1.6 0 001-1.5V3a2 2 0 114 0v.1a1.6 1.6 0 001 1.5 1.6 1.6 0 001.8-.3l.1-.1a2 2 0 112.8 2.8l-.1.1a1.6 1.6 0 00-.3 1.8V9a1.6 1.6 0 001.5 1H21a2 2 0 110 4h-.1a1.6 1.6 0 00-1.5 1z" />
    </>
  ),
  ball: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7l4 3-1.5 4.5h-5L8 10z" />
    </>
  ),
  close: <path d="M6 6l12 12M18 6L6 18" />,
  flip: <path d="M4 12a8 8 0 0114-5.3L20 9M20 4v5h-5M20 12a8 8 0 01-14 5.3L4 15m0 5v-5h5" />,
}

export function Icon({ name, size = 22 }: { name: keyof typeof PATHS | string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {PATHS[name]}
    </svg>
  )
}
