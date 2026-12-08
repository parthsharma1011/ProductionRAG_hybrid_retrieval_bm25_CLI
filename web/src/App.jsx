import { Link, Route, Routes } from 'react-router-dom'
import { StatusProvider } from './status.jsx'
import Sidebar from './components/Sidebar.jsx'
import { PageHeader, useTitle } from './components/Page.jsx'
import Ask from './pages/Ask.jsx'
import Documents from './pages/Documents.jsx'
import DocumentDetail from './pages/DocumentDetail.jsx'
import Settings from './pages/Settings.jsx'

function NotFound() {
  useTitle('Not found')
  return (
    <main className="sheet">
      <PageHeader title="Page not found" sub="This address doesn't match a screen in the knowledge base." />
      <div className="pad-block">
        <Link className="btn btn-sec" to="/">Go to Ask</Link>
      </div>
    </main>
  )
}

export default function App() {
  return (
    <StatusProvider>
      <div className="app">
        <Sidebar />
        <Routes>
          <Route path="/" element={<Ask />} />
          <Route path="/documents" element={<Documents />} />
          <Route path="/documents/:name" element={<DocumentDetail />} />
          <Route path="/settings" element={<Settings />} />
          <Route path="*" element={<NotFound />} />
        </Routes>
      </div>
    </StatusProvider>
  )
}
