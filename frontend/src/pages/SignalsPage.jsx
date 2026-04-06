import PageHero from '../layout/PageHero'
import { usePlatformData } from '../PlatformContext'

export default function SignalsPage() {
  const { signals } = usePlatformData()

  return (
    <>
      <PageHero
        eyebrow="Señales"
        title="Historial reciente"
        description="El historial quedó disponible en una ruta dedicada para poder compartir enlaces directos y usar back-forward del navegador."
      />

      <section className="panel signals-panel">
        <div className="panel-header compact">
          <div>
            <p className="section-kicker">Señales</p>
            <h2>Historial reciente</h2>
          </div>
        </div>
        <div className="signals-list">
          {signals.map((signal) => (
            <article key={signal.id} className="signal-item">
              <div className="signal-row">
                <strong>{signal.algorithm_slug}</strong>
                <span className={`badge ${signal.action === 'flat' ? 'neutral' : 'success'}`}>{signal.action}</span>
              </div>
              <p>{signal.symbol} · {signal.timeframe}</p>
              <p>{signal.reason}</p>
              <small>close_time {signal.close_time} · price {Number(signal.price).toFixed(2)}</small>
            </article>
          ))}
        </div>
      </section>
    </>
  )
}