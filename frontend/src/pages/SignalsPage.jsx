import { useEffect } from 'react'
import { usePlatformData } from '../PlatformContext'

export default function SignalsPage() {
  const { signals, refreshAll, t } = usePlatformData()

  useEffect(() => {
    refreshAll({ silent: true })
  }, [refreshAll])

  const buySignals = signals.filter((signal) => {
    const action = String(signal.action).toLowerCase()
    return action === 'buy' || action === 'long'
  }).length
  const sellSignals = signals.filter((signal) => {
    const action = String(signal.action).toLowerCase()
    return action === 'sell' || action === 'short'
  }).length
  const flatSignals = signals.filter((signal) => String(signal.action).toLowerCase() === 'flat').length
  const uniqueAlgorithms = Array.from(new Set(signals.map((signal) => signal.algorithm_slug).filter(Boolean))).slice(0, 6)
  const latestSignal = signals[0] || null

  function translateSignalAction(action) {
    const normalized = String(action || '').toLowerCase()
    if (normalized === 'buy' || normalized === 'long') {
      return t('signals.action.buy')
    }
    if (normalized === 'sell' || normalized === 'short') {
      return t('signals.action.sell')
    }
    if (normalized === 'flat') {
      return t('signals.action.flat')
    }
    return String(action || '--').toUpperCase()
  }

  return (
    <section className="mono-grid-page mono-grid-page-signals">
      <header className="mono-grid-hero panel">
        <div className="mono-grid-hero-copy">
          <p className="section-kicker">{t('signals.kicker')}</p>
          <h1>{t('signals.title')}</h1>
          <p className="hero-copy">{t('signals.heroCopy')}</p>
        </div>
        <div className="mono-grid-metrics">
          <article className="mono-grid-metric-panel">
            <span>BUY</span>
            <strong>{buySignals}</strong>
            <small>{t('signals.buyRecent')}</small>
          </article>
          <article className="mono-grid-metric-panel">
            <span>SELL</span>
            <strong>{sellSignals}</strong>
            <small>{t('signals.sellRecent')}</small>
          </article>
          <article className="mono-grid-metric-panel">
            <span>FLAT</span>
            <strong>{flatSignals}</strong>
            <small>{t('signals.flatRecent')}</small>
          </article>
        </div>
      </header>

      <section className="mono-grid-layout mono-grid-signals-layout">
        <aside className="panel mono-grid-rail signals-rail-panel">
          <div className="mono-grid-panel-head">
            <div>
              <p className="section-kicker">{t('signals.monitor')}</p>
              <h2>{t('signals.summary')}</h2>
            </div>
          </div>

          <div className="mono-grid-side-list">
            <div>
              <span>{t('signals.events')}</span>
              <strong>{signals.length}</strong>
            </div>
            <div>
              <span>{t('signals.algorithms')}</span>
              <strong>{uniqueAlgorithms.length || 0}</strong>
            </div>
            <div>
              <span>{t('signals.latestClose')}</span>
              <strong>{latestSignal?.close_time || '--'}</strong>
            </div>
          </div>

          <div className="mono-grid-note-block">
            <strong>{t('signals.scope')}</strong>
            <p>{t('signals.scopeCopy')}</p>
          </div>

          <div className="mono-grid-token-list">
            {uniqueAlgorithms.length ? uniqueAlgorithms.map((algorithm) => (
              <span key={algorithm} className="badge neutral">{algorithm}</span>
            )) : <span className="badge neutral">{t('signals.noAlgorithms')}</span>}
          </div>
        </aside>

        <section className="panel mono-grid-core signals-ledger-panel">
          <div className="mono-grid-panel-head">
            <div>
              <p className="section-kicker">{t('signals.ledger')}</p>
              <h2>{t('signals.recentHistory')}</h2>
            </div>
            <div className="mono-grid-panel-meta">
              <span className="badge info">{t('signals.records', { count: signals.length })}</span>
            </div>
          </div>

          <div className="signals-list mono-grid-signals-ledger">
            {signals.map((signal) => (
              <article key={signal.id} className="signal-item mono-grid-signal-item">
                <div className="mono-grid-signal-primary">
                  <strong>{signal.algorithm_slug}</strong>
                  <span className={`badge ${signal.action === 'flat' ? 'neutral' : signal.action === 'sell' ? 'danger' : 'success'}`}>{translateSignalAction(signal.action)}</span>
                </div>
                <div className="mono-grid-signal-secondary">
                  <span>{signal.symbol} · {signal.timeframe}</span>
                  <span>{signal.close_time || '--'}</span>
                </div>
                <p>{signal.reason || t('signals.noReason')}</p>
                <small>{t('signals.price', { value: Number(signal.price || 0).toFixed(2) })}</small>
              </article>
            ))}
            {!signals.length ? <p className="empty-copy">{t('signals.noSignals')}</p> : null}
          </div>
        </section>

        <aside className="panel mono-grid-side signals-analysis-panel">
          <div className="mono-grid-panel-head">
            <div>
              <p className="section-kicker">{t('signals.analysis')}</p>
              <h2>{t('signals.quickRead')}</h2>
            </div>
          </div>

          <div className="mono-grid-note-block">
            <strong>{t('signals.latestSignal')}</strong>
            <p>{latestSignal ? t('signals.latestSignalSummary', { algorithm: latestSignal.algorithm_slug, symbol: latestSignal.symbol, timeframe: latestSignal.timeframe }) : t('signals.noRecentActivity')}</p>
          </div>

          <div className="mono-grid-side-list">
            <div>
              <span>{t('signals.flowTrend')}</span>
              <strong>{buySignals >= sellSignals ? t('signals.bullishBias') : t('signals.bearishBias')}</strong>
            </div>
            <div>
              <span>{t('signals.neutralNoise')}</span>
              <strong>{flatSignals}</strong>
            </div>
          </div>

          <div className="mono-grid-note-block">
            <strong>{t('signals.reason')}</strong>
            <p>{latestSignal?.reason || t('signals.awaitingReason')}</p>
          </div>
        </aside>
      </section>
    </section>
  )
}