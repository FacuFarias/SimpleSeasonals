import { Navigate, Route, Routes } from 'react-router-dom'
import { PlatformProvider } from './PlatformContext'
import AppShell from './layout/AppShell'
import BacktestingPage from './pages/BacktestingPage'
import BatchesPage from './pages/BatchesPage'
import CompoundSeasonalityPage from './pages/CompoundSeasonalityPage'
import SignalsPage from './pages/SignalsPage'
import TelegramPage from './pages/TelegramPage'

export default function App() {
  return (
    <PlatformProvider>
      <Routes>
        <Route path="/" element={<AppShell />}>
          <Route index element={<Navigate to="/seasonals" replace />} />
          <Route path="algorithms/*" element={<Navigate to="/seasonals" replace />} />
          <Route path="telegram" element={<TelegramPage />} />
          <Route path="runtime" element={<Navigate to="/seasonals" replace />} />
          <Route path="charts" element={<Navigate to="/seasonals" replace />} />
          <Route path="seasonals" element={<BacktestingPage />} />
          <Route path="seasonals-compuesta" element={<CompoundSeasonalityPage />} />
          <Route path="backtesting" element={<Navigate to="/seasonals" replace />} />
          <Route path="batches" element={<BatchesPage />} />
          <Route path="signals" element={<SignalsPage />} />
          <Route path="*" element={<Navigate to="/seasonals" replace />} />
        </Route>
      </Routes>
    </PlatformProvider>
  )
}