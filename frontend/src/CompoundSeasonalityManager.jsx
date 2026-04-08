import { useEffect, useMemo, useState } from 'react'
import { createCompoundStrategy, fetchAlgorithms, fetchBacktestCatalog, fetchBacktestJobs, fetchCompoundStrategies, updateCompoundStrategy } from './api'
import { mergeBacktestCatalog, resolveSeasonalVisualization } from './backtestCatalog'

const MONTH_LABELS = ['ENE', 'FEB', 'MAR', 'ABR', 'MAY', 'JUN', 'JUL', 'AGO', 'SEP', 'OCT', 'NOV', 'DIC']
const REFERENCE_YEAR = 2025
const DAYS_IN_YEAR = 365

export default function CompoundSeasonalityManager({ pushToast }) {
  const [catalog, setCatalog] = useState({ algorithms: [], datasets: [] })
  const [jobs, setJobs] = useState([])
  const [strategies, setStrategies] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [selectedStrategySlug, setSelectedStrategySlug] = useState('')
  const [strategySearchQuery, setStrategySearchQuery] = useState('')
  const [strategySearchOpen, setStrategySearchOpen] = useState(false)
  const [selectedTemporalityIds, setSelectedTemporalityIds] = useState([])
  const [defaultedStrategySlug, setDefaultedStrategySlug] = useState('')
  const [sourceFilter, setSourceFilter] = useState('all')
  const [tagFilter, setTagFilter] = useState('all')
  const [assetSearchQuery, setAssetSearchQuery] = useState('')
  const [overlapFilterEnabled, setOverlapFilterEnabled] = useState(false)
  const [selectedCalendarDay, setSelectedCalendarDay] = useState(null)
  const [overlapResolutions, setOverlapResolutions] = useState({})
  const [savingStrategy, setSavingStrategy] = useState(false)

  useEffect(() => {
    loadState()
  }, [])

  const strategyOptions = useMemo(() => {
    return strategies.map((strategy) => ({
      ...strategy,
      label: String(strategy.name || strategy.slug || 'Estrategia compuesta'),
    }))
  }, [strategies])

  const bestCompletedJobsByKey = useMemo(() => buildBestCompletedJobIndex(jobs), [jobs])

  const preferredStrategySlug = useMemo(() => {
    if (!strategyOptions.length) {
      return ''
    }

    const slugWithSelectableTemporalities = strategyOptions.find((strategy) => {
      const strategyAlgorithms = (strategy.algorithm_slugs || [])
        .map((slug) => catalog.algorithms.find((algorithm) => algorithm.id === slug))
        .filter(Boolean)
      return strategyAlgorithms.some((algorithm) => {
        const bestJob = findBestCompletedJobForAlgorithm(bestCompletedJobsByKey, algorithm)
        return Boolean(bestJob && resolveTemporalityPeriod(algorithm, bestJob))
      })
    })

    return slugWithSelectableTemporalities?.slug || strategyOptions[0].slug || ''
  }, [bestCompletedJobsByKey, catalog.algorithms, strategyOptions])

  useEffect(() => {
    if (!strategyOptions.length) {
      return
    }
    if (!selectedStrategySlug || !strategyOptions.some((item) => item.slug === selectedStrategySlug)) {
      setSelectedStrategySlug(preferredStrategySlug || strategyOptions[0].slug)
      setDefaultedStrategySlug('')
    }
  }, [preferredStrategySlug, selectedStrategySlug, strategyOptions])

  const selectedStrategyOption = useMemo(
    () => strategyOptions.find((item) => item.slug === selectedStrategySlug) || null,
    [selectedStrategySlug, strategyOptions],
  )

  const hasUnsavedStrategyChanges = useMemo(() => {
    if (!selectedStrategyOption) {
      return false
    }
    const persisted = Array.isArray(selectedStrategyOption.algorithm_slugs) ? selectedStrategyOption.algorithm_slugs : []
    if (persisted.length !== selectedTemporalityIds.length) {
      return true
    }
    return persisted.some((item, index) => item !== selectedTemporalityIds[index])
  }, [selectedStrategyOption, selectedTemporalityIds])

  const datasetMap = useMemo(
    () => new Map(catalog.datasets.map((dataset) => [String(dataset.id || '').trim(), dataset])),
    [catalog.datasets],
  )

  useEffect(() => {
    if (!selectedStrategyOption) {
      return
    }
    setStrategySearchQuery(selectedStrategyOption.label)
  }, [selectedStrategyOption])

  const filteredStrategyOptions = useMemo(() => {
    const query = strategySearchQuery.trim().toLowerCase()
    if (!query) {
      return strategyOptions
    }
    return strategyOptions.filter((item) => `${item.name} ${item.slug}`.toLowerCase().includes(query))
  }, [strategyOptions, strategySearchQuery])

  const allTemporalityCards = useMemo(() => {
    return catalog.algorithms
      .filter((algorithm) => String(algorithm?.engine_name || '') === 'seasonal_strategy' && algorithm?.compound_enabled !== false)
      .map((algorithm) => {
        const bestJob = findBestCompletedJobForAlgorithm(bestCompletedJobsByKey, algorithm)
        const trades = resolveJobTradePreview(bestJob)
        const period = resolveTemporalityPeriod(algorithm, bestJob)
        const dataset = datasetMap.get(String(algorithm.bound_dataset_id || '').trim()) || null
        const averageReturnPct = resolveAverageTradeReturnPct(trades)
        return {
          id: algorithm.id,
          name: String(algorithm.name || algorithm.id || 'Temporalidad'),
          symbol: String(dataset?.symbol || algorithm.symbol || '').trim(),
          market: String(dataset?.market || algorithm.market || '').trim(),
          sourceKind: resolveDatasetSourceKind(dataset, algorithm),
          assetTags: Array.isArray(dataset?.tags) ? dataset.tags : [],
          assetLabel: buildTemporalityAssetLabel(dataset, algorithm),
          bestJob,
          visualizationCandles: resolveJobVisualizationCandles(bestJob),
          period,
          trades,
          tradeCount: trades.length,
          profitPct: resolveJobProfit(bestJob),
          averageReturnPct,
          isSelectable: Boolean(bestJob && period),
        }
      })
      .sort((left, right) => {
        const leftStart = left.period ? toDayOfYear(left.period.start) : Number.MAX_SAFE_INTEGER
        const rightStart = right.period ? toDayOfYear(right.period.start) : Number.MAX_SAFE_INTEGER
        if (leftStart !== rightStart) {
          return leftStart - rightStart
        }
        return left.name.localeCompare(right.name)
      })
  }, [bestCompletedJobsByKey, catalog.algorithms, datasetMap])

  const selectedTemporalities = useMemo(() => {
    const selectedIds = new Set(selectedTemporalityIds)
    return allTemporalityCards.filter((item) => selectedIds.has(item.id))
  }, [allTemporalityCards, selectedTemporalityIds])

  const filteredSelectedTemporalities = useMemo(() => {
    if (!selectedCalendarDay) {
      return []
    }
    return selectedTemporalities.filter((item) => periodIncludesDay(item.period, selectedCalendarDay))
  }, [selectedCalendarDay, selectedTemporalities])

  const visibleSelectedTemporalities = useMemo(() => {
    if (selectedCalendarDay && filteredSelectedTemporalities.length) {
      return filteredSelectedTemporalities
    }
    return selectedTemporalities
  }, [filteredSelectedTemporalities, selectedCalendarDay, selectedTemporalities])

  const overlappingTemporalityIds = useMemo(() => {
    const selectedIds = new Set(selectedTemporalityIds)
    const overlappingIds = new Set()

    allTemporalityCards.forEach((item) => {
      if (selectedIds.has(item.id) || !item.period) {
        return
      }
      if (selectedTemporalities.some((selectedItem) => periodsOverlap(item.period, selectedItem.period))) {
        overlappingIds.add(item.id)
      }
    })

    return overlappingIds
  }, [allTemporalityCards, selectedTemporalities, selectedTemporalityIds])

  const overlapPairs = useMemo(() => buildOverlapPairs(selectedTemporalities), [selectedTemporalities])

  const availableTemporalities = useMemo(() => {
    const selectedIds = new Set(selectedTemporalityIds)
    return allTemporalityCards.filter((item) => {
      if (selectedIds.has(item.id)) {
        return false
      }
      if (sourceFilter !== 'all' && item.sourceKind !== sourceFilter) {
        return false
      }
      if (tagFilter !== 'all' && !item.assetTags.some((tag) => String(tag).toLowerCase() === tagFilter)) {
        return false
      }
      if (assetSearchQuery.trim()) {
        const query = assetSearchQuery.trim().toLowerCase()
        const haystack = `${item.assetLabel} ${item.symbol} ${item.name}`.toLowerCase()
        if (!haystack.includes(query)) {
          return false
        }
      }
      if (selectedCalendarDay && !periodIncludesDay(item.period, selectedCalendarDay)) {
        return false
      }
      if (overlapFilterEnabled && selectedTemporalities.length && overlappingTemporalityIds.has(item.id)) {
        return false
      }
      return true
    }).map((item) => ({
      ...item,
      hasSelectionOverlap: overlappingTemporalityIds.has(item.id),
    }))
  }, [allTemporalityCards, assetSearchQuery, overlapFilterEnabled, overlappingTemporalityIds, selectedCalendarDay, selectedTemporalities.length, selectedTemporalityIds, sourceFilter, tagFilter])

  const tagOptions = useMemo(() => {
    const values = new Set()
    allTemporalityCards.forEach((item) => {
      item.assetTags.forEach((tag) => values.add(String(tag)))
    })
    return Array.from(values).sort((left, right) => left.localeCompare(right))
  }, [allTemporalityCards])

  useEffect(() => {
    const availableIds = new Set(allTemporalityCards.map((item) => item.id))
    const filteredSelection = selectedTemporalityIds.filter((item) => availableIds.has(item))

    if (filteredSelection.length !== selectedTemporalityIds.length) {
      setSelectedTemporalityIds(filteredSelection)
      return
    }

    if (!selectedTemporalityIds.length && selectedStrategyOption && defaultedStrategySlug !== selectedStrategyOption.slug) {
      setSelectedTemporalityIds(resolveStrategySelectionIds(selectedStrategyOption, allTemporalityCards))
      setDefaultedStrategySlug(selectedStrategyOption.slug)
    }
  }, [allTemporalityCards, defaultedStrategySlug, selectedStrategyOption, selectedTemporalityIds])

  useEffect(() => {
    setOverlapResolutions((current) => {
      const next = {}
      overlapPairs.forEach((pair) => {
        next[pair.id] = current[pair.id] || 'keep-first-exit'
      })

      const currentKeys = Object.keys(current)
      const nextKeys = Object.keys(next)
      if (currentKeys.length === nextKeys.length && currentKeys.every((key) => current[key] === next[key])) {
        return current
      }

      return next
    })
  }, [overlapPairs])

  const compoundSummary = useMemo(
    () => buildCompoundSummary(selectedTemporalities, overlapPairs, overlapResolutions),
    [overlapPairs, overlapResolutions, selectedTemporalities],
  )

  async function loadState() {
    setLoading(true)
    setError('')
    try {
      const [catalogPayload, algorithmsPayload, jobsPayload, strategiesPayload] = await Promise.all([
        fetchBacktestCatalog(),
        fetchAlgorithms(),
        fetchBacktestJobs(),
        fetchCompoundStrategies(),
      ])
      setCatalog(mergeBacktestCatalog(catalogPayload, algorithmsPayload))
      setJobs(Array.isArray(jobsPayload) ? jobsPayload : [])
      setStrategies(Array.isArray(strategiesPayload) ? strategiesPayload : [])
    } catch (loadError) {
      const message = loadError.message || 'No se pudo cargar la estadistica compuesta.'
      setError(message)
      pushToast?.(message, 'error')
    } finally {
      setLoading(false)
    }
  }

  function handleStrategySearchSelect(strategySlug) {
    setSelectedStrategySlug(strategySlug)
    setStrategySearchOpen(false)
    setSelectedTemporalityIds([])
    setDefaultedStrategySlug('')
  }

  function handleToggleTemporality(temporalityId) {
    setSelectedTemporalityIds((current) => (
      current.includes(temporalityId)
        ? current.filter((item) => item !== temporalityId)
        : [...current, temporalityId]
    ))
  }

  async function handleCreateNew() {
    const nextName = buildNextCompoundStrategyName(strategies)
    const fallbackIds = allTemporalityCards.filter((item) => item.isSelectable).slice(0, 4).map((item) => item.id)
    const algorithmSlugs = selectedTemporalityIds.length ? selectedTemporalityIds : fallbackIds

    try {
      const created = await createCompoundStrategy({
        name: nextName,
        description: '',
        algorithm_slugs: algorithmSlugs,
      })
      setStrategies((current) => [...current, created])
      setSelectedStrategySlug(created.slug)
      setSelectedTemporalityIds(created.algorithm_slugs || [])
      setDefaultedStrategySlug(created.slug)
      setStrategySearchQuery(created.name || created.slug || nextName)
      pushToast?.(`Se creo ${created.name || nextName}.`, 'success')
    } catch (createError) {
      const message = createError.message || 'No se pudo crear la estrategia compuesta.'
      pushToast?.(message, 'error')
    }
  }

  async function handleSaveStrategy() {
    if (!selectedStrategyOption || !selectedStrategySlug) {
      return
    }

    setSavingStrategy(true)
    try {
      const updated = await updateCompoundStrategy(selectedStrategySlug, {
        name: selectedStrategyOption.name || selectedStrategyOption.label || selectedStrategySlug,
        description: selectedStrategyOption.description || '',
        algorithm_slugs: selectedTemporalityIds,
      })

      setStrategies((current) => current.map((strategy) => (
        strategy.slug === updated.slug ? updated : strategy
      )))
      pushToast?.(`Se guardo ${updated.name || selectedStrategyOption.label || 'la estrategia compuesta'}.`, 'success')
    } catch (saveError) {
      const message = saveError.message || 'No se pudo guardar la estrategia compuesta.'
      pushToast?.(message, 'error')
    } finally {
      setSavingStrategy(false)
    }
  }

  return (
    <section className="panel compound-seasonality-panel loading-surface">
      {loading ? <LoadingWheelOverlay label="Buscando informacion compuesta..." /> : null}
      {error ? <p className="runtime-error is-visible">{error}</p> : null}

      <section className="strategy-report-panel compound-seasonality-toolbar-panel">
        <div className="compound-seasonality-toolbar-head">
          <div>
            <h1>Estrategias Compuestas</h1>
          </div>

          <div className="compound-seasonality-toolbar-actions">
            <label className="chart-control select-control backtesting-header-select seasonals-mono-grid-search compound-strategy-search">
              <div className={`asset-search-combobox ${strategySearchOpen ? 'is-open' : ''}`}>
                <div className="asset-search-field-shell">
                  <input
                    type="text"
                    value={strategySearchQuery}
                    onFocus={() => setStrategySearchOpen(true)}
                    onBlur={() => window.setTimeout(() => setStrategySearchOpen(false), 120)}
                    onChange={(event) => {
                      setStrategySearchQuery(event.target.value)
                      setStrategySearchOpen(true)
                    }}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' && filteredStrategyOptions.length) {
                        event.preventDefault()
                        handleStrategySearchSelect(filteredStrategyOptions[0].slug)
                      }
                      if (event.key === 'Escape') {
                        setStrategySearchOpen(false)
                        setStrategySearchQuery(selectedStrategyOption?.label || '')
                      }
                    }}
                    placeholder="Lista de estrategias guardadas"
                    disabled={loading || !strategyOptions.length}
                    aria-label="Buscar estrategias compuestas guardadas"
                    autoComplete="off"
                  />
                </div>

                {strategySearchOpen ? (
                  <div className="asset-search-results" role="listbox" aria-label="Resultados de estrategias compuestas">
                    {filteredStrategyOptions.slice(0, 8).map((strategy) => (
                      <button
                        key={strategy.slug}
                        type="button"
                        className={`asset-search-option ${strategy.slug === selectedStrategySlug ? 'active' : ''}`}
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => handleStrategySearchSelect(strategy.slug)}
                      >
                        <strong>{strategy.name}</strong>
                        <span>{`${(strategy.algorithm_slugs || []).length} temporalidades`}</span>
                      </button>
                    ))}
                    {!filteredStrategyOptions.length ? <p className="asset-search-empty">No hay estrategias para esa busqueda.</p> : null}
                  </div>
                ) : null}
              </div>
            </label>

            <button
              className="ghost-button compound-mini-button"
              type="button"
              onClick={handleSaveStrategy}
              disabled={!selectedStrategyOption || !hasUnsavedStrategyChanges || savingStrategy}
            >
              {savingStrategy ? 'Guardando...' : 'Guardar'}
            </button>

            <button className="ghost-button compound-mini-button" type="button" onClick={handleCreateNew}>
              Nuevo
            </button>
          </div>
        </div>
      </section>

      <div className="compound-seasonality-layout">
        <section className="strategy-report-panel compound-seasonality-picker-panel">
          <div className="panel-header compact compound-picker-header">
            <div className="compound-picker-heading">
              <h2>Temporalidades</h2>
              {selectedCalendarDay ? (
                <button type="button" className="badge info compound-date-filter-badge" onClick={() => setSelectedCalendarDay(null)}>
                  Fecha {formatDayOfYear(selectedCalendarDay)} ×
                </button>
              ) : null}
            </div>
            <div className="compound-picker-filters">
              <label className="compound-asset-search">
                <span>Activo</span>
                <input
                  type="search"
                  value={assetSearchQuery}
                  onChange={(event) => setAssetSearchQuery(event.target.value)}
                  placeholder="Buscar activo"
                  aria-label="Buscar temporalidades por activo"
                />
              </label>

              <div className="compound-filter-group">
                <button type="button" className={`ghost-button compound-filter-chip ${sourceFilter === 'all' ? 'active' : ''}`} onClick={() => setSourceFilter('all')}>
                  Todas
                </button>
                <button type="button" className={`ghost-button compound-filter-chip ${sourceFilter === 'yahoo' ? 'active' : ''}`} onClick={() => setSourceFilter('yahoo')}>
                  Yahoo
                </button>
                <button type="button" className={`ghost-button compound-filter-chip ${sourceFilter === 'binance' ? 'active' : ''}`} onClick={() => setSourceFilter('binance')}>
                  Binance
                </button>
              </div>

              <label className="compound-tag-filter">
                <span>Tag</span>
                <select value={tagFilter} onChange={(event) => setTagFilter(event.target.value)}>
                  <option value="all">Todos los tags</option>
                  {tagOptions.map((tag) => (
                    <option key={tag} value={tag.toLowerCase()}>{tag}</option>
                  ))}
                </select>
              </label>

              <label className="checkbox-row compact-checkbox-row compound-overlap-filter">
                <input
                  type="checkbox"
                  checked={overlapFilterEnabled}
                  onChange={(event) => setOverlapFilterEnabled(event.target.checked)}
                />
                <span>Filtrar solape</span>
              </label>
            </div>
          </div>

          <div className="compound-picker-stack">
            <section className="compound-picker-section">
              <div className="compound-temporality-list is-available">
                {availableTemporalities.map((temporality) => (
                  <TemporalityCard
                    key={temporality.id}
                    temporality={temporality}
                    selected={false}
                    onClick={() => temporality.isSelectable && handleToggleTemporality(temporality.id)}
                    actionLabel="Agregar"
                    disabled={!temporality.isSelectable}
                  />
                ))}

                {!availableTemporalities.length && !loading ? <p className="empty-copy">No hay temporalidades disponibles para esos filtros.</p> : null}
              </div>
            </section>

            <section className="compound-picker-section">
              <div className="compound-block-header compound-picker-section-header">
                <div>
                  <h3>Temporalidades seleccionadas</h3>
                  <span>{selectedCalendarDay && filteredSelectedTemporalities.length ? `${visibleSelectedTemporalities.length} de ${selectedTemporalities.length} en cartera` : `${selectedTemporalities.length} en cartera`}</span>
                </div>
              </div>

              <div className="compound-temporality-list is-selected">
                {visibleSelectedTemporalities.map((temporality) => (
                  <TemporalityCard
                    key={temporality.id}
                    temporality={temporality}
                    selected
                    onClick={() => handleToggleTemporality(temporality.id)}
                    actionLabel="Quitar"
                  />
                ))}

                {!selectedTemporalities.length ? <p className="empty-copy">Selecciona temporalidades arriba para incorporarlas al compuesto.</p> : null}
              </div>
            </section>
          </div>
        </section>

        <section className="strategy-report-panel compound-seasonality-summary-panel">
          <div className="compound-metrics-grid">
            <MetricTile label="Cobertura" value={formatSignedPercent(compoundSummary.coveragePct, 1, false)} tone="info" />
            <MetricTile label="Retorno compuesto" value={formatSignedPercent(compoundSummary.compoundedReturnPct)} tone={compoundSummary.compoundedReturnPct >= 0 ? 'profit' : 'loss'} />
            <MetricTile label="Capital final" value={`${compoundSummary.capitalMultiple.toFixed(2)}x`} tone="neutral" />
            <MetricTile label="Operaciones" value={String(compoundSummary.totalTrades)} tone="neutral" />
            <MetricTile label="Huecos" value={`${compoundSummary.uncoveredDays} dias`} tone={compoundSummary.uncoveredDays ? 'loss' : 'profit'} />
            <MetricTile label="Solapes" value={`${compoundSummary.overlapDays} dias`} tone={compoundSummary.overlapDays ? 'amber' : 'profit'} />
          </div>

          <section className="compound-coverage-panel">
            <div className="compound-block-header">
              <h3>Cobertura del calendario</h3>
              <span>{selectedTemporalities.length ? `${selectedTemporalities.length} temporalidades en juego` : 'Sin seleccion'}</span>
            </div>

            <CompoundCapitalChart
              timeline={compoundSummary.capitalTimeline}
              tradeCount={compoundSummary.capitalTimelineTradeCount}
              finalCapital={compoundSummary.capitalMultiple}
              selectedDayOfYear={selectedCalendarDay}
              onDaySelect={setSelectedCalendarDay}
              compact
            />

            {compoundSummary.gapLabels.length ? (
              <div className="compound-gap-list">
                {compoundSummary.gapLabels.map((label) => (
                  <span key={label} className="badge neutral">Hueco {label}</span>
                ))}
              </div>
            ) : (
              <div className="compound-gap-list">
                <span className="badge success">Sin huecos</span>
              </div>
            )}

            {compoundSummary.overlapLabels.length ? (
              <div className="compound-gap-list">
                {compoundSummary.overlapLabels.map((label) => (
                  <span key={label} className="badge danger">Solape {label}</span>
                ))}
              </div>
            ) : null}
          </section>

          <div className="compound-detail-grid is-single-column">
            <section className="compound-detail-panel compound-trades-panel">
              <div className="compound-block-header">
                <h3>Operaciones promedio consideradas</h3>
                <span>{compoundSummary.totalTrades} operaciones</span>
              </div>
              <div className="compound-trade-list">
                {compoundSummary.latestTrades.map((trade) => (
                  <article key={trade.id} className="compound-trade-item">
                    <div className="signal-row">
                      <strong>{trade.temporalityName}</strong>
                      <span className={`badge ${trade.returnPct >= 0 ? 'success' : 'danger'}`}>{formatSignedPercent(trade.returnPct)}</span>
                    </div>
                    <p>{trade.periodLabel}</p>
                    <small>{trade.timestampLabel}</small>
                  </article>
                ))}
                {!compoundSummary.latestTrades.length ? <p className="empty-copy">Selecciona temporalidades con jobs completos para ver el compuesto promedio por temporalidad.</p> : null}
              </div>
            </section>

            <section className="compound-detail-panel compound-overlap-panel">
              <div className="compound-block-header">
                <h3>Gestion de solapamientos</h3>
                <span>{compoundSummary.overlapPairs.length ? `${compoundSummary.overlapPairs.length} casos detectados` : 'Sin solapes activos'}</span>
              </div>

              <div className="compound-overlap-list">
                {compoundSummary.overlapPairs.map((pair) => (
                  <article key={pair.id} className="compound-overlap-item">
                    <div className="compound-overlap-head">
                      <strong>{pair.first.assetLabel} - {pair.first.name}</strong>
                      <span>vs</span>
                      <strong>{pair.second.assetLabel} - {pair.second.name}</strong>
                    </div>
                    <p>Solape detectado: {pair.overlapLabel}</p>

                    <div className="compound-overlap-options" role="radiogroup" aria-label={`Resolver solape ${pair.first.name} con ${pair.second.name}`}>
                      <label className={`compound-overlap-choice ${pair.resolution === 'keep-first-exit' ? 'active' : ''}`}>
                        <input
                          type="radio"
                          name={`overlap-${pair.id}`}
                          value="keep-first-exit"
                          checked={pair.resolution === 'keep-first-exit'}
                          onChange={() => setOverlapResolutions((current) => ({ ...current, [pair.id]: 'keep-first-exit' }))}
                        />
                        <span>Conservar salida del primero ({formatMonthDay(pair.first.period.end)}) y correr entrada del segundo</span>
                      </label>

                      <label className={`compound-overlap-choice ${pair.resolution === 'keep-second-entry' ? 'active' : ''}`}>
                        <input
                          type="radio"
                          name={`overlap-${pair.id}`}
                          value="keep-second-entry"
                          checked={pair.resolution === 'keep-second-entry'}
                          onChange={() => setOverlapResolutions((current) => ({ ...current, [pair.id]: 'keep-second-entry' }))}
                        />
                        <span>Conservar entrada del segundo ({formatMonthDay(pair.second.period.start)}) y recortar salida del primero</span>
                      </label>
                    </div>

                    <small>{pair.resolutionLabel}</small>
                  </article>
                ))}

                {!compoundSummary.overlapPairs.length ? <p className="empty-copy">No hay temporalidades superpuestas. Si aparece un cruce, vas a poder priorizar la salida del primero o la entrada del segundo.</p> : null}
              </div>
            </section>
          </div>

          {compoundSummary.overlappingTrades ? (
            <div className="form-actions">
              <span className="badge danger">Hay {compoundSummary.overlappingTrades} temporalidades que todavia se superponen en calendario.</span>
            </div>
          ) : null}
        </section>
      </div>
    </section>
  )
}

function MetricTile({ label, value, tone = 'neutral' }) {
  return (
    <article className={`compound-metric-tile is-${tone}`}>
      <span>{label}</span>
      <strong>{value}</strong>
    </article>
  )
}

function TemporalityCard({ temporality, selected = false, onClick, actionLabel, disabled = false }) {
  const sourceLabel = temporality.sourceKind === 'yahoo' ? 'Yahoo' : 'Binance'
  const performanceLabel = Number.isFinite(temporality.averageReturnPct)
    ? `${formatSignedPercent(temporality.averageReturnPct, 2)} promedio`
    : 'Sin job terminado'
  const periodDayCount = resolvePeriodDayCount(temporality.period)
  const periodLabel = temporality.period
    ? `${formatMonthDay(temporality.period.start)} -> ${formatMonthDay(temporality.period.end)} · ${periodDayCount} ${periodDayCount === 1 ? 'dia' : 'dias'}`
    : 'Sin rango calendario'

  return (
    <button
      type="button"
      className={`compound-temporality-card ${selected ? 'active' : ''}`}
      onClick={onClick}
      disabled={disabled}
    >
      <div className="compound-temporality-card-head">
        <div className="compound-temporality-card-title is-compact">
          <strong>{temporality.assetLabel || 'Activo sin dataset'}</strong>
          <span>{temporality.name}</span>
          <span className={Number.isFinite(temporality.averageReturnPct) ? 'is-profit' : ''}>{performanceLabel}</span>
          <span>{sourceLabel}</span>
        </div>
        <span className="compound-temporality-action">/ {actionLabel}</span>
      </div>

      <div className="compound-temporality-card-meta is-range">
        <span>{periodLabel}</span>
        {temporality.hasSelectionOverlap ? <span className="badge amber compound-overlap-badge">Solapamiento</span> : null}
      </div>

      {temporality.assetTags.length ? (
        <div className="compound-card-tags is-compact">
          {temporality.assetTags.slice(0, 4).map((tag) => (
            <span key={tag} className="badge neutral">{tag}</span>
          ))}
        </div>
      ) : null}
    </button>
  )
}

function CompoundCapitalChart({ timeline = [], tradeCount = 0, finalCapital = 1, selectedDayOfYear = null, onDaySelect = null, compact = false }) {
  const [hoveredDayOfYear, setHoveredDayOfYear] = useState(null)
  const chartTimeline = timeline.length >= 2
    ? timeline
    : [
        { id: 'capital-start', kind: 'anchor', progress: 0, capitalMultiple: 1 },
        { id: 'capital-end', kind: 'anchor', progress: 1, capitalMultiple: 1 },
      ]

  const width = 960
  const height = 236
  const padding = { top: 18, right: 58, bottom: 30, left: 14 }
  const plotWidth = width - padding.left - padding.right
  const plotHeight = height - padding.top - padding.bottom
  const values = chartTimeline.map((point) => point.capitalMultiple)
  const minValue = Math.min(1, ...values)
  const maxValue = Math.max(1, ...values)
  const range = maxValue - minValue || Math.max(maxValue * 0.05, 0.05)
  const domainMin = minValue - range * 0.08
  const domainMax = maxValue + range * 0.12
  const domainSpan = domainMax - domainMin || 1

  const projectedPoints = chartTimeline.map((point) => {
    const x = padding.left + point.progress * plotWidth
    const normalizedY = (point.capitalMultiple - domainMin) / domainSpan
    const y = padding.top + (1 - normalizedY) * plotHeight
    return {
      ...point,
      x,
      y,
    }
  })

  const linePath = buildLinePath(projectedPoints)
  const firstPoint = projectedPoints[0]
  const lastPoint = projectedPoints[projectedPoints.length - 1]
  const areaPath = `${linePath} L ${lastPoint.x.toFixed(2)} ${(height - padding.bottom).toFixed(2)} L ${firstPoint.x.toFixed(2)} ${(height - padding.bottom).toFixed(2)} Z`
  const tickMonths = compact ? [1, 3, 5, 7, 9, 11] : [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]
  const monthTicks = tickMonths.map((monthNumber) => {
    const progress = (toDayOfYear({ month: monthNumber, day: 1 }) - 1) / DAYS_IN_YEAR
    return {
      label: MONTH_LABELS[monthNumber - 1],
      x: padding.left + progress * plotWidth,
    }
  })
  const tradePoints = projectedPoints.filter((point) => point.kind === 'entry' || point.kind === 'exit')
  const selectedMarkerX = selectedDayOfYear
    ? padding.left + (((selectedDayOfYear - 1) / DAYS_IN_YEAR) * plotWidth)
    : null
  const hoveredMarkerX = hoveredDayOfYear
    ? padding.left + (((hoveredDayOfYear - 1) / DAYS_IN_YEAR) * plotWidth)
    : null
  const hoveredCurvePoint = hoveredMarkerX
    ? projectedPoints.reduce((closest, point) => {
        if (!closest) {
          return point
        }
        return Math.abs(point.x - hoveredMarkerX) < Math.abs(closest.x - hoveredMarkerX) ? point : closest
      }, null)
    : null
  const yTicks = [0, 0.33, 0.66, 1].map((step) => {
    const value = domainMin + domainSpan * step
    const normalizedY = (value - domainMin) / domainSpan
    return {
      value,
      y: padding.top + (1 - normalizedY) * plotHeight,
    }
  })

  function resolveDayFromPointer(event) {
    const bounds = event.currentTarget.getBoundingClientRect()
    if (!bounds.width) {
      return null
    }

    const relativeX = Math.max(0, Math.min(bounds.width, event.clientX - bounds.left))
    const svgX = (relativeX / bounds.width) * width
    const clampedX = Math.max(padding.left, Math.min(padding.left + plotWidth, svgX))
    const ratio = (clampedX - padding.left) / plotWidth
    return Math.max(1, Math.min(DAYS_IN_YEAR, Math.round(ratio * DAYS_IN_YEAR) + 1))
  }

  function handleChartClick(event) {
    if (typeof onDaySelect !== 'function') {
      return
    }

    const day = resolveDayFromPointer(event)
    if (!day) {
      return
    }

    onDaySelect(day === selectedDayOfYear ? null : day)
  }

  function handleChartMove(event) {
    const day = resolveDayFromPointer(event)
    setHoveredDayOfYear(day)
  }

  return (
    <div className={`compound-capital-chart ${compact ? 'is-compact' : ''}`}>
      <div className="compound-capital-chart-meta">
        <span>{hoveredDayOfYear ? `Cursor en ${formatDayOfYear(hoveredDayOfYear)}.` : selectedDayOfYear ? `Fecha activa ${formatDayOfYear(selectedDayOfYear)}. Click en otra fecha del grafico para refiltrar temporalidades.` : tradeCount ? 'Cada operacion muestra entrada, recorrido promedio y salida dentro del calendario anual.' : 'Base anual visible. La curva crece al seleccionar temporalidades con resultados completos.'}</span>
        <strong className={finalCapital >= 1 ? 'is-profit' : 'is-loss'}>{finalCapital.toFixed(2)}x final</strong>
      </div>

      <div className="compound-capital-chart-shell">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="compound-capital-svg is-interactive"
          role="img"
          aria-label="Grafico anual de capital compuesto con entrada y salida por operacion"
          onClick={handleChartClick}
          onMouseMove={handleChartMove}
          onMouseLeave={() => setHoveredDayOfYear(null)}
        >
          <defs>
            <pattern id="compoundGridPattern" width="48" height="48" patternUnits="userSpaceOnUse">
              <path d="M 48 0 L 0 0 0 48" fill="none" className="compound-capital-grid-pattern" />
            </pattern>
          </defs>

          <rect x={padding.left} y={padding.top} width={plotWidth} height={plotHeight} className="compound-capital-grid-surface" />
          <rect x={padding.left} y={padding.top} width={plotWidth} height={plotHeight} fill="url(#compoundGridPattern)" />
          <rect x={padding.left + plotWidth} y={padding.top} width={padding.right} height={plotHeight} className="compound-capital-axis-band" />

          <text x={width / 2} y={padding.top + plotHeight / 2} textAnchor="middle" className="compound-capital-watermark">SimpleSeasonal</text>

          {yTicks.map((tick) => (
            <g key={tick.value.toFixed(4)}>
              <line x1={padding.left} y1={tick.y} x2={padding.left + plotWidth} y2={tick.y} className="compound-capital-h-grid-line" />
              <text x={width - 6} y={tick.y + 4} textAnchor="end" className="compound-capital-y-label">{formatCapitalMultiple(tick.value)}</text>
            </g>
          ))}

          <line x1={padding.left + plotWidth} y1={padding.top} x2={padding.left + plotWidth} y2={height - padding.bottom} className="compound-capital-axis-border" />

          {monthTicks.map((tick) => (
            <g key={tick.label}>
              <line x1={tick.x} y1={padding.top} x2={tick.x} y2={height - padding.bottom} className="compound-capital-grid-line" />
              <text x={tick.x} y={height - 8} textAnchor={tick.label === 'DIC' ? 'end' : 'start'} className="compound-capital-axis-label">{tick.label}</text>
            </g>
          ))}

          {hoveredMarkerX ? (
            <g>
              <line x1={hoveredMarkerX} y1={padding.top} x2={hoveredMarkerX} y2={height - padding.bottom} className="compound-capital-hover-line" />
              {hoveredCurvePoint ? (
                <>
                  <line x1={padding.left} y1={hoveredCurvePoint.y} x2={padding.left + plotWidth} y2={hoveredCurvePoint.y} className="compound-capital-hover-h-line" />
                  <circle cx={hoveredCurvePoint.x} cy={hoveredCurvePoint.y} r="4.2" className="compound-capital-hover-dot" />
                  <g transform={`translate(${padding.left + plotWidth + 4}, ${Math.max(padding.top + 12, Math.min(hoveredCurvePoint.y - 10, height - padding.bottom - 24))})`}>
                    <rect width="50" height="20" rx="3" className="compound-capital-hover-value-tag" />
                    <text x="25" y="13.5" textAnchor="middle" className="compound-capital-hover-value-text">{formatCapitalMultiple(hoveredCurvePoint.capitalMultiple)}</text>
                  </g>
                  <g transform={`translate(${Math.max(padding.left + 8, Math.min(hoveredMarkerX - 34, padding.left + plotWidth - 68))}, ${height - padding.bottom + 6})`}>
                    <rect width="68" height="20" rx="3" className="compound-capital-hover-date-tag" />
                    <text x="34" y="13.5" textAnchor="middle" className="compound-capital-hover-date-text">{formatDayOfYear(hoveredDayOfYear)}</text>
                  </g>
                </>
              ) : null}
            </g>
          ) : null}

          {selectedMarkerX ? (
            <g>
              <line x1={selectedMarkerX} y1={padding.top} x2={selectedMarkerX} y2={height - padding.bottom} className="compound-capital-selected-line" />
              <g transform={`translate(${Math.max(padding.left + 10, Math.min(selectedMarkerX - 34, width - 96))}, ${padding.top + 8})`}>
                <rect width="68" height="22" rx="4" className="compound-capital-selected-tag" />
                <text x="34" y="15" textAnchor="middle" className="compound-capital-selected-tag-text">{formatDayOfYear(selectedDayOfYear)}</text>
              </g>
            </g>
          ) : null}

          <path d={areaPath} className="compound-capital-area" />
          <path d={linePath} className="compound-capital-line" />

          {tradePoints.map((point) => (
            <circle
              key={point.id}
              cx={point.x}
              cy={point.y}
              r={point.kind === 'entry' ? '3.2' : '3.8'}
              className={`compound-capital-dot ${point.kind === 'entry' ? 'is-entry' : 'is-exit'} ${point.returnPct >= 0 ? 'is-profit' : 'is-loss'}`}
            >
              <title>{`${point.temporalityName} · ${point.kind === 'entry' ? 'Entrada' : 'Salida'} · ${point.dateLabel} · ${formatSignedPercent(point.returnPct, 2)} · ${formatCapitalMultiple(point.capitalMultiple)}`}</title>
            </circle>
          ))}
        </svg>
      </div>

      <div className="compound-capital-footer">
        <span>Base 1.00x</span>
        <span>{tradeCount} operaciones promedio</span>
      </div>

      {!tradeCount ? <p className="empty-copy compound-capital-empty">Selecciona temporalidades con jobs completos para ver como aumenta el capital con una operacion promedio por temporalidad.</p> : null}
    </div>
  )
}

function SearchGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className="refresh-icon">
      <circle cx="11" cy="11" r="6.5" fill="none" stroke="currentColor" strokeWidth="2" />
      <path d="M16 16l4 4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  )
}

function buildCompoundSummary(selectedTemporalities, overlapPairs = [], overlapResolutions = {}) {
  const coverageCounts = Array.from({ length: DAYS_IN_YEAR + 1 }, () => 0)
  const averagedOperations = buildAdjustedOperations(selectedTemporalities, overlapPairs, overlapResolutions)

  averagedOperations.forEach((operation) => {
    expandPeriodToDays(operation.effectivePeriod).forEach((day) => {
      coverageCounts[day] += 1
    })
  })

  averagedOperations.sort((left, right) => toTimestamp(left.entryTimestamp) - toTimestamp(right.entryTimestamp))

  let capital = 1
  averagedOperations.forEach((operation) => {
    capital *= 1 + (operation.returnPct / 100)
  })

  const coverageDays = coverageCounts.slice(1).filter((count) => count > 0).length
  const overlapDays = coverageCounts.slice(1).filter((count) => count > 1).length
  const uncoveredDays = DAYS_IN_YEAR - coverageDays
  const capitalTimeline = buildCapitalTimeline(averagedOperations)

  return {
    totalTrades: averagedOperations.length,
    compoundedReturnPct: (capital - 1) * 100,
    capitalMultiple: capital,
    coveragePct: (coverageDays / DAYS_IN_YEAR) * 100,
    overlapDays,
    uncoveredDays,
    monthCoverage: buildMonthCoverage(coverageCounts),
    capitalTimeline,
    capitalTimelineTradeCount: capitalTimeline.filter((point) => point.kind === 'exit').length,
    gapLabels: describeDayRanges(coverageCounts, (count) => count === 0),
    overlapLabels: describeDayRanges(coverageCounts, (count) => count > 1),
    latestTrades: averagedOperations.slice(-8).reverse(),
    overlappingTrades: countOverlappingTrades(averagedOperations),
    overlapPairs: overlapPairs.map((pair) => ({
      ...pair,
      resolution: overlapResolutions[pair.id] || 'keep-first-exit',
      resolutionLabel: describeOverlapResolution(pair, overlapResolutions[pair.id] || 'keep-first-exit'),
    })),
  }
}

function buildAdjustedOperations(selectedTemporalities, overlapPairs, overlapResolutions) {
  const operations = selectedTemporalities
    .filter((temporality) => temporality.period && Number.isFinite(temporality.averageReturnPct))
    .map((temporality) => ({
      id: `${temporality.id}-average`,
      temporalityId: temporality.id,
      temporalityName: temporality.name,
      assetLabel: temporality.assetLabel,
      returnPct: temporality.averageReturnPct,
      tradeCount: temporality.tradeCount,
      effectivePeriod: clonePeriod(temporality.period),
      visualizationCandles: temporality.visualizationCandles,
      entryTimestamp: buildReferenceIsoFromMonthDay(temporality.period.start),
      exitTimestamp: buildReferenceIsoFromMonthDay(temporality.period.end, true),
      periodLabel: `${formatMonthDay(temporality.period.start)} -> ${formatMonthDay(temporality.period.end)}`,
      timestampLabel: `${temporality.tradeCount} trades · promedio ${formatSignedPercent(temporality.averageReturnPct, 2)}`,
    }))

  const operationMap = new Map(operations.map((operation) => [operation.temporalityId, operation]))

  overlapPairs.forEach((pair) => {
    const first = operationMap.get(pair.first.id)
    const second = operationMap.get(pair.second.id)
    if (!first || !second || !first.effectivePeriod || !second.effectivePeriod) {
      return
    }

    const firstBounds = getLinearPeriodBounds(first.effectivePeriod)
    const secondBounds = getLinearPeriodBounds(second.effectivePeriod)
    if (!firstBounds || !secondBounds || secondBounds.startDay > firstBounds.endDay) {
      return
    }

    const resolution = overlapResolutions[pair.id] || 'keep-first-exit'
    if (resolution === 'keep-second-entry') {
      const nextEnd = secondBounds.startDay - 1
      if (nextEnd >= firstBounds.startDay) {
        first.effectivePeriod = {
          start: cloneMonthDay(first.effectivePeriod.start),
          end: dayOfYearToMonthDay(nextEnd),
        }
      }
    } else {
      const nextStart = firstBounds.endDay + 1
      if (nextStart <= secondBounds.endDay) {
        second.effectivePeriod = {
          start: dayOfYearToMonthDay(nextStart),
          end: cloneMonthDay(second.effectivePeriod.end),
        }
      }
    }
  })

  operations.forEach((operation) => {
    operation.entryTimestamp = buildReferenceIsoFromMonthDay(operation.effectivePeriod?.start)
    operation.exitTimestamp = buildReferenceIsoFromMonthDay(operation.effectivePeriod?.end, true)
    operation.periodLabel = operation.effectivePeriod
      ? `${formatMonthDay(operation.effectivePeriod.start)} -> ${formatMonthDay(operation.effectivePeriod.end)}`
      : 'Sin rango calendario'
  })

  return operations
}

function buildOverlapPairs(selectedTemporalities) {
  const ordered = selectedTemporalities
    .filter((temporality) => getLinearPeriodBounds(temporality.period))
    .sort((left, right) => {
      const leftStart = getLinearPeriodBounds(left.period)?.startDay || Number.MAX_SAFE_INTEGER
      const rightStart = getLinearPeriodBounds(right.period)?.startDay || Number.MAX_SAFE_INTEGER
      return leftStart - rightStart
    })

  const pairs = []
  for (let index = 0; index < ordered.length - 1; index += 1) {
    const first = ordered[index]
    const second = ordered[index + 1]
    const firstBounds = getLinearPeriodBounds(first.period)
    const secondBounds = getLinearPeriodBounds(second.period)
    if (!firstBounds || !secondBounds || secondBounds.startDay > firstBounds.endDay) {
      continue
    }

    pairs.push({
      id: `${first.id}__${second.id}`,
      first,
      second,
      overlapLabel: `${formatDayOfYear(secondBounds.startDay)} -> ${formatDayOfYear(Math.min(firstBounds.endDay, secondBounds.endDay))}`,
    })
  }

  return pairs
}

function getLinearPeriodBounds(period) {
  if (!period) {
    return null
  }

  const startDay = toDayOfYear(period.start)
  const endDay = toDayOfYear(period.end)
  if (!startDay || !endDay || endDay < startDay) {
    return null
  }

  return { startDay, endDay }
}

function dayOfYearToMonthDay(dayOfYear) {
  const date = new Date(Date.UTC(REFERENCE_YEAR, 0, dayOfYear))
  return {
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
  }
}

function cloneMonthDay(value) {
  return value ? { month: Number(value.month), day: Number(value.day) } : null
}

function clonePeriod(period) {
  if (!period) {
    return null
  }

  return {
    start: cloneMonthDay(period.start),
    end: cloneMonthDay(period.end),
  }
}

function describeOverlapResolution(pair, resolution) {
  if (resolution === 'keep-second-entry') {
    return `Se conserva la entrada de ${pair.second.assetLabel} y se recorta la salida de ${pair.first.assetLabel}.`
  }
  return `Se conserva la salida de ${pair.first.assetLabel} y se desplaza la entrada de ${pair.second.assetLabel}.`
}

function buildMonthCoverage(coverageCounts) {
  return MONTH_LABELS.map((label, monthIndex) => {
    const totalDays = new Date(Date.UTC(REFERENCE_YEAR, monthIndex + 1, 0)).getUTCDate()
    let coveredDays = 0
    let overlapDays = 0

    for (let day = 1; day <= totalDays; day += 1) {
      const dayOfYear = toDayOfYear({ month: monthIndex + 1, day })
      const value = coverageCounts[dayOfYear]
      if (value > 0) {
        coveredDays += 1
      }
      if (value > 1) {
        overlapDays += 1
      }
    }

    let tone = 'empty'
    if (overlapDays) {
      tone = 'overlap'
    } else if (coveredDays === totalDays) {
      tone = 'full'
    } else if (coveredDays > 0) {
      tone = 'partial'
    }

    return {
      label,
      tone,
      coveredDays,
      totalDays,
    }
  })
}

function countOverlappingTrades(trades) {
  let overlaps = 0
  let furthestExit = 0

  trades.forEach((trade) => {
    const entry = toTimestamp(trade.entryTimestamp)
    const exit = toTimestamp(trade.exitTimestamp)
    if (entry < furthestExit) {
      overlaps += 1
    }
    furthestExit = Math.max(furthestExit, exit)
  })

  return overlaps
}

function compoundTrades(trades) {
  return trades.reduce((capital, trade) => capital * (1 + (Number(trade.returnPct) / 100)), 1) * 100 - 100
}

function buildLinePath(points) {
  if (!Array.isArray(points) || !points.length) {
    return ''
  }

  let path = `M ${points[0].x.toFixed(2)} ${points[0].y.toFixed(2)}`
  for (let index = 1; index < points.length; index += 1) {
    const current = points[index]
    path += ` L ${current.x.toFixed(2)} ${current.y.toFixed(2)}`
  }
  return path
}

function buildCapitalTimeline(trades) {
  if (!Array.isArray(trades) || !trades.length) {
    return []
  }

  const normalizedTrades = trades
    .map((trade, index) => ({
      ...trade,
      normalizedEntryTimestamp: toReferenceTimestamp(trade.entryTimestamp),
      normalizedTimestamp: toReferenceTimestamp(trade.exitTimestamp || trade.entryTimestamp),
      originalTimestamp: toTimestamp(trade.exitTimestamp || trade.entryTimestamp),
      originalIndex: index,
    }))
    .filter((trade) => Number.isFinite(trade.normalizedTimestamp) && trade.normalizedTimestamp > 0 && Number.isFinite(trade.normalizedEntryTimestamp) && trade.normalizedEntryTimestamp > 0)
    .sort((left, right) => (
      left.normalizedEntryTimestamp - right.normalizedEntryTimestamp
      || left.originalTimestamp - right.originalTimestamp
      || left.originalIndex - right.originalIndex
    ))

  if (!normalizedTrades.length) {
    return []
  }

  let capitalMultiple = 1
  const timeline = [
    {
      id: 'capital-start',
      kind: 'anchor',
      progress: 0,
      capitalMultiple,
    },
  ]

  normalizedTrades.forEach((trade, index) => {
    const entryProgress = toYearProgress(trade.normalizedEntryTimestamp, index)
    const exitProgress = toYearProgress(trade.normalizedTimestamp, index + 1)
    const points = buildOperationCurvePoints(trade, capitalMultiple, entryProgress, exitProgress)
    timeline.push(...points)
    capitalMultiple = points[points.length - 1]?.capitalMultiple || capitalMultiple
  })

  timeline.push({
    id: 'capital-end',
    kind: 'anchor',
    progress: 1,
    capitalMultiple,
  })

  return timeline
}

function buildOperationCurvePoints(trade, capitalBase, entryProgress, exitProgress) {
  const targetFactor = 1 + (Number(trade.returnPct) / 100)
  const shapePoints = buildOperationShapeSeries(trade.visualizationCandles, trade.effectivePeriod, targetFactor)

  const points = [
    {
      id: `${trade.id}-entry`,
      kind: 'entry',
      progress: entryProgress,
      capitalMultiple: capitalBase,
      temporalityName: trade.temporalityName,
      returnPct: trade.returnPct,
      dateLabel: formatReferenceDateLabel(trade.normalizedEntryTimestamp),
    },
  ]

  if (!shapePoints.length) {
    points.push({
      id: `${trade.id}-exit`,
      kind: 'exit',
      progress: exitProgress,
      capitalMultiple: capitalBase * targetFactor,
      temporalityName: trade.temporalityName,
      returnPct: trade.returnPct,
      dateLabel: formatReferenceDateLabel(trade.normalizedTimestamp),
    })
    return points
  }

  shapePoints.forEach((point, index) => {
    points.push({
      id: `${trade.id}-curve-${index}`,
      kind: index === shapePoints.length - 1 ? 'exit' : 'shape',
      progress: entryProgress + (exitProgress - entryProgress) * point.progress,
      capitalMultiple: capitalBase * point.factor,
      temporalityName: trade.temporalityName,
      returnPct: trade.returnPct,
      dateLabel: point.dateLabel,
    })
  })

  points[points.length - 1] = {
    ...points[points.length - 1],
    kind: 'exit',
    capitalMultiple: capitalBase * targetFactor,
    dateLabel: formatReferenceDateLabel(trade.normalizedTimestamp),
  }

  return points
}

function buildOperationShapeSeries(candles, period, targetFactor) {
  const seasonalSeries = buildSeasonalAverageSeries(candles)
  const bounds = getLinearPeriodBounds(period)
  if (!seasonalSeries.length || !bounds) {
    return []
  }

  const segment = seasonalSeries
    .map((point) => ({ ...point, dayOfYear: toDayOfYear(point) }))
    .filter((point) => point.dayOfYear >= bounds.startDay && point.dayOfYear <= bounds.endDay)

  if (segment.length < 2) {
    return []
  }

  let rawFactor = 1
  const cumulative = segment.map((point) => {
    rawFactor *= 1 + Number(point.averageReturn || 0)
    return {
      dayOfYear: point.dayOfYear,
      rawFactor,
      dateLabel: formatMonthDay(point),
    }
  })

  const rawEnd = cumulative[cumulative.length - 1]?.rawFactor || 1
  const daySpan = Math.max(1, bounds.endDay - bounds.startDay)

  return cumulative.map((point, index) => {
    const rawProgress = rawEnd !== 1
      ? (point.rawFactor - 1) / (rawEnd - 1)
      : index / Math.max(1, cumulative.length - 1)

    return {
      progress: Math.max(0, Math.min(1, (point.dayOfYear - bounds.startDay) / daySpan)),
      factor: 1 + rawProgress * (targetFactor - 1),
      dateLabel: point.dateLabel,
    }
  })
}

function buildSeasonalAverageSeries(candles) {
  if (!Array.isArray(candles) || !candles.length) {
    return []
  }

  const candlesByYear = new Map()
  candles.forEach((candle) => {
    const date = new Date(candle.timestamp)
    if (Number.isNaN(date.getTime())) {
      return
    }

    const year = date.getUTCFullYear()
    const rows = candlesByYear.get(year) || []
    rows.push({
      close: Number(candle.close),
      month: date.getUTCMonth() + 1,
      day: date.getUTCDate(),
      timestamp: date.getTime(),
    })
    candlesByYear.set(year, rows)
  })

  const averageReturnsByDay = new Map()
  candlesByYear.forEach((rows) => {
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
      const bucket = averageReturnsByDay.get(key) || { month: current.month, day: current.day, total: 0, count: 0 }
      bucket.total += dailyReturn
      bucket.count += 1
      averageReturnsByDay.set(key, bucket)
    }
  })

  return buildCalendarDays().map(({ month, day }) => {
    const key = `${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
    const bucket = averageReturnsByDay.get(key)
    return {
      month,
      day,
      averageReturn: bucket && bucket.count > 0 ? bucket.total / bucket.count : 0,
    }
  })
}

function buildCalendarDays() {
  const days = []
  for (let month = 1; month <= 12; month += 1) {
    const totalDays = new Date(Date.UTC(REFERENCE_YEAR, month, 0)).getUTCDate()
    for (let day = 1; day <= totalDays; day += 1) {
      days.push({ month, day })
    }
  }
  return days
}

function resolveStrategySelectionIds(strategy, temporalityCards) {
  const availableIds = new Set(temporalityCards.map((item) => item.id))
  const persistedIds = (strategy?.algorithm_slugs || []).filter((id) => availableIds.has(id))
  if (persistedIds.length) {
    return persistedIds
  }
  const quarterIds = resolveQuarterSelectionIds(temporalityCards)
  if (quarterIds.length) {
    return quarterIds
  }
  return temporalityCards.filter((item) => item.isSelectable).slice(0, 4).map((item) => item.id)
}

function buildNextCompoundStrategyName(strategies) {
  let maxIndex = 0

  ;(strategies || []).forEach((strategy) => {
    const match = String(strategy?.name || '').match(/^Estrategia Compuesta\s+(\d+)$/i)
    if (!match) {
      return
    }
    maxIndex = Math.max(maxIndex, Number(match[1]) || 0)
  })

  return `Estrategia Compuesta ${maxIndex + 1}`
}

function resolveQuarterSelectionIds(temporalityCards) {
  const byQuarter = new Map()

  temporalityCards.forEach((item) => {
    if (!item.isSelectable) {
      return
    }
    const quarterMatch = String(item.name || '').toUpperCase().match(/MEJOR\s+PAR\s+([1-4])Q/)
    if (quarterMatch) {
      byQuarter.set(quarterMatch[1], item.id)
    }
  })

  return ['1', '2', '3', '4'].map((quarter) => byQuarter.get(quarter)).filter(Boolean)
}

function buildBestCompletedJobIndex(jobs) {
  const index = new Map()

  ;(jobs || []).forEach((job) => {
    if (job?.status !== 'completed' || !job?.result?.best_result) {
      return
    }

    buildJobLookupKeys(job).forEach((key) => {
      const current = index.get(key)
      if (!current || resolveJobProfit(job) > resolveJobProfit(current)) {
        index.set(key, job)
      }
    })
  })

  return index
}

function buildJobLookupKeys(job) {
  const keys = []
  const algorithmId = String(job?.algorithm_id || '').trim()
  const familyKey = normalizeAlgorithmFamilyKey(algorithmId)
  const datasetId = String(job?.dataset?.id || '').trim()
  const assetKey = buildAssetKey(job?.dataset || {})

  if (algorithmId) {
    keys.push(`algo:${algorithmId}`)
  }
  if (familyKey && datasetId) {
    keys.push(`family:${familyKey}:${datasetId}`)
  }
  if (familyKey && assetKey) {
    keys.push(`asset:${familyKey}:${assetKey}`)
  }

  return keys
}

function findBestCompletedJobForAlgorithm(index, algorithm) {
  const algorithmId = String(algorithm?.id || '').trim()
  const familyKey = normalizeAlgorithmFamilyKey(algorithmId)
  const datasetId = String(algorithm?.bound_dataset_id || '').trim()
  const assetKey = buildAssetKey(algorithm || {})

  return index.get(`algo:${algorithmId}`)
    || (familyKey && datasetId ? index.get(`family:${familyKey}:${datasetId}`) : null)
    || (familyKey && assetKey ? index.get(`asset:${familyKey}:${assetKey}`) : null)
    || null
}

function resolveTemporalityPeriod(algorithm, job) {
  const seasonalVisualization = resolveSeasonalVisualization(algorithm?.seasonal_visualization, job?.result?.best_result?.parameters || null)
  const start = seasonalVisualization?.entry_dates?.[0] || seasonalVisualization?.entry_window?.start || null
  const end = seasonalVisualization?.take_profit_window?.end || seasonalVisualization?.take_profit_window?.start || null

  if (!isValidMonthDay(start) || !isValidMonthDay(end)) {
    return null
  }

  return {
    start: { month: Number(start.month), day: Number(start.day) },
    end: { month: Number(end.month), day: Number(end.day) },
  }
}

function resolveJobTradePreview(job) {
  const bestResult = job?.result?.best_result || null
  if (!bestResult) {
    return []
  }
  if (Array.isArray(bestResult.test_visualization?.trades) && bestResult.test_visualization.trades.length) {
    return bestResult.test_visualization.trades
  }
  if (Array.isArray(bestResult.visualization?.trades) && bestResult.visualization.trades.length) {
    return bestResult.visualization.trades
  }
  if (Array.isArray(bestResult.train_visualization?.trades) && bestResult.train_visualization.trades.length) {
    return bestResult.train_visualization.trades
  }
  return []
}

function resolveJobVisualizationCandles(job) {
  const bestResult = job?.result?.best_result || null
  if (!bestResult) {
    return []
  }
  if (Array.isArray(bestResult.test_visualization?.candles) && bestResult.test_visualization.candles.length) {
    return bestResult.test_visualization.candles
  }
  if (Array.isArray(bestResult.visualization?.candles) && bestResult.visualization.candles.length) {
    return bestResult.visualization.candles
  }
  if (Array.isArray(bestResult.train_visualization?.candles) && bestResult.train_visualization.candles.length) {
    return bestResult.train_visualization.candles
  }
  return []
}

function isSameAlgorithmFamily(algorithm, job) {
  if (!algorithm || !job) {
    return false
  }

  const algorithmId = String(algorithm.id || '').trim()
  const jobAlgorithmId = String(job.algorithm_id || '').trim()
  if (algorithmId && jobAlgorithmId && algorithmId === jobAlgorithmId) {
    return true
  }

  const algorithmKey = normalizeAlgorithmFamilyKey(algorithmId)
  const jobKey = normalizeAlgorithmFamilyKey(jobAlgorithmId)
  if (!algorithmKey || !jobKey || algorithmKey !== jobKey) {
    return false
  }

  const algorithmDatasetId = String(algorithm.bound_dataset_id || '').trim()
  const jobDatasetId = String(job.dataset?.id || '').trim()
  if (algorithmDatasetId && jobDatasetId) {
    return algorithmDatasetId === jobDatasetId
  }

  return buildAssetKey(algorithm) === buildAssetKey(job.dataset || {})
}

function normalizeAlgorithmFamilyKey(value) {
  return String(value || '').trim().toLowerCase().replace(/-\d{14}$/, '')
}

function resolveJobProfit(job) {
  return Number(job?.result?.best_result?.test_metrics?.net_profit_pct ?? job?.result?.best_result?.metrics?.net_profit_pct ?? 0)
}

function resolveAverageTradeReturnPct(trades) {
  if (!Array.isArray(trades) || !trades.length) {
    return Number.NaN
  }
  const numericReturns = trades
    .map((trade) => Number(trade?.return_pct))
    .filter((value) => Number.isFinite(value))
  if (!numericReturns.length) {
    return Number.NaN
  }
  return numericReturns.reduce((sum, value) => sum + value, 0) / numericReturns.length
}

function resolveDatasetSourceKind(dataset, algorithm) {
  const market = String(dataset?.market || algorithm?.market || '').trim().toLowerCase()
  return market === 'yahoo' ? 'yahoo' : 'binance'
}

function buildTemporalityAssetLabel(dataset, algorithm) {
  const symbol = String(dataset?.symbol || algorithm?.symbol || '').trim()
  const datasetName = String(dataset?.name || '').trim()
  return symbol || datasetName || 'Activo'
}

function buildAssetKey(entry) {
  return `${String(entry?.symbol || '').trim()}::${String(entry?.market || '').trim()}`
}

function periodsOverlap(leftPeriod, rightPeriod) {
  if (!leftPeriod || !rightPeriod) {
    return false
  }

  const rightDays = new Set(expandPeriodToDays(rightPeriod))
  return expandPeriodToDays(leftPeriod).some((day) => rightDays.has(day))
}

function resolvePeriodDayCount(period) {
  return expandPeriodToDays(period).length
}

function LoadingWheelOverlay({ label }) {
  return (
    <div className="loading-wheel-overlay" role="status" aria-live="polite" aria-label={label}>
      <div className="loading-wheel-card">
        <span className="loading-wheel-spinner best-pair-spinner" aria-hidden="true" />
        <span>{label}</span>
      </div>
    </div>
  )
}

function expandPeriodToDays(period) {
  if (!period) {
    return []
  }

  const start = toDayOfYear(period.start)
  const end = toDayOfYear(period.end)
  if (!start || !end) {
    return []
  }

  const days = []
  if (end >= start) {
    for (let current = start; current <= end; current += 1) {
      days.push(current)
    }
    return days
  }

  for (let current = start; current <= DAYS_IN_YEAR; current += 1) {
    days.push(current)
  }
  for (let current = 1; current <= end; current += 1) {
    days.push(current)
  }
  return days
}

function periodIncludesDay(period, dayOfYear) {
  if (!period || !dayOfYear) {
    return false
  }

  const start = toDayOfYear(period.start)
  const end = toDayOfYear(period.end)
  if (!start || !end) {
    return false
  }

  if (end >= start) {
    return dayOfYear >= start && dayOfYear <= end
  }

  return dayOfYear >= start || dayOfYear <= end
}

function describeDayRanges(coverageCounts, predicate) {
  const ranges = []
  let currentStart = null

  for (let day = 1; day <= DAYS_IN_YEAR; day += 1) {
    if (predicate(coverageCounts[day])) {
      if (currentStart === null) {
        currentStart = day
      }
      continue
    }
    if (currentStart !== null) {
      ranges.push({ start: currentStart, end: day - 1 })
      currentStart = null
    }
  }

  if (currentStart !== null) {
    ranges.push({ start: currentStart, end: DAYS_IN_YEAR })
  }

  if (ranges.length > 1 && ranges[0].start === 1 && ranges[ranges.length - 1].end === DAYS_IN_YEAR) {
    const first = ranges.shift()
    const last = ranges.pop()
    ranges.unshift({ start: last.start, end: first.end })
  }

  return ranges.slice(0, 6).map((range) => `${formatDayOfYear(range.start)} -> ${formatDayOfYear(range.end)}`)
}

function toDayOfYear(value) {
  if (!isValidMonthDay(value)) {
    return 0
  }
  const date = new Date(Date.UTC(REFERENCE_YEAR, Number(value.month) - 1, Number(value.day)))
  const start = new Date(Date.UTC(REFERENCE_YEAR, 0, 1))
  return Math.floor((date.getTime() - start.getTime()) / 86400000) + 1
}

function formatDayOfYear(dayOfYear) {
  const date = new Date(Date.UTC(REFERENCE_YEAR, 0, dayOfYear))
  return formatMonthDay({ month: date.getUTCMonth() + 1, day: date.getUTCDate() })
}

function isValidMonthDay(value) {
  const month = Number(value?.month || 0)
  const day = Number(value?.day || 0)
  if (!Number.isInteger(month) || !Number.isInteger(day) || month < 1 || month > 12 || day < 1 || day > 31) {
    return false
  }
  const candidate = new Date(Date.UTC(REFERENCE_YEAR, month - 1, day))
  return candidate.getUTCMonth() + 1 === month && candidate.getUTCDate() === day
}

function formatMonthDay(value) {
  const month = Number(value?.month || 0)
  const day = Number(value?.day || 0)
  if (!month || !day) {
    return '--'
  }
  return `${String(day).padStart(2, '0')}/${String(month).padStart(2, '0')}`
}

function formatSignedPercent(value, digits = 1, signed = true) {
  const numeric = Number(value || 0)
  const prefix = signed && numeric > 0 ? '+' : ''
  return `${prefix}${numeric.toFixed(digits)}%`
}

function toTimestamp(value) {
  const timestamp = Date.parse(value || '')
  return Number.isFinite(timestamp) ? timestamp : 0
}

function toReferenceTimestamp(value) {
  const date = new Date(value || '')
  if (Number.isNaN(date.getTime())) {
    return 0
  }
  return Date.UTC(
    REFERENCE_YEAR,
    date.getUTCMonth(),
    date.getUTCDate(),
    date.getUTCHours(),
    date.getUTCMinutes(),
    date.getUTCSeconds(),
    date.getUTCMilliseconds(),
  )
}

function buildReferenceIsoFromMonthDay(value, endOfDay = false) {
  if (!isValidMonthDay(value)) {
    return ''
  }
  const date = new Date(Date.UTC(
    REFERENCE_YEAR,
    Number(value.month) - 1,
    Number(value.day),
    endOfDay ? 23 : 0,
    endOfDay ? 59 : 0,
    endOfDay ? 59 : 0,
    endOfDay ? 999 : 0,
  ))
  return date.toISOString()
}

function toYearProgress(timestamp, sequence = 0) {
  const start = Date.UTC(REFERENCE_YEAR, 0, 1)
  const end = Date.UTC(REFERENCE_YEAR + 1, 0, 1)
  const baseProgress = (timestamp - start) / (end - start)
  const offset = sequence * 0.00004
  return Math.max(0, Math.min(1, baseProgress + offset))
}

function resolveTradeYear(value) {
  const timestamp = Date.parse(value || '')
  if (!Number.isFinite(timestamp)) {
    return 'Sin ano'
  }
  return String(new Date(timestamp).getUTCFullYear())
}

function formatDateLabel(value) {
  if (!value) {
    return '--'
  }
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) {
    return '--'
  }
  return date.toLocaleDateString('es-AR', { timeZone: 'UTC', day: '2-digit', month: '2-digit', year: 'numeric' })
}

function formatDateTimeLabel(value) {
  if (!value) {
    return '--'
  }
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) {
    return '--'
  }
  return date.toLocaleString('es-AR', {
    timeZone: 'UTC',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function formatReferenceDateLabel(value) {
  if (!value) {
    return '--'
  }
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) {
    return '--'
  }
  return date.toLocaleDateString('es-AR', { timeZone: 'UTC', day: '2-digit', month: '2-digit' })
}

function formatCapitalMultiple(value) {
  return `${Number(value || 0).toFixed(2)}x`
}