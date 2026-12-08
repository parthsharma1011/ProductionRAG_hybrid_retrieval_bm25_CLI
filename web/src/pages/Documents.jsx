import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  IconAlertCircle, IconAlertTriangle, IconArrowRight, IconCheck, IconCircleCheck, IconDatabase, IconDeviceFloppy,
  IconFileText, IconFileTypePdf, IconFileUnknown, IconGridDots, IconRefresh, IconScissors, IconUpload, IconX,
} from '@tabler/icons-react'
import { api } from '../api.js'
import { useStatus } from '../status.jsx'
import { fmtBytes, fmtWhen, num, plural } from '../format.js'
import { PageHeader, Stages, useTitle } from '../components/Page.jsx'

const ICON = { size: 16, stroke: 1.5, 'aria-hidden': true }

// Mirrors safe_name() on the server, so "Replaces" notes match what will happen.
function safeName(raw) {
  let name = raw.replace(/\\/g, '/').split('/').pop().replace(/[^A-Za-z0-9._()\- ]+/g, '_').replace(/^[ .]+|[ .]+$/g, '')
  const dot = name.lastIndexOf('.')
  if (!name || name.startsWith('.') || dot <= 0) return ''
  return `${name.slice(0, dot).slice(0, 100)}.${name.slice(dot + 1).toLowerCase()}`
}

function kindOf(name) {
  const n = name.toLowerCase()
  return n.endsWith('.pdf') ? 'pdf' : n.endsWith('.txt') ? 'txt' : 'other'
}

function FileIcon({ kind, size = 20 }) {
  const p = { size, stroke: 1.5, 'aria-hidden': true }
  if (kind === 'pdf') return <IconFileTypePdf {...p} />
  if (kind === 'txt') return <IconFileText {...p} />
  return <IconFileUnknown {...p} />
}

function runTitle(job) {
  const n = job.files.length
  if (job.kind === 'add') return `Adding ${plural(n, 'document')} to the index`
  if (job.kind === 'reindex') return `Rebuilding the index from ${plural(n, 'document')}`
  if (job.kind === 'remove') return `Removing ${job.files[0]}`
  return `Re-indexing ${job.files[0]}`
}

function doneText(job) {
  const r = job.result || {}
  const verb = r.total_passages === 1 ? 'is' : 'are'
  if (job.kind === 'add') return r.documents === 1 ? '1 document added. It is searchable now.' : `${r.documents} documents added. They are searchable now.`
  if (job.kind === 'reindex') return `Index rebuilt. ${plural(r.total_passages, 'passage')} from ${plural(r.total_documents, 'document')} ${verb} searchable.`
  if (job.kind === 'remove') return `${job.files[0]} removed. ${plural(r.total_passages, 'passage')} ${verb} searchable.`
  return `${job.files[0]} re-indexed. ${plural(r.passages, 'passage')} ${r.passages === 1 ? 'is' : 'are'} searchable.`
}

export default function Documents() {
  useTitle('Documents')
  const { status, refresh } = useStatus()
  const [data, setData] = useState(null)
  const [loadErr, setLoadErr] = useState('')
  const [files, setFiles] = useState([])
  const [drag, setDrag] = useState(false)
  const [myJob, setMyJob] = useState(null)
  const [dismissed, setDismissed] = useState(null)
  const [actionErr, setActionErr] = useState('')
  const [submitting, setSubmitting] = useState(false)

  const load = useCallback(() => {
    api.documents().then((d) => { setData(d); setLoadErr('') }, (e) => setLoadErr(e.message))
  }, [])
  useEffect(() => { load() }, [load, status?.indexed_at])

  const job = status?.job
  const running = job?.state === 'running'
  const mine = !!job && job.id === myJob && dismissed !== job.id
  const phase = running ? 'running' : mine ? job.state : 'idle'
  const maxBytes = data?.max_upload_bytes ?? 25 * 1024 * 1024
  const existing = new Set((data?.documents ?? []).map((d) => d.name))
  // After a failed add the queue stays, so "Try again" can send the same files.
  const pending = phase === 'done' ? [] : files
  const ok = pending.filter((f) => !f.err)
  const bad = pending.length - ok.length

  const take = (list) => {
    if (running || submitting) return
    const incoming = Array.from(list || []).map((f) => {
      const kind = kindOf(f.name)
      let err = ''
      if (kind === 'other') err = 'Only PDF and TXT files can be indexed'
      else if (f.size === 0) err = 'This file is empty'
      else if (f.size > maxBytes) err = 'Larger than 25 MB'
      return { key: `${f.name}:${f.size}:${f.lastModified}`, file: f, name: f.name, bytes: f.size, kind, err, replaces: existing.has(safeName(f.name)) }
    })
    if (phase === 'done' || phase === 'error') setDismissed(job.id)
    const base = phase === 'done' ? [] : files
    const seen = new Set(base.map((f) => f.key))
    setFiles(base.concat(incoming.filter((f) => !seen.has(f.key))))
    setDrag(false)
    setActionErr('')
  }

  const add = async () => {
    if (!ok.length || running) return
    setSubmitting(true)
    setActionErr('')
    try {
      const r = await api.upload(ok.map((f) => f.file))
      setMyJob(r.job.id)
      setDismissed(null)
      setFiles(files.filter((f) => !f.err))
      await refresh()
    } catch (e) {
      const rejected = e.detail?.rejected || []
      if (rejected.length) setFiles((fs) => fs.map((f) => ({ ...f, err: rejected.find((x) => x.name === f.name)?.error || f.err })))
      setActionErr(e.message)
    } finally {
      setSubmitting(false)
    }
  }

  const reindex = async () => {
    if (running) return
    setActionErr('')
    try {
      const r = await api.reindexAll()
      setMyJob(r.job.id)
      setDismissed(null)
      setFiles([])
      await refresh()
    } catch (e) {
      setActionErr(e.message)
    }
  }

  const dismiss = () => { setDismissed(job?.id ?? null); setFiles([]) }

  const showQueue = pending.length > 0 || (phase === 'done' && mine && job.kind === 'add')
  const queueFiles = pending.length > 0 ? pending : phase === 'done' && mine && job.kind === 'add' ? files.filter((f) => !f.err) : []
  const showPanel = showQueue || running || phase === 'done' || phase === 'error'
  const t = data?.totals

  const stageLabels = (job?.stages ?? []).map((l, i) => (running && i === 2 && job.stage === 2 && job.detail ? `${l} (${job.detail})` : l))

  return (
    <main className="sheet">
      <PageHeader title="Documents" sub="Everything the assistant can cite. It is instructed to answer only from these files.">
        <button type="button" className="btn btn-sec" onClick={reindex} disabled={running || !data?.documents?.length}>
          <IconRefresh {...ICON} />Re-index all
        </button>
      </PageHeader>

      <div className="docs-body">
        {loadErr && <p role="alert" className="err-text">{loadErr}</p>}

        <dl className="stats">
          <div><dt>Documents</dt><dd>{num(t?.documents)}</dd></div>
          <div><dt>Pages</dt><dd>{num(t?.pages)}</dd></div>
          <div><dt>Passages</dt><dd>{num(t?.passages)}</dd></div>
          <div><dt>Words</dt><dd>{num(t?.words)}</dd></div>
          <div><dt>Index on disk</dt><dd>{t ? fmtBytes(t.index_bytes) : '-'}</dd></div>
          <div><dt>Last indexed</dt><dd>{fmtWhen(data?.indexed_at)}</dd></div>
        </dl>

        <section aria-label="Add documents" className="stack-12">
          <div
            className={'dropzone' + (drag ? ' drag' : '') + (running ? ' off' : '')}
            onDragOver={(e) => { e.preventDefault(); if (!drag && !running) setDrag(true) }}
            onDragLeave={() => setDrag(false)}
            onDrop={(e) => { e.preventDefault(); take(e.dataTransfer?.files) }}
          >
            <div className="dz-icon"><IconUpload size={22} stroke={1.5} aria-hidden="true" /></div>
            <div className="dz-text">
              <h2 className="h-md">{drag ? 'Drop to add these files' : 'Add documents'}</h2>
              <p>PDF or TXT, up to 25 MB each. Each page's text is read, split into passages and indexed for search. Documents already in the index are not embedded again.</p>
            </div>
            <input
              id="files" className="sr" type="file" multiple accept=".pdf,.txt,application/pdf,text/plain"
              disabled={running || submitting}
              onChange={(e) => { take(e.target.files); e.target.value = '' }}
            />
            <label htmlFor="files" className={'btn btn-pri label-btn' + (running || submitting ? ' disabled' : '')}>Choose files</label>
          </div>

          {showPanel && (
            <div className="panel">
              {showQueue && queueFiles.length > 0 && (
                <>
                  <div className="panel-head">
                    <h3 className="h-sm">{phase === 'done' && mine ? 'Added' : running && mine ? 'Adding' : 'Ready to add'}</h3>
                    <span className="meta">{bad > 0 ? `${ok.length} of ${plural(pending.length, 'file')} can be added` : plural(queueFiles.length, 'file')}</span>
                  </div>
                  <ul className="queue">
                    {queueFiles.map((f) => {
                      const note = f.err || (phase === 'done' && mine ? 'Added to the knowledge base' : running && mine ? 'Indexing' : f.replaces ? 'Replaces the indexed file with this name' : 'Ready to add')
                      return (
                        <li key={f.key}>
                          <span className={f.err ? 'err-fg' : 'ink-2'}><FileIcon kind={f.kind} /></span>
                          <span className="queue-main">
                            <span className="queue-name">{f.name}</span>
                            <span className={'queue-note' + (f.err ? ' err-fg' : phase === 'done' && mine ? ' acc' : '')}>{note}</span>
                          </span>
                          <span className="mono meta">{fmtBytes(f.bytes)}</span>
                          {phase === 'idle' && !submitting && (
                            <button type="button" className="icon-btn btn-ghost" aria-label={`Remove ${f.name}`} onClick={() => setFiles(files.filter((x) => x.key !== f.key))}>
                              <IconX {...ICON} />
                            </button>
                          )}
                        </li>
                      )
                    })}
                  </ul>
                </>
              )}

              {running && job && (
                <div className={'run' + (showQueue && queueFiles.length ? ' bt' : '')}>
                  <span className="run-title">{runTitle(job)}</span>
                  <Stages labels={stageLabels} stage={job.stage} className="stages stages-row" />
                </div>
              )}

              {phase === 'done' && mine && (
                <div role="status" className="done-row bt">
                  <IconCircleCheck size={18} stroke={1.5} aria-hidden="true" className="acc" />
                  <span className="fw5">{doneText(job)}</span>
                  <Link className="lnk arrow-link" to="/">Ask a question<IconArrowRight size={14} stroke={1.5} aria-hidden="true" /></Link>
                  <button type="button" className="btn btn-ghost btn-sm push" onClick={dismiss}>Dismiss</button>
                  {job.warnings.length > 0 && (
                    <ul className="warn-list">
                      {job.warnings.map((w) => <li key={w}><IconAlertTriangle {...ICON} />{w}</li>)}
                    </ul>
                  )}
                </div>
              )}

              {phase === 'error' && mine && (
                <div role="alert" className="done-row bt">
                  <IconAlertCircle size={18} stroke={1.5} aria-hidden="true" className="err-fg" />
                  <span className="fw5">Indexing failed. {job.error} The previous index is still in use.</span>
                  <button type="button" className="btn btn-sec btn-sm push" onClick={job.kind === 'add' ? () => { setDismissed(job.id); add() } : reindex}>Try again</button>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={dismiss}>Dismiss</button>
                </div>
              )}

              {phase === 'idle' && pending.length > 0 && (
                <div className="actions bt">
                  <button type="button" className="btn btn-pri" onClick={add} disabled={ok.length === 0 || submitting}>
                    {submitting ? 'Uploading' : ok.length === 1 ? 'Add 1 file' : `Add ${ok.length} files`}
                  </button>
                  <button type="button" className="btn btn-ghost" onClick={() => setFiles([])} disabled={submitting}>Clear</button>
                  <span className="meta">
                    {actionErr || (ok.length === 0 ? 'Remove the files that can’t be indexed, or choose others.' : bad > 0 ? 'Files that can’t be indexed will be skipped.' : '')}
                  </span>
                </div>
              )}
            </div>
          )}
          {actionErr && !(phase === 'idle' && pending.length > 0) && <p role="alert" className="err-text">{actionErr}</p>}
        </section>

        <section aria-labelledby="doc-table" className="stack-12">
          <h2 id="doc-table" className="h-md">In this knowledge base</h2>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Name</th>
                  <th className="r">Pages</th>
                  <th className="r">Passages</th>
                  <th className="r">Words</th>
                  <th className="r">Size</th>
                  <th>Last indexed</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {data && data.documents.length === 0 && (
                  <tr><td colSpan={7} className="empty-cell">No documents yet. Add a PDF or TXT file above to start.</td></tr>
                )}
                {(data?.documents ?? []).map((d) => {
                  const indexing = running && job.files.includes(d.name)
                  return (
                    <tr key={d.name}>
                      <td>
                        <Link className="lnk doc-link" to={`/documents/${encodeURIComponent(d.name)}`}>
                          <span className="ink-2"><FileIcon kind={d.kind} size={18} /></span>{d.name}
                        </Link>
                      </td>
                      <td className="r">{d.pages ?? '-'}</td>
                      <td className="r">{num(d.passages)}</td>
                      <td className="r">{num(d.words)}</td>
                      <td className="r">{fmtBytes(d.size_bytes)}</td>
                      <td className="ink-2 nowrap">{fmtWhen(d.indexed_at, true)}</td>
                      <td>
                        {indexing ? (
                          <span className="status-cell ink-2"><span className="dot pulse" />Indexing</span>
                        ) : d.missing ? (
                          <span className="status-cell warn-fg"><IconAlertTriangle {...ICON} />File missing</span>
                        ) : d.passages === 0 ? (
                          <span className="status-cell warn-fg"><IconAlertTriangle {...ICON} />No text found</span>
                        ) : (
                          <span className="status-cell acc"><IconCheck {...ICON} />Indexed</span>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </section>

        <section aria-labelledby="how" className="how">
          <div className="how-head">
            <h2 id="how" className="h-md">How a document becomes searchable</h2>
            <p>What happens to every file you add, with the settings this knowledge base uses now.</p>
          </div>
          <ol className="how-steps">
            <li>
              <div className="how-title"><span className="how-icon"><IconFileText size={18} stroke={1.5} aria-hidden="true" /></span><h3>Read text</h3></div>
              <p>Text is taken from each page. Pages without a text layer, such as scans, are skipped.</p>
              <span className="mono meta">pypdf, {plural(t?.pages ?? 0, 'page')} read</span>
            </li>
            <li>
              <div className="how-title"><span className="how-icon"><IconScissors size={18} stroke={1.5} aria-hidden="true" /></span><h3>Split into passages</h3></div>
              <p>Sentence-aware windows that never cross a page, so every citation points to one page.</p>
              <span className="mono meta">{data ? `${data.chunk_size} words, ${data.chunk_overlap} overlap` : '-'}</span>
            </li>
            <li>
              <div className="how-title"><span className="how-icon"><IconGridDots size={18} stroke={1.5} aria-hidden="true" /></span><h3>Embed</h3></div>
              <p>Each passage becomes a list of numbers that captures its meaning.</p>
              <span className="mono meta">{data ? `${data.embedding_model}${data.dim ? `, ${data.dim}-d` : ''}` : '-'}</span>
            </li>
            <li>
              <div className="how-title"><span className="how-icon"><IconDatabase size={18} stroke={1.5} aria-hidden="true" /></span><h3>Index</h3></div>
              <p>Stored twice: by meaning for reworded questions, by keyword for exact terms.</p>
              <span className="mono meta">FAISS and BM25</span>
            </li>
            <li>
              <div className="how-title"><span className="how-icon"><IconDeviceFloppy size={18} stroke={1.5} aria-hidden="true" /></span><h3>Save</h3></div>
              <p>Written to disk and reloaded when the app starts, so nothing is embedded twice.</p>
              <span className="mono meta">{t ? `${fmtBytes(t.index_bytes)} in .index/` : '-'}</span>
            </li>
          </ol>
        </section>
      </div>
    </main>
  )
}
