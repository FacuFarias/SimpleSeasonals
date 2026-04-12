import { useMemo, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { usePlatformData } from '../PlatformContext'

function formatMoney(amountCents, currency = 'USD', intlLocale = 'es-AR') {
  const safeAmount = Number(amountCents || 0) / 100
  try {
    return new Intl.NumberFormat(intlLocale, { style: 'currency', currency }).format(safeAmount)
  } catch {
    return `${safeAmount.toFixed(2)} ${currency}`
  }
}

function formatIso(value, intlLocale = 'es-AR') {
  if (!value) {
    return '--'
  }
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) {
    return '--'
  }
  return date.toLocaleString(intlLocale)
}

export default function SubscriptionPage() {
  const {
    billing,
    currentUser,
    intlLocale,
    startingBillingProvider,
    cancelingBilling,
    activatingBillingDev,
    startBillingCheckout,
    cancelCurrentBillingSubscription,
    activateBillingDev,
    t,
  } = usePlatformData()
  const location = useLocation()
  const [providerHint, setProviderHint] = useState(null)

  const queryState = useMemo(() => {
    const params = new URLSearchParams(location.search)
    return {
      provider: params.get('provider') || '',
      status: params.get('status') || '',
    }
  }, [location.search])

  const providers = Object.values(billing?.providers || {})
  const subscription = billing?.subscription || null
  const plan = billing?.plan || null
  const payments = Array.isArray(billing?.payments) ? billing.payments : []

  function translateSubscriptionStatus(status) {
    const normalized = String(status || '').toLowerCase()
    return t(`subscription.status.${normalized}`)
  }

  function translatePaymentStatus(status) {
    const normalized = String(status || '').toLowerCase()
    return t(`subscription.paymentStatus.${normalized}`)
  }

  function formatPlanInterval(intervalCount, intervalUnit) {
    const count = Number(intervalCount || 1)
    const suffix = count === 1 ? '' : 'Plural'
    const unit = t(`subscription.interval${suffix}.${String(intervalUnit || '').toLowerCase()}`)
    return t('subscription.everyInterval', { count, unit })
  }

  async function handleCheckout(providerId) {
    setProviderHint(null)
    try {
      await startBillingCheckout(providerId)
    } catch (error) {
      setProviderHint(error?.payload?.provider_payload || null)
    }
  }

  return (
    <section className="mono-grid-page mono-grid-page-subscription">
      <header className="mono-grid-hero panel">
        <div className="mono-grid-hero-copy">
          <p className="section-kicker">{t('subscription.kicker')}</p>
          <h1>{t('subscription.title')}</h1>
          <p className="hero-copy">{t('subscription.heroCopy')}</p>
        </div>
        <div className="mono-grid-metrics">
          <article className="mono-grid-metric-panel">
            <span>{t('subscription.account')}</span>
            <strong>{billing?.effective_tier || currentUser?.account_tier || 'normal'}</strong>
            <small>{t('subscription.currentLevel')}</small>
          </article>
          <article className="mono-grid-metric-panel">
            <span>{t('subscription.plan')}</span>
            <strong>{plan ? formatMoney(plan.amount_cents, plan.currency, intlLocale) : '--'}</strong>
            <small>{plan ? formatPlanInterval(plan.interval_count, plan.interval_unit) : t('subscription.noActivePlan')}</small>
          </article>
          <article className="mono-grid-metric-panel">
            <span>{t('subscription.payments')}</span>
            <strong>{payments.length}</strong>
            <small>{t('subscription.recentEvents')}</small>
          </article>
        </div>
      </header>

      {(queryState.status === 'return' || queryState.status === 'cancel') ? (
        <section className="panel subscription-return-panel">
          <p className="section-kicker">{t('subscription.returnKicker')}</p>
          <h2>{queryState.status === 'return' ? t('subscription.returnFromProvider') : t('subscription.checkoutCanceled')}</h2>
          <p className="hero-copy">
            {queryState.status === 'return'
              ? t('subscription.returnCopy', { provider: queryState.provider || t('subscription.providerFallback') })
              : t('subscription.cancelCopy', { provider: queryState.provider || t('subscription.providerFallback') })}
          </p>
        </section>
      ) : null}

      <section className="mono-grid-layout subscription-layout">
        <section className="panel mono-grid-core subscription-status-panel">
          <div className="mono-grid-panel-head">
            <div>
              <p className="section-kicker">{t('subscription.status')}</p>
              <h2>{t('subscription.currentSubscription')}</h2>
            </div>
            {subscription ? <span className={`badge ${subscription.grants_premium ? 'success' : 'neutral'}`}>{translateSubscriptionStatus(subscription.status)}</span> : <span className="badge neutral">{t('subscription.none')}</span>}
          </div>

          <div className="subscription-summary-grid">
            <div className="mono-grid-note-block">
              <strong>{t('subscription.provider')}</strong>
              <p>{subscription?.provider || '--'}</p>
            </div>
            <div className="mono-grid-note-block">
              <strong>{t('subscription.currentPeriod')}</strong>
              <p>{formatIso(subscription?.current_period_start, intlLocale)} → {formatIso(subscription?.current_period_end, intlLocale)}</p>
            </div>
            <div className="mono-grid-note-block">
              <strong>{t('subscription.renewal')}</strong>
              <p>{subscription?.cancel_at_period_end ? t('subscription.endsAtPeriodEnd') : t('subscription.autoRenewal')}</p>
            </div>
          </div>

          <div className="subscription-actions-row">
            {subscription?.checkout_url && subscription?.status === 'pending' ? (
              <button className="ghost-button" type="button" onClick={() => window.location.assign(subscription.checkout_url)}>
                {t('subscription.continueCheckout')}
              </button>
            ) : null}
            {subscription ? (
              <button className="ghost-button" type="button" onClick={cancelCurrentBillingSubscription} disabled={cancelingBilling}>
                {cancelingBilling ? t('subscription.updating') : t('subscription.cancelRenewal')}
              </button>
            ) : null}
            {billing?.dev_mode && subscription?.status === 'pending' ? (
              <button className="primary-button" type="button" onClick={() => activateBillingDev(subscription.provider)} disabled={activatingBillingDev}>
                {activatingBillingDev ? t('subscription.activating') : t('subscription.activateDev')}
              </button>
            ) : null}
          </div>

          {providerHint ? (
            <div className="mono-grid-note-block subscription-provider-hint">
              <strong>{t('subscription.providerHint')}</strong>
              <pre>{JSON.stringify(providerHint, null, 2)}</pre>
            </div>
          ) : null}
        </section>

        <aside className="panel mono-grid-side subscription-providers-panel">
          <div className="mono-grid-panel-head">
            <div>
              <p className="section-kicker">{t('subscription.checkout')}</p>
              <h2>{t('subscription.providers')}</h2>
            </div>
          </div>
          <div className="subscription-provider-list">
            {providers.map((provider) => (
              <article key={provider.id} className="mono-grid-note-block subscription-provider-card">
                <div className="subscription-provider-head">
                  <strong>{provider.label}</strong>
                  <span className={`badge ${provider.configured ? 'success' : 'warning'}`}>{provider.configured ? t('subscription.configured') : t('subscription.pending')}</span>
                </div>
                <p>{provider.supports_checkout ? t('subscription.readyCheckout') : t('subscription.noDirectCheckout')}</p>
                {Array.isArray(provider.notes) ? provider.notes.map((note) => <small key={note}>{note}</small>) : null}
                {Array.isArray(provider.missing_env) && provider.missing_env.length ? (
                  <small>{t('subscription.missingVars', { vars: provider.missing_env.join(', ') })}</small>
                ) : null}
                <button
                  className="primary-button"
                  type="button"
                  onClick={() => handleCheckout(provider.id)}
                  disabled={!provider.supports_checkout || startingBillingProvider === provider.id || Boolean(subscription && subscription.status !== 'canceled' && subscription.status !== 'expired')}
                >
                  {startingBillingProvider === provider.id ? t('subscription.starting') : t('subscription.payWith', { provider: provider.label })}
                </button>
              </article>
            ))}
          </div>
        </aside>
      </section>

      <section className="panel subscription-payments-panel">
        <div className="panel-header compact">
          <div>
            <p className="section-kicker">{t('signals.ledger')}</p>
            <h2>{t('subscription.paymentsLedger')}</h2>
          </div>
          <div className="mono-grid-panel-meta">
            <span className="badge info">{t('signals.records', { count: payments.length })}</span>
          </div>
        </div>
        <div className="users-admin-list">
          {payments.map((payment) => (
            <article key={payment.id} className="user-card">
              <div className="user-card-header">
                <div>
                  <strong>{payment.provider}</strong>
                  <span>{payment.provider_reference || t('subscription.noReference')}</span>
                </div>
                <div className="user-card-badges">
                  <span className={`badge ${payment.status === 'paid' ? 'success' : payment.status === 'failed' ? 'danger' : 'neutral'}`}>{translatePaymentStatus(payment.status)}</span>
                </div>
              </div>
              <div className="user-card-meta">
                <span>{formatMoney(payment.amount_cents, payment.currency, intlLocale)}</span>
                <span>{t('subscription.createdAt', { value: formatIso(payment.created_at, intlLocale) })}</span>
                <span>{t('subscription.paidAt', { value: formatIso(payment.paid_at, intlLocale) })}</span>
              </div>
            </article>
          ))}
          {!payments.length ? <p className="empty-copy">{t('subscription.noPayments')}</p> : null}
        </div>
      </section>
    </section>
  )
}