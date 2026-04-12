import { useEffect, useRef, useState } from 'react'
import { NavLink, Outlet } from 'react-router-dom'
import LanguageSwitcher from '../components/LanguageSwitcher'
import { usePlatformData } from '../PlatformContext'

export default function AppShell() {
  const { toasts, dismissToast, currentUser, billing, logout, locale, localeOptions, setLocale, t } = usePlatformData()
  const accountTier = billing?.effective_tier || currentUser?.account_tier || 'normal'
  const [userMenuOpen, setUserMenuOpen] = useState(false)
  const userMenuRef = useRef(null)
  const navItems = [
    { to: '/seasonals', label: t('nav.seasonals') },
    { to: '/seasonals-compuesta', label: t('nav.compound') },
    { to: '/telegram', label: t('nav.alerts') },
    { to: '/batches', label: t('nav.batches') },
    { to: '/signals', label: t('nav.signals') },
    { to: '/suscripcion', label: t('nav.subscription') },
    { to: '/usuarios', label: t('nav.users'), adminOnly: true },
  ]
  const visibleNavItems = navItems.filter((item) => {
    if (item.adminOnly && currentUser?.role !== 'admin') {
      return false
    }
    if (item.to === '/batches' && currentUser?.role !== 'admin') {
      return false
    }
    return true
  })

  useEffect(() => {
    if (!userMenuOpen) {
      return undefined
    }

    function handlePointerDown(event) {
      if (!userMenuRef.current?.contains(event.target)) {
        setUserMenuOpen(false)
      }
    }

    function handleEscape(event) {
      if (event.key === 'Escape') {
        setUserMenuOpen(false)
      }
    }

    window.addEventListener('pointerdown', handlePointerDown)
    window.addEventListener('keydown', handleEscape)

    return () => {
      window.removeEventListener('pointerdown', handlePointerDown)
      window.removeEventListener('keydown', handleEscape)
    }
  }, [userMenuOpen])

  return (
    <main className="app-shell">
      {toasts.length ? (
        <div className="toast-stack" aria-live="polite" aria-atomic="true">
          {toasts.map((toast) => (
            <div key={toast.id} className={`toast toast-${toast.tone}`}>
              <span>{toast.text}</span>
              <button className="toast-close" type="button" onClick={() => dismissToast(toast.id)} aria-label={t('topbar.closeNotification')}>
                ×
              </button>
            </div>
          ))}
        </div>
      ) : null}

      <header className="panel topbar-shell">
        <div className="topbar-brand-block">
          <NavLink to="/seasonals" className="topbar-brand" aria-label={t('topbar.home')}>
            <span className="topbar-mark" aria-hidden="true">
              <img src="/logo.png" alt="" className="topbar-mark-image" />
            </span>
          </NavLink>
        </div>

        <nav className="topbar-nav" aria-label={t('topbar.sections')}>
          {visibleNavItems.map((item) => (
            <NavLink key={item.to} to={item.to} className={({ isActive }) => `topbar-link ${isActive ? 'active' : ''}`}>
              {item.label}
            </NavLink>
          ))}
        </nav>

        <div className="topbar-actions">
          <div ref={userMenuRef} className="topbar-user-menu">
            <button
              className={`topbar-user-trigger ${userMenuOpen ? 'is-open' : ''}`}
              type="button"
              aria-label={t('topbar.currentSession')}
              aria-haspopup="menu"
              aria-expanded={userMenuOpen}
              onClick={() => setUserMenuOpen((current) => !current)}
            >
              <UserIcon />
            </button>

            {userMenuOpen ? (
              <div className="topbar-user-dropdown" role="menu" aria-label={t('topbar.currentSession')}>
                <div className="topbar-user-dropdown-header">
                  <span className="topbar-user-dropdown-avatar" aria-hidden="true">
                    <UserIcon />
                  </span>
                  <div className="topbar-user-dropdown-copy">
                    <strong>{currentUser?.name || 'User'}</strong>
                    <span>{`${currentUser?.role || 'normal'} · ${accountTier}`}</span>
                  </div>
                </div>
                <button className="topbar-user-dropdown-action" type="button" role="menuitem" onClick={logout}>
                  {t('topbar.logout')}
                </button>
              </div>
            ) : null}
          </div>
          <LanguageSwitcher
            locale={locale}
            localeOptions={localeOptions}
            onChange={setLocale}
            ariaLabel={t('topbar.language')}
            className="topbar-language-switcher"
          />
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

function UserIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className="topbar-user-icon">
      <path d="M12 12a4 4 0 1 0-4-4 4 4 0 0 0 4 4Z" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M4.5 19.5a7.5 7.5 0 0 1 15 0" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}