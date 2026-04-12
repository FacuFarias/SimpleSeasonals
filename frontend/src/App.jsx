import { Navigate, Route, Routes } from 'react-router-dom'
import { PlatformProvider, usePlatformData } from './PlatformContext'
import AppShell from './layout/AppShell'
import BacktestingPage from './pages/BacktestingPage'
import BatchesPage from './pages/BatchesPage'
import CompoundSeasonalityPage from './pages/CompoundSeasonalityPage'
import LoginPage from './pages/LoginPage'
import SignalsPage from './pages/SignalsPage'
import SubscriptionPage from './pages/SubscriptionPage'
import TelegramPage from './pages/TelegramPage'
import UsersPage from './pages/UsersPage'

export default function App() {
  return (
    <PlatformProvider>
      <AppRoutes />
    </PlatformProvider>
  )
}

function AppRoutes() {
  const { currentUser, authLoading, t } = usePlatformData()

  if (authLoading) {
    return (
      <div className="login-shell">
        <div className="login-card panel">
          <h1>{t('app.loadingSession')}</h1>
        </div>
      </div>
    )
  }

  return (
    <Routes>
      <Route path="/login" element={currentUser ? <Navigate to="/seasonals" replace /> : <LoginPage />} />
      <Route path="/" element={currentUser ? <AppShell /> : <Navigate to="/login" replace />}>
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
        <Route path="suscripcion" element={<SubscriptionPage />} />
        <Route path="usuarios" element={currentUser?.role === 'admin' ? <UsersPage /> : <Navigate to="/seasonals" replace />} />
        <Route path="*" element={<Navigate to="/seasonals" replace />} />
      </Route>
    </Routes>
  )
}