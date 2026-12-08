import { createContext, useCallback, useContext, useEffect, useState } from 'react'
import { api } from './api.js'

// Knowledge base status shared by every screen: counts, the running index job, memory.
const StatusContext = createContext(null)

export function StatusProvider({ children }) {
  const [status, setStatus] = useState(null)
  const [error, setError] = useState(null)

  const refresh = useCallback(async () => {
    try {
      const s = await api.status()
      setStatus(s)
      setError(null)
      return s
    } catch (e) {
      setError(e)
      return null
    }
  }, [])

  useEffect(() => { refresh() }, [refresh])

  // Poll fast while an index job runs, slowly otherwise.
  const running = status?.job?.state === 'running'
  useEffect(() => {
    const t = setInterval(refresh, running ? 600 : 15000)
    return () => clearInterval(t)
  }, [running, refresh])

  return <StatusContext.Provider value={{ status, error, refresh }}>{children}</StatusContext.Provider>
}

export const useStatus = () => useContext(StatusContext)
