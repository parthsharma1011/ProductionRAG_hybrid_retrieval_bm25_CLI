export const plural = (n, one, many = `${one}s`) => `${num(n)} ${n === 1 ? one : many}`

export const num = (n) => (n == null ? '-' : Number(n).toLocaleString('en-US'))

export function fmtBytes(b) {
  if (b == null) return '-'
  if (b < 1024) return `${b} B`
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`
  return `${(b / 1024 / 1024).toFixed(1)} MB`
}

const DAY = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' })
const DAY_YEAR = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
const TIME = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false })

// "Dec 8, 05:34", or "Dec 8, 2026, 05:34" when long. "Just now" for the last minute.
export function fmtWhen(iso, long = false) {
  if (!iso) return '-'
  const d = new Date(iso)
  if (Date.now() - d.getTime() < 60_000) return 'Just now'
  return `${(long ? DAY_YEAR : DAY).format(d)}, ${TIME.format(d)}`
}

export const f3 = (x) => (x == null ? '-' : x.toFixed(3))
export const f5 = (x) => (x == null ? '-' : x.toFixed(5))

const short = (n) => (n >= 1_000_000 ? `${Math.floor(n / 1_000_000)}M` : n >= 1000 ? `${Math.floor(n / 1000)}K` : `${n}`)
export const limitsText = (l) => (l && l.in && l.out ? `${short(l.in)} tokens in, ${short(l.out)} out` : '')

export const stripCitations = (s) => s.replace(/\s?\[\d+\]/g, '')

export function listJoin(items) {
  if (items.length <= 1) return items.join('')
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`
}

export const reducedMotion = () => window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches
