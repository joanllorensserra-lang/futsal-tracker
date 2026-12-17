export function formatDuration(s: number): string {
  if (!Number.isFinite(s)) return '--:--'
  const total = Math.max(0, Math.round(s))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const sec = total % 60
  const mm = h ? String(m).padStart(2, '0') : String(m)
  return `${h ? `${h}:` : ''}${mm}:${String(sec).padStart(2, '0')}`
}

export function formatBytes(b: number): string {
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(0)} KB`
  if (b < 1024 * 1024 * 1024) return `${(b / 1024 / 1024).toFixed(1)} MB`
  return `${(b / 1024 / 1024 / 1024).toFixed(2)} GB`
}

/** "12:34" o "1:02:03" -> segundos. Devuelve NaN si no se entiende. */
export function parseDuration(text: string): number {
  const parts = text.trim().split(':').map((p) => Number(p))
  if (!parts.length || parts.some((p) => !Number.isFinite(p) || p < 0)) return NaN
  return parts.reduce((acc, p) => acc * 60 + p, 0)
}

export function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}
