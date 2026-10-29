import React from 'react'
import ReactDOM from 'react-dom/client'
import { BrowserRouter, Route, Routes } from 'react-router-dom'
import './styles.css'
import Home from './pages/Home'
import RecordPage from './pages/Record'
import MatchesPage from './pages/Matches'
import MatchDetail from './pages/MatchDetail'
import AnalyzePage from './pages/Analyze'
import ServerPage from './pages/Server'

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <BrowserRouter>
      <div className="app">
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="/grabar" element={<RecordPage />} />
          <Route path="/partidos" element={<MatchesPage />} />
          <Route path="/partidos/:id" element={<MatchDetail />} />
          <Route path="/analizar" element={<AnalyzePage />} />
          <Route path="/servidor" element={<ServerPage />} />
        </Routes>
      </div>
    </BrowserRouter>
  </React.StrictMode>,
)
