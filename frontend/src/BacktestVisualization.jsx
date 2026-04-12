import { useEffect, useMemo, useRef, useState } from 'react'
import { createChart } from 'lightweight-charts'
import TradeReturnsPanel from './components/TradeReturnsPanel'
import { usePlatformData } from './PlatformContext'

const RANGE_OPTIONS = [
  { id: '1y', label: '1A' },
  { id: '3y', label: '3A' },
  { id: '5y', label: '5A' },
  { id: 'custom', label: 'Fechas' },
]

const MANUAL_COMMISSION_PCT = 0.04
const CURRENT_CALENDAR_YEAR = new Date().getUTCFullYear()
const DEFAULT_WEIGHTED_AVERAGE_INTENSITY = 50
const STD_DEV_SCORE_WEIGHT = 0.75

export default function BacktestVisualization({ segments, defaultSegment = 'full', seasonalVisualization = null, weightedAverageConfig = null, scoreConfig = null, onWeightedAverageConfigChange = null, onScoreConfigChange = null, layoutVersion = 'expanded', manualSelectionRequestId = 0, onManualPeriodChange = null, onBestPairRequest = null, bestPairLoading = false, bestPairProgressPct = 0, onDisplayedTradesChange = null, onVisibleCandlesChange = null, referenceCandles = null, isDataLoading = false, isBackgroundLoading = false, loadingLabel = '' }) {
  const { t } = usePlatformData()
  const segmentEntries = Object.entries(segments || {}).filter(([, value]) => value?.candles?.length)
  const [selectedSegment, setSelectedSegment] = useState(defaultSegment)
  const [range, setRange] = useState('5y')
  const [customRange, setCustomRange] = useState({ start: '', end: '' })
  const [manualSelectionState, setManualSelectionState] = useState({ armed: false, period: null, generatedSegment: null })
  const [showCurrentYearSeries, setShowCurrentYearSeries] = useState(false)

  useEffect(() => {
    if (segmentEntries.some(([key]) => key === selectedSegment)) {
      return
    }
    setSelectedSegment(segmentEntries[0]?.[0] || 'full')
  }, [segmentEntries, selectedSegment])

  const currentSegment = segments?.[selectedSegment] || segmentEntries[0]?.[1] || null
  const segmentBounds = useMemo(() => getSegmentBounds(currentSegment), [currentSegment])
  const availableYears = useMemo(() => calculateAvailableYears(currentSegment), [currentSegment])
  const rangeOptions = useMemo(() => buildRangeOptions(availableYears), [availableYears])
  const filtered = useMemo(() => filterVisualizationByRange(currentSegment, range, customRange), [currentSegment, range, customRange])
  const visibleRange = useMemo(() => getCandlesBounds(filtered?.candles), [filtered])
  const activeSegment = manualSelectionState.generatedSegment || filtered
  const overlayReferenceCandles = useMemo(
    () => (Array.isArray(referenceCandles) && referenceCandles.length ? referenceCandles : (segments?.full?.candles || currentSegment?.candles || [])),
    [referenceCandles, segments, currentSegment],
  )
  const currentYearSeries = useMemo(() => buildCalendarYearSeries(overlayReferenceCandles, CURRENT_CALENDAR_YEAR), [overlayReferenceCandles])
  const averageSeries = useMemo(() => buildSeasonalAverageSeries(filtered?.candles || [], weightedAverageConfig), [filtered, weightedAverageConfig])
  const resolvedWeightedAverageConfig = useMemo(() => resolveWeightedAverageConfig(weightedAverageConfig), [weightedAverageConfig])
  const currentYearCorrelation = useMemo(() => buildSeriesCorrelation(averageSeries, currentYearSeries), [averageSeries, currentYearSeries])
  const activeSeasonalVisualization = useMemo(
    () => (manualSelectionState.period ? buildManualSeasonalVisualization(manualSelectionState.period) : seasonalVisualization),
    [manualSelectionState.period, seasonalVisualization],
  )
  const displayedEquityCurve = useMemo(() => resolveDisplayedEquityCurve(activeSegment), [activeSegment])
  const summary = useMemo(
    () => buildVisualizationSummary({ ...activeSegment, equity_curve: displayedEquityCurve }, activeSeasonalVisualization, scoreConfig, weightedAverageConfig),
    [activeSegment, displayedEquityCurve, activeSeasonalVisualization, scoreConfig, weightedAverageConfig],
  )

  useEffect(() => {
    if (!manualSelectionRequestId) {
      return
    }
    setManualSelectionState({ armed: true, period: null, generatedSegment: null })
  }, [manualSelectionRequestId])

  useEffect(() => {
    onManualPeriodChange?.(manualSelectionState.period)
  }, [manualSelectionState.period, onManualPeriodChange])

  useEffect(() => {
    onDisplayedTradesChange?.(Array.isArray(activeSegment?.trades) ? activeSegment.trades : [])
  }, [activeSegment?.trades, onDisplayedTradesChange])

  useEffect(() => {
    onVisibleCandlesChange?.(Array.isArray(filtered?.candles) ? filtered.candles : [])
  }, [filtered?.candles, onVisibleCandlesChange])

  useEffect(() => {
    setManualSelectionState((current) => ({ ...current, period: null, generatedSegment: null, armed: false }))
  }, [selectedSegment, range, customRange.start, customRange.end])

  useEffect(() => {
    if (!segmentBounds.start || !segmentBounds.end) {
      return
    }
    setCustomRange((current) => {
      const nextStart = clampDateInput(current.start || segmentBounds.start, segmentBounds.start, segmentBounds.end)
      const nextEnd = clampDateInput(current.end || segmentBounds.end, segmentBounds.start, segmentBounds.end)
      const normalized = normalizeCustomRange(nextStart, nextEnd)
      if (normalized.start === current.start && normalized.end === current.end) {
        return current
      }
      return normalized
    })
  }, [segmentBounds])

  useEffect(() => {
    if (rangeOptions.some((option) => option.id === range)) {
      return
    }
    setRange(rangeOptions.some((option) => option.id === '5y') ? '5y' : rangeOptions[0]?.id || '1y')
  }, [range, rangeOptions])

  useEffect(() => {
    if (!showCurrentYearSeries || currentYearSeries.length) {
      return
    }
    setShowCurrentYearSeries(false)
  }, [showCurrentYearSeries, currentYearSeries])

  if (!currentSegment) {
    return null
  }

  return (
    <section className="strategy-report-panel backtest-visualization-panel">
      <div className="panel-header compact">
        <h2>{t('visualization.title')}</h2>
        <div className="panel-header-actions">
          {isBackgroundLoading && loadingLabel ? (
            <span className="visualization-loading-chip" role="status" aria-live="polite">
              <span className="loading-wheel-spinner best-pair-spinner" aria-hidden="true" />
              {loadingLabel}
            </span>
          ) : null}
          {onBestPairRequest ? (
            <button
              type="button"
              className="primary-button compact-action-button"
              onClick={async () => {
                try {
                  await onBestPairRequest(visibleRange)
                } catch {
                  // El toast se resuelve aguas arriba.
                }
              }}
              disabled={bestPairLoading || !visibleRange.start || !visibleRange.end}
              title={t('visualization.createBestPairsTitle')}
            >
              {bestPairLoading ? (
                <span className="best-pair-button-state">
                  <span className="best-pair-spinner" aria-hidden="true" />
                  {t('visualization.creatingBestPairs', { progress: Math.round(Number(bestPairProgressPct) || 0) })}
                </span>
              ) : t('visualization.createBestPairs')}
            </button>
          ) : null}
          <button
            type="button"
            className={`compact-action-button seasonal-year-toggle-button ${showCurrentYearSeries ? 'active' : ''}`}
            onClick={() => setShowCurrentYearSeries((current) => !current)}
            disabled={!currentYearSeries.length}
            aria-pressed={showCurrentYearSeries}
            title={currentYearSeries.length
              ? t('visualization.showCurrentYear', { year: CURRENT_CALENDAR_YEAR })
              : t('visualization.noCurrentYearData', { year: CURRENT_CALENDAR_YEAR })}
          >
            {String(CURRENT_CALENDAR_YEAR)}
          </button>
          {showCurrentYearSeries ? (
            <span className="seasonal-correlation-badge" title={t('visualization.partialCorrelation', { year: CURRENT_CALENDAR_YEAR })}>
              {t('visualization.partialCorrelationBadge', {
                year: String(CURRENT_CALENDAR_YEAR),
                value: formatCorrelationValue(currentYearCorrelation),
              })}
            </span>
          ) : null}
          <div className="seasonal-weighted-average-toolbar">
            <label className="seasonal-weighted-average-toggle" title={t('visualization.weightedTitle')}>
              <span>{t('visualization.weighted')}</span>
              <span className="toggle">
                <input
                  type="checkbox"
                  checked={resolvedWeightedAverageConfig.enabled}
                  onChange={(event) => onWeightedAverageConfigChange?.((current) => ({
                    ...current,
                    enabled: event.target.checked,
                  }))}
                />
                <span className="toggle-track" />
              </span>
            </label>
            {resolvedWeightedAverageConfig.enabled ? (
              <label className="seasonal-weighted-average-range" title={t('visualization.weightedIntensity')}>
                <span>{`${resolvedWeightedAverageConfig.intensity}%`}</span>
                <input
                  type="range"
                  min="0"
                  max="100"
                  step="1"
                  value={resolvedWeightedAverageConfig.intensity}
                  onChange={(event) => onWeightedAverageConfigChange?.((current) => ({
                    ...current,
                    intensity: sanitizeWeightedAverageIntensity(event.target.value),
                  }))}
                />
              </label>
            ) : null}
          </div>
          {segmentEntries.length > 1 ? (
            <div className="view-switch" role="tablist" aria-label={t('visualization.segment')}>
              {segmentEntries.map(([key]) => (
                <button key={key} type="button" className={`view-switch-button ${selectedSegment === key ? 'active' : ''}`} onClick={() => setSelectedSegment(key)}>
                  {segmentLabel(key)}
                </button>
              ))}
            </div>
          ) : null}
          <div className="range-switch" role="tablist" aria-label={t('visualization.period')}>
            {rangeOptions.map((option) => (
              <button key={option.id} type="button" className={`range-switch-button ${range === option.id ? 'active' : ''}`} onClick={() => setRange(option.id)}>
                {option.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {range === 'custom' ? (
        <div className="backtest-custom-range-row">
          <label className="chart-control compact-control backtest-date-control">
            <span>{t('visualization.from')}</span>
            <input
              type="date"
              min={segmentBounds.start}
              max={customRange.end || segmentBounds.end}
              value={customRange.start}
              onChange={(event) => setCustomRange((current) => normalizeCustomRange(clampDateInput(event.target.value, segmentBounds.start, segmentBounds.end), current.end || segmentBounds.end))}
            />
          </label>
          <label className="chart-control compact-control backtest-date-control">
            <span>{t('visualization.to')}</span>
            <input
              type="date"
              min={customRange.start || segmentBounds.start}
              max={segmentBounds.end}
              value={customRange.end}
              onChange={(event) => setCustomRange((current) => normalizeCustomRange(current.start || segmentBounds.start, clampDateInput(event.target.value, segmentBounds.start, segmentBounds.end)))}
            />
          </label>
        </div>
      ) : null}

      <div className="chart-summary-grid report-grid">
        <SummaryCard label={t('visualization.profitPct')} value={summary.netProfitPct} tone={summary.profitTone} />
        <SummaryCard label={t('visualization.score')} value={summary.score} tone={summary.scoreTone} />
        <SummaryCard label={t('visualization.annualizedProfit')} value={summary.annualizedProfitPct} tone={summary.annualizedProfitTone} />
        <SummaryCard label={t('visualization.drawdownPct')} value={summary.maxDrawdownPct} tone="drawdown" />
        <SummaryCard label={t('visualization.profitFactor')} value={summary.profitFactor} tone={summary.profitFactorTone} />
        <SummaryCard label={t('visualization.stdDev')} value={summary.standardDeviationPct} tone={summary.standardDeviationTone} />
        <SummaryCard label={t('visualization.trades')} value={String(summary.totalTrades)} />
      </div>

      <div className="chart-stage backtest-chart-stage">
        {filtered.candles.length ? (
          <SeasonalAverageChart
            candles={filtered.candles}
            seasonalVisualization={activeSeasonalVisualization}
            weightedAverageConfig={weightedAverageConfig}
            layoutVersion={layoutVersion}
            currentYearSeries={showCurrentYearSeries ? currentYearSeries : []}
            manualSelectionArmed={manualSelectionState.armed}
            onManualSelection={(period) => {
              const generatedSegment = buildManualSeasonalSegment(filtered, period)
              setManualSelectionState({ armed: false, period, generatedSegment })
            }}
          />
        ) : <div className="chart-placeholder">{t('visualization.noCandles')}</div>}
        {isDataLoading ? <VisualizationLoadingState label={loadingLabel} /> : null}
      </div>

      <div className="backtest-visual-stack">
        <div className="equity-stage">
          {isDataLoading ? (
            <PanelLoadingState label={loadingLabel} className="equity-placeholder" />
          ) : displayedEquityCurve.length ? <EquityChart data={displayedEquityCurve} layoutVersion={layoutVersion} /> : <div className="chart-placeholder equity-placeholder">{t('visualization.noEquity')}</div>}
        </div>

        <div className="backtest-trade-grid">
          <TradeReturnsPanel trades={activeSegment.trades} title={t('visualization.tradeReturn')} subtitle={t('visualization.tradeReturnSubtitle')} isLoading={isDataLoading} loadingLabel={loadingLabel} />

          <details className="trade-list-panel backtest-trade-list-panel" open>
            <summary className="trade-list-header trade-list-summary">
              <strong>{t('visualization.latestTrades')}</strong>
              <span>{`${activeSegment.trades.length} ${t('visualization.trades')}`}</span>
            </summary>
            <div className="trade-list">
              {isDataLoading ? <PanelLoadingState label={loadingLabel} compact /> : null}
              {!isDataLoading ? activeSegment.trades.slice(-8).reverse().map((trade, index) => (
                <article key={`${trade.entry_timestamp}-${trade.exit_timestamp}-${index}`} className="trade-item">
                  <div className="signal-row">
                    <strong>{trade.side}</strong>
                    <span className={`badge ${(trade.net_pnl || 0) >= 0 ? 'success' : 'danger'}`}>{formatCurrency(trade.net_pnl)}</span>
                  </div>
                  <p>{trade.reason}</p>
                  <small>{formatDate(trade.entry_timestamp)} {'->'} {formatDate(trade.exit_timestamp)}</small>
                </article>
              )) : null}
              {!isDataLoading && !activeSegment.trades.length ? <p className="empty-copy">{t('visualization.noTrades')}</p> : null}
            </div>
          </details>
        </div>
      </div>
    </section>
  )
}

function SeasonalAverageChart({ candles, seasonalVisualization, weightedAverageConfig, layoutVersion, currentYearSeries = [], manualSelectionArmed = false, onManualSelection }) {
  const shellRef = useRef(null)
  const containerRef = useRef(null)
  const chartRef = useRef(null)
  const containerSize = useMeasuredElement(containerRef)
  const [overlayItems, setOverlayItems] = useState([])
  const [selectionPreview, setSelectionPreview] = useState(null)
  const selectionDragRef = useRef(null)

  useEffect(() => {
    if (!containerRef.current || !candles.length || containerSize.width <= 0 || containerSize.height <= 0) {
      return undefined
    }

    const seasonalSeries = buildSeasonalAverageSeries(candles, weightedAverageConfig)
    if (!seasonalSeries.length) {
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
        fixLeftEdge: true,
        fixRightEdge: true,
        rightOffset: 0,
        tickMarkFormatter: formatSeasonalTick,
      },
      crosshair: {
        vertLine: { color: 'rgba(92, 225, 230, 0.35)' },
        horzLine: { color: 'rgba(92, 225, 230, 0.35)' },
      },
    })

    const areaSeries = chart.addAreaSeries({
      lineColor: '#5ce1e6',
      topColor: 'rgba(92, 225, 230, 0.26)',
      bottomColor: 'rgba(92, 225, 230, 0.02)',
      priceLineVisible: false,
      lineWidth: 2,
    })

    const currentYearLineSeries = currentYearSeries.length
      ? chart.addLineSeries({
        color: '#f5bf4f',
        lineWidth: 2,
        priceLineVisible: false,
        lastValueVisible: false,
        crosshairMarkerVisible: false,
      })
      : null

    areaSeries.setData(seasonalSeries)
    currentYearLineSeries?.setData(currentYearSeries)
    chart.timeScale().fitContent()
    clampSeasonalVisibleLogicalRange(chart, seasonalSeries.length)
    chartRef.current = chart

    // console.debug('[SeasonalChart] init', {
    //   candles: candles.length,
    //   seasonalVisualization,
    //   seasonalSeriesPoints: seasonalSeries.length,
    //   firstPoint: seasonalSeries[0],
    //   lastPoint: seasonalSeries[seasonalSeries.length - 1],
    // })

    const syncOverlayItems = () => {
      const nextOverlayItems = buildSeasonalOverlayItems(chart, seasonalVisualization, seasonalSeries)
      setOverlayItems(nextOverlayItems)
    }

    const syncVisibleLogicalRange = (logicalRange) => {
      clampSeasonalVisibleLogicalRange(chart, seasonalSeries.length, logicalRange)
    }

    syncOverlayItems()
    chart.timeScale().subscribeVisibleTimeRangeChange(syncOverlayItems)
    chart.timeScale().subscribeVisibleLogicalRangeChange(syncVisibleLogicalRange)

    return () => {
      chart.timeScale().unsubscribeVisibleTimeRangeChange(syncOverlayItems)
      chart.timeScale().unsubscribeVisibleLogicalRangeChange(syncVisibleLogicalRange)
      setOverlayItems([])
      chartRef.current = null
      chart.remove()
    }
  }, [candles, seasonalVisualization, weightedAverageConfig, layoutVersion, currentYearSeries, containerSize.height, containerSize.width])

  useEffect(() => {
    if (!manualSelectionArmed) {
      selectionDragRef.current = null
      setSelectionPreview(null)
    }
  }, [manualSelectionArmed])

  function resolveSelectionIndex(clientX) {
    const width = containerRef.current?.clientWidth || 0
    const seasonalSeries = buildSeasonalAverageSeries(candles, weightedAverageConfig)
    const chart = chartRef.current
    if (!width || !seasonalSeries.length || !chart) {
      return null
    }
    const rect = containerRef.current.getBoundingClientRect()
    const relativeX = Math.max(0, Math.min(width, clientX - rect.left))
    const logical = chart.timeScale().coordinateToLogical(relativeX)
    if (!Number.isFinite(logical)) {
      return null
    }
    return Math.max(0, Math.min(seasonalSeries.length - 1, Math.round(logical)))
  }

  function handlePointerDown(event) {
    if (!manualSelectionArmed) {
      return
    }
    event.preventDefault()
    event.stopPropagation()
    event.currentTarget.setPointerCapture?.(event.pointerId)
    const startIndex = resolveSelectionIndex(event.clientX)
    if (startIndex === null) {
      return
    }
    selectionDragRef.current = startIndex
    setSelectionPreview({ startIndex, endIndex: startIndex })
  }

  function handlePointerMove(event) {
    if (!manualSelectionArmed || selectionDragRef.current === null) {
      return
    }
    event.preventDefault()
    event.stopPropagation()
    const endIndex = resolveSelectionIndex(event.clientX)
    if (endIndex === null) {
      return
    }
    setSelectionPreview({ startIndex: selectionDragRef.current, endIndex })
  }

  function handlePointerUp(event) {
    if (!manualSelectionArmed || selectionDragRef.current === null) {
      return
    }
    event.preventDefault()
    event.stopPropagation()
    event.currentTarget.releasePointerCapture?.(event.pointerId)
    const endIndex = resolveSelectionIndex(event.clientX)
    const seasonalSeries = buildSeasonalAverageSeries(candles, weightedAverageConfig)
    const safeEndIndex = endIndex ?? selectionDragRef.current
    const startIndex = Math.min(selectionDragRef.current, safeEndIndex)
    const finishIndex = Math.max(selectionDragRef.current, safeEndIndex)
    const startPoint = seasonalSeries[startIndex]?.time
    const endPoint = seasonalSeries[finishIndex]?.time
    selectionDragRef.current = null
    setSelectionPreview(null)
    if (!startPoint || !endPoint) {
      return
    }
    onManualSelection?.({
      start: { month: startPoint.month, day: startPoint.day },
      end: { month: endPoint.month, day: endPoint.day },
    })
  }

  const previewOverlay = useMemo(() => {
    if (!selectionPreview) {
      return null
    }
    const chart = chartRef.current
    if (!chart) {
      return null
    }
    const leftIndex = Math.min(selectionPreview.startIndex, selectionPreview.endIndex)
    const rightIndex = Math.max(selectionPreview.startIndex, selectionPreview.endIndex)
    const left = chart.timeScale().logicalToCoordinate(leftIndex)
    const right = chart.timeScale().logicalToCoordinate(rightIndex)
    if (!Number.isFinite(left) || !Number.isFinite(right)) {
      return null
    }
    return { left, width: Math.max(right - left, 4) }
  }, [selectionPreview, candles, weightedAverageConfig])

  return (
    <div ref={shellRef} className="seasonal-chart-shell">
      <div className="seasonal-chart-watermark" aria-hidden="true">
        <span>SimpleSeasonal</span>
      </div>
      <div ref={containerRef} className={`price-chart-canvas backtest-price-chart ${manualSelectionArmed ? 'is-selection-armed' : ''}`} />
      {manualSelectionArmed ? (
        <div
          className="seasonal-selection-capture-layer"
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          onPointerLeave={handlePointerUp}
          aria-hidden="true"
        />
      ) : null}
      {previewOverlay ? <div className="seasonal-selection-preview" style={{ left: `${previewOverlay.left}px`, width: `${previewOverlay.width}px` }} aria-hidden="true" /> : null}
      {overlayItems.length ? (
        <svg className="seasonal-interval-overlay" aria-hidden="true">
          {overlayItems.map((item) => (
            item.kind === 'line' ? (
              <g key={item.id} className={`seasonal-interval-svg tone-${item.tone}`}>
                <line x1={item.left + item.width / 2} x2={item.left + item.width / 2} y1="0" y2="100%" className="seasonal-interval-line" />
                <text x={item.left + item.width / 2} y="18" textAnchor="middle" className="seasonal-interval-text">
                  {item.label}
                </text>
              </g>
            ) : (
              <g key={item.id} className={`seasonal-interval-svg tone-${item.tone}`}>
                <rect x={item.left} y="0" width={item.width} height="100%" className="seasonal-interval-band" rx="0" ry="0" />
                <text x={item.left + item.width / 2} y="18" textAnchor="middle" className="seasonal-interval-text">
                  {item.label}
                </text>
              </g>
            )
          ))}
        </svg>
      ) : null}
    </div>
  )
}

function EquityChart({ data, layoutVersion }) {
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
      priceLineVisible: false,
      lineWidth: 2,
      lineType: 1,
    })

    areaSeries.setData(data.map((point) => ({ time: toUnixTime(point.timestamp), value: point.equity })))
    chart.timeScale().fitContent()

    return () => {
      chart.remove()
    }
  }, [data, layoutVersion, containerSize.height, containerSize.width])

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

function filterVisualizationByRange(segment, range, customRange) {
  if (!segment) {
    return { candles: [], trades: [], equity_curve: [], metrics: {} }
  }
  const candles = segment.candles || []
  if (!candles.length) {
    return segment
  }
  const lastTimestamp = new Date(candles[candles.length - 1].timestamp)
  const threshold = new Date(lastTimestamp)
  let startDate = null
  let endDate = null
  if (range === '1y') {
    threshold.setFullYear(threshold.getFullYear() - 1)
    startDate = threshold
    endDate = lastTimestamp
  } else if (range === '3y') {
    threshold.setFullYear(threshold.getFullYear() - 3)
    startDate = threshold
    endDate = lastTimestamp
  } else if (range === '5y') {
    threshold.setFullYear(threshold.getFullYear() - 5)
    startDate = threshold
    endDate = lastTimestamp
  } else if (range === '10y') {
    threshold.setFullYear(threshold.getFullYear() - 10)
    startDate = threshold
    endDate = lastTimestamp
  } else if (range === '20y') {
    threshold.setFullYear(threshold.getFullYear() - 20)
    startDate = threshold
    endDate = lastTimestamp
  } else if (range === 'custom') {
    startDate = customRange?.start ? new Date(`${customRange.start}T00:00:00`) : new Date(candles[0].timestamp)
    endDate = customRange?.end ? new Date(`${customRange.end}T23:59:59`) : lastTimestamp
  }
  const isInside = (timestamp) => {
    const date = new Date(timestamp)
    if (startDate && date < startDate) {
      return false
    }
    if (endDate && date > endDate) {
      return false
    }
    return true
  }
  return {
    ...segment,
    candles: candles.filter((candle) => isInside(candle.timestamp)),
    equity_curve: (segment.equity_curve || []).filter((point) => isInside(point.timestamp)),
    trades: (segment.trades || []).filter((trade) => isInside(trade.entry_timestamp) || isInside(trade.exit_timestamp)),
  }
}

function buildRangeOptions(availableYears) {
  const options = [...RANGE_OPTIONS.slice(0, 3)]
  if (availableYears >= 10) {
    options.push({ id: '10y', label: '10A' })
  }
  if (availableYears >= 20) {
    options.push({ id: '20y', label: '20A' })
  }
  if (availableYears > 5) {
    options.push({ id: 'max', label: 'MAX' })
  }
  options.push(RANGE_OPTIONS[RANGE_OPTIONS.length - 1])
  return options
}

function calculateAvailableYears(segment) {
  const candles = segment?.candles || []
  if (candles.length < 2) {
    return 0
  }
  const start = new Date(candles[0].timestamp)
  const end = new Date(candles[candles.length - 1].timestamp)
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
    return 0
  }
  return Math.max(0, (end.getTime() - start.getTime()) / (365.25 * 24 * 60 * 60 * 1000))
}

function buildVisualizationSummary(segment, seasonalVisualization = null, scoreConfig = null, weightedAverageConfig = null) {
  const equityCurve = segment?.equity_curve || []
  const trades = segment?.trades || []
  const firstEquity = Number(equityCurve[0]?.equity)
  const lastEquity = Number(equityCurve[equityCurve.length - 1]?.equity)
  const hasEquityWindow = Number.isFinite(firstEquity) && Number.isFinite(lastEquity) && firstEquity !== 0
  const winningTrades = trades.filter((trade) => Number(trade.net_pnl) > 0)
  const losingTrades = trades.filter((trade) => Number(trade.net_pnl) < 0)
  const grossProfit = winningTrades.reduce((total, trade) => total + Number(trade.net_pnl || 0), 0)
  const grossLoss = Math.abs(losingTrades.reduce((total, trade) => total + Number(trade.net_pnl || 0), 0))
  const profitFactor = grossLoss > 0 ? grossProfit / grossLoss : trades.length ? Number.POSITIVE_INFINITY : null
  const maxDrawdownPct = calculateMaxDrawdownPct(equityCurve)
  const averageTradeReturnPct = calculateAverageTradeReturnPct(trades, weightedAverageConfig)
  const standardDeviationPct = calculateTradeReturnStdDevPct(trades, weightedAverageConfig)
  const annualizedProfitPct = annualizeProfitPct(trades, seasonalVisualization, weightedAverageConfig)
  const periodDayCount = resolveSeasonalSpanDays(seasonalVisualization)
  const score = computeVisualizationScore({
    annualizedProfitPct,
    netProfitPct: averageTradeReturnPct,
    maxDrawdownPct,
    profitFactor,
    standardDeviationPct,
    stdDevScoreEnabled: Boolean(scoreConfig?.stdDevScoreEnabled),
    totalTrades: trades.length,
    periodDayCount,
  })
  return {
    totalTrades: trades.length,
    netProfitPct: formatPercentValue(averageTradeReturnPct),
    score: formatMetricValue(score, 1),
    annualizedProfitPct: formatPercentValue(annualizedProfitPct),
    maxDrawdownPct: formatPercentValue(maxDrawdownPct),
    profitFactor: formatMetricValue(profitFactor),
    standardDeviationPct: formatPercentValue(standardDeviationPct),
    profitTone: resolveProfitTone(averageTradeReturnPct),
    scoreTone: resolveProfitTone(score),
    annualizedProfitTone: resolveProfitTone(annualizedProfitPct),
    profitFactorTone: resolveProfitTone(profitFactor),
    standardDeviationTone: resolveStdDevTone(standardDeviationPct),
  }
}

function resolveStdDevTone(value) {
  const numeric = Number(value)
  if (!Number.isFinite(numeric)) {
    return 'neutral'
  }
  if (numeric <= 10) {
    return 'profit'
  }
  if (numeric <= 20) {
    return 'neutral'
  }
  return 'drawdown'
}

function computeVisualizationScore(metrics) {
  const annualizedProfitPct = coerceScoreNumber(metrics?.annualizedProfitPct, Number.NaN)
  const netProfitPct = coerceScoreNumber(metrics?.netProfitPct, 0)
  const profitBasis = Number.isFinite(annualizedProfitPct) ? annualizedProfitPct : netProfitPct
  const maxDrawdownPct = Math.max(coerceScoreNumber(metrics?.maxDrawdownPct, 0), 0)
  const profitFactor = coerceScoreNumber(metrics?.profitFactor, 0, true)
  const standardDeviationPct = Math.max(coerceScoreNumber(metrics?.standardDeviationPct, 0), 0)
  const stdDevScoreEnabled = Boolean(metrics?.stdDevScoreEnabled)
  const totalTrades = Math.max(coerceScoreNumber(metrics?.totalTrades, 0), 0)
  const periodDayCount = Math.max(coerceScoreNumber(metrics?.periodDayCount, 0), 0)

  let score = (0.45 * profitBasis) + (0.35 * capVisualizationProfitFactor(profitFactor) * 100) - (0.20 * maxDrawdownPct) + (0.30 * Math.min(totalTrades, 40)) - (0.12 * periodDayCount)
  if (netProfitPct <= 0) {
    score -= 15
  }
  if (profitFactor < 1) {
    score -= 10
  }
  if (stdDevScoreEnabled) {
    score -= STD_DEV_SCORE_WEIGHT * standardDeviationPct
  }
  if (totalTrades < 8) {
    score -= (8 - totalTrades) * 1.5
  }
  return score
}

function capVisualizationProfitFactor(value) {
  if (value === Number.POSITIVE_INFINITY) {
    return 3
  }
  return Number.isFinite(value) ? Math.min(value, 3) : 0
}

function coerceScoreNumber(value, fallback = 0, allowInfinite = false) {
  const numeric = Number(value)
  if (numeric === Number.POSITIVE_INFINITY || numeric === Number.NEGATIVE_INFINITY) {
    return allowInfinite ? numeric : fallback
  }
  return Number.isFinite(numeric) ? numeric : fallback
}

function annualizeProfitPct(trades, seasonalVisualization, weightedAverageConfig = null) {
  const tradeRows = Array.isArray(trades) ? trades : []
  if (!tradeRows.length) {
    return null
  }
  const spanDays = resolveSeasonalSpanDays(seasonalVisualization)
  if (!Number.isFinite(spanDays) || spanDays <= 0) {
    return null
  }

  const averageReturnPct = calculateAverageTradeReturnPct(tradeRows, weightedAverageConfig)
  if (!Number.isFinite(averageReturnPct)) {
    return null
  }

  const periodReturn = averageReturnPct / 100
  if (periodReturn <= -1) {
    return -100
  }
  return (Math.pow(1 + periodReturn, 365 / spanDays) - 1) * 100
}

function calculateAverageTradeReturnPct(trades, weightedAverageConfig = null) {
  const weightedReturns = extractTradeReturnRows(trades)
  if (!weightedReturns.length) {
    return null
  }

  const weightedStats = calculateWeightedTradeReturnStats(weightedReturns, weightedAverageConfig)
  return weightedStats.mean
}

function calculateTradeReturnStdDevPct(trades, weightedAverageConfig = null) {
  const weightedReturns = extractTradeReturnRows(trades)
  if (!weightedReturns.length) {
    return null
  }

  const weightedStats = calculateWeightedTradeReturnStats(weightedReturns, weightedAverageConfig)
  return weightedStats.stdDev
}

function extractTradeReturnRows(trades) {
  const tradeRows = Array.isArray(trades) ? trades : []
  return tradeRows
    .map((trade) => {
      const explicitReturn = Number(trade?.return_pct)
      const year = resolveTradeCalendarYear(trade)
      if (Number.isFinite(explicitReturn)) {
        return { value: explicitReturn, year }
      }
      const entryPrice = Number(trade?.entry_price)
      const exitPrice = Number(trade?.exit_price)
      if (!Number.isFinite(entryPrice) || !Number.isFinite(exitPrice) || entryPrice <= 0) {
        return null
      }
      return { value: ((exitPrice - entryPrice) / entryPrice) * 100, year }
    })
    .filter((row) => Number.isFinite(Number(row?.value)))
}

function calculateWeightedTradeReturnStats(weightedReturns, weightedAverageConfig = null) {
  const years = weightedReturns.map((row) => row.year).filter((year) => Number.isInteger(Number(year)))
  const weightsByYear = buildRecencyWeightMap(years, weightedAverageConfig)
  let weightedTotal = 0
  let totalWeight = 0

  weightedReturns.forEach((row) => {
    const weight = weightsByYear.get(row.year) || 1
    weightedTotal += Number(row.value) * weight
    totalWeight += weight
  })

  if (totalWeight <= 0) {
    return { mean: null, stdDev: null }
  }

  const mean = weightedTotal / totalWeight
  if (weightedReturns.length === 1) {
    return { mean, stdDev: 0 }
  }

  let weightedVariance = 0
  weightedReturns.forEach((row) => {
    const weight = weightsByYear.get(row.year) || 1
    weightedVariance += weight * Math.pow(Number(row.value) - mean, 2)
  })

  return {
    mean,
    stdDev: Math.sqrt(Math.max(weightedVariance / totalWeight, 0)),
  }
}

function resolveTradeCalendarYear(trade) {
  const rawTimestamp = trade?.exit_timestamp || trade?.entry_timestamp
  const date = new Date(rawTimestamp)
  return Number.isNaN(date.getTime()) ? null : date.getUTCFullYear()
}

function resolveSeasonalSpanDays(seasonalVisualization) {
  const start = seasonalVisualization?.entry_dates?.[0]
    || seasonalVisualization?.entry_window?.start
    || null
  const end = seasonalVisualization?.take_profit_window?.end
    || seasonalVisualization?.take_profit_window?.start
    || seasonalVisualization?.stop_loss_window?.end
    || seasonalVisualization?.stop_loss_window?.start
    || seasonalVisualization?.entry_window?.end
    || start

  if (!hasMonthDay(start) || !hasMonthDay(end)) {
    return null
  }

  const startDate = new Date(Date.UTC(2023, Number(start.month) - 1, Number(start.day)))
  let endDate = new Date(Date.UTC(2023, Number(end.month) - 1, Number(end.day)))
  if (endDate.getTime() < startDate.getTime()) {
    endDate = new Date(Date.UTC(2024, Number(end.month) - 1, Number(end.day)))
  }
  const diffDays = Math.round((endDate.getTime() - startDate.getTime()) / 86400000) + 1
  return diffDays > 0 ? diffDays : null
}

function hasMonthDay(value) {
  return Number.isInteger(Number(value?.month)) && Number.isInteger(Number(value?.day))
}

function calculateMaxDrawdownPct(equityCurve) {
  if (!equityCurve.length) {
    return null
  }
  let peak = Number(equityCurve[0]?.equity || 0)
  let maxDrawdown = 0
  equityCurve.forEach((point) => {
    const equity = Number(point.equity || 0)
    if (!Number.isFinite(equity)) {
      return
    }
    peak = Math.max(peak, equity)
    if (peak <= 0) {
      return
    }
    const drawdown = ((peak - equity) / peak) * 100
    maxDrawdown = Math.max(maxDrawdown, drawdown)
  })
  return maxDrawdown
}

function rangeLabel(range) {
  return {
    '1y': '1A',
    '3y': '3A',
    '5y': '5A',
    '10y': '10A',
    '20y': '20A',
    'max': 'MAX',
    'custom': 'Fechas',
  }[range] || 'MAX'
}

function getSegmentBounds(segment) {
  const candles = segment?.candles || []
  if (!candles.length) {
    return { start: '', end: '' }
  }
  return {
    start: formatDateInput(candles[0].timestamp),
    end: formatDateInput(candles[candles.length - 1].timestamp),
  }
}

function getCandlesBounds(candles) {
  if (!Array.isArray(candles) || !candles.length) {
    return { start: '', end: '' }
  }
  return {
    start: formatDateInput(candles[0]?.timestamp),
    end: formatDateInput(candles[candles.length - 1]?.timestamp),
  }
}

function formatDateInput(timestamp) {
  const date = new Date(timestamp)
  if (Number.isNaN(date.getTime())) {
    return ''
  }
  return date.toISOString().slice(0, 10)
}

function clampDateInput(value, min, max) {
  if (!value) {
    return min
  }
  if (min && value < min) {
    return min
  }
  if (max && value > max) {
    return max
  }
  return value
}

function normalizeCustomRange(start, end) {
  if (start && end && start > end) {
    return { start: end, end: start }
  }
  return { start, end }
}

function segmentLabel(segment) {
  if (segment === 'train') {
    return 'Train'
  }
  if (segment === 'test') {
    return 'Test'
  }
  return 'Completo'
}

function SummaryCard({ label, value, tone = 'neutral' }) {
  return (
    <article className={`chart-summary-card ${tone}`}>
      <span>{label}</span>
      <strong>{value}</strong>
    </article>
  )
}

function toUnixTime(timestamp) {
  return Math.floor(new Date(timestamp).getTime() / 1000)
}

function formatCurrency(value) {
  if (value === undefined || value === null || Number.isNaN(Number(value))) {
    return '--'
  }
  return new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'USD', maximumFractionDigits: 2 }).format(Number(value))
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

function formatMetricValue(value, digits = 2) {
  if (value === undefined || value === null) {
    return '--'
  }
  if (!Number.isFinite(Number(value))) {
    return 'Inf'
  }
  return Number(value).toFixed(digits)
}

function resolveProfitTone(value, positiveOnly = false) {
  const numeric = Number(value)
  if (!Number.isFinite(numeric) || numeric === 0) {
    return 'neutral'
  }
  if (positiveOnly) {
    return numeric >= 50 ? 'profit' : 'neutral'
  }
  return numeric >= 0 ? 'profit' : 'drawdown'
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

function buildSeasonalAverageSeries(candles, weightedAverageConfig = null) {
  const dailyReturns = buildSeasonalDailyReturns(candles, weightedAverageConfig)

  let cumulativeIndex = 100
  return dailyReturns.map(({ month, day, averageReturn }) => {
    cumulativeIndex *= 1 + averageReturn
    return {
      time: { year: 2024, month, day },
      value: cumulativeIndex,
    }
  })
}

function buildCalendarYearSeries(candles, year) {
  if (!Array.isArray(candles) || !candles.length || !Number.isInteger(Number(year))) {
    return []
  }

  const rowsByDay = new Map()
  candles.forEach((candle) => {
    const date = new Date(candle.timestamp)
    const close = Number(candle.close)
    if (Number.isNaN(date.getTime()) || !Number.isFinite(close) || close <= 0 || date.getUTCFullYear() !== Number(year)) {
      return
    }

    const month = date.getUTCMonth() + 1
    const day = date.getUTCDate()
    if (month === 2 && day === 29) {
      return
    }

    const key = `${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
    const current = rowsByDay.get(key)
    if (!current || current.timestamp <= date.getTime()) {
      rowsByDay.set(key, {
        month,
        day,
        close,
        timestamp: date.getTime(),
      })
    }
  })

  const orderedRows = Array.from(rowsByDay.values()).sort((left, right) => left.timestamp - right.timestamp)
  const baseClose = Number(orderedRows[0]?.close)
  if (!orderedRows.length || !Number.isFinite(baseClose) || baseClose <= 0) {
    return []
  }

  return orderedRows.map((row) => ({
    time: { year: 2024, month: row.month, day: row.day },
    value: (row.close / baseClose) * 100,
  }))
}

function buildSeriesCorrelation(leftSeries, rightSeries) {
  const leftPoints = Array.isArray(leftSeries) ? leftSeries : []
  const rightPoints = Array.isArray(rightSeries) ? rightSeries : []
  if (!leftPoints.length || !rightPoints.length) {
    return null
  }

  const rightByDay = new Map(
    rightPoints
      .filter((point) => Number.isFinite(Number(point?.value)) && Number.isInteger(Number(point?.time?.month)) && Number.isInteger(Number(point?.time?.day)))
      .map((point) => [`${String(point.time.month).padStart(2, '0')}-${String(point.time.day).padStart(2, '0')}`, Number(point.value)]),
  )

  const pairs = leftPoints.reduce((accumulator, point) => {
    const key = `${String(point?.time?.month).padStart(2, '0')}-${String(point?.time?.day).padStart(2, '0')}`
    const leftValue = Number(point?.value)
    const rightValue = rightByDay.get(key)
    if (!Number.isFinite(leftValue) || !Number.isFinite(rightValue)) {
      return accumulator
    }
    accumulator.push([leftValue, rightValue])
    return accumulator
  }, [])

  if (pairs.length < 2) {
    return null
  }

  const leftMean = pairs.reduce((total, [value]) => total + value, 0) / pairs.length
  const rightMean = pairs.reduce((total, [, value]) => total + value, 0) / pairs.length

  let numerator = 0
  let leftVariance = 0
  let rightVariance = 0

  pairs.forEach(([leftValue, rightValue]) => {
    const leftDelta = leftValue - leftMean
    const rightDelta = rightValue - rightMean
    numerator += leftDelta * rightDelta
    leftVariance += leftDelta * leftDelta
    rightVariance += rightDelta * rightDelta
  })

  const denominator = Math.sqrt(leftVariance * rightVariance)
  if (!Number.isFinite(denominator) || denominator === 0) {
    return null
  }

  return numerator / denominator
}

function formatCorrelationValue(value) {
  if (!Number.isFinite(Number(value))) {
    return '--'
  }
  return Number(value).toFixed(3)
}

function buildSeasonalDailyReturns(candles, weightedAverageConfig = null) {
  const candlesByYear = new Map()

  candles.forEach((candle) => {
    const date = new Date(candle.timestamp)
    const close = Number(candle.close)
    if (Number.isNaN(date.getTime()) || !Number.isFinite(close) || close <= 0) {
      return
    }

    const month = date.getUTCMonth() + 1
    const day = date.getUTCDate()
    if (month === 2 && day === 29) {
      return
    }

    const year = date.getUTCFullYear()
    if (!candlesByYear.has(year)) {
      candlesByYear.set(year, [])
    }

    candlesByYear.get(year).push({
      close,
      month,
      day,
      timestamp: date.getTime(),
    })
  })

  const averageReturnsByDay = new Map()
  const resolvedWeighting = resolveWeightedAverageConfig(weightedAverageConfig)
  const weightsByYear = buildRecencyWeightMap(Array.from(candlesByYear.keys()), resolvedWeighting)

  candlesByYear.forEach((rows, year) => {
    const orderedRows = rows.sort((left, right) => left.timestamp - right.timestamp)
    for (let index = 1; index < orderedRows.length; index += 1) {
      const previous = orderedRows[index - 1]
      const current = orderedRows[index]
      if (!Number.isFinite(previous.close) || previous.close <= 0) {
        continue
      }

      const dailyReturn = current.close / previous.close - 1
      if (!Number.isFinite(dailyReturn)) {
        continue
      }

      const key = `${String(current.month).padStart(2, '0')}-${String(current.day).padStart(2, '0')}`
      const bucket = averageReturnsByDay.get(key) || { month: current.month, day: current.day, total: 0, weight: 0 }
      const yearWeight = weightsByYear.get(year) || 1
      bucket.total += dailyReturn * yearWeight
      bucket.weight += yearWeight
      averageReturnsByDay.set(key, bucket)
    }
  })

  return buildCalendarDays().map(({ month, day }) => {
    const key = `${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
    const bucket = averageReturnsByDay.get(key)
    const averageReturn = bucket && bucket.weight > 0 ? bucket.total / bucket.weight : 0
    return {
      month,
      day,
      averageReturn,
    }
  })
}

function resolveWeightedAverageConfig(config) {
  const intensityValue = Number(config?.intensity)
  return {
    enabled: Boolean(config?.enabled),
    intensity: Number.isFinite(intensityValue) ? Math.max(0, Math.min(100, intensityValue)) : DEFAULT_WEIGHTED_AVERAGE_INTENSITY,
  }
}

function sanitizeWeightedAverageIntensity(value) {
  const numeric = Number(value)
  if (!Number.isFinite(numeric)) {
    return DEFAULT_WEIGHTED_AVERAGE_INTENSITY
  }
  return Math.max(0, Math.min(100, Math.round(numeric)))
}

function buildRecencyWeightMap(years, weightedAverageConfig) {
  const orderedYears = [...years].filter((year) => Number.isInteger(Number(year))).sort((left, right) => left - right)
  if (!orderedYears.length) {
    return new Map()
  }

  const resolved = resolveWeightedAverageConfig(weightedAverageConfig)
  if (!resolved.enabled || resolved.intensity <= 0 || orderedYears.length === 1) {
    return new Map(orderedYears.map((year) => [year, 1]))
  }

  const recentYears = orderedYears.slice(-Math.min(5, orderedYears.length))
  const olderYears = orderedYears.slice(0, Math.max(0, orderedYears.length - recentYears.length))
  const alpha = resolved.intensity / 100
  const uniformShare = 1 / orderedYears.length
  const recentPattern = recentYears.map((_, index) => Math.pow(2, index))
  const recentPatternTotal = recentPattern.reduce((sum, value) => sum + value, 0)
  const aggressiveRecentShare = olderYears.length ? 0.9 : 1
  const aggressiveOlderShare = Math.max(0, 1 - aggressiveRecentShare)
  const aggressiveShareByYear = new Map()

  olderYears.forEach((year) => {
    aggressiveShareByYear.set(year, aggressiveOlderShare / Math.max(olderYears.length, 1))
  })
  recentYears.forEach((year, index) => {
    aggressiveShareByYear.set(year, (recentPattern[index] / recentPatternTotal) * aggressiveRecentShare)
  })

  return new Map(orderedYears.map((year) => {
    const blendedShare = ((1 - alpha) * uniformShare) + (alpha * (aggressiveShareByYear.get(year) || 0))
    return [year, blendedShare * orderedYears.length]
  }))
}

function findBestSeasonalPeriod(segment) {
  const candles = Array.isArray(segment?.candles) ? segment.candles : []
  if (!candles.length) {
    return null
  }

  const evaluationContext = buildSeasonalEvaluationContext(segment)
  if (!evaluationContext) {
    return null
  }

  const calendarDays = buildCalendarDays()

  let bestProfit = Number.NEGATIVE_INFINITY
  let bestStartIndex = 0
  let bestEndIndex = 0

  for (let startIndex = 0; startIndex < calendarDays.length; startIndex += 1) {
    for (let offset = 0; offset < calendarDays.length; offset += 1) {
      const currentIndex = (startIndex + offset) % calendarDays.length
      const profit = evaluateSeasonalPeriodProfit(evaluationContext, startIndex, currentIndex)
      if (!Number.isFinite(profit)) {
        continue
      }
      if (profit > bestProfit) {
        bestProfit = profit
        bestStartIndex = startIndex
        bestEndIndex = currentIndex
      }
    }
  }

  return {
    start: {
      month: calendarDays[bestStartIndex].month,
      day: calendarDays[bestStartIndex].day,
    },
    end: {
      month: calendarDays[bestEndIndex].month,
      day: calendarDays[bestEndIndex].day,
    },
  }
}

function buildSeasonalEvaluationContext(segment) {
  const candles = Array.isArray(segment?.candles) ? segment.candles : []
  const groupedByYear = groupCandlesByYear(candles)
  const calendarDays = buildCalendarDays()
  const years = Array.from(groupedByYear.keys()).sort((left, right) => left - right)
  if (!years.length) {
    return null
  }

  const lookupsByYear = new Map()
  years.forEach((year) => {
    const rows = groupedByYear.get(year) || []
    const ranks = rows.map((candle) => {
      const date = new Date(candle.timestamp)
      return (date.getUTCMonth() + 1) * 100 + date.getUTCDate()
    })
    const firstIndexAtOrAfter = []
    let pointer = 0
    calendarDays.forEach((day, dayIndex) => {
      const targetRank = day.month * 100 + day.day
      while (pointer < ranks.length && ranks[pointer] < targetRank) {
        pointer += 1
      }
      firstIndexAtOrAfter[dayIndex] = pointer < rows.length ? pointer : null
    })
    lookupsByYear.set(year, { rows, ranks, firstIndexAtOrAfter })
  })

  return {
    calendarDays,
    initialEquity: resolveInitialEquity(segment),
    years,
    lookupsByYear,
  }
}

function evaluateSeasonalPeriodProfit(context, startDayIndex, endDayIndex) {
  const wrapsYear = endDayIndex < startDayIndex
  let equity = Number(context?.initialEquity || 0)
  let tradeCount = 0

  context.years.forEach((year) => {
    const currentYear = context.lookupsByYear.get(year)
    if (!currentYear) {
      return
    }
    const entryIndex = currentYear.firstIndexAtOrAfter[startDayIndex]
    if (entryIndex === null || entryIndex === undefined) {
      return
    }

    const entryCandle = currentYear.rows[entryIndex]
    const exitCandle = wrapsYear
      ? resolveWrappedExitCandle(context, year, endDayIndex)
      : resolveSameYearExitCandle(context, currentYear, entryIndex, endDayIndex)

    if (!entryCandle || !exitCandle) {
      return
    }

    const entryPrice = Number(entryCandle.close)
    const exitPrice = Number(exitCandle.close)
    if (!Number.isFinite(entryPrice) || !Number.isFinite(exitPrice) || entryPrice <= 0) {
      return
    }

    equity = simulateSeasonalTradeEquity(equity, entryPrice, exitPrice)
    if (!Number.isFinite(equity) || equity <= 0) {
      return
    }
    tradeCount += 1
  })

  if (!tradeCount || !Number.isFinite(equity) || context.initialEquity <= 0) {
    return Number.NEGATIVE_INFINITY
  }

  return equity / context.initialEquity - 1
}

function resolveSameYearExitCandle(context, yearContext, entryIndex, endDayIndex) {
  const startCandidate = yearContext.firstIndexAtOrAfter[endDayIndex]
  let searchIndex = startCandidate === null || startCandidate === undefined ? entryIndex + 1 : Math.max(startCandidate, entryIndex + 1)
  const targetDay = context.calendarDays[endDayIndex]
  const targetRank = targetDay.month * 100 + targetDay.day
  while (searchIndex < yearContext.rows.length) {
    if (yearContext.ranks[searchIndex] >= targetRank) {
      return yearContext.rows[searchIndex]
    }
    searchIndex += 1
  }
  return null
}

function resolveWrappedExitCandle(context, year, endDayIndex) {
  const nextYear = context.lookupsByYear.get(year + 1)
  if (!nextYear) {
    return null
  }
  const exitIndex = nextYear.firstIndexAtOrAfter[endDayIndex]
  if (exitIndex === null || exitIndex === undefined) {
    return null
  }
  return nextYear.rows[exitIndex] || null
}

function buildCalendarDays() {
  const days = []
  for (let month = 1; month <= 12; month += 1) {
    const lastDay = new Date(Date.UTC(2024, month, 0)).getUTCDate()
    for (let day = 1; day <= lastDay; day += 1) {
      if (month === 2 && day === 29) {
        continue
      }
      days.push({ month, day })
    }
  }
  return days
}

function clampSeasonalVisibleLogicalRange(chart, totalPoints, logicalRange = null) {
  if (!chart || !Number.isFinite(totalPoints) || totalPoints <= 0) {
    return
  }

  const timeScale = chart.timeScale()
  const currentRange = logicalRange || timeScale.getVisibleLogicalRange()
  if (!currentRange || !Number.isFinite(currentRange.from) || !Number.isFinite(currentRange.to)) {
    return
  }

  const minIndex = 0
  const maxIndex = totalPoints - 1
  const span = currentRange.to - currentRange.from
  if (!Number.isFinite(span) || span <= 0) {
    return
  }

  if (span >= maxIndex - minIndex) {
    if (currentRange.from !== minIndex || currentRange.to !== maxIndex) {
      timeScale.setVisibleLogicalRange({ from: minIndex, to: maxIndex })
    }
    return
  }

  let nextFrom = currentRange.from
  let nextTo = currentRange.to

  if (currentRange.from < minIndex) {
    nextFrom = minIndex
    nextTo = minIndex + span
  }

  if (nextTo > maxIndex) {
    nextTo = maxIndex
    nextFrom = maxIndex - span
  }

  if (nextFrom < minIndex) {
    nextFrom = minIndex
  }

  if (nextTo > maxIndex) {
    nextTo = maxIndex
  }

  if (Math.abs(nextFrom - currentRange.from) > 0.001 || Math.abs(nextTo - currentRange.to) > 0.001) {
    timeScale.setVisibleLogicalRange({ from: nextFrom, to: nextTo })
  }
}

function formatSeasonalTick(time) {
  const date = resolveChartDate(time)
  if (!date) {
    return ''
  }
  return date.toLocaleDateString('es-AR', { month: 'short', day: 'numeric', timeZone: 'UTC' })
}

function resolveChartDate(time) {
  if (typeof time === 'number') {
    const date = new Date(time * 1000)
    return Number.isNaN(date.getTime()) ? null : date
  }
  if (time && typeof time === 'object' && 'year' in time && 'month' in time && 'day' in time) {
    const date = new Date(Date.UTC(time.year, time.month - 1, time.day))
    return Number.isNaN(date.getTime()) ? null : date
  }
  return null
}

function buildSeasonalOverlayItems(chart, seasonalVisualization, seasonalSeries) {
  if (!chart || !seasonalVisualization || !Array.isArray(seasonalSeries) || !seasonalSeries.length) {
    // console.debug('[SeasonalChart] overlays skipped', {
    //   hasChart: Boolean(chart),
    //   seasonalVisualization,
    //   seasonalSeriesPoints: Array.isArray(seasonalSeries) ? seasonalSeries.length : 0,
    // })
    return []
  }

  const items = []
  const entryDates = Array.isArray(seasonalVisualization.entry_dates) ? seasonalVisualization.entry_dates : []
  entryDates.forEach((entryDate, index) => {
    const coordinate = toSeasonalCoordinate(chart, seasonalSeries, entryDate)
    if (coordinate === null) {
      return
    }
    items.push({
      id: `entry-${index}`,
      kind: 'line',
      tone: 'entry',
      label: entryDate.label || 'Entrada',
      left: coordinate - 1,
      width: 2,
    })
  })

  buildOverlayWindowSegments(chart, seasonalSeries, seasonalVisualization.entry_window, 'Ventana entrada', 'entry').forEach((item) => items.push(item))
  buildOverlayWindowSegments(chart, seasonalSeries, seasonalVisualization.take_profit_window, 'TP', 'target').forEach((item) => items.push(item))
  buildOverlayWindowSegments(chart, seasonalSeries, seasonalVisualization.stop_loss_window, 'SL', 'stop').forEach((item) => items.push(item))

  return items
}

function buildOverlayWindowSegments(chart, seasonalSeries, windowConfig, label, tone) {
  if (!windowConfig?.start || !windowConfig?.end) {
    return []
  }

  return splitSeasonalWindow(windowConfig).flatMap((segment, index) => {
    const startCoordinate = toSeasonalCoordinate(chart, seasonalSeries, segment.start)
    const endCoordinate = toSeasonalCoordinate(chart, seasonalSeries, segment.end)
    if (startCoordinate === null || endCoordinate === null) {
      return []
    }
    const left = Math.min(startCoordinate, endCoordinate)
    const width = Math.max(Math.abs(endCoordinate - startCoordinate), 4)
    return [{
      id: `${tone}-${index}-${segment.start.month}-${segment.start.day}`,
      kind: 'band',
      tone,
      label,
      left,
      width,
    }]
  })
}

function splitSeasonalWindow(windowConfig) {
  if (!windowConfig?.start || !windowConfig?.end) {
    return []
  }
  if (compareMonthDay(windowConfig.start, windowConfig.end) <= 0) {
    return [windowConfig]
  }
  return [
    { start: windowConfig.start, end: { month: 12, day: 31 } },
    { start: { month: 1, day: 1 }, end: windowConfig.end },
  ]
}

function compareMonthDay(left, right) {
  return left.month - right.month || left.day - right.day
}

function toSeasonalCoordinate(chart, seasonalSeries, value) {
  if (!value || !Number.isInteger(Number(value.month)) || !Number.isInteger(Number(value.day))) {
    return null
  }
  const exactTimeCoordinate = chart.timeScale().timeToCoordinate({ year: 2024, month: Number(value.month), day: Number(value.day) })
  if (Number.isFinite(exactTimeCoordinate)) {
    return exactTimeCoordinate
  }
  const resolvedIndex = resolveSeasonalIndex(seasonalSeries, Number(value.month), Number(value.day))
  if (resolvedIndex === null) {
    return null
  }
  const coordinate = chart.timeScale().logicalToCoordinate(resolvedIndex)
  return Number.isFinite(coordinate) ? coordinate : null
}

function resolveSeasonalIndex(seasonalSeries, month, day) {
  const targetRank = month * 100 + day
  const exactMatchIndex = seasonalSeries.findIndex((point) => point?.time?.month === month && point?.time?.day === day)
  if (exactMatchIndex >= 0) {
    return exactMatchIndex
  }

  const orderedPoints = seasonalSeries
    .map((point, index) => ({
      index,
      rank: Number(point?.time?.month) * 100 + Number(point?.time?.day),
    }))
    .filter((point) => Number.isFinite(point.rank))

  const nextPoint = orderedPoints.find((point) => point.rank >= targetRank)
  if (nextPoint) {
    return nextPoint.index
  }

  return orderedPoints[orderedPoints.length - 1]?.index ?? null
}

function buildManualSeasonalVisualization(period) {
  return {
    entry_dates: [{ ...period.start, label: 'Entrada' }],
    entry_window: null,
    take_profit_window: {
      start: { ...period.end },
      end: { ...period.end },
    },
    stop_loss_window: null,
  }
}

function buildManualSeasonalSegment(segment, period) {
  const candles = Array.isArray(segment?.candles) ? segment.candles : []
  const groupedByYear = groupCandlesByYear(candles)
  const trades = []
  const equityCurve = []
  let equity = resolveInitialEquity(segment)
  const initialEquity = equity

  const orderedYears = Array.from(groupedByYear.keys()).sort((left, right) => left - right)
  const firstTimestamp = candles[0]?.timestamp
  if (firstTimestamp) {
    equityCurve.push({ timestamp: firstTimestamp, equity })
  }

  orderedYears.forEach((year) => {
    const yearCandles = groupedByYear.get(year) || []
    const entryCandle = findFirstCandleOnOrAfter(yearCandles, period.start.month, period.start.day)
    if (!entryCandle) {
      return
    }

    const exitCandle = findExitCandle(groupedByYear, year, entryCandle.timestamp, period)
    if (!exitCandle) {
      return
    }

    const entryPrice = Number(entryCandle.close)
    const exitPrice = Number(exitCandle.close)
    if (!Number.isFinite(entryPrice) || !Number.isFinite(exitPrice) || entryPrice <= 0) {
      return
    }

    const equityBeforeTrade = equity
    const simulatedTrade = simulateSeasonalTrade(equityBeforeTrade, entryPrice, exitPrice)
    if (!simulatedTrade) {
      return
    }

    const netPnl = simulatedTrade.netPnl
    const returnPct = equityBeforeTrade > 0 ? (netPnl / equityBeforeTrade) * 100 : null
    trades.push({
      side: 'long',
      entry_timestamp: entryCandle.timestamp,
      exit_timestamp: exitCandle.timestamp,
      entry_price: entryPrice,
      exit_price: exitPrice,
      quantity: simulatedTrade.quantity,
      gross_pnl: simulatedTrade.grossPnl,
      reason: `Periodo manual ${formatMonthDay(period.start)} -> ${formatMonthDay(period.end)}`,
      net_pnl: netPnl,
      return_pct: returnPct,
    })
    equityCurve.push({ timestamp: entryCandle.timestamp, equity })
    equity = simulatedTrade.equityAfterTrade
    equityCurve.push({ timestamp: exitCandle.timestamp, equity })
  })

  return {
    ...segment,
    trades,
    equity_curve: normalizeEquityCurve(equityCurve, initialEquity),
  }
}

function groupCandlesByYear(candles) {
  const grouped = new Map()
  candles.forEach((candle) => {
    const date = new Date(candle.timestamp)
    if (Number.isNaN(date.getTime())) {
      return
    }
    const year = date.getUTCFullYear()
    if (!grouped.has(year)) {
      grouped.set(year, [])
    }
    grouped.get(year).push(candle)
  })
  grouped.forEach((rows) => rows.sort((left, right) => new Date(left.timestamp).getTime() - new Date(right.timestamp).getTime()))
  return grouped
}

function findFirstCandleOnOrAfter(candles, month, day) {
  return candles.find((candle) => {
    const date = new Date(candle.timestamp)
    const candleRank = (date.getUTCMonth() + 1) * 100 + date.getUTCDate()
    const targetRank = month * 100 + day
    return candleRank >= targetRank
  }) || null
}

function findExitCandle(groupedByYear, year, entryTimestamp, period) {
  const startRank = period.start.month * 100 + period.start.day
  const endRank = period.end.month * 100 + period.end.day
  const wrapsYear = endRank < startRank
  const sameYearCandles = groupedByYear.get(year) || []
  const entryDate = new Date(entryTimestamp)
  const entryTime = entryDate.getTime()

  const sameYearMatch = sameYearCandles.find((candle) => {
    const date = new Date(candle.timestamp)
    const candleTime = date.getTime()
    const candleRank = (date.getUTCMonth() + 1) * 100 + date.getUTCDate()
    if (candleTime <= entryTime) {
      return false
    }
    if (wrapsYear) {
      return false
    }
    return candleRank >= endRank
  })
  if (sameYearMatch) {
    return sameYearMatch
  }

  if (!wrapsYear) {
    return null
  }

  const nextYearCandles = groupedByYear.get(year + 1) || []
  return findFirstCandleOnOrAfter(nextYearCandles, period.end.month, period.end.day)
}

function resolveInitialEquity(segment) {
  const firstEquity = Number(segment?.equity_curve?.[0]?.equity)
  if (Number.isFinite(firstEquity) && firstEquity > 0) {
    return firstEquity
  }
  return 10000
}

function simulateSeasonalTradeEquity(equity, entryPrice, exitPrice) {
  return simulateSeasonalTrade(equity, entryPrice, exitPrice)?.equityAfterTrade ?? Number.NaN
}

function simulateSeasonalTrade(equity, entryPrice, exitPrice) {
  if (!Number.isFinite(equity) || equity <= 0 || !Number.isFinite(entryPrice) || !Number.isFinite(exitPrice) || entryPrice <= 0) {
    return null
  }

  const commissionRate = MANUAL_COMMISSION_PCT / 100
  const quantity = equity / (entryPrice * (1 + commissionRate))
  if (!Number.isFinite(quantity) || quantity <= 0) {
    return null
  }

  const entryCommission = quantity * entryPrice * commissionRate
  const entryEquity = equity - entryCommission
  const grossPnl = (exitPrice - entryPrice) * quantity
  const exitCommission = quantity * exitPrice * commissionRate
  const netPnl = grossPnl - exitCommission
  const equityAfterTrade = entryEquity + netPnl

  return {
    quantity,
    grossPnl,
    netPnl,
    equityAfterTrade,
  }
}

function normalizeEquityCurve(equityCurve, initialEquity) {
  if (!equityCurve.length) {
    return []
  }
  const uniquePoints = []
  equityCurve.forEach((point) => {
    const previous = uniquePoints[uniquePoints.length - 1]
    if (previous && previous.timestamp === point.timestamp) {
      uniquePoints[uniquePoints.length - 1] = point
      return
    }
    uniquePoints.push(point)
  })
  if (!uniquePoints.length && Number.isFinite(initialEquity)) {
    return [{ timestamp: new Date().toISOString(), equity: initialEquity }]
  }
  return uniquePoints
}

function formatMonthDay(value) {
  return `${String(value.month).padStart(2, '0')}-${String(value.day).padStart(2, '0')}`
}

function resolveDisplayedEquityCurve(segment) {
  const realizedCurve = buildRealizedEquityCurve(segment)
  if (realizedCurve.length) {
    return realizedCurve
  }
  return Array.isArray(segment?.equity_curve) ? segment.equity_curve : []
}

function buildRealizedEquityCurve(segment) {
  const trades = Array.isArray(segment?.trades) ? segment.trades : []
  if (!trades.length) {
    return []
  }

  const baseEquity = resolveInitialEquity(segment)
  const firstTimestamp = segment?.candles?.[0]?.timestamp || trades[0]?.entry_timestamp || trades[0]?.exit_timestamp
  if (!firstTimestamp) {
    return []
  }

  let runningEquity = baseEquity
  const points = [{ timestamp: firstTimestamp, equity: runningEquity }]

  trades.forEach((trade) => {
    const exitTimestamp = trade?.exit_timestamp
    const exitDate = new Date(exitTimestamp)
    if (!exitTimestamp || Number.isNaN(exitDate.getTime())) {
      return
    }

    runningEquity += Number(trade?.net_pnl || 0)
    points.push({ timestamp: exitTimestamp, equity: runningEquity })
  })

  return dedupeEquityPoints(points)
}

function dedupeEquityPoints(points) {
  const ordered = [...points].sort((left, right) => new Date(left.timestamp).getTime() - new Date(right.timestamp).getTime())
  const deduped = []
  ordered.forEach((point) => {
    const previous = deduped[deduped.length - 1]
    if (previous && previous.timestamp === point.timestamp) {
      deduped[deduped.length - 1] = point
      return
    }
    deduped.push(point)
  })
  return deduped
}

function VisualizationLoadingState({ label }) {
  return (
    <div className="visualization-loading-overlay" role="status" aria-live="polite">
      <div className="visualization-loading-card">
        <span className="loading-wheel-spinner best-pair-spinner" aria-hidden="true" />
        <span>{label}</span>
      </div>
    </div>
  )
}

function PanelLoadingState({ label, className = '', compact = false }) {
  return (
    <div className={`panel-loading-state ${compact ? 'is-compact' : ''} ${className}`.trim()} role="status" aria-live="polite">
      <span className="loading-wheel-spinner best-pair-spinner" aria-hidden="true" />
      <span>{label}</span>
    </div>
  )
}