import { useEffect, useMemo, useRef, useState } from 'react'
import { createChart } from 'lightweight-charts'
import { fetchChartBacktest, fetchChartCatalog, fetchChartData } from './api'
import TradeReturnsPanel from './components/TradeReturnsPanel'

const RANGE_OPTIONS = [
  { id: '6m', label: '6M' },
  { id: '1y', label: '1A' },
  { id: '5y', label: '5A' },
  { id: 'max', label: 'Max' },
]

const DEFAULT_INDICATORS = {
  bbLength: 18,
  bbMult: 1.8,
  emaLength: 50,
}

export default function MarketCharts() {
  const [catalog, setCatalog] = useState([])
  const [selectedDatasetId, setSelectedDatasetId] = useState('')
  const [chartPayload, setChartPayload] = useState(null)
  const [catalogLoading, setCatalogLoading] = useState(true)
  const [chartLoading, setChartLoading] = useState(false)
  const [backtestLoading, setBacktestLoading] = useState(false)
  const [error, setError] = useState('')
  const [backtestError, setBacktestError] = useState('')
  const [range, setRange] = useState('5y')
  const [indicators, setIndicators] = useState(DEFAULT_INDICATORS)
  const [backtestPayload, setBacktestPayload] = useState(null)

  useEffect(() => {
    loadCatalog()
  }, [])

  useEffect(() => {
    if (!selectedDatasetId) {
      return
    }
    loadChart(selectedDatasetId)
  }, [selectedDatasetId])

  async function loadCatalog() {
    setCatalogLoading(true)
    setError('')
    try {
      const rows = await fetchChartCatalog()
      setCatalog(rows)
      const preferred = rows.find((item) => item.symbol === 'NVDA') || rows[0]
      setSelectedDatasetId(preferred?.id || '')
    } catch (loadError) {
      setError(loadError.message)
    } finally {
      setCatalogLoading(false)
    }
  }

  async function loadChart(datasetId) {
    setChartLoading(true)
    setError('')
    try {
      const payload = await fetchChartData(datasetId)
      setChartPayload(payload)
    } catch (loadError) {
      setError(loadError.message)
    } finally {
      setChartLoading(false)
    }
  }

  async function loadBacktest(datasetId, rangeStart, rangeEnd) {
    setBacktestLoading(true)
    setBacktestError('')
    try {
      const payload = await fetchChartBacktest(datasetId, rangeStart, rangeEnd)
      setBacktestPayload(payload)
    } catch (loadError) {
      setBacktestPayload(null)
      setBacktestError(loadError.message)
    } finally {
      setBacktestLoading(false)
    }
  }

  const selectedDataset = useMemo(
    () => catalog.find((item) => item.id === selectedDatasetId) || chartPayload?.dataset || null,
    [catalog, chartPayload, selectedDatasetId],
  )

  const filteredCandles = useMemo(
    () => filterCandlesByRange(chartPayload?.candles || [], range),
    [chartPayload, range],
  )

  useEffect(() => {
    if (!selectedDatasetId || !filteredCandles.length) {
      return
    }
    const firstTimestamp = filteredCandles[0]?.timestamp || ''
    const lastTimestamp = filteredCandles[filteredCandles.length - 1]?.timestamp || ''
    loadBacktest(selectedDatasetId, firstTimestamp, lastTimestamp)
  }, [selectedDatasetId, filteredCandles])

  const summary = useMemo(() => buildSummary(filteredCandles), [filteredCandles])
  const backtestMetrics = backtestPayload?.metrics || null

  return (
    <section className="panel chart-panel">
      <div className="panel-header compact chart-panel-header">
        <div>
          <p className="section-kicker">Graficos</p>
          <h2>Velas OHLCV locales</h2>
        </div>
        <button className="icon-button" type="button" onClick={loadCatalog} aria-label="Actualizar catálogo">
          <RefreshIcon />
        </button>
      </div>

      <div className="chart-toolbar">
        <label className="chart-control select-control">
          <span>Activo</span>
          <select value={selectedDatasetId} onChange={(event) => setSelectedDatasetId(event.target.value)} disabled={catalogLoading || !catalog.length}>
            {catalog.map((item) => (
              <option key={item.id} value={item.id}>
                {item.label}
              </option>
            ))}
          </select>
        </label>

        <div className="range-switch" role="tablist" aria-label="Rango de tiempo">
          {RANGE_OPTIONS.map((option) => (
            <button
              key={option.id}
              type="button"
              className={`range-switch-button ${range === option.id ? 'active' : ''}`}
              onClick={() => setRange(option.id)}
            >
              {option.label}
            </button>
          ))}
        </div>

        <label className="chart-control small-control">
          <span>BB</span>
          <input
            type="number"
            min="2"
            step="1"
            value={indicators.bbLength}
            onChange={(event) => setIndicators((current) => ({ ...current, bbLength: clampPositiveInt(event.target.value, current.bbLength) }))}
          />
        </label>

        <label className="chart-control small-control">
          <span>BB Mult</span>
          <input
            type="number"
            min="0.5"
            step="0.1"
            value={indicators.bbMult}
            onChange={(event) => setIndicators((current) => ({ ...current, bbMult: clampPositiveFloat(event.target.value, current.bbMult) }))}
          />
        </label>

        <label className="chart-control small-control">
          <span>EMA</span>
          <input
            type="number"
            min="2"
            step="1"
            value={indicators.emaLength}
            onChange={(event) => setIndicators((current) => ({ ...current, emaLength: clampPositiveInt(event.target.value, current.emaLength) }))}
          />
        </label>
      </div>

      <div className="chart-summary-grid">
        <SummaryCard label="Activo" value={selectedDataset ? `${selectedDataset.symbol} · ${selectedDataset.market}` : '--'} />
        <SummaryCard label="Velas" value={summary.candles} />
        <SummaryCard label="Rango visible" value={summary.dateRange} />
        <SummaryCard label="Cambio visible" value={summary.changePct} tone={summary.changeTone} />
      </div>

      {error ? <p className="runtime-error is-visible">{error}</p> : null}

      <div className="chart-stage">
        {catalogLoading || chartLoading ? <div className="chart-placeholder">Cargando grafico...</div> : null}
        {!catalogLoading && !chartLoading && !filteredCandles.length ? <div className="chart-placeholder">No hay velas para mostrar.</div> : null}
        {!catalogLoading && !chartLoading && filteredCandles.length ? <PriceChart data={filteredCandles} indicators={indicators} /> : null}
      </div>

      <section className="strategy-report-panel">
        <div className="panel-header compact">
          <div>
            <p className="section-kicker">Backtest</p>
            <h2>Informe de estrategia</h2>
          </div>
          {backtestLoading ? <span className="badge neutral">Calculando</span> : <span className="badge info">Rango visible</span>}
        </div>

        {backtestError ? <p className="runtime-error is-visible">{backtestError}</p> : null}

        <div className="chart-summary-grid report-grid">
          <SummaryCard label="Ganancia neta" value={formatCurrency(backtestMetrics?.net_profit)} tone={resolveProfitTone(backtestMetrics?.net_profit)} />
          <SummaryCard label="Ganancia %" value={formatPercentValue(backtestMetrics?.net_profit_pct)} tone={resolveProfitTone(backtestMetrics?.net_profit_pct)} />
          <SummaryCard label="Drawdown max" value={formatPercentValue(backtestMetrics?.max_drawdown_pct)} tone="drawdown" />
          <SummaryCard label="Profit factor" value={formatNumber(backtestMetrics?.profit_factor)} />
          <SummaryCard label="Operaciones" value={formatInteger(backtestMetrics?.total_trades)} />
          <SummaryCard label="Win rate" value={formatPercentValue(backtestMetrics?.win_rate_pct)} tone={resolveProfitTone(backtestMetrics?.win_rate_pct, true)} />
          <SummaryCard label="Equity final" value={formatCurrency(backtestMetrics?.final_equity)} tone={resolveProfitTone((backtestMetrics?.final_equity || 0) - (backtestMetrics?.initial_capital || 0))} />
          <SummaryCard label="Ret/DD" value={formatNumber(backtestMetrics?.return_over_drawdown)} />
        </div>

        <div className="report-bottom-grid">
          <div className="equity-stage">
            {backtestLoading ? <div className="chart-placeholder equity-placeholder">Calculando equity curve...</div> : null}
            {!backtestLoading && backtestPayload?.equity_curve?.length ? <EquityChart data={backtestPayload.equity_curve} /> : null}
            {!backtestLoading && !backtestPayload?.equity_curve?.length ? <div className="chart-placeholder equity-placeholder">No hay curva de capital para mostrar.</div> : null}
          </div>

          <div className="report-side-stack">
            <TradeReturnsPanel trades={backtestPayload?.trades || []} title="Retorno por trade" subtitle="Porcentaje neto por operacion del rango visible" />

            <div className="trade-list-panel">
              <div className="trade-list-header">
                <strong>Ultimas operaciones</strong>
                <span>{formatInteger(backtestMetrics?.total_trades)} trades</span>
              </div>
              <div className="trade-list">
                {(backtestPayload?.trades || []).slice(-8).reverse().map((trade, index) => (
                  <article key={`${trade.entry_timestamp}-${trade.exit_timestamp}-${index}`} className="trade-item">
                    <div className="signal-row">
                      <strong>{trade.side}</strong>
                      <span className={`badge ${trade.net_pnl >= 0 ? 'success' : 'danger'}`}>{formatCurrency(trade.net_pnl)}</span>
                    </div>
                    <p>{trade.reason}</p>
                    <small>{formatDate(trade.entry_timestamp)} {'->'} {formatDate(trade.exit_timestamp)}</small>
                  </article>
                ))}
                {!backtestPayload?.trades?.length ? <p className="empty-copy">Sin operaciones en el rango visible.</p> : null}
              </div>
            </div>
          </div>
        </div>
      </section>
    </section>
  )
}

function SummaryCard({ label, value, tone = 'neutral' }) {
  return (
    <article className={`chart-summary-card ${tone}`}>
      <span>{label}</span>
      <strong>{value}</strong>
    </article>
  )
}

function PriceChart({ data, indicators }) {
  const containerRef = useRef(null)
  const containerSize = useMeasuredElement(containerRef)

  useEffect(() => {
    if (!containerRef.current || !data.length || containerSize.width <= 0 || containerSize.height <= 0) {
      return undefined
    }

    const chart = createChart(containerRef.current, {
      autoSize: false,
      width: containerSize.width,
      height: containerSize.height,
      layout: {
        background: { color: 'rgba(0, 0, 0, 0)' },
        textColor: '#c9d4ff',
      },
      grid: {
        vertLines: { color: 'rgba(168, 181, 255, 0.08)' },
        horzLines: { color: 'rgba(168, 181, 255, 0.08)' },
      },
      rightPriceScale: {
        borderColor: 'rgba(168, 181, 255, 0.14)',
      },
      timeScale: {
        borderColor: 'rgba(168, 181, 255, 0.14)',
        timeVisible: true,
      },
      crosshair: {
        vertLine: { color: 'rgba(92, 225, 230, 0.35)' },
        horzLine: { color: 'rgba(92, 225, 230, 0.35)' },
      },
    })

    const candleSeries = chart.addCandlestickSeries({
      upColor: '#1fd6a1',
      downColor: '#ff6b81',
      borderVisible: false,
      wickUpColor: '#1fd6a1',
      wickDownColor: '#ff6b81',
      priceLineVisible: false,
    })
    const volumeSeries = chart.addHistogramSeries({
      priceFormat: { type: 'volume' },
      priceScaleId: '',
      lastValueVisible: false,
      priceLineVisible: false,
    })
    volumeSeries.priceScale().applyOptions({
      scaleMargins: {
        top: 0.82,
        bottom: 0,
      },
    })

    const basisSeries = chart.addLineSeries({ color: '#f5b700', lineWidth: 2, priceLineVisible: false, lastValueVisible: false })
    const upperSeries = chart.addLineSeries({ color: '#22c55e', lineWidth: 1, priceLineVisible: false, lastValueVisible: false })
    const lowerSeries = chart.addLineSeries({ color: '#ef4444', lineWidth: 1, priceLineVisible: false, lastValueVisible: false })
    const emaSeries = chart.addLineSeries({ color: '#38bdf8', lineWidth: 2, priceLineVisible: false, lastValueVisible: false })

    candleSeries.setData(
      data.map((candle) => ({
        time: toUnixTime(candle.timestamp),
        open: candle.open,
        high: candle.high,
        low: candle.low,
        close: candle.close,
      })),
    )
    volumeSeries.setData(
      data.map((candle) => ({
        time: toUnixTime(candle.timestamp),
        value: candle.volume,
        color: candle.close >= candle.open ? 'rgba(31, 214, 161, 0.35)' : 'rgba(255, 107, 129, 0.35)',
      })),
    )

    const overlays = buildOverlaySeries(data, indicators)
    basisSeries.setData(overlays.basis)
    upperSeries.setData(overlays.upper)
    lowerSeries.setData(overlays.lower)
    emaSeries.setData(overlays.ema)
    chart.timeScale().fitContent()

    return () => {
      chart.remove()
    }
  }, [data, indicators, containerSize.height, containerSize.width])

  return <div ref={containerRef} className="price-chart-canvas" />
}

function buildOverlaySeries(candles, indicators) {
  const closes = candles.map((candle) => candle.close)
  const basis = rollingSma(closes, indicators.bbLength)
  const deviation = rollingStdDev(closes, indicators.bbLength)
  const ema = rollingEma(closes, indicators.emaLength)

  return {
    basis: mapOverlay(candles, basis),
    upper: mapOverlay(candles, basis.map((value, index) => (value === null || deviation[index] === null ? null : value + deviation[index] * indicators.bbMult))),
    lower: mapOverlay(candles, basis.map((value, index) => (value === null || deviation[index] === null ? null : value - deviation[index] * indicators.bbMult))),
    ema: mapOverlay(candles, ema),
  }
}

function mapOverlay(candles, values) {
  return values
    .map((value, index) => (value === null ? null : { time: toUnixTime(candles[index].timestamp), value }))
    .filter(Boolean)
}

function rollingSma(values, length) {
  const results = new Array(values.length).fill(null)
  if (length < 1) {
    return results
  }
  let sum = 0
  for (let index = 0; index < values.length; index += 1) {
    sum += values[index]
    if (index >= length) {
      sum -= values[index - length]
    }
    if (index >= length - 1) {
      results[index] = sum / length
    }
  }
  return results
}

function rollingStdDev(values, length) {
  const means = rollingSma(values, length)
  const results = new Array(values.length).fill(null)
  for (let index = length - 1; index < values.length; index += 1) {
    const mean = means[index]
    if (mean === null) {
      continue
    }
    let varianceSum = 0
    for (let offset = index - length + 1; offset <= index; offset += 1) {
      varianceSum += (values[offset] - mean) ** 2
    }
    results[index] = Math.sqrt(varianceSum / length)
  }
  return results
}

function rollingEma(values, length) {
  const results = new Array(values.length).fill(null)
  if (!values.length || length < 1) {
    return results
  }
  const multiplier = 2 / (length + 1)
  let previous = values[0]
  results[0] = previous
  for (let index = 1; index < values.length; index += 1) {
    previous = (values[index] - previous) * multiplier + previous
    results[index] = previous
  }
  return results
}

function filterCandlesByRange(candles, range) {
  if (!candles.length || range === 'max') {
    return candles
  }
  const lastTimestamp = new Date(candles[candles.length - 1].timestamp)
  const threshold = new Date(lastTimestamp)
  if (range === '6m') {
    threshold.setMonth(threshold.getMonth() - 6)
  } else if (range === '1y') {
    threshold.setFullYear(threshold.getFullYear() - 1)
  } else if (range === '5y') {
    threshold.setFullYear(threshold.getFullYear() - 5)
  }
  return candles.filter((candle) => new Date(candle.timestamp) >= threshold)
}

function buildSummary(candles) {
  if (!candles.length) {
    return {
      candles: '--',
      dateRange: '--',
      changePct: '--',
      changeTone: 'neutral',
    }
  }

  const first = candles[0]
  const last = candles[candles.length - 1]
  const changePct = first.close === 0 ? 0 : ((last.close - first.close) / first.close) * 100

  return {
    candles: String(candles.length),
    dateRange: `${formatDate(first.timestamp)} -> ${formatDate(last.timestamp)}`,
    changePct: `${changePct >= 0 ? '+' : ''}${changePct.toFixed(2)}%`,
    changeTone: changePct >= 0 ? 'profit' : 'drawdown',
  }
}

function formatDate(timestamp) {
  const date = new Date(timestamp)
  if (Number.isNaN(date.getTime())) {
    return '--'
  }
  return date.toLocaleDateString('es-AR', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  })
}

function toUnixTime(timestamp) {
  return Math.floor(new Date(timestamp).getTime() / 1000)
}

function clampPositiveInt(rawValue, fallback) {
  const parsed = Number.parseInt(rawValue, 10)
  return Number.isFinite(parsed) && parsed > 1 ? parsed : fallback
}

function clampPositiveFloat(rawValue, fallback) {
  const parsed = Number.parseFloat(rawValue)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback
}

function RefreshIcon() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className="refresh-icon">
      <path d="M20 12a8 8 0 1 1-2.34-5.66" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M20 4v6h-6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

function EquityChart({ data }) {
  const containerRef = useRef(null)
  const containerSize = useMeasuredElement(containerRef)

  useEffect(() => {
    if (!containerRef.current || !data.length || containerSize.width <= 0 || containerSize.height <= 0) {
      return undefined
    }

    const first = data[0]?.equity || 0
    const last = data[data.length - 1]?.equity || 0
    const positive = last >= first
    const chart = createChart(containerRef.current, {
      autoSize: false,
      width: containerSize.width,
      height: containerSize.height,
      layout: {
        background: { color: 'rgba(0, 0, 0, 0)' },
        textColor: '#c9d4ff',
      },
      grid: {
        vertLines: { color: 'rgba(168, 181, 255, 0.08)' },
        horzLines: { color: 'rgba(168, 181, 255, 0.08)' },
      },
      rightPriceScale: {
        borderColor: 'rgba(168, 181, 255, 0.14)',
      },
      timeScale: {
        borderColor: 'rgba(168, 181, 255, 0.14)',
        timeVisible: true,
      },
    })

    const areaSeries = chart.addAreaSeries({
      lineColor: positive ? '#1fd6a1' : '#ff6b81',
      topColor: positive ? 'rgba(31, 214, 161, 0.28)' : 'rgba(255, 107, 129, 0.28)',
      bottomColor: 'rgba(0, 0, 0, 0)',
      lineWidth: 2,
      priceLineVisible: false,
    })

    areaSeries.setData(
      data.map((point) => ({
        time: toUnixTime(point.timestamp),
        value: point.equity,
      })),
    )
    chart.timeScale().fitContent()

    return () => {
      chart.remove()
    }
  }, [data, containerSize.height, containerSize.width])

  return <div ref={containerRef} className="equity-chart-canvas" />
}

function useMeasuredElement(ref) {
  const [size, setSize] = useState({ width: 0, height: 0 })

  useEffect(() => {
    const element = ref.current
    if (!element) {
      return undefined
    }

    const updateSize = () => {
      const nextWidth = Math.round(element.clientWidth || 0)
      const nextHeight = Math.round(element.clientHeight || 0)
      setSize((current) => (
        current.width === nextWidth && current.height === nextHeight
          ? current
          : { width: nextWidth, height: nextHeight }
      ))
    }

    updateSize()

    if (typeof ResizeObserver !== 'function') {
      return undefined
    }

    const resizeObserver = new ResizeObserver(() => updateSize())
    resizeObserver.observe(element)

    return () => {
      resizeObserver.disconnect()
    }
  }, [ref])

  return size
}

function formatCurrency(value) {
  if (value === undefined || value === null || Number.isNaN(Number(value))) {
    return '--'
  }
  return Number(value).toLocaleString('es-AR', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 2,
  })
}

function formatPercentValue(value) {
  if (value === undefined || value === null || Number.isNaN(Number(value))) {
    return '--'
  }
  return `${Number(value).toFixed(2)}%`
}

function formatNumber(value) {
  if (value === undefined || value === null || Number.isNaN(Number(value))) {
    return '--'
  }
  return Number(value).toFixed(2)
}

function formatInteger(value) {
  if (value === undefined || value === null || Number.isNaN(Number(value))) {
    return '--'
  }
  return String(Number(value))
}

function resolveProfitTone(value, nonNegativeIsGood = false) {
  if (value === undefined || value === null || Number.isNaN(Number(value))) {
    return 'neutral'
  }
  const numericValue = Number(value)
  if (nonNegativeIsGood) {
    return numericValue >= 50 ? 'profit' : 'drawdown'
  }
  return numericValue >= 0 ? 'profit' : 'drawdown'
}