import { useMemo } from 'react'
import { usePlatformData } from '../PlatformContext'
import PageHero from '../layout/PageHero'
import { formatAlgorithmScope, formatNextEvaluation, formatTimestamp, hasOperationalBinding } from '../platformUtils'

export default function RuntimePage() {
  const { algorithms } = usePlatformData()
  const runtimeAlgorithms = useMemo(() => algorithms.filter(hasOperationalBinding), [algorithms])

  return (
    <>
      <PageHero
        eyebrow="Runtime"
        title="Estado operativo"
        description="La vista de runtime quedó aislada bajo su propia ruta para permitir acceso directo y navegación del navegador sin perder contexto."
      />

      <section className="panel runtime-panel">
        <div className="panel-header compact">
          <div>
            <p className="section-kicker">Runtime</p>
            <h2>Estado operativo</h2>
          </div>
        </div>
        <div className="runtime-list">
          {runtimeAlgorithms.length ? runtimeAlgorithms.map((algorithm) => (
            <article key={`${algorithm.slug}-runtime`} className="runtime-item">
              <div className="runtime-item-header">
                <strong>{algorithm.name}</strong>
                <span className={`badge ${algorithm.last_error ? 'danger' : algorithm.enabled ? 'success' : 'neutral'}`}>
                  {algorithm.last_error ? 'Con error' : algorithm.enabled ? 'Activo' : 'Pausado'}
                </span>
              </div>
              <p>{formatAlgorithmScope(algorithm)}</p>
              <div className="runtime-item-grid">
                <div>
                  <span>Proximo cierre util</span>
                  <strong>{formatNextEvaluation(algorithm.timeframe)}</strong>
                </div>
                <div>
                  <span>Ultima vela revisada</span>
                  <strong>{formatTimestamp(algorithm.last_checked_close_time)}</strong>
                </div>
                <div>
                  <span>Ultima senal emitida</span>
                  <strong>{formatTimestamp(algorithm.last_signal_close_time)}</strong>
                </div>
                <div>
                  <span>Ultima accion</span>
                  <strong>{algorithm.last_action || 'flat'}</strong>
                </div>
              </div>
              <p className={`runtime-error ${algorithm.last_error ? 'is-visible' : ''}`}>
                {algorithm.last_error || 'Sin errores registrados.'}
              </p>
            </article>
          )) : <p className="empty-copy">No hay algoritmos operativos con activo y timeframe asociados.</p>}
        </div>
      </section>
    </>
  )
}