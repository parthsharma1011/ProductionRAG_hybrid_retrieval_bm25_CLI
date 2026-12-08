import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { IconAlertCircle, IconArrowRight, IconArrowUp, IconArrowsSort, IconCopy, IconMessagePlus } from '@tabler/icons-react'
import { api } from '../api.js'
import { convo, useConvo } from '../convo.js'
import { useStatus } from '../status.jsx'
import { f3, f5, plural, reducedMotion, stripCitations } from '../format.js'
import { PageHeader, Stages, useTitle } from '../components/Page.jsx'

const stageLabels = (rerank) => [
  'Searching by meaning',
  'Searching by keywords',
  rerank ? 'Merging and reranking passages' : 'Merging passages',
  'Writing the answer',
]

const FALLBACK_QUESTIONS = ['What is this document about?', 'What are the main topics?', 'Summarize the key points.']

const pageLabel = (s) => (s.page != null ? `Page ${s.page}` : `Passage ${s.passage}`)

function bodyOf(s) {
  return s.header ? s.text.slice(s.header.length).trimStart() : s.text
}

// Same excerpt rules as the design: the highlighted evidence with some text either side.
function excerpt(text, hl, full) {
  if (!hl) {
    if (full || text.length <= 340) return { pre: '', hl: '', post: text, cut: false }
    return { pre: '', hl: '', post: text.slice(0, 330).replace(/\s+\S*$/, '') + '…', cut: true }
  }
  const i = text.indexOf(hl)
  if (full || i < 0) return { pre: text.slice(0, Math.max(0, i)), hl: i < 0 ? '' : hl, post: i < 0 ? text : text.slice(i + hl.length), cut: false }
  let pre = text.slice(Math.max(0, i - 160), i)
  if (i > 160) pre = '…' + pre.replace(/^\S*\s/, '')
  const end = i + hl.length
  let post = text.slice(end, end + 190)
  if (end + 190 < text.length) post = post.replace(/\s+\S*$/, '') + '…'
  return { pre, hl, post, cut: i > 160 || end + 190 < text.length }
}

function summaryText(n, c) {
  const head = `${plural(n, 'passage')} retrieved`
  if (c === 0) return `${head}, none cited in the answer.`
  if (c === n) return n === 1 ? `${head} and cited in the answer.` : `${head}, all ${n} cited in the answer.`
  return `${head}, ${c} cited in the answer.`
}

function CiteMarkdown({ text, sources, active, onCite, inert = false }) {
  const linked = useMemo(() => text.replace(/\[(\d{1,2})\](?!\()/g, '[$1](#cite-$1)'), [text])
  const components = useMemo(() => ({
    a({ href, children }) {
      const m = /^#cite-(\d+)$/.exec(href || '')
      if (!m) return <a className="lnk" href={href} target="_blank" rel="noreferrer noopener">{children}</a>
      const n = Number(m[1])
      if (inert) return <span className="cite" aria-hidden="true">{n}</span>
      const src = sources && sources[n - 1]
      const on = active === n
      return (
        <button
          type="button"
          className={on ? 'cite on' : 'cite'}
          aria-pressed={on}
          aria-label={`Source ${n}${src ? `, ${pageLabel(src).toLowerCase()}` : ''}`}
          onClick={() => onCite(n)}
        >
          {n}
        </button>
      )
    },
  }), [sources, active, onCite, inert])
  return <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>{linked}</ReactMarkdown>
}

function Turn({ ex, active, onCite }) {
  const [copied, setCopied] = useState(false)
  const n = ex.sources.length
  const copy = () => {
    navigator.clipboard?.writeText(stripCitations(ex.answer)).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1600)
    }, () => {})
  }
  return (
    <div className="turn" id={`turn-${ex.id}`}>
      <div className="q-row"><p className="q-bubble">{ex.question}</p></div>
      <article className="answer-block">
        <div className="ans-head"><span className="ans-label">Answer</span><span className="mono">{ex.model}</span></div>
        <div className="answer">
          <CiteMarkdown text={ex.answer} sources={ex.sources} active={active} onCite={(k) => onCite(ex.id, k)} />
        </div>
        <div className="ans-foot">
          <span>Cited {ex.cited_count} of {plural(n, 'passage')}</span>
          <span className="tnum">{ex.elapsed.toFixed(1)} s{ex.cached ? ', from cache' : ''}</span>
          <button type="button" className="btn-ghost copy-btn" onClick={copy} aria-label="Copy answer">
            <IconCopy size={14} stroke={1.5} aria-hidden="true" />{copied ? 'Copied' : 'Copy'}
          </button>
        </div>
      </article>
    </div>
  )
}

function PendingTurn({ p, onRetry, onDismiss }) {
  return (
    <div className="turn" id="turn-pending">
      <div className="q-row"><p className="q-bubble">{p.q}</p></div>
      <article className="answer-block pending" aria-busy={!p.error}>
        <div className="ans-label">Answer</div>
        {!p.error && <Stages labels={stageLabels(p.rerank)} stage={p.stage} />}
        {!p.error && p.stage === 3 && !p.text && (
          <div className="skeleton" aria-hidden="true">
            <div className="pulse" style={{ width: '92%' }} />
            <div className="pulse" style={{ width: '78%' }} />
            <div className="pulse" style={{ width: '61%' }} />
          </div>
        )}
        {p.text && <div className="answer"><CiteMarkdown text={p.text} inert /></div>}
        {p.error && (
          <div role="alert" className="ask-error">
            <IconAlertCircle size={18} stroke={1.5} aria-hidden="true" />
            <div className="ask-error-body">
              <p>{p.error}</p>
              <div className="row-gap">
                <button type="button" className="btn btn-sec btn-sm" onClick={onRetry}>Try again</button>
                <button type="button" className="btn btn-ghost btn-sm" onClick={onDismiss}>Dismiss</button>
              </div>
            </div>
          </div>
        )}
      </article>
    </div>
  )
}

function RankLine({ label, r, score }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>
        {r.rank != null ? <>Rank {r.rank} of {r.of} <span className="dd-score">{score}</span></> : <>Not in the top {r.k ?? r.of}</>}
      </dd>
    </div>
  )
}

function SourcesPanel({ ex, srcIdx, onPick, order, setOrder, full, setFull }) {
  const sources = ex.sources
  const sel = sources[srcIdx]
  const multiDoc = new Set(sources.map((s) => s.doc)).size > 1
  const before = order === 'before' && ex.rerank
  const list = before ? [...sources].sort((a, b) => (a.hybrid.rank ?? 99) - (b.hybrid.rank ?? 99)) : sources
  const e = excerpt(sel.text, sel.hl, full)
  const docLink = `/documents/${encodeURIComponent(sel.doc)}?${sel.page != null ? `page=${sel.page}&` : ''}passage=${sel.chunk_id}`

  return (
    <>
      <div className="src-top">
        <h2 className="h-sm">Sources</h2>
        {ex.rerank && (
          <div role="group" aria-label="Source order" className="seg">
            <button type="button" aria-pressed={!before} className={!before ? 'on' : ''} onClick={() => setOrder('after')}>Final order</button>
            <button type="button" aria-pressed={before} className={before ? 'on' : ''} onClick={() => setOrder('before')}>Before reranking</button>
          </div>
        )}
      </div>
      <p className="src-for">For “{ex.question}”</p>
      <p className="src-sum">{summaryText(sources.length, ex.cited_count)}</p>
      <div className="src-list">
        {list.map((x) => {
          const isSel = x.n === sel.n
          const diff = (x.hybrid.rank ?? 0) - x.final.rank
          const snip = x.hl ? x.hl.replace(/^\d\.\s/, '') : bodyOf(x).slice(0, 90)
          const score = before || !ex.rerank ? `RRF ${f5(x.hybrid.score)}` : `rerank ${f3(x.final.score)}`
          const move = before ? (diff > 0 ? `moved up ${diff}` : diff < 0 ? `moved down ${-diff}` : 'no change') : ''
          return (
            <button key={x.n} type="button" className={'src-row' + (isSel ? ' sel' : '')} aria-pressed={isSel} onClick={() => onPick(x.n - 1)}>
              <span className={'marker' + (isSel ? ' on' : '')}>{x.n}</span>
              <span className="src-mid">
                <span className="src-title">
                  <span className="ellipsis">{multiDoc ? `${x.doc}, ${pageLabel(x).toLowerCase()}` : pageLabel(x)}</span>
                  <span className={x.cited ? 'tag-cited' : 'tag-not'}>{x.cited ? 'Cited' : 'Not cited'}</span>
                </span>
                <span className="src-snip">{snip}</span>
              </span>
              <span className="src-score">{score}{move && <span className="src-move">{move}</span>}</span>
            </button>
          )
        })}
      </div>

      <div className="src-detail">
        <div className="src-detail-head">
          <span className="marker on">{sel.n}</span>
          <span className="src-doc">{sel.doc}</span>
          <span className="src-pageof">{sel.page != null ? `Page ${sel.page}${sel.doc_pages ? ` of ${sel.doc_pages}` : ''}` : `Passage ${sel.passage}`}</span>
        </div>
        <p className="excerpt">
          {e.pre}{e.hl && <mark>{e.hl}</mark>}{e.post}
        </p>
        {(e.cut || full) && (
          <button type="button" className="lnk text-btn" onClick={() => setFull(!full)}>{full ? 'Show less' : 'Show full passage'}</button>
        )}
        <div className="why">
          <h3 className="h-xs">Why this passage was used</h3>
          <dl className="why-grid">
            <RankLine label="Meaning match" r={sel.dense} score={`cosine ${f3(sel.dense.score)}`} />
            <RankLine label="Keyword match" r={sel.sparse} score={`BM25 ${f3(sel.sparse.score)}`} />
            <RankLine label="Merged ranking" r={sel.hybrid} score={`RRF ${f5(sel.hybrid.score)}`} />
            {ex.rerank ? (
              <RankLine label="After reranking" r={sel.final} score={`score ${f3(sel.final.score)}`} />
            ) : (
              <div><dt>Sent to the model</dt><dd>Position {sel.final.rank} of {sel.final.of} <span className="dd-score">reranker off</span></dd></div>
            )}
          </dl>
          <p className="note">
            {ex.rerank
              ? 'Every passage is ranked twice, once by meaning and once by exact words. The two rankings are merged, then re-scored against the question before the answer is written.'
              : 'Every passage is ranked twice, once by meaning and once by exact words. The two rankings are merged and the best passages go to the model. Reranking was off for this answer.'}
          </p>
        </div>
        <Link className="lnk arrow-link" to={docLink}>
          {sel.page != null ? `Open page ${sel.page} in the document` : 'Open the passage in the document'}
          <IconArrowRight size={14} stroke={1.5} aria-hidden="true" />
        </Link>
      </div>
    </>
  )
}

export default function Ask() {
  useTitle('Ask')
  const { status, refresh } = useStatus()
  const c = useConvo()
  const [sel, setSel] = useState({ id: null, src: 0 })
  const [order, setOrder] = useState('after')
  const [full, setFull] = useState(false)
  const [rerankChoice, setRerankChoice] = useState(null)
  const [draft, setDraft] = useState('')
  const [suggest, setSuggest] = useState(null)
  const [resetErr, setResetErr] = useState('')
  const taRef = useRef(null)

  useEffect(() => { if (!c.loaded) convo.load().catch(() => {}) }, [c.loaded])
  useEffect(() => {
    api.suggestions().then(setSuggest, () => setSuggest({ questions: [], from_documents: false }))
  }, [status?.indexed_at])

  // A new answer opens its first cited passage and scrolls into view.
  useEffect(() => {
    if (!c.lastId) return
    const ex = c.exchanges.find((x) => x.id === c.lastId)
    if (!ex) return
    setSel({ id: ex.id, src: Math.max(0, ex.sources.findIndex((s) => s.cited)) })
    setFull(false)
    refresh()
    requestAnimationFrame(() => document.getElementById(`turn-${ex.id}`)?.scrollIntoView({ block: 'start', behavior: reducedMotion() ? 'auto' : 'smooth' }))
  }, [c.lastId]) // eslint-disable-line react-hooks/exhaustive-deps

  const pendingQ = c.pending?.q
  useEffect(() => {
    if (pendingQ) requestAnimationFrame(() => document.getElementById('turn-pending')?.scrollIntoView({ block: 'start', behavior: reducedMotion() ? 'auto' : 'smooth' }))
  }, [pendingQ])

  const exs = c.exchanges
  const current = exs.find((x) => x.id === sel.id) ?? exs[exs.length - 1] ?? null
  const srcIdx = current ? Math.min(Math.max(0, current.id === sel.id ? sel.src : Math.max(0, current.sources.findIndex((s) => s.cited))), current.sources.length - 1) : 0
  const busy = !!(c.pending && !c.pending.error)
  const noDocs = status ? status.passages === 0 : false
  const rerank = rerankChoice ?? status?.rerank ?? true
  const canSend = !!draft.trim() && !busy && !noDocs
  const memWindow = c.memory?.window ?? status?.memory?.window ?? 6
  const memUsed = c.memory?.used ?? 0

  const send = () => {
    const q = draft.trim()
    if (!q || busy || noDocs) return
    setDraft('')
    convo.ask(q, rerank)
  }
  const cite = (id, n) => { setSel({ id, src: n - 1 }); setFull(false) }
  const newChat = async () => {
    setResetErr('')
    try {
      await convo.reset()
      setSel({ id: null, src: 0 })
      setFull(false)
      setDraft('')
      refresh()
    } catch (e) {
      setResetErr(e.message)
    }
  }

  const questions = suggest?.questions?.length ? suggest.questions : FALLBACK_QUESTIONS
  const showEmpty = c.loaded && exs.length === 0 && !c.pending
  const docPhrase = status
    ? status.documents === 1
      ? `${status.first_document}${status.pages ? ` (${plural(status.pages, 'page')})` : ''}`
      : `${plural(status.documents, 'document')}${status.pages ? ` (${plural(status.pages, 'page')})` : ''}`
    : 'your documents'

  return (
    <main className="sheet">
      <PageHeader title="Ask" sub="Answers come from your documents and link to the passages they use.">
        <div className="row-gap">
          {resetErr && <span className="err-text">{resetErr}</span>}
          <button type="button" className="btn btn-sec" onClick={newChat} disabled={busy || (exs.length === 0 && !c.pending)}>
            <IconMessagePlus size={16} stroke={1.5} aria-hidden="true" />New conversation
          </button>
        </div>
      </PageHeader>

      <div className="ask-body">
        <section aria-label="Conversation" className="convo">
          {(exs.length > 0 || c.pending) && (
            <div className="turns">
              {exs.map((ex) => (
                <Turn key={ex.id} ex={ex} active={current && current.id === ex.id ? srcIdx + 1 : null} onCite={cite} />
              ))}
              {c.pending && (
                <PendingTurn p={c.pending} onRetry={() => { const p = c.pending; convo.dismiss(); convo.ask(p.q, p.rerank) }} onDismiss={() => convo.dismiss()} />
              )}
            </div>
          )}

          {showEmpty && noDocs && (
            <div className="empty">
              <h2 className="h-lg">Add a document to start</h2>
              <p className="muted-2">Answers come only from documents in the knowledge base, and it has none yet.</p>
              <div><Link className="btn btn-pri" to="/documents">Add documents</Link></div>
            </div>
          )}
          {showEmpty && !noDocs && (
            <div className="empty">
              <h2 className="h-lg">Ask the knowledge base</h2>
              <p className="muted-2">
                Answers come from {docPhrase} and cite the passages they use.{' '}
                {suggest?.from_documents ? 'Start with a question from the documents:' : 'Try one of these:'}
              </p>
              <div className="suggest">
                {questions.map((q) => (
                  <button key={q} type="button" className="suggest-row" onClick={() => { setDraft(q); taRef.current?.focus() }}>
                    {q}
                    <IconArrowRight size={16} stroke={1.5} aria-hidden="true" className="muted-icon" />
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="composer-wrap">
            <div className="composer">
              <label htmlFor="question" className="sr">Your question</label>
              <textarea
                id="question"
                ref={taRef}
                rows={2}
                value={draft}
                maxLength={4000}
                disabled={noDocs}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault()
                    send()
                  }
                }}
                placeholder={noDocs ? 'Add a document to ask questions' : 'Ask a question about your documents'}
              />
              <div className="composer-bar">
                <button type="button" className={'chip-toggle' + (rerank ? ' on' : '')} aria-pressed={rerank} onClick={() => setRerankChoice(!rerank)}>
                  <IconArrowsSort size={14} stroke={1.5} aria-hidden="true" />Reranker {rerank ? 'on' : 'off'}
                </button>
                <Link className="chip" to="/settings#s-ret">Up to {plural(status?.top_k_final ?? 5, 'passage')}</Link>
                <span className="composer-mem">{memWindow === 0 ? 'Memory off' : `Memory ${memUsed} of ${plural(memWindow, 'exchange')}`}</span>
                <button type="button" className="send" onClick={send} disabled={!canSend} aria-label="Send question">
                  <IconArrowUp size={18} stroke={1.5} aria-hidden="true" />
                </button>
              </div>
            </div>
            <p className="composer-note">Answers use only your documents. Click a number to see the passage behind a claim.</p>
          </div>
        </section>

        <aside aria-label="Sources" className="sources">
          <div className="sources-inner">
            {current ? (
              <SourcesPanel
                ex={current}
                srcIdx={srcIdx}
                onPick={(i) => { setSel({ id: current.id, src: i }); setFull(false) }}
                order={order}
                setOrder={setOrder}
                full={full}
                setFull={setFull}
              />
            ) : (
              <div className="src-empty">
                <h2 className="h-sm">Sources</h2>
                <p>The passages behind each answer appear here. Click a citation number in an answer to open the exact text it came from.</p>
              </div>
            )}
          </div>
        </aside>
      </div>
    </main>
  )
}
