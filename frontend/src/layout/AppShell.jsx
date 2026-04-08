import { NavLink, Outlet } from 'react-router-dom'
import { usePlatformData } from '../PlatformContext'

const NAV_ITEMS = [
  { to: '/seasonals', label: 'Seasonals' },
  { to: '/seasonals-compuesta', label: 'Est. Compuesta' },
  { to: '/telegram', label: 'Telegram chats' },
  { to: '/batches', label: 'Batches' },
  { to: '/signals', label: 'Historial de senales' },
]

export default function AppShell() {
  const { toasts, dismissToast, refreshAll } = usePlatformData()

  return (
    <main className="app-shell">
      {toasts.length ? (
        <div className="toast-stack" aria-live="polite" aria-atomic="true">
          {toasts.map((toast) => (
            <div key={toast.id} className={`toast toast-${toast.tone}`}>
              <span>{toast.text}</span>
              <button className="toast-close" type="button" onClick={() => dismissToast(toast.id)} aria-label="Cerrar notificación">
                ×
              </button>
            </div>
          ))}
        </div>
      ) : null}

      <header className="panel topbar-shell">
        <div className="topbar-brand-block">
          <NavLink to="/seasonals" className="topbar-brand" aria-label="Ir al inicio">
            <span className="topbar-mark">SS</span>
            <span className="topbar-brand-copy">
              <strong>SimpleSeasonal</strong>
              <small>Seasonal intelligence</small>
            </span>
          </NavLink>
        </div>

        <nav className="topbar-nav" aria-label="Secciones principales">
          {NAV_ITEMS.map((item) => (
            <NavLink key={item.to} to={item.to} className={({ isActive }) => `topbar-link ${isActive ? 'active' : ''}`}>
              {item.label}
            </NavLink>
          ))}
        </nav>

        <div className="topbar-actions">
          <button className="icon-button topbar-refresh-button" type="button" onClick={refreshAll} aria-label="Actualizar plataforma">
            <RefreshIcon />
          </button>
        </div>
      </header>

      <section className="main-stage">
        <div className="content-column">
          <Outlet />
        </div>
      </section>
    </main>
  )
}

function RefreshIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className="refresh-icon">
      <path d="M20 12a8 8 0 1 1-2.34-5.66" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M20 4v6h-6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}