export default function TradeReturnsPanel({ trades = [], title = 'Retorno por trade', subtitle = 'Porcentaje neto por operacion', isLoading = false, loadingLabel = '' }) {
  const rows = Array.isArray(trades)
    ? trades
        .map((trade, index) => buildTradeReturnRow(trade, index))
        .filter((row) => row !== null)
    : []

  const maxAbsValue = rows.reduce((maxValue, row) => Math.max(maxValue, Math.abs(row.returnPct)), 0)
  const scaleBase = maxAbsValue > 0 ? maxAbsValue : 1

  return (
    <div className="trade-returns-panel">
      <div className="trade-list-header">
        <strong>{title}</strong>
        <span>{rows.length} trades</span>
      </div>
      <p className="metrics-caption trade-returns-subtitle">{subtitle}</p>

      {isLoading ? (
        <div className="panel-loading-state trade-returns-loading" role="status" aria-live="polite">
          <span className="loading-wheel-spinner best-pair-spinner" aria-hidden="true" />
          <span>{loadingLabel}</span>
        </div>
      ) : rows.length ? (
        <div className="trade-returns-chart" role="img" aria-label="Grafico de retorno porcentual por trade">
          <div className="trade-returns-baseline" aria-hidden="true" />
          <div className="trade-returns-bars">
            {rows.map((row) => {
              const heightRatio = Math.max(Math.abs(row.returnPct) / scaleBase, 0.08)
              return (
                <div
                  key={row.id}
                  className="trade-returns-column"
                  title={`${row.label}: ${formatTradeReturn(row.returnPct)}`}
                  style={{ '--trade-return-height-ratio': heightRatio }}
                >
                  <div className="trade-returns-bar-shell">
                    <div className={`trade-returns-bar ${row.returnPct >= 0 ? 'is-profit' : 'is-loss'}`} />
                  </div>
                  <span className={`trade-returns-value ${row.returnPct >= 0 ? 'is-profit' : 'is-loss'}`}>{formatTradeReturn(row.returnPct)}</span>
                  <span className="trade-returns-label">{row.label}</span>
                </div>
              )
            })}
          </div>
        </div>
      ) : (
        <p className="empty-copy">Sin trades suficientes para graficar retornos.</p>
      )}
    </div>
  )
}

function buildTradeReturnRow(trade, index) {
  const returnPct = Number(trade?.return_pct)
  if (!Number.isFinite(returnPct)) {
    return null
  }
  return {
    id: `${trade?.entry_timestamp || 'entry'}-${trade?.exit_timestamp || 'exit'}-${index}`,
    label: `T${index + 1}`,
    returnPct,
  }
}

function formatTradeReturn(value) {
  return `${Number(value).toFixed(2)}%`
}