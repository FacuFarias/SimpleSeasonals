import { useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { usePlatformData } from '../PlatformContext'
import {
  ALGORITHM_TABLE_COLUMNS,
  ALGORITHM_TABLE_STORAGE_KEY,
  formatAlgorithmScope,
  formatFeatureSummary,
  formatNextEvaluation,
  formatNumber,
  formatPercent,
  formatTimestamp,
  hasBacktestMetrics,
  hasOperationalBinding,
  isStrategyTemplate,
  loadStoredAlgorithmColumns,
} from '../platformUtils'

export default function AlgorithmsManagementPanel({
  headerKicker = 'Algoritmos',
  title = 'Algoritmos y estrategias',
  emptyMessage = 'No hay estrategias disponibles en esta vista.',
  createButtonLabel = 'Crear estrategia',
  filterAlgorithm = () => true,
}) {
  const navigate = useNavigate()
  const { algorithms, busySlug, loading, pushToast, toggleAlgorithmEnabled } = usePlatformData()
  const [algorithmView, setAlgorithmView] = useState('cards')
  const [visibleAlgorithmColumns, setVisibleAlgorithmColumns] = useState(loadStoredAlgorithmColumns)

  const filteredAlgorithms = useMemo(() => algorithms.filter((algorithm) => filterAlgorithm(algorithm)), [algorithms, filterAlgorithm])

  function handleToggleAlgorithmColumn(columnId) {
    setVisibleAlgorithmColumns((current) => {
      if (current.includes(columnId)) {
        if (current.length === 1) {
          return current
        }
        return current.filter((item) => item !== columnId)
      }
      const next = [...current, columnId]
      return ALGORITHM_TABLE_COLUMNS.map((column) => column.id).filter((id) => next.includes(id))
    })
  }

  function handleSaveAlgorithmColumns() {
    window.localStorage.setItem(ALGORITHM_TABLE_STORAGE_KEY, JSON.stringify(visibleAlgorithmColumns))
    pushToast('Columnas de la tabla guardadas.', 'success')
  }

  function handleStartEditAlgorithm(algorithm) {
    if (!isStrategyTemplate(algorithm)) {
      return
    }
    navigate(`/algorithms/create?edit=${encodeURIComponent(algorithm.slug)}`)
  }

  function handleCreateSeasonal() {
    navigate('/algorithms/create')
  }

  return (
    <section className="panel card-stack">
      <div className="panel-header">
        <div>
          <p className="section-kicker">{headerKicker}</p>
          <h2>{title}</h2>
        </div>
        <div className="panel-header-actions">
          <span className="badge info">{filteredAlgorithms.length} visibles</span>
          <div className="view-switch" role="tablist" aria-label="Vista de algoritmos">
            <button className={`view-switch-button ${algorithmView === 'cards' ? 'active' : ''}`} type="button" onClick={() => setAlgorithmView('cards')}>
              Cartas
            </button>
            <button className={`view-switch-button ${algorithmView === 'table' ? 'active' : ''}`} type="button" onClick={() => setAlgorithmView('table')}>
              Tabla
            </button>
          </div>
          {algorithmView === 'table' ? (
            <details className="column-selector">
              <summary className="column-selector-summary">Columnas</summary>
              <div className="column-selector-menu">
                {ALGORITHM_TABLE_COLUMNS.map((column) => (
                  <label key={column.id} className="column-option">
                    <input
                      type="checkbox"
                      checked={visibleAlgorithmColumns.includes(column.id)}
                      onChange={() => handleToggleAlgorithmColumn(column.id)}
                      disabled={visibleAlgorithmColumns.length === 1 && visibleAlgorithmColumns.includes(column.id)}
                    />
                    <span>{column.label}</span>
                  </label>
                ))}
              </div>
            </details>
          ) : null}
          {algorithmView === 'table' ? (
            <button className="icon-button" type="button" onClick={handleSaveAlgorithmColumns} aria-label="Guardar columnas">
              <SaveIcon />
            </button>
          ) : null}
          {loading ? <span className="badge neutral">Cargando</span> : <span className="badge success">Sincronizado</span>}
        </div>
      </div>

      {algorithmView === 'cards' ? (
        filteredAlgorithms.length ? (
          <div className="algorithm-list">
            {filteredAlgorithms.map((algorithm) => (
              <article key={algorithm.slug} className="algorithm-card">
                <div className="algorithm-topline">
                  <div>
                    <h3>{algorithm.name}</h3>
                    <p>{algorithm.description}</p>
                  </div>
                  <label className="toggle">
                    <input
                      type="checkbox"
                      checked={algorithm.enabled}
                      onChange={(event) => toggleAlgorithmEnabled(algorithm.slug, event.target.checked)}
                      disabled={busySlug === algorithm.slug || isStrategyTemplate(algorithm)}
                    />
                    <span className="toggle-track" />
                  </label>
                </div>
                <div className="algorithm-meta">
                  <span>{formatAlgorithmScope(algorithm)}</span>
                  <span>{algorithm.engine_name}</span>
                  <span>{formatFeatureSummary(algorithm)}</span>
                  <span>{algorithm.last_action || 'flat'}</span>
                </div>
                {hasBacktestMetrics(algorithm) ? (
                  <div className="metrics-grid">
                    <MetricChip label="Profit prom. 6m" value={formatPercent(algorithm.metrics?.profit_pct)} tone="profit" />
                    <MetricChip label="Drawdown prom. 6m" value={formatPercent(algorithm.metrics?.drawdown_pct)} tone="drawdown" />
                    <MetricChip label="Profit factor prom." value={formatNumber(algorithm.metrics?.profit_factor)} tone="factor" />
                  </div>
                ) : null}
                <div className="algorithm-status-row">
                  {isStrategyTemplate(algorithm) ? <span className="badge neutral">Plantilla</span> : null}
                  <span className={`badge ${algorithm.enabled ? 'success' : 'neutral'}`}>{algorithm.enabled ? 'Activo' : 'Pausado'}</span>
                  {algorithm.metrics?.positive_window_ratio ? <span className="badge info">Ventanas positivas {Math.round(algorithm.metrics.positive_window_ratio * 100)}%</span> : null}
                  {algorithm.last_error ? <span className="badge danger">Error</span> : <span className="badge info">OK</span>}
                </div>
                {isStrategyTemplate(algorithm) ? (
                  <div className="algorithm-card-actions">
                    <button className="ghost-button compact-button" type="button" onClick={() => handleStartEditAlgorithm(algorithm)}>
                      Editar
                    </button>
                  </div>
                ) : null}
                {hasOperationalBinding(algorithm) ? (
                  <div className="runtime-glance">
                    <div>
                      <span>Proximo cierre util</span>
                      <strong>{formatNextEvaluation(algorithm.timeframe)}</strong>
                    </div>
                    <div>
                      <span>Ultima revision</span>
                      <strong>{formatTimestamp(algorithm.last_checked_close_time)}</strong>
                    </div>
                    <div>
                      <span>Ultima senal</span>
                      <strong>{formatTimestamp(algorithm.last_signal_close_time)}</strong>
                    </div>
                  </div>
                ) : (
                  <p className="metrics-caption">Esta entrada es una estrategia base. Todavia no tiene activo ni timeframe operativo asociado.</p>
                )}
                {hasBacktestMetrics(algorithm) ? (
                  <p className="metrics-caption">
                    Estas metricas son promedios walk-forward por ventana de test de 6 meses. No representan el net profit acumulado total de TradingView.
                  </p>
                ) : null}
                <details className="params-details">
                  <summary className="params-summary">Ver variables</summary>
                  <pre className="params-box">{JSON.stringify(algorithm.params, null, 2)}</pre>
                </details>
              </article>
            ))}
          </div>
        ) : (
          <EmptyAlgorithmsState message={emptyMessage} onCreate={handleCreateSeasonal} createButtonLabel={createButtonLabel} />
        )
      ) : (
        <div className="algorithm-table-wrap">
          <table className="algorithm-table">
            <thead>
              <tr>
                {ALGORITHM_TABLE_COLUMNS.filter((column) => visibleAlgorithmColumns.includes(column.id)).map((column) => (
                  <th key={column.id}>{column.label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {filteredAlgorithms.length ? (
                filteredAlgorithms.map((algorithm) => (
                  <tr key={`${algorithm.slug}-row`}>
                    {visibleAlgorithmColumns.map((columnId) => (
                      <td key={`${algorithm.slug}-${columnId}`}>
                        {renderAlgorithmTableCell(columnId, algorithm, busySlug, toggleAlgorithmEnabled, handleStartEditAlgorithm)}
                      </td>
                    ))}
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={visibleAlgorithmColumns.length}>
                    <EmptyAlgorithmsState message={emptyMessage} onCreate={handleCreateSeasonal} createButtonLabel={createButtonLabel} compact />
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}

function EmptyAlgorithmsState({ message, onCreate, createButtonLabel, compact = false }) {
  return (
    <div className={`empty-algorithms-state ${compact ? 'compact' : ''}`}>
      <strong>Sin estrategias para mostrar</strong>
      <p className="metrics-caption">{message}</p>
      <button className="ghost-button compact-button" type="button" onClick={onCreate}>
        {createButtonLabel}
      </button>
    </div>
  )
}

function MetricChip({ label, value, tone }) {
  return (
    <div className={`metric-chip ${tone}`}>
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  )
}

function SaveIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className="refresh-icon">
      <path d="M5 4h11l3 3v13H5z" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M9 4v6h6V4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M9 18h6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

function renderAlgorithmTableCell(columnId, algorithm, busySlug, toggleAlgorithmEnabled, handleStartEditAlgorithm) {
  switch (columnId) {
    case 'name':
      return (
        <div className="table-name-cell">
          <strong>{algorithm.name}</strong>
          <span>{algorithm.engine_name}</span>
          {isStrategyTemplate(algorithm) ? (
            <button className="ghost-button compact-button table-edit-button" type="button" onClick={() => handleStartEditAlgorithm(algorithm)}>
              Editar
            </button>
          ) : null}
        </div>
      )
    case 'symbol':
      return algorithm.symbol || 'Plantilla'
    case 'timeframe':
      return algorithm.timeframe || '--'
    case 'profit':
      return formatPercent(algorithm.metrics?.profit_pct)
    case 'drawdown':
      return formatPercent(algorithm.metrics?.drawdown_pct)
    case 'profitFactor':
      return formatNumber(algorithm.metrics?.profit_factor)
    case 'lastAction':
      return algorithm.last_action || 'flat'
    case 'nextClose':
      return hasOperationalBinding(algorithm) ? formatNextEvaluation(algorithm.timeframe) : '--'
    case 'lastSignal':
      return formatTimestamp(algorithm.last_signal_close_time)
    case 'status':
      return (
        <span className={`badge ${algorithm.last_error ? 'danger' : algorithm.enabled ? 'success' : 'neutral'}`}>
          {algorithm.last_error ? 'Error' : algorithm.enabled ? 'Activo' : 'Pausado'}
        </span>
      )
    case 'enabled':
      return (
        <div className="table-toggle-cell">
          <span className={`table-toggle-state ${algorithm.enabled ? 'is-on' : 'is-off'}`}>
            {isStrategyTemplate(algorithm) ? 'N/A' : algorithm.enabled ? 'ON' : 'OFF'}
          </span>
          <label className="toggle small-toggle">
            <input
              type="checkbox"
              checked={algorithm.enabled}
              onChange={(event) => toggleAlgorithmEnabled(algorithm.slug, event.target.checked)}
              disabled={busySlug === algorithm.slug || isStrategyTemplate(algorithm)}
            />
            <span className="toggle-track" />
          </label>
        </div>
      )
    default:
      return '--'
  }
}