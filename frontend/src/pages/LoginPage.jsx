import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import LanguageSwitcher from '../components/LanguageSwitcher'
import { usePlatformData } from '../PlatformContext'
import { INITIAL_LOGIN_FORM } from '../platformUtils'

export default function LoginPage() {
  const navigate = useNavigate()
  const { login, loggingIn, locale, localeOptions, setLocale, t } = usePlatformData()
  const [form, setForm] = useState(INITIAL_LOGIN_FORM)

  async function handleSubmit(event) {
    event.preventDefault()
    try {
      await login(form)
      navigate('/seasonals', { replace: true })
    } catch {
      return
    }
  }

  return (
    <main className="login-shell">
      <section className="login-card panel">
        <LanguageSwitcher
          locale={locale}
          localeOptions={localeOptions}
          onChange={setLocale}
          ariaLabel={t('login.language')}
          className="login-language-switcher"
        />
        <div className="login-brand-mark" aria-hidden="true">
          <img src="/logo.png" alt="" className="login-brand-image" />
        </div>
        <h1>{t('login.title')}</h1>
        <p className="hero-copy">{t('login.subtitle')}</p>

        <form className="login-form" onSubmit={handleSubmit}>
          <label>
            <span>{t('login.identifier')}</span>
            <input
              type="text"
              value={form.identifier}
              onChange={(event) => setForm((current) => ({ ...current, identifier: event.target.value }))}
              placeholder="admin"
              autoComplete="username"
            />
          </label>
          <label>
            <span>{t('login.password')}</span>
            <input
              type="password"
              value={form.password}
              onChange={(event) => setForm((current) => ({ ...current, password: event.target.value }))}
              placeholder="••••••••"
              autoComplete="current-password"
            />
          </label>
          <button className="primary-button" type="submit" disabled={loggingIn}>
            {loggingIn ? t('login.submitting') : t('login.submit')}
          </button>
        </form>
      </section>
    </main>
  )
}