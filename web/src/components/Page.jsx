import { useEffect } from 'react'
import { IconCheck } from '@tabler/icons-react'
import { useStatus } from '../status.jsx'

export function useTitle(page) {
  const { status } = useStatus()
  const kb = status?.kb_name ?? 'Knowledge base'
  useEffect(() => { document.title = `${page} · ${kb}` }, [page, kb])
}

export function PageHeader({ title, sub, crumb, children }) {
  return (
    <header className="page-head">
      <div className="page-head-text">
        {crumb}
        <h1 className="page-title">{title}</h1>
        {sub && <p className="page-sub">{sub}</p>}
      </div>
      {children}
    </header>
  )
}

// A list of steps: done (check), active (pulsing dot) or still to do (small dot).
export function Stages({ labels, stage, running = true, className = 'stages' }) {
  return (
    <ol className={className} aria-live="polite">
      {labels.map((label, i) => {
        const state = i < stage ? 'done' : i === stage && running ? 'active' : 'todo'
        return (
          <li key={label} className={'stage ' + state}>
            <span className="stage-icon">
              {state === 'done' && <IconCheck size={16} stroke={1.5} aria-hidden="true" className="acc" />}
              {state === 'active' && <span className="stage-dot pulse" />}
              {state === 'todo' && <span className="stage-todo" />}
            </span>
            {label}
          </li>
        )
      })}
    </ol>
  )
}
