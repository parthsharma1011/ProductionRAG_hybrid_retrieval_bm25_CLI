import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { IconAlertTriangle, IconArrowRight, IconChevronRight, IconRefresh, IconTrash } from '@tabler/icons-react'
import { api } from '../api.js'
import { useStatus } from '../status.jsx'
import { fmtBytes, fmtWhen, num, plural } from '../format.js'
import { PageHeader, useTitle } from '../components/Page.jsx'

function Note({ text }) {
  return (
    <p className="warn-note">
      <IconAlertTriangle size={16} stroke={1.5} aria-hidden="true" />{text}
    </p>
  )
}

// The passage text, with the running header and any words repeated from the
// previous passage marked so the split is visible.
function PassageText({ p, prevWords }) {
  const overlap = p.overlap_prev > 0 ? Math.min(p.overlap_prev, prevWords ?? p.overlap_prev) : 0
  const words = p.body.split(' ')
  const repeated = overlap > 0 ? words.slice(0, overlap).join(' ') : ''
  const rest = overlap > 0 ? words.slice(overlap).join(' ') : p.body
  return (
    <p className="passage-text">
      {p.header && <><span className="run-header" title="Running page header">{p.header}</span>{' '}</>}
      {repeated && <><span className="overlap-words" title="Repeated from the end of the previous passage">{repeated}</span>{' '}</>}
      {rest}
    </p>
  )
}

export default function DocumentDetail() {
  const { name } = useParams()
  const [params] = useSearchParams()
  const navigate = useNavigate()
  const { status, refresh } = useStatus()
  const [doc, setDoc] = useState(null)
  const [err, setErr] = useState(null)
  const [sel, setSel] = useState({ g: 0, p: 0 })
  const [myJob, setMyJob] = useState(null)
  const [actionErr, setActionErr] = useState('')
  const [confirmRemove, setConfirmRemove] = useState(false)
  const placed = useRef(false)
  const leaving = useRef(false) // set once a remove starts, so the page stops asking for a document that is going away
  useTitle(name)

  // A different document starts from its own first page.
  useEffect(() => {
    placed.current = false
    setDoc(null)
    setSel({ g: 0, p: 0 })
  }, [name])

  useEffect(() => {
    if (leaving.current) return
    let live = true
    api.document(name).then((d) => { if (live) { setDoc(d); setErr(null) } }, (e) => { if (live) setErr(e) })
    return () => { live = false }
  }, [name, status?.indexed_at])

  // Open the page and passage named in the link (from a citation), once.
  useEffect(() => {
    if (!doc || placed.current) return
    placed.current = true
    const page = params.get('page')
    const pid = params.get('passage')
    let g = doc.groups.findIndex((x) => String(x.page) === page)
    let p = 0
    if (pid) {
      doc.groups.forEach((x, gi) => x.passages.forEach((y, pi) => { if (y.id === pid) { g = gi; p = pi } }))
    }
    setSel({ g: Math.max(0, g), p })
  }, [doc, params])

  const job = status?.job
  const running = job?.state === 'running'
  const mineRunning = running && job.files.includes(name)
  useEffect(() => {
    if (job && job.id === myJob && job.state === 'done' && job.kind === 'remove') navigate('/documents')
    if (job && job.id === myJob && job.state === 'error') { leaving.current = false; setActionErr(job.error) }
  }, [job, myJob, navigate])

  const reindex = async () => {
    setActionErr('')
    try {
      const r = await api.reindexDoc(name)
      setMyJob(r.job.id)
      await refresh()
    } catch (e) {
      setActionErr(e.message)
    }
  }
  const remove = async () => {
    setActionErr('')
    try {
      leaving.current = true
      const r = await api.removeDoc(name)
      setMyJob(r.job.id)
      setConfirmRemove(false)
      await refresh()
    } catch (e) {
      leaving.current = false
      setActionErr(e.message)
    }
  }

  const groups = doc?.groups ?? []
  const g = groups[Math.min(sel.g, Math.max(0, groups.length - 1))]
  const cur = g ? g.passages[Math.min(sel.p, g.passages.length - 1)] : null
  const total = doc?.passages ?? 0
  const allPassages = useMemo(() => groups.flatMap((x) => x.passages), [groups])
  const prevOf = (p) => allPassages[p.n - 2]
  const go = (gi) => setSel({ g: Math.max(0, Math.min(groups.length - 1, gi)), p: 0 })
  const isTxt = doc?.kind === 'txt'
  const groupName = (x) => (x.page != null ? `Page ${x.page}` : 'Text')

  const crumb = (
    <nav aria-label="Breadcrumb" className="crumbs">
      <Link className="crumb" to="/documents">Documents</Link>
      <IconChevronRight size={12} stroke={1.5} aria-hidden="true" />
      <span>Passages</span>
    </nav>
  )

  if (err) {
    return (
      <main className="sheet">
        <PageHeader title={name} crumb={crumb} />
        <div className="pad-block stack-12">
          <p className="muted-2">{err.status === 404 ? 'This document isn’t in the knowledge base. It may have been removed.' : err.message}</p>
          <div><Link className="btn btn-sec" to="/documents">Back to documents</Link></div>
        </div>
      </main>
    )
  }

  const worth = cur ? [...cur.notes_start, ...cur.notes_end] : []
  let overlapText = ''
  if (cur) {
    if (cur.overlap_prev > 0) overlapText = `Starts with the last ${Math.min(cur.overlap_prev, prevOf(cur)?.words ?? cur.overlap_prev)} words of passage ${cur.n - 1}, marked in the text.`
    else if (g.passages.length === 1) overlapText = isTxt ? 'None. The file fits in one passage.' : 'None. The page fits in one passage.'
    else overlapText = isTxt ? 'None. This is the first passage.' : 'None. This is the first passage on the page.'
  }

  return (
    <main className="sheet">
      <PageHeader title={name} crumb={crumb}>
        <div className="row-gap">
          {actionErr && <span className="err-text">{actionErr}</span>}
          <button type="button" className="btn btn-ghost" onClick={() => setConfirmRemove(true)} disabled={running || !doc}>
            <IconTrash size={16} stroke={1.5} aria-hidden="true" />Remove
          </button>
          <button type="button" className="btn btn-sec" onClick={reindex} disabled={running || !doc}>
            <IconRefresh size={16} stroke={1.5} aria-hidden="true" />{mineRunning ? 'Re-indexing' : 'Re-index'}
          </button>
        </div>
      </PageHeader>

      {confirmRemove && (
        <div role="alertdialog" aria-labelledby="rm-q" className="confirm">
          <p id="rm-q"><strong>Remove {name} from the knowledge base?</strong> {total === 1 ? 'Its passage stops' : `Its ${num(total)} passages stop`} being searchable. The file moves to .kb/removed, so it can be restored.</p>
          <div className="row-gap">
            <button type="button" className="btn btn-danger btn-sm" onClick={remove} autoFocus>Remove</button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setConfirmRemove(false)}>Cancel</button>
          </div>
        </div>
      )}

      <dl className="facts">
        <div><dt>Type</dt><dd>{doc ? `${doc.kind.toUpperCase()}, ${fmtBytes(doc.size_bytes)}` : '-'}</dd></div>
        {!isTxt && <div><dt>Pages</dt><dd>{doc?.pages ?? '-'}</dd></div>}
        <div><dt>Passages</dt><dd>{num(doc?.passages)}</dd></div>
        <div><dt>Words</dt><dd>{num(doc?.words)}</dd></div>
        <div><dt>Indexed</dt><dd>{doc ? (mineRunning ? 'Re-indexing' : fmtWhen(doc.indexed_at, true)) : '-'}</dd></div>
        <div><dt>Split settings</dt><dd>{doc ? `${doc.chunk_size} words, ${doc.chunk_overlap} overlap` : '-'}</dd></div>
        <div><dt>Embedding model</dt><dd className="mono">{doc?.embedding_model ?? '-'}</dd></div>
      </dl>

      {doc && groups.length === 0 && (
        <div className="pad-block stack-12">
          <h2 className="h-md">No passages</h2>
          <p className="muted-2">No text was found in this file, so nothing from it can be cited. Scanned PDFs need text recognition (OCR) before they can be indexed.</p>
        </div>
      )}

      {doc && cur && (
        <div className="detail-body">
          <section aria-labelledby="pages-h" className="rail">
            <h2 id="pages-h" className="rail-h">{isTxt ? 'File' : 'Pages'}</h2>
            {groups.map((x, gi) => {
              const on = gi === sel.g
              return (
                <button key={gi} type="button" className={'rail-item' + (on ? ' on' : '')} aria-pressed={on} onClick={() => go(gi)}>
                  <span className="rail-title">{groupName(x)}</span>
                  <span className="rail-sub">{plural(x.passages.length, 'passage')}, {num(x.words)} words</span>
                </button>
              )
            })}
            {doc.empty_pages.length > 0 && (
              <p className="rail-note">{doc.empty_pages.length === 1 ? `Page ${doc.empty_pages[0]} has` : `Pages ${doc.empty_pages.join(', ')} have`} no text layer and {doc.empty_pages.length === 1 ? 'was' : 'were'} skipped.</p>
            )}
            {!isTxt && <p className="rail-note">Each page is split on its own, so a passage never spans two pages.</p>}
          </section>

          <section aria-labelledby="page-h" className="page-view">
            <div className="page-view-head">
              <h2 id="page-h" className="h-md">{groupName(g)}</h2>
              <span className="meta">Indexed text, exactly as the search sees it</span>
            </div>
            {g.passages.map((p, pi) => {
              const on = p.id === cur.id
              return (
                <article
                  key={p.id}
                  className={'passage' + (on ? ' on' : '')}
                  onClick={on ? undefined : () => setSel({ g: sel.g, p: pi })}
                >
                  <div className="passage-head">
                    {on ? (
                      <span className="passage-tag on">Passage {p.n}</span>
                    ) : (
                      <button type="button" className="passage-tag" onClick={() => setSel({ g: sel.g, p: pi })}>Passage {p.n}</button>
                    )}
                    <span className="mono ink-2 fs12">{p.id}</span>
                    <span className="meta push tnum">{num(p.words)} words</span>
                  </div>
                  {p.notes_start.map((t) => <Note key={t} text={t} />)}
                  <PassageText p={p} prevWords={prevOf(p)?.words} />
                  {p.notes_end.map((t) => <Note key={t} text={t} />)}
                </article>
              )
            })}
            <div className="row-gap">
              <button type="button" className="btn btn-sec btn-md" onClick={() => go(sel.g - 1)} disabled={sel.g === 0}>{isTxt ? 'Previous' : 'Previous page'}</button>
              <button type="button" className="btn btn-sec btn-md" onClick={() => go(sel.g + 1)} disabled={sel.g >= groups.length - 1}>{isTxt ? 'Next' : 'Next page'}</button>
            </div>
          </section>

          <aside aria-labelledby="insp-h" className="inspector">
            <div className="insp-block">
              <h2 id="insp-h" className="h-sm">Passage {cur.n} details</h2>
              <dl className="kv">
                <dt>ID</dt><dd className="mono fs12">{cur.id}</dd>
                <dt>Position</dt><dd>{cur.n} of {total} in this document</dd>
                <dt>Length</dt><dd className="tnum">{num(cur.words)} of {num(doc.chunk_size)} words, {num(cur.chars)} characters</dd>
                <dt>Overlap</dt><dd>{overlapText}</dd>
              </dl>
              <p className="note">The ID is the start of an MD5 hash of the text, so it changes whenever the text does.</p>
            </div>

            <div className="insp-block bt">
              <h3 className="h-xs">Meaning search</h3>
              <p className="note-2">Stored as {num(doc.dim)} numbers scaled to length 1.0. The first six:</p>
              <code className="vec">[{cur.vec.map((v) => v.toFixed(4)).join(', ')}, …]</code>
            </div>

            <div className="insp-block bt">
              <h3 className="h-xs">Keyword search</h3>
              <p className="note-2">Matched word for word. Frequent terms in this passage:</p>
              <ul className="terms">
                {cur.terms.map(([w, c]) => <li key={w}>{w}<span className="mono muted">{c}</span></li>)}
              </ul>
            </div>

            <div className="insp-block bt">
              <h3 className="h-xs">Worth checking</h3>
              {cur.header || worth.length ? (
                <ul className="worth">
                  {cur.header && <li>The running page header “{cur.header}” is indexed as part of this passage. It repeats on every page, so it adds the same words to many passages.</li>}
                  {worth.map((t) => <li key={t}>{t}</li>)}
                </ul>
              ) : (
                <p className="note-2">Nothing unusual found in how this passage was split.</p>
              )}
            </div>
            <Link className="lnk arrow-link" to="/">Ask about this document<IconArrowRight size={14} stroke={1.5} aria-hidden="true" /></Link>
          </aside>
        </div>
      )}
    </main>
  )
}
