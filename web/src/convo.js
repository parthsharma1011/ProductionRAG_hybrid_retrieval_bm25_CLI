import { useSyncExternalStore } from 'react'
import { api, askStream } from './api.js'

// The conversation lives outside React so an answer keeps streaming while you
// visit another screen, and is still there when you come back.
let state = { loaded: false, exchanges: [], memory: { used: 0, window: 6 }, pending: null, lastId: null }
const subscribers = new Set()

function set(patch) {
  state = { ...state, ...(typeof patch === 'function' ? patch(state) : patch) }
  subscribers.forEach((fn) => fn())
}

export const convo = {
  get: () => state,
  subscribe(fn) {
    subscribers.add(fn)
    return () => subscribers.delete(fn)
  },
  async load() {
    const d = await api.conversation()
    set({ loaded: true, exchanges: d.exchanges, memory: d.memory })
  },
  async reset() {
    const d = await api.resetConversation()
    set({ exchanges: [], memory: d.memory, pending: null, lastId: null })
  },
  busy: () => !!(state.pending && !state.pending.error),
  async ask(question, rerank) {
    if (convo.busy()) return
    set({ pending: { q: question, rerank, stage: 0, text: '', error: null } })
    let finished = false
    await askStream(question, rerank, (ev) => {
      if (ev.type === 'stage') set((s) => ({ pending: { ...s.pending, stage: ev.stage } }))
      else if (ev.type === 'delta') set((s) => ({ pending: { ...s.pending, stage: 3, text: s.pending.text + ev.text } }))
      else if (ev.type === 'done') {
        finished = true
        set((s) => ({ pending: null, exchanges: [...s.exchanges, ev.exchange], memory: ev.memory, lastId: ev.exchange.id }))
      } else if (ev.type === 'error') {
        finished = true
        set((s) => ({ pending: { ...s.pending, error: ev.message } }))
      }
    })
    if (!finished) set((s) => ({ pending: s.pending && { ...s.pending, error: 'The answer stopped before it finished. Try again.' } }))
  },
  dismiss: () => set({ pending: null }),
}

export const useConvo = () => useSyncExternalStore(convo.subscribe, convo.get)
