// Thin client for the knowledge base API (server/app.py).

function messageOf(data, status) {
  const d = data && data.detail
  if (d && typeof d === 'object' && !Array.isArray(d) && d.message) return d.message
  if (typeof d === 'string') return d
  return `The request failed (${status}).`
}

async function req(method, url, body, isForm = false) {
  const opts = { method, headers: {} }
  if (body !== undefined) {
    if (isForm) opts.body = body
    else {
      opts.headers['Content-Type'] = 'application/json'
      opts.body = JSON.stringify(body)
    }
  }
  let r
  try {
    r = await fetch(url, opts)
  } catch {
    const e = new Error('The server could not be reached. Check that it is running.')
    e.status = 0
    throw e
  }
  let data = null
  try { data = await r.json() } catch { /* empty body */ }
  if (!r.ok) {
    const e = new Error(messageOf(data, r.status))
    e.status = r.status
    e.detail = data && data.detail
    throw e
  }
  return data
}

const enc = encodeURIComponent

export const api = {
  status: () => req('GET', '/api/status'),
  conversation: () => req('GET', '/api/conversation'),
  resetConversation: () => req('POST', '/api/conversation/reset'),
  suggestions: () => req('GET', '/api/suggestions'),
  documents: () => req('GET', '/api/documents'),
  document: (name) => req('GET', `/api/documents/${enc(name)}`),
  upload: (files) => {
    const fd = new FormData()
    files.forEach((f) => fd.append('files', f))
    return req('POST', '/api/documents', fd, true)
  },
  reindexAll: () => req('POST', '/api/reindex'),
  reindexDoc: (name) => req('POST', `/api/documents/${enc(name)}/reindex`),
  removeDoc: (name) => req('DELETE', `/api/documents/${enc(name)}`),
  settings: () => req('GET', '/api/settings'),
  saveSettings: (values) => req('PUT', '/api/settings', values),
  estimate: (size, overlap) => req('POST', '/api/settings/estimate', { chunk_size: size, chunk_overlap: overlap }),
  clearCache: () => req('POST', '/api/cache/clear'),
}

// POST /api/ask returns one JSON event per line: stage, delta, then done or error.
export async function askStream(question, rerank, onEvent) {
  let r
  try {
    r = await fetch('/api/ask', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question, rerank }),
    })
  } catch {
    onEvent({ type: 'error', message: 'The server could not be reached. Check that it is running, then try again.' })
    return
  }
  if (!r.ok || !r.body) {
    let data = null
    try { data = await r.json() } catch { /* empty body */ }
    onEvent({ type: 'error', message: messageOf(data, r.status) })
    return
  }
  const reader = r.body.getReader()
  const dec = new TextDecoder()
  let buf = ''
  const flush = (line) => {
    line = line.trim()
    if (line) onEvent(JSON.parse(line))
  }
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    buf += dec.decode(value, { stream: true })
    let i
    while ((i = buf.indexOf('\n')) >= 0) {
      flush(buf.slice(0, i))
      buf = buf.slice(i + 1)
    }
  }
  flush(buf)
}
