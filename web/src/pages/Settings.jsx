import { useEffect, useRef, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { IconAlertCircle, IconAlertTriangle, IconArrowRight, IconLock, IconMinus, IconPlus } from '@tabler/icons-react'
import { api } from '../api.js'
import { useStatus } from '../status.jsx'
import { fmtBytes, limitsText, listJoin, num, plural } from '../format.js'
import { PageHeader, useTitle } from '../components/Page.jsx'

const KEYS = [
  'llm_model', 'max_tokens', 'embedding_model', 'chunk_size', 'chunk_overlap', 'top_k_dense', 'top_k_sparse',
  'top_k_hybrid', 'top_k_final', 'rrf_k', 'rerank', 'memory_window', 'cache_ttl', 'system_prompt',
]
const ICON14 = { size: 14, stroke: 1.5, 'aria-hidden': true }

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v))

function Stepper({ id, value, onChange, lo, hi, step = 1, width = 56, label, invalid }) {
  const set = (v) => onChange(clamp(v, lo, hi))
  return (
    <div className={'field stepper' + (invalid ? ' invalid' : '')}>
      <button type="button" className="step" onClick={() => set(value - step)} disabled={value <= lo} aria-label={`Decrease ${label}`}><IconMinus {...ICON14} /></button>
      <input
        id={id}
        type="number"
        value={value}
        min={lo}
        max={hi}
        step={step}
        aria-invalid={invalid || undefined}
        onChange={(e) => { const n = parseInt(e.target.value, 10); if (!Number.isNaN(n)) set(n) }}
        style={{ width }}
      />
      <button type="button" className="step" onClick={() => set(value + step)} disabled={value >= hi} aria-label={`Increase ${label}`}><IconPlus {...ICON14} /></button>
    </div>
  )
}

function FieldError({ children }) {
  return <p className="field-err"><IconAlertCircle {...ICON14} />{children}</p>
}

export default function Settings() {
  useTitle('Settings')
  const { status, refresh } = useStatus()
  const location = useLocation()
  const [meta, setMeta] = useState(null)
  const [saved, setSaved] = useState(null)
  const [form, setForm] = useState(null)
  const [loadErr, setLoadErr] = useState('')
  const [flash, setFlash] = useState('')
  const [flashMsg, setFlashMsg] = useState('')
  const [serverErrs, setServerErrs] = useState({})
  const [saving, setSaving] = useState(false)
  const [est, setEst] = useState(null)
  const [jobId, setJobId] = useState(null)
  const timer = useRef(null)
  const scrolled = useRef(false)

  const load = () => api.settings().then((d) => {
    setMeta(d)
    setSaved(d.values)
    setForm((f) => f ?? d.values)
    setLoadErr('')
    return d
  }, (e) => setLoadErr(e.message))

  useEffect(() => { load() }, []) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => clearTimeout(timer.current), [])

  // Model checks run in the background when the server starts; pick up their results.
  const unchecked = meta?.llm_options?.some((o) => o.available == null)
  useEffect(() => {
    if (!unchecked) return
    const t = setTimeout(() => api.settings().then((d) => setMeta(d), () => {}), 4000)
    return () => clearTimeout(t)
  }, [unchecked, meta])

  // Links like /settings#s-ret open at that section.
  useEffect(() => {
    if (!meta || scrolled.current || !location.hash) return
    scrolled.current = true
    requestAnimationFrame(() => document.getElementById(location.hash.slice(1))?.scrollIntoView({ block: 'start' }))
  }, [meta, location.hash])

  // Exact passage count for the split settings, from the real chunker on the server.
  const size = form?.chunk_size
  const overlap = form?.chunk_overlap
  useEffect(() => {
    if (size == null || overlap == null || overlap >= size) return
    const t = setTimeout(() => api.estimate(size, overlap).then((r) => setEst(r.passages), () => setEst(null)), 120)
    return () => clearTimeout(t)
  }, [size, overlap])

  // Follow the re-index this page started.
  const job = status?.job
  useEffect(() => {
    if (!jobId || !job || job.id !== jobId) return
    if (job.state === 'done') {
      setJobId(null)
      setFlash('saved')
      load()
      clearTimeout(timer.current)
      timer.current = setTimeout(() => setFlash(''), 1800)
    } else if (job.state === 'error') {
      setJobId(null)
      setFlash('error')
      setFlashMsg(`Saved, but re-indexing failed. ${job.error}`)
    }
  }, [job, jobId]) // eslint-disable-line react-hooks/exhaustive-deps

  if (!form || !meta) {
    return (
      <main className="sheet">
        <PageHeader title="Settings" sub="Models and tuning for this knowledge base." />
        <div className="pad-block">{loadErr ? <p role="alert" className="err-text">{loadErr}</p> : <p className="muted-2">Loading settings</p>}</div>
      </main>
    )
  }

  const s = form
  const set = (patch) => { setForm({ ...s, ...patch }); setServerErrs({}); if (flash === 'error') setFlash('') }
  const changed = KEYS.filter((k) => s[k] !== saved[k])
  const clean = changed.length === 0
  const idx = meta.index
  const why = []
  if (idx.documents > 0) {
    if (s.embedding_model !== idx.embedding_model) why.push('embedding model')
    if (s.chunk_size !== idx.chunk_size) why.push('passage size')
    if (s.chunk_overlap !== idx.chunk_overlap) why.push('overlap')
  }
  const overlapBad = s.chunk_overlap >= s.chunk_size
  const finalBad = s.top_k_final > s.top_k_hybrid
  const hybridBad = s.top_k_hybrid > s.top_k_dense + s.top_k_sparse
  const invalid = overlapBad || finalBad || hybridBad || !s.system_prompt.trim()
  const otherJob = job?.state === 'running' && job.id !== jobId
  const requests = est == null ? null : Math.ceil(est / 32)

  let statusText = ''
  let statusCls = ''
  if (flash === 'indexing') { statusText = `Saved. Re-indexing ${est != null ? plural(est, 'passage') : 'documents'}`; statusCls = 'ink-2 pulse' }
  else if (flash === 'saved') { statusText = 'Saved'; statusCls = 'acc' }
  else if (flash === 'error') { statusText = flashMsg; statusCls = 'err-fg' }
  else if (Object.keys(serverErrs).length) { statusText = 'Fix the highlighted setting to save'; statusCls = 'err-fg' }
  else if (invalid) { statusText = 'Fix the highlighted setting to save'; statusCls = 'err-fg' }
  else if (otherJob && !clean) { statusText = 'Indexing is running. Save when it finishes.'; statusCls = 'ink-2' }
  else if (!clean) { statusText = changed.length === 1 ? '1 unsaved change' : `${changed.length} unsaved changes` }

  const cantSave = clean || invalid || saving || otherJob || flash === 'indexing'

  const save = async () => {
    if (cantSave) return
    setSaving(true)
    clearTimeout(timer.current)
    try {
      const r = await api.saveSettings(s)
      setSaved(r.values)
      setForm(r.values)
      if (r.job) {
        setJobId(r.job.id)
        setFlash('indexing')
      } else {
        setFlash('saved')
        timer.current = setTimeout(() => setFlash(''), 1800)
      }
      refresh()
      api.settings().then((d) => setMeta(d), () => {})
    } catch (e) {
      if (e.detail?.fields) setServerErrs(e.detail.fields)
      setFlash('error')
      setFlashMsg(e.message)
    } finally {
      setSaving(false)
    }
  }

  const discard = () => { setForm(saved); setServerErrs({}); setFlash('') }
  const clearCache = async () => {
    try {
      const c = await api.clearCache()
      setMeta({ ...meta, cache: c })
    } catch (e) {
      setFlash('error')
      setFlashMsg(e.message)
    }
  }

  const llmNote = (o) => {
    const def = o.id === meta.default_llm ? 'Default. ' : ''
    if (o.available === false) return 'Not available to this API key.'
    if (o.available) return `${def}Tested with your API key.`
    return `${def}Not tested yet.`
  }

  const kDefs = [
    { key: 'top_k_dense', label: 'Meaning matches', help: 'Passages taken from the meaning index (FAISS).' },
    { key: 'top_k_sparse', label: 'Keyword matches', help: 'Passages taken from the keyword index (BM25).' },
    { key: 'top_k_hybrid', label: 'Kept after merging', help: 'The best passages from both lists combined.', bad: hybridBad, err: `Can’t keep more than both searches return together (${s.top_k_dense + s.top_k_sparse}).` },
    { key: 'top_k_final', label: 'Sent to the model', help: 'The passages an answer can cite.', bad: finalBad, err: `Can’t send more than are kept after merging (${s.top_k_hybrid}).` },
    { key: 'rrf_k', label: 'Merge constant k', help: 'Higher values flatten the gap between top and lower ranks. 60 is the usual default.', step: 10 },
  ]
  const R = meta.ranges
  const cacheEntries = meta.cache.entries
  const maxSearch = Math.max(s.top_k_dense, s.top_k_sparse)

  return (
    <main className="sheet">
      <PageHeader title="Settings" sub="Models and tuning for this knowledge base.">
        <div className="row-gap">
          <span role="status" className={'save-status ' + statusCls}>{statusText}</span>
          <button type="button" className="btn btn-ghost" onClick={discard} disabled={clean || saving}>Discard</button>
          <button type="button" className="btn btn-pri" onClick={save} disabled={cantSave}>{saving ? 'Saving' : 'Save changes'}</button>
        </div>
      </PageHeader>

      {why.length > 0 && (
        <div role="note" className="banner-warn">
          <IconAlertTriangle size={18} stroke={1.5} aria-hidden="true" />
          <span>
            Saving will re-index every document, because the {listJoin(why)} changed.
            {est != null && ` For this knowledge base that is ${plural(est, 'passage')} in ${requests === 1 ? 'one embedding request' : `${requests} embedding requests`}.`}
          </span>
        </div>
      )}

      <div className="settings-body">
        <section aria-labelledby="s-llm" className="set-sec first">
          <div className="set-intro">
            <h2 id="s-llm" className="h-md">Answer model</h2>
            <p>Writes each answer from the retrieved passages. Applies from the next question.</p>
          </div>
          <div className="set-controls">
            <fieldset className="opts">
              <legend>Model</legend>
              {meta.llm_options.map((o) => {
                const on = s.llm_model === o.id
                const off = o.available === false
                return (
                  <label key={o.id} className={'opt' + (on ? ' on' : '') + (off ? ' off' : '')}>
                    <input type="radio" name="llm" checked={on} disabled={off} onChange={() => set({ llm_model: o.id })} />
                    <span className="opt-main">
                      <span className="opt-title"><span className="opt-name">{o.name}</span><span className="mono meta">{o.id}</span></span>
                      <span className={off ? 'opt-note ink-2' : 'opt-note'}>{llmNote(o)}</span>
                    </span>
                    <span className="mono meta opt-side">{off ? '' : limitsText(o.limits)}</span>
                  </label>
                )
              })}
            </fieldset>
            <div className="stack-8">
              <label htmlFor="maxTok" className="label">Maximum answer length</label>
              <div className="row-10">
                <Stepper id="maxTok" value={s.max_tokens} onChange={(v) => set({ max_tokens: v })} lo={R.max_tokens[0]} hi={R.max_tokens[1]} step={256} width={72} label="maximum answer length" />
                <span className="ink-2 fs13">tokens</span>
              </div>
              <p className="help">Gemini 3.8 Flash and 3.5 Flash spend part of this budget reasoning before they write, so very low limits can return an empty answer.</p>
            </div>
          </div>
        </section>

        <section aria-labelledby="s-emb" className="set-sec">
          <div className="set-intro">
            <h2 id="s-emb" className="h-md">Embedding model</h2>
            <p>Turns passages and questions into numbers that capture meaning. Changing it re-indexes every document.</p>
          </div>
          <div className="set-controls">
            <fieldset className="opts">
              <legend>Model</legend>
              {meta.embedding_options.map((o) => {
                const on = s.embedding_model === o.id
                return (
                  <label key={o.id} className={'opt' + (on ? ' on' : '')}>
                    <input type="radio" name="emb" checked={on} onChange={() => set({ embedding_model: o.id })} />
                    <span className="opt-main">
                      <span className="opt-title"><span className="opt-name">{o.name}</span><span className="mono meta">{o.id}</span></span>
                      <span className="opt-note">{num(o.dims)} dimensions. Reads up to {num(o.max_tokens)} tokens per passage.{o.id === idx.embedding_model && idx.documents > 0 ? ' The index uses this model now.' : ''}</span>
                    </span>
                  </label>
                )
              })}
            </fieldset>
          </div>
        </section>

        <section aria-labelledby="s-chunk" className="set-sec">
          <div className="set-intro">
            <h2 id="s-chunk" className="h-md">Passages</h2>
            <p>How documents are split before indexing. Changes re-index every document.</p>
          </div>
          <div className="set-controls gap-22">
            <div className="stack-6">
              <div className="range-head"><label htmlFor="size" className="label">Passage size</label><span className="mono fs13">{s.chunk_size} words</span></div>
              <input id="size" type="range" min={R.chunk_size[0]} max={R.chunk_size[1]} step={32} value={s.chunk_size} onChange={(e) => set({ chunk_size: parseInt(e.target.value, 10) })} />
              <p className="help">
                Longer passages give the model more context per citation. Shorter ones make each citation more precise.
                {s.embedding_model === 'gemini-embedding-001' && ' Gemini Embedding 001 reads about 1,500 words at most.'}
              </p>
            </div>
            <div className="stack-6">
              <div className="range-head"><label htmlFor="overlap" className="label">Overlap</label><span className="mono fs13">{s.chunk_overlap} words</span></div>
              <input id="overlap" type="range" min={R.chunk_overlap[0]} max={R.chunk_overlap[1]} step={16} value={s.chunk_overlap} onChange={(e) => set({ chunk_overlap: parseInt(e.target.value, 10) })} aria-invalid={overlapBad || undefined} aria-describedby="overlap-help" />
              <p id="overlap-help" className="help">Words repeated at the start of the next passage, so an idea cut at a boundary still appears whole. Applies within a page.</p>
              {overlapBad && <FieldError>Overlap must be smaller than the passage size.</FieldError>}
            </div>
            <p className="callout" aria-live="polite">
              {idx.documents === 0
                ? 'There are no documents yet, so nothing is split.'
                : overlapBad
                  ? <>Make the overlap smaller than the passage size to see how {idx.documents === 1 ? 'the document splits' : 'the documents split'}. {idx.documents === 1 ? 'It has' : 'They have'} {num(idx.passages)} passages now.</>
                  : est == null
                    ? <>Counting passages for these settings. {idx.documents === 1 ? 'The document has' : `The ${idx.documents} documents have`} {num(idx.passages)} now.</>
                    : <>With these settings the {idx.documents === 1 ? 'document splits' : `${idx.documents} documents split`} into <strong>{plural(est, 'passage')}</strong>. {idx.documents === 1 ? 'It has' : 'They have'} {num(idx.passages)} now. A passage needs at least 10 words to be kept.</>}
            </p>
          </div>
        </section>

        <section aria-labelledby="s-ret-h" id="s-ret" className="set-sec">
          <div className="set-intro">
            <h2 id="s-ret-h" className="h-md">Retrieval</h2>
            <p>How many passages each search returns and how the two rankings are combined. Applies from the next question.</p>
          </div>
          <div className="set-controls">
            <div className="flow-box">
              <div role="group" aria-label="Retrieval flow" className="flow">
                <div className="flow-n"><span>{s.top_k_dense}</span><small>by meaning</small></div>
                <IconPlus {...ICON14} className="muted-icon" />
                <div className="flow-n"><span>{s.top_k_sparse}</span><small>by keyword</small></div>
                <IconArrowRight size={16} stroke={1.5} aria-hidden="true" className="muted-icon" />
                <div className="flow-n"><span>{s.top_k_hybrid}</span><small>kept after merging</small></div>
                <IconArrowRight size={16} stroke={1.5} aria-hidden="true" className="muted-icon" />
                <div className="flow-n"><span className={finalBad ? 'err-fg' : ''}>{s.top_k_final}</span><small>{s.rerank ? 'reranked, sent to the model' : 'sent to the model'}</small></div>
              </div>
              {idx.passages > 0 && idx.passages < maxSearch && (
                <p className="fs12 ink-2">This knowledge base has {plural(idx.passages, 'passage')}, so each search returns at most {idx.passages} for now.</p>
              )}
            </div>
            <div className="k-grid">
              {kDefs.map((d) => {
                const bad = !!d.bad || !!serverErrs[d.key]
                return (
                  <div key={d.key} className="stack-6">
                    <label htmlFor={d.key} className="label">{d.label}</label>
                    <Stepper id={d.key} value={s[d.key]} onChange={(v) => set({ [d.key]: v })} lo={R[d.key][0]} hi={R[d.key][1]} step={d.step ?? 1} label={d.label.toLowerCase()} invalid={bad} />
                    <p className="help">{d.help}</p>
                    {bad && <FieldError>{d.bad ? d.err : serverErrs[d.key]}</FieldError>}
                  </div>
                )
              })}
            </div>
            <div className="stack-10 pt4">
              <label className="check">
                <input type="checkbox" checked={s.rerank} onChange={() => set({ rerank: !s.rerank })} />
                <span className="check-text"><span className="label">Rerank before answering</span><span className="help">Re-scores the merged passages against the question, then keeps the best ones. This is the default; the Ask screen can switch it per question.</span></span>
              </label>
              {s.rerank && (
                <fieldset className="opts nested">
                  <legend>Reranking method</legend>
                  <label className="opt on sm">
                    <input type="radio" name="rr" checked readOnly />
                    <span className="opt-main"><span className="opt-name fs13">Embedding similarity</span><span className="opt-note">Uses the embedding model again. Its scores equal the meaning-search scores, so it can only re-sort what was found.</span></span>
                  </label>
                  <label className="opt off sm locked">
                    <input type="radio" name="rr" disabled />
                    <span className="opt-main">
                      <span className="opt-title"><span className="opt-name fs13">Cross-encoder</span><span className="mono meta">ms-marco-MiniLM-L-6-v2</span></span>
                      <span className="opt-note ink-2 lock-note"><IconLock {...ICON14} />Not available yet. Needs backend support.</span>
                    </span>
                  </label>
                </fieldset>
              )}
            </div>
          </div>
        </section>

        <section aria-labelledby="s-conv" className="set-sec">
          <div className="set-intro">
            <h2 id="s-conv" className="h-md">Memory and cache</h2>
            <p>What the assistant keeps between questions.</p>
          </div>
          <div className="set-controls mem-grid">
            <div className="stack-6">
              <label htmlFor="memory" className="label">Conversation memory</label>
              <div className="row-10">
                <Stepper id="memory" value={s.memory_window} onChange={(v) => set({ memory_window: v })} lo={R.memory_window[0]} hi={R.memory_window[1]} width={48} label="exchanges remembered" />
                <span className="ink-2 fs13">exchanges</span>
              </div>
              <p className="help">Earlier questions and answers are sent with each new question, so follow-ups make sense. Set 0 to turn memory off.</p>
            </div>
            <div className="stack-6">
              <label htmlFor="ttl" className="label">Answer cache</label>
              <select id="ttl" className="select" value={String(s.cache_ttl)} onChange={(e) => set({ cache_ttl: parseInt(e.target.value, 10) })}>
                <option value="0">Off</option>
                <option value="900">15 minutes</option>
                <option value="3600">1 hour</option>
                <option value="86400">1 day</option>
              </select>
              <p className="help">A repeated question is answered from the cache without calling the model. Adding or re-indexing documents empties it.</p>
              <div className="row-gap mt2">
                <span className="fs12 ink-2">{cacheEntries === 0 ? 'Cache is empty' : `${plural(cacheEntries, 'cached answer')}, ${fmtBytes(meta.cache.bytes)}`}</span>
                <button type="button" className="btn btn-sec btn-xs" onClick={clearCache} disabled={cacheEntries === 0}>Clear cache</button>
              </div>
            </div>
          </div>
        </section>

        <section aria-labelledby="s-prompt" className="set-sec last">
          <div className="set-intro">
            <h2 id="s-prompt" className="h-md">Answer instructions</h2>
            <p>The system prompt sent with every question.</p>
          </div>
          <div className="set-controls stack-6">
            <div className="range-head">
              <label htmlFor="prompt" className="label">Instructions</label>
              {s.system_prompt !== meta.defaults.system_prompt && (
                <button type="button" className="btn-ghost text-acc" onClick={() => set({ system_prompt: meta.defaults.system_prompt })}>Restore default</button>
              )}
            </div>
            <textarea
              id="prompt"
              className={'field textarea' + (!s.system_prompt.trim() ? ' invalid' : '')}
              rows={5}
              maxLength={meta.prompt_max}
              value={s.system_prompt}
              onChange={(e) => set({ system_prompt: e.target.value })}
            />
            {!s.system_prompt.trim() && <FieldError>Instructions can’t be empty.</FieldError>}
            <div className="prompt-foot">
              <span>A fixed rule asking for numbered citations is added after these instructions, so answers keep their links to passages.</span>
              <span className="mono nowrap">{num(s.system_prompt.length)} characters</span>
            </div>
          </div>
        </section>
      </div>
    </main>
  )
}
