import { useDeferredValue, useEffect, useMemo, useState } from 'react'
import { createCompoundStrategy, fetchAlgorithms, fetchBacktestCatalog, fetchBacktestJobs, fetchCompoundStrategies, updateCompoundStrategy } from './api'
import { mergeBacktestCatalog, resolveSeasonalVisualization } from './backtestCatalog'
import { usePlatformData } from './PlatformContext'

const MONTH_LABELS = ['ENE', 'FEB', 'MAR', 'ABR', 'MAY', 'JUN', 'JUL', 'AGO', 'SEP', 'OCT', 'NOV', 'DIC']
const REFERENCE_YEAR = 2025
const DAYS_IN_YEAR = 365
const INITIAL_TEMPORALITY_RENDER_LIMIT = 36
const TEMPORALITY_RENDER_STEP = 24
const INITIAL_ACTIVITY_RENDER_LIMIT = 28
const ACTIVITY_RENDER_STEP = 20
const INITIAL_OVERLAP_RENDER_LIMIT = 16
const OVERLAP_RENDER_STEP = 12
const COMPOUND_REALISM_PROFILE = Object.freeze({
  capitalFractionPerTrade: 0.35,
  commissionPctPerSide: 0.04,
  slippagePctPerSide: 0.08,
  minScore: 35,
  minTrades: 8,
  minProfitFactor: 1.15,
  maxDrawdownPct: 18,
})

export default function CompoundSeasonalityManager({ pushToast }) {
  const { t } = usePlatformData()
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
  const deferredAssetSearchQuery = useDeferredValue(assetSearchQuery)
  const [temporalitySortBy, setTemporalitySortBy] = useState('entry_date')
  const [temporalitySortDirection, setTemporalitySortDirection] = useState('asc')
  const [overlapFilterEnabled, setOverlapFilterEnabled] = useState(false)
  const [selectedCalendarDay, setSelectedCalendarDay] = useState(null)
  const [showChartReferences, setShowChartReferences] = useState(true)
  const [activeSidebarTab, setActiveSidebarTab] = useState('temporalities')
  const [overlapResolutions, setOverlapResolutions] = useState({})
  const [savingStrategy, setSavingStrategy] = useState(false)
  const [compoundCapitalMode, setCompoundCapitalMode] = useState('conservative')
  const [availableRenderCount, setAvailableRenderCount] = useState(INITIAL_TEMPORALITY_RENDER_LIMIT)
  const [selectedRenderCount, setSelectedRenderCount] = useState(INITIAL_TEMPORALITY_RENDER_LIMIT)
  const [activityRenderCount, setActivityRenderCount] = useState(INITIAL_ACTIVITY_RENDER_LIMIT)
  const [overlapRenderCount, setOverlapRenderCount] = useState(INITIAL_OVERLAP_RENDER_LIMIT)

  useEffect(() => {
    loadState()
  }, [])

  const strategyOptions = useMemo(() => {
    return strategies.map((strategy) => ({
      ...strategy,
      label: String(strategy.name || strategy.slug || t('compound.strategyFallback')),
    }))
  }, [strategies, t])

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

  useEffect(() => {
    setOverlapResolutions(isPlainObject(selectedStrategyOption?.overlap_rules) ? selectedStrategyOption.overlap_rules : {})
  }, [selectedStrategyOption])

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
        const metricSource = resolveTemporalityMetricSource(algorithm, bestJob)
        const periodDayCount = resolveMetricNumber(metricSource?.period_day_count, resolvePeriodDayCount(period))
        const tradeCount = resolveMetricNumber(metricSource?.total_trades, Array.isArray(trades) ? trades.length : 0)
        const profitPct = resolveMetricNumber(metricSource?.net_profit_pct, averageReturnPct)
        const annualizedProfitPct = resolveMetricNumber(metricSource?.annualized_profit_pct, computeAnnualizedTemporalityProfit(averageReturnPct, periodDayCount))
        const profitFactor = resolveMetricNumber(metricSource?.profit_factor, computeTemporalityProfitFactor(trades))
        const maxDrawdownPct = Math.max(resolveMetricNumber(metricSource?.max_drawdown_pct, Number.NaN), 0)
        const score = resolveTemporalityScore(metricSource, { averageReturnPct, trades, periodDayCount })
        const hasOutOfSampleValidation = Boolean(bestJob?.result?.best_result?.test_metrics)
        const compoundValidation = assessCompoundTemporality({
          score,
          tradeCount,
          profitPct,
          profitFactor,
          maxDrawdownPct,
          hasOutOfSampleValidation,
        })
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
          tradeCount,
          profitPct,
          annualizedProfitPct,
          profitFactor,
          maxDrawdownPct,
          score,
          periodDayCount,
          averageReturnPct,
          hasOutOfSampleValidation,
          compoundValidation,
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

  const sortedVisibleSelectedTemporalities = useMemo(
    () => sortTemporalities(visibleSelectedTemporalities, temporalitySortBy, temporalitySortDirection),
    [temporalitySortBy, temporalitySortDirection, visibleSelectedTemporalities],
  )

  const overlapPairs = useMemo(() => buildOverlapPairs(selectedTemporalities), [selectedTemporalities])

  const persistedOverlapRules = useMemo(
    () => normalizeOverlapRulesForPairs(overlapPairs, selectedStrategyOption?.overlap_rules),
    [overlapPairs, selectedStrategyOption],
  )

  const normalizedOverlapRules = useMemo(
    () => normalizeOverlapRulesForPairs(overlapPairs, overlapResolutions),
    [overlapPairs, overlapResolutions],
  )

  const hasUnsavedStrategyChanges = useMemo(() => {
    if (!selectedStrategyOption) {
      return false
    }
    const persisted = Array.isArray(selectedStrategyOption.algorithm_slugs) ? selectedStrategyOption.algorithm_slugs : []
    if (persisted.length !== selectedTemporalityIds.length) {
      return true
    }
    if (persisted.some((item, index) => item !== selectedTemporalityIds[index])) {
      return true
    }

    const persistedRuleIds = Object.keys(persistedOverlapRules)
    const currentRuleIds = Object.keys(normalizedOverlapRules)
    if (persistedRuleIds.length !== currentRuleIds.length) {
      return true
    }

    return currentRuleIds.some((pairId) => persistedOverlapRules[pairId] !== normalizedOverlapRules[pairId])
  }, [normalizedOverlapRules, persistedOverlapRules, selectedStrategyOption, selectedTemporalityIds])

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

  const availableTemporalities = useMemo(() => {
    const selectedIds = new Set(selectedTemporalityIds)
    const normalizedQuery = deferredAssetSearchQuery.trim().toLowerCase()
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
      if (normalizedQuery) {
        const haystack = `${item.assetLabel} ${item.symbol} ${item.name}`.toLowerCase()
        if (!haystack.includes(normalizedQuery)) {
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
  }, [allTemporalityCards, deferredAssetSearchQuery, overlapFilterEnabled, overlappingTemporalityIds, selectedCalendarDay, selectedTemporalities.length, selectedTemporalityIds, sourceFilter, tagFilter])

  const sortedAvailableTemporalities = useMemo(
    () => sortTemporalities(availableTemporalities, temporalitySortBy, temporalitySortDirection),
    [availableTemporalities, temporalitySortBy, temporalitySortDirection],
  )

  const visibleAvailableTemporalities = useMemo(
    () => sortedAvailableTemporalities.slice(0, availableRenderCount),
    [availableRenderCount, sortedAvailableTemporalities],
  )

  const visibleSelectedTemporalityCards = useMemo(
    () => sortedVisibleSelectedTemporalities.slice(0, selectedRenderCount),
    [selectedRenderCount, sortedVisibleSelectedTemporalities],
  )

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
      if (!overlapPairs.length) {
        return current
      }

      const next = normalizeOverlapRulesForPairs(overlapPairs, current)

      const currentKeys = Object.keys(current)
      const nextKeys = Object.keys(next)
      if (currentKeys.length === nextKeys.length && currentKeys.every((key) => current[key] === next[key])) {
        return current
      }

      return next
    })
  }, [overlapPairs])

  useEffect(() => {
    setAvailableRenderCount(INITIAL_TEMPORALITY_RENDER_LIMIT)
  }, [deferredAssetSearchQuery, overlapFilterEnabled, selectedCalendarDay, selectedTemporalityIds.length, sourceFilter, tagFilter, temporalitySortBy, temporalitySortDirection])

  useEffect(() => {
    setSelectedRenderCount(INITIAL_TEMPORALITY_RENDER_LIMIT)
  }, [selectedCalendarDay, selectedTemporalityIds.length, temporalitySortBy, temporalitySortDirection])

  const compoundSummary = useMemo(
    () => buildCompoundSummary(selectedTemporalities, overlapPairs, overlapResolutions, { capitalMode: compoundCapitalMode }),
    [compoundCapitalMode, overlapPairs, overlapResolutions, selectedTemporalities],
  )

  const visibleLatestTrades = useMemo(
    () => compoundSummary.latestTrades.slice(0, activityRenderCount),
    [activityRenderCount, compoundSummary.latestTrades],
  )

  const visibleOverlapPairs = useMemo(
    () => compoundSummary.overlapPairs.slice(0, overlapRenderCount),
    [compoundSummary.overlapPairs, overlapRenderCount],
  )

  useEffect(() => {
    setActivityRenderCount(INITIAL_ACTIVITY_RENDER_LIMIT)
  }, [compoundCapitalMode, compoundSummary.latestTrades.length])

  useEffect(() => {
    setOverlapRenderCount(INITIAL_OVERLAP_RENDER_LIMIT)
  }, [compoundSummary.overlapPairs.length])

  async function loadState() {
    setLoading(true)
    setError('')
    let hasReportedError = false
    const reportLoadError = (loadError) => {
      const message = loadError.message || t('compound.loadingInfo')
      if (!hasReportedError) {
        hasReportedError = true
        setError(message)
        pushToast?.(message, 'error')
      }
      return null
    }

    const catalogPromise = Promise.all([fetchBacktestCatalog(), fetchAlgorithms()])
      .then(([catalogPayload, algorithmsPayload]) => {
        setCatalog(mergeBacktestCatalog(catalogPayload, algorithmsPayload))
      })
      .catch(reportLoadError)

    const jobsPromise = fetchBacktestJobs()
      .then((jobsPayload) => {
        setJobs(Array.isArray(jobsPayload) ? jobsPayload : [])
      })
      .catch(reportLoadError)

    fetchCompoundStrategies()
      .then((strategiesPayload) => {
        setStrategies(Array.isArray(strategiesPayload) ? strategiesPayload : [])
      })
      .catch(reportLoadError)

    await Promise.allSettled([catalogPromise, jobsPromise])
    setLoading(false)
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
        overlap_rules: {},
      })
      const reloadedStrategies = await fetchCompoundStrategies()
      const strategiesPayload = Array.isArray(reloadedStrategies) ? reloadedStrategies : []
      const persistedStrategy = strategiesPayload.find((strategy) => strategy.slug === created.slug) || created

      setStrategies(strategiesPayload.length ? strategiesPayload : [...strategies, persistedStrategy])
      setSelectedStrategySlug(persistedStrategy.slug)
      setSelectedTemporalityIds(persistedStrategy.algorithm_slugs || [])
      setOverlapResolutions(isPlainObject(persistedStrategy.overlap_rules) ? persistedStrategy.overlap_rules : {})
      setDefaultedStrategySlug(persistedStrategy.slug)
      setStrategySearchQuery(persistedStrategy.name || persistedStrategy.slug || nextName)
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
        overlap_rules: normalizedOverlapRules,
      })

      const reloadedStrategies = await fetchCompoundStrategies()
      const strategiesPayload = Array.isArray(reloadedStrategies) ? reloadedStrategies : []
      const persistedStrategy = strategiesPayload.find((strategy) => strategy.slug === updated.slug) || updated

      setStrategies(strategiesPayload.length ? strategiesPayload : strategies.map((strategy) => (
        strategy.slug === persistedStrategy.slug ? persistedStrategy : strategy
      )))
      setOverlapResolutions(isPlainObject(persistedStrategy.overlap_rules) ? persistedStrategy.overlap_rules : {})
      pushToast?.(`Se guardó ${updated.name || selectedStrategyOption.label || t('compound.strategyFallback')}.`, 'success')
    } catch (saveError) {
      const message = saveError.message || 'No se pudo guardar la estrategia compuesta.'
      pushToast?.(message, 'error')
    } finally {
      setSavingStrategy(false)
    }
  }

  return (
    <section className="panel compound-seasonality-panel loading-surface">
      {loading ? <LoadingWheelOverlay label={t('compound.loadingInfo')} /> : null}
      {error ? <p className="runtime-error is-visible">{error}</p> : null}

      <section className="strategy-report-panel compound-seasonality-toolbar-panel">
        <div className="compound-seasonality-toolbar-head">
          <div>
            <h1>{t('compound.title')}</h1>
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
                    placeholder={t('compound.savedStrategiesPlaceholder')}
                    disabled={loading || !strategyOptions.length}
                    aria-label={t('compound.searchSavedStrategies')}
                    autoComplete="off"
                  />
                </div>

                {strategySearchOpen ? (
                  <div className="asset-search-results" role="listbox" aria-label={t('compound.strategyResults')}>
                    {filteredStrategyOptions.slice(0, 8).map((strategy) => (
                      <button
                        key={strategy.slug}
                        type="button"
                        className={`asset-search-option ${strategy.slug === selectedStrategySlug ? 'active' : ''}`}
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => handleStrategySearchSelect(strategy.slug)}
                      >
                        <strong>{strategy.name}</strong>
                        <span>{t('compound.temporalitiesCount', { count: (strategy.algorithm_slugs || []).length })}</span>
                      </button>
                    ))}
                    {!filteredStrategyOptions.length ? <p className="asset-search-empty">{t('compound.noStrategies')}</p> : null}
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
              {savingStrategy ? t('compound.saving') : t('compound.save')}
            </button>

            <button className="ghost-button compound-mini-button" type="button" onClick={handleCreateNew}>
              {t('compound.new')}
            </button>
          </div>
        </div>
      </section>

      <div className="compound-seasonality-layout">
        <section className="strategy-report-panel compound-seasonality-picker-panel">
          <div className="compound-sidebar-tabs" role="tablist" aria-label={t('compound.sections')}>
            <button type="button" role="tab" aria-selected={activeSidebarTab === 'temporalities'} className={`compound-sidebar-tab ${activeSidebarTab === 'temporalities' ? 'active' : ''}`} onClick={() => setActiveSidebarTab('temporalities')}>
              {t('compound.temporalities')}
            </button>
            <button type="button" role="tab" aria-selected={activeSidebarTab === 'operations'} className={`compound-sidebar-tab ${activeSidebarTab === 'operations' ? 'active' : ''}`} onClick={() => setActiveSidebarTab('operations')}>
              {t('compound.operations')}
            </button>
            <button type="button" role="tab" aria-selected={activeSidebarTab === 'overlaps'} className={`compound-sidebar-tab ${activeSidebarTab === 'overlaps' ? 'active' : ''}`} onClick={() => setActiveSidebarTab('overlaps')}>
              {t('compound.overlaps')}
            </button>
          </div>

          <div className="compound-sidebar-content">
            {activeSidebarTab === 'temporalities' ? (
              <>
                <div className="panel-header compact compound-picker-header">
                  <div className="compound-picker-heading">
                    <h2>{t('compound.temporalities')}</h2>
                    {selectedCalendarDay ? (
                      <button type="button" className="badge info compound-date-filter-badge" onClick={() => setSelectedCalendarDay(null)}>
                        {`${t('compound.date')} ${formatDayOfYear(selectedCalendarDay)} ×`}
                      </button>
                    ) : null}
                  </div>
                  <div className="compound-picker-filters">
                    <label className="compound-asset-search">
                      <span>{t('compound.asset')}</span>
                      <input
                        type="search"
                        value={assetSearchQuery}
                        onChange={(event) => setAssetSearchQuery(event.target.value)}
                        placeholder={t('compound.searchAsset')}
                        aria-label={t('compound.searchTemporalitiesByAsset')}
                      />
                    </label>

                    <div className="compound-filter-group">
                      <button type="button" className={`ghost-button compound-filter-chip ${sourceFilter === 'all' ? 'active' : ''}`} onClick={() => setSourceFilter('all')}>
                        {t('compound.all')}
                      </button>
                      <button type="button" className={`ghost-button compound-filter-chip ${sourceFilter === 'yahoo' ? 'active' : ''}`} onClick={() => setSourceFilter('yahoo')}>
                        Yahoo
                      </button>
                      <button type="button" className={`ghost-button compound-filter-chip ${sourceFilter === 'binance' ? 'active' : ''}`} onClick={() => setSourceFilter('binance')}>
                        Binance
                      </button>
                    </div>

                    <label className="compound-tag-filter">
                      <span>{t('compound.tag')}</span>
                      <select value={tagFilter} onChange={(event) => setTagFilter(event.target.value)}>
                        <option value="all">{t('compound.allTags')}</option>
                        {tagOptions.map((tag) => (
                          <option key={tag} value={tag.toLowerCase()}>{tag}</option>
                        ))}
                      </select>
                    </label>

                    <label className="compound-sort-control">
                      <span>{t('compound.sortBy')}</span>
                      <select value={temporalitySortBy} onChange={(event) => setTemporalitySortBy(event.target.value)}>
                        <option value="entry_date">{t('compound.sort.entry')}</option>
                        <option value="exit_date">{t('compound.sort.exit')}</option>
                        <option value="profit">{t('compound.sort.profit')}</option>
                        <option value="days">{t('compound.sort.days')}</option>
                        <option value="score">{t('compound.sort.score')}</option>
                      </select>
                    </label>

                    <button
                      type="button"
                      className="ghost-button compound-sort-direction"
                      onClick={() => setTemporalitySortDirection((current) => (current === 'asc' ? 'desc' : 'asc'))}
                      aria-label={t('compound.sortDirection', { direction: temporalitySortDirection === 'asc' ? t('compound.asc') : t('compound.desc') })}
                    >
                      {temporalitySortDirection === 'asc' ? t('compound.asc') : t('compound.desc')}
                    </button>

                    <label className="checkbox-row compact-checkbox-row compound-overlap-filter">
                      <input
                        type="checkbox"
                        checked={overlapFilterEnabled}
                        onChange={(event) => setOverlapFilterEnabled(event.target.checked)}
                      />
                      <span>{t('compound.filterOverlap')}</span>
                    </label>
                  </div>
                </div>

                <div className="compound-picker-stack">
                  <section className="compound-picker-section">
                    <div className="compound-temporality-list is-available">
                      {visibleAvailableTemporalities.map((temporality) => (
                        <TemporalityCard
                          key={temporality.id}
                          temporality={temporality}
                          selected={false}
                          onClick={() => temporality.isSelectable && handleToggleTemporality(temporality.id)}
                          actionLabel={t('compound.add')}
                          t={t}
                          disabled={!temporality.isSelectable}
                        />
                      ))}

                      {sortedAvailableTemporalities.length > visibleAvailableTemporalities.length ? (
                        <button
                          type="button"
                          className="ghost-button compound-list-more"
                          onClick={() => setAvailableRenderCount((current) => current + TEMPORALITY_RENDER_STEP)}
                        >
                          {t('compound.showingItems', { visible: visibleAvailableTemporalities.length, total: sortedAvailableTemporalities.length })}
                          <span>{t('compound.loadMore')}</span>
                        </button>
                      ) : null}

                      {!sortedAvailableTemporalities.length && !loading ? <p className="empty-copy">{t('compound.noAvailableTemporalities')}</p> : null}
                    </div>
                  </section>

                  <section className="compound-picker-section">
                    <div className="compound-block-header compound-picker-section-header">
                      <div>
                        <h3>{t('compound.selectedTemporalities')}</h3>
                        <span>{selectedCalendarDay && filteredSelectedTemporalities.length
                          ? t('compound.inPortfolioFiltered', { visible: visibleSelectedTemporalities.length, total: selectedTemporalities.length })
                          : t('compound.inPortfolio', { count: selectedTemporalities.length })}</span>
                      </div>
                    </div>

                    <div className="compound-temporality-list is-selected">
                      {visibleSelectedTemporalityCards.map((temporality) => (
                        <TemporalityCard
                          key={temporality.id}
                          temporality={temporality}
                          selected
                          onClick={() => handleToggleTemporality(temporality.id)}
                          actionLabel={t('compound.remove')}
                          t={t}
                        />
                      ))}

                      {sortedVisibleSelectedTemporalities.length > visibleSelectedTemporalityCards.length ? (
                        <button
                          type="button"
                          className="ghost-button compound-list-more"
                          onClick={() => setSelectedRenderCount((current) => current + TEMPORALITY_RENDER_STEP)}
                        >
                          {t('compound.showingItems', { visible: visibleSelectedTemporalityCards.length, total: sortedVisibleSelectedTemporalities.length })}
                          <span>{t('compound.loadMore')}</span>
                        </button>
                      ) : null}

                      {!selectedTemporalities.length ? <p className="empty-copy">{t('compound.selectTemporalities')}</p> : null}
                    </div>
                  </section>
                </div>
              </>
            ) : null}

            {activeSidebarTab === 'operations' ? (
              <section className="compound-picker-section compound-sidebar-panel">
                <div className="compound-block-header">
                  <h3>{t('compound.avgOperations')}</h3>
                  <span>{t('compound.operationsCount', { count: compoundSummary.totalTrades })}</span>
                </div>
                <div className="compound-trade-list">
                  {visibleLatestTrades.map((trade) => (
                    <article key={trade.id} className="compound-trade-item">
                      <div className="signal-row">
                        <strong>{trade.temporalityName}</strong>
                        <span className={`badge ${(compoundCapitalMode === 'full' ? trade.returnPct : trade.expectedReturnPct) >= 0 ? 'success' : 'danger'}`}>{formatSignedPercent(compoundCapitalMode === 'full' ? trade.returnPct : trade.expectedReturnPct, 4)}</span>
                      </div>
                      <p>{trade.periodLabel}</p>
                      <small>{compoundCapitalMode === 'full' ? trade.grossTimestampLabel : `${trade.timestampLabel} · ${t('compound.gross')} ${formatSignedPercent(trade.returnPct, 4)}`}</small>
                    </article>
                  ))}
                  {compoundSummary.latestTrades.length > visibleLatestTrades.length ? (
                    <button
                      type="button"
                      className="ghost-button compound-list-more"
                      onClick={() => setActivityRenderCount((current) => current + ACTIVITY_RENDER_STEP)}
                    >
                      {t('compound.showingItems', { visible: visibleLatestTrades.length, total: compoundSummary.latestTrades.length })}
                      <span>{t('compound.loadMore')}</span>
                    </button>
                  ) : null}
                  {!compoundSummary.latestTrades.length ? <p className="empty-copy">{t('compound.selectCompletedJobs')}</p> : null}
                </div>
              </section>
            ) : null}

            {activeSidebarTab === 'overlaps' ? (
              <section className="compound-picker-section compound-sidebar-panel">
                <div className="compound-block-header">
                  <h3>{t('compound.overlapManagement')}</h3>
                  <span>{compoundSummary.overlapPairs.length ? t('compound.detectedCases', { count: compoundSummary.overlapPairs.length }) : t('compound.noActiveOverlaps')}</span>
                </div>

                {compoundSummary.overlappingTrades ? (
                  <div className="form-actions compound-sidebar-alert">
                    <span className="badge danger">{t('compound.overlappingTemporalities', { count: compoundSummary.overlappingTrades })}</span>
                  </div>
                ) : null}

                <div className="compound-overlap-list">
                  {visibleOverlapPairs.map((pair) => (
                    <article key={pair.id} className="compound-overlap-item">
                      <div className="compound-overlap-head">
                        <strong>{pair.first.assetLabel} - {pair.first.name}</strong>
                        <span>vs</span>
                        <strong>{pair.second.assetLabel} - {pair.second.name}</strong>
                      </div>
                      <p>{t('compound.overlapDetected', { label: pair.overlapLabel })}</p>

                      <div className="compound-overlap-options" role="radiogroup" aria-label={t('compound.resolveOverlap', { first: pair.first.name, second: pair.second.name })}>
                        {buildOverlapChoiceDefinitions(pair).map((choice) => (
                          <label key={choice.value} className={`compound-overlap-choice ${pair.resolution === choice.value ? 'active' : ''}`}>
                            <input
                              type="radio"
                              name={`overlap-${pair.id}`}
                              value={choice.value}
                              checked={pair.resolution === choice.value}
                              onChange={() => setOverlapResolutions((current) => ({ ...current, [pair.id]: choice.value }))}
                            />
                            <span>{choice.label}</span>
                          </label>
                        ))}
                      </div>

                      <small>{pair.resolutionLabel}</small>
                    </article>
                  ))}

                  {compoundSummary.overlapPairs.length > visibleOverlapPairs.length ? (
                    <button
                      type="button"
                      className="ghost-button compound-list-more"
                      onClick={() => setOverlapRenderCount((current) => current + OVERLAP_RENDER_STEP)}
                    >
                      {t('compound.showingItems', { visible: visibleOverlapPairs.length, total: compoundSummary.overlapPairs.length })}
                      <span>{t('compound.loadMore')}</span>
                    </button>
                  ) : null}

                  {!compoundSummary.overlapPairs.length ? <p className="empty-copy">{t('compound.noOverlapsCopy')}</p> : null}
                </div>
              </section>
            ) : null}
          </div>
        </section>

        <section className="strategy-report-panel compound-seasonality-summary-panel">
          <div className="compound-metrics-grid">
            <MetricTile label={t('compound.coverage')} value={formatSignedPercent(compoundSummary.coveragePct, 1, false)} tone="info" />
            <MetricTile label={compoundCapitalMode === 'full' ? t('compound.compoundedReturn') : t('compound.expectedReturn')} value={formatSignedPercent(compoundSummary.compoundedReturnPct, 4)} tone={compoundSummary.compoundedReturnPct >= 0 ? 'profit' : 'loss'} />
            <MetricTile label={compoundCapitalMode === 'full' ? t('compound.finalCapital') : t('compound.expectedCapital')} value={`${compoundSummary.capitalMultiple.toFixed(2)}x`} tone="neutral" />
            <MetricTile label={t('compound.operations')} value={String(compoundSummary.totalTrades)} tone="neutral" />
            <MetricTile label={t('compound.gaps')} value={t('compound.days', { count: compoundSummary.uncoveredDays })} tone={compoundSummary.uncoveredDays ? 'loss' : 'profit'} />
            <MetricTile label={t('compound.overlaps')} value={t('compound.days', { count: compoundSummary.overlapDays })} tone={compoundSummary.overlapDays ? 'amber' : 'profit'} />
          </div>

          <div className="form-actions compound-sidebar-alert">
            <label className="checkbox-row compact-checkbox-row compound-overlap-filter">
              <input
                type="checkbox"
                checked={compoundCapitalMode === 'full'}
                onChange={(event) => setCompoundCapitalMode(event.target.checked ? 'full' : 'conservative')}
              />
              <span>{t('compound.fullReinvestment')}</span>
            </label>
            <span>{compoundCapitalMode === 'full'
              ? t('compound.summaryFull', {
                eligible: compoundSummary.eligibleTemporalities,
                warning: compoundSummary.warningTemporalities,
                validated: compoundSummary.validatedTemporalities,
                rejected: compoundSummary.rejectedTemporalities.length,
                profit: formatSignedPercent(compoundSummary.conservativeCompoundedReturnPct, 4),
                capital: `${compoundSummary.conservativeCapitalMultiple.toFixed(2)}x`,
              })
              : t('compound.summaryConservative', {
                eligible: compoundSummary.eligibleTemporalities,
                warning: compoundSummary.warningTemporalities,
                validated: compoundSummary.validatedTemporalities,
                rejected: compoundSummary.rejectedTemporalities.length,
                profit: formatSignedPercent(compoundSummary.optimisticCompoundedReturnPct, 4),
                capital: `${compoundSummary.optimisticCapitalMultiple.toFixed(2)}x`,
              })}</span>
          </div>

          {compoundSummary.rejectedTemporalityLabels.length ? (
            <div className="compound-gap-list">
              {compoundSummary.rejectedTemporalityLabels.map((label) => (
                <span key={label} className="badge neutral">{t('compound.discarded', { label })}</span>
              ))}
            </div>
          ) : null}

          <section className="compound-coverage-panel">
            <div className="compound-block-header">
              <h3>{t('compound.coverageCalendar')}</h3>
              <div className="compound-block-actions">
                <label className="compound-reference-toggle">
                  <span>{t('compound.showReferences')}</span>
                  <span className="toggle">
                    <input
                      type="checkbox"
                      checked={showChartReferences}
                      onChange={(event) => setShowChartReferences(event.target.checked)}
                    />
                    <span className="toggle-track" />
                  </span>
                </label>
                <span>{selectedTemporalities.length ? t('compound.temporalitiesInPlay', { count: selectedTemporalities.length }) : t('compound.noneSelected')}</span>
              </div>
            </div>

            <CompoundCapitalChart
              t={t}
              timeline={compoundSummary.capitalTimeline}
              segments={compoundSummary.chartSegments}
              showReferences={showChartReferences}
              tradeCount={compoundSummary.capitalTimelineTradeCount}
              finalCapital={compoundSummary.capitalMultiple}
              selectedDayOfYear={selectedCalendarDay}
              onDaySelect={setSelectedCalendarDay}
            />

            {compoundSummary.gapLabels.length ? (
              <div className="compound-gap-list">
                {compoundSummary.gapLabels.map((label) => (
                  <span key={label} className="badge neutral">{t('compound.gapBadge', { label })}</span>
                ))}
              </div>
            ) : (
              <div className="compound-gap-list">
                <span className="badge success">{t('compound.noGaps')}</span>
              </div>
            )}

            {compoundSummary.overlapLabels.length ? (
              <div className="compound-gap-list">
                {compoundSummary.overlapLabels.map((label) => (
                  <span key={label} className="badge danger">{t('compound.overlapBadge', { label })}</span>
                ))}
              </div>
            ) : null}
          </section>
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

function TemporalityCard({ temporality, selected = false, onClick, actionLabel, disabled = false, t }) {
  const sourceLabel = temporality.sourceKind === 'yahoo' ? 'Yahoo' : 'Binance'
  const performanceLabel = Number.isFinite(temporality.averageReturnPct)
    ? `${formatSignedPercent(temporality.averageReturnPct, 2)} ${t('compound.average')}`
    : t('compound.noCompletedJob')
  const periodDayCount = Number.isFinite(temporality.periodDayCount) ? temporality.periodDayCount : resolvePeriodDayCount(temporality.period)
  const periodLabel = temporality.period
    ? `${formatMonthDay(temporality.period.start)} -> ${formatMonthDay(temporality.period.end)} · ${periodDayCount} ${periodDayCount === 1 ? t('compound.daySingle') : t('compound.dayPlural')}`
    : t('compound.noCalendarRange')
  const scoreLabel = Number.isFinite(temporality.score) ? `Score ${temporality.score.toFixed(1)}` : 'Score --'
  const profitLabel = Number.isFinite(temporality.profitPct) ? `${formatSignedPercent(temporality.profitPct, 1)} profit` : 'Profit --'
  const tradeCountLabel = `${temporality.tradeCount || 0} ${(temporality.tradeCount || 0) === 1 ? t('compound.tradeSingle') : t('compound.tradePlural')}`
  const validationTone = temporality.compoundValidation?.isEligible ? (temporality.compoundValidation?.warnings?.length ? 'amber' : 'success') : 'danger'
  const validationLabel = temporality.compoundValidation?.isEligible
    ? (temporality.compoundValidation?.warnings?.length ? t('compound.validationEligibleWarn') : t('compound.validationEligible'))
    : t('compound.validationRejected')

  return (
    <button
      type="button"
      className={`compound-temporality-card ${selected ? 'active' : ''}`}
      onClick={onClick}
      disabled={disabled}
    >
      <div className="compound-temporality-card-head">
        <div className="compound-temporality-card-title is-compact">
          <strong>{temporality.assetLabel || t('compound.assetWithoutDataset')}</strong>
          <span>{temporality.name}</span>
          <span className={Number.isFinite(temporality.averageReturnPct) ? 'is-profit' : ''}>{performanceLabel}</span>
          <span>{scoreLabel}</span>
          <span>{sourceLabel}</span>
        </div>
        <span className="compound-temporality-action">/ {actionLabel}</span>
      </div>

      <div className="compound-temporality-card-meta is-range">
        <span>{periodLabel}</span>
        <span>{profitLabel}</span>
        <span>{tradeCountLabel}</span>
        <span className={`badge ${validationTone}`}>{validationLabel}</span>
        {temporality.hasSelectionOverlap ? <span className="badge amber compound-overlap-badge">{t('compound.selectionOverlap')}</span> : null}
      </div>

      {temporality.compoundValidation?.notes?.length ? (
        <div className="compound-card-tags is-compact">
          {temporality.compoundValidation.notes.slice(0, 3).map((reason) => (
            <span key={reason} className="badge neutral">{reason}</span>
          ))}
        </div>
      ) : null}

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

function CompoundCapitalChart({ timeline = [], segments = [], showReferences = true, tradeCount = 0, finalCapital = 1, selectedDayOfYear = null, onDaySelect = null, compact = false, t }) {
  const [hoveredDayOfYear, setHoveredDayOfYear] = useState(null)
  const chartTimeline = timeline.length >= 2
    ? timeline
    : [
        { id: 'capital-start', kind: 'anchor', progress: 0, capitalMultiple: 1 },
        { id: 'capital-end', kind: 'anchor', progress: 1, capitalMultiple: 1 },
      ]

  const width = compact ? 960 : 1280
  const height = compact ? 236 : 420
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
  const projectedSegments = showReferences ? buildProjectedCapitalSegments(segments, padding.left, plotWidth, padding.top, plotHeight) : []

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
  const hoveredSegment = hoveredDayOfYear
    ? resolveHoveredSegment(projectedSegments, hoveredDayOfYear)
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
        <span>{hoveredDayOfYear ? t('compound.chartCursor', { date: formatDayOfYear(hoveredDayOfYear) }) : selectedDayOfYear ? t('compound.chartActiveDate', { date: formatDayOfYear(selectedDayOfYear) }) : tradeCount ? t('compound.chartWithTrades') : t('compound.chartBaseVisible')}</span>
        <strong className={finalCapital >= 1 ? 'is-profit' : 'is-loss'}>{`${finalCapital.toFixed(2)}x ${t('compound.finalShort')}`}</strong>
      </div>

      <div className="compound-capital-chart-shell">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="compound-capital-svg is-interactive"
          role="img"
          aria-label={t('compound.chartAria')}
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

          {projectedSegments.map((segment) => (
            <g key={segment.id}>
              <rect
                x={segment.x}
                y={segment.y}
                width={segment.width}
                height={segment.height}
                rx="0"
                className="compound-capital-segment-band"
                style={{ '--compound-segment-color': segment.color.fill, '--compound-segment-stroke': segment.color.stroke }}
              />
              <line
                x1={segment.x}
                y1={padding.top}
                x2={segment.x}
                y2={height - padding.bottom}
                className="compound-capital-segment-line"
                style={{ '--compound-segment-stroke': segment.color.stroke }}
              />
              <line
                x1={segment.x + segment.width}
                y1={padding.top}
                x2={segment.x + segment.width}
                y2={height - padding.bottom}
                className="compound-capital-segment-line"
                style={{ '--compound-segment-stroke': segment.color.stroke }}
              />
              {segment.showLabel ? (
                <text x={segment.x + 6} y={segment.y + 14} className="compound-capital-segment-label" style={{ '--compound-segment-text': segment.color.text }}>
                  {segment.shortLabel}
                </text>
              ) : null}
              <title>{`${segment.fullLabel} · ${segment.periodLabel} · ${segment.durationLabel} · ${formatSignedPercent(segment.returnPct, 2)}`}</title>
            </g>
          ))}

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
              {showReferences && hoveredSegment ? (
                <g transform={`translate(${Math.max(padding.left + 8, Math.min(hoveredMarkerX + 12, width - 188))}, ${padding.top + 10})`}>
                  <rect width="176" height="74" rx="8" className="compound-capital-hover-segment-card" />
                  <text x="10" y="17" className="compound-capital-hover-segment-kicker">{t('compound.activeSegment')}</text>
                  <text x="10" y="33" className="compound-capital-hover-segment-title">{hoveredSegment.shortLabel}</text>
                  <text x="10" y="47" className="compound-capital-hover-segment-copy">{hoveredSegment.fullLabel}</text>
                  <text x="10" y="61" className="compound-capital-hover-segment-copy">{`${hoveredSegment.periodLabel} · ${hoveredSegment.durationLabel}`}</text>
                  <text x="166" y="61" textAnchor="end" className={`compound-capital-hover-segment-return ${hoveredSegment.returnPct >= 0 ? 'is-profit' : 'is-loss'}`}>{formatSignedPercent(hoveredSegment.returnPct, 2)}</text>
                </g>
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
          <path d={linePath} className="compound-capital-line-ghost" />
          <path d={linePath} className="compound-capital-line" />

          {tradePoints.map((point) => (
            <circle
              key={point.id}
              cx={point.x}
              cy={point.y}
              r={point.kind === 'entry' ? '3.2' : '3.8'}
              className={`compound-capital-dot ${point.kind === 'entry' ? 'is-entry' : 'is-exit'} ${point.returnPct >= 0 ? 'is-profit' : 'is-loss'}`}
            >
              <title>{`${point.temporalityName} · ${point.kind === 'entry' ? t('compound.entry') : t('compound.exit')} · ${point.dateLabel} · ${formatSignedPercent(point.returnPct, 2)} · ${formatCapitalMultiple(point.capitalMultiple)}`}</title>
            </circle>
          ))}
        </svg>
      </div>

      <div className="compound-capital-footer">
        <span>{t('compound.base')}</span>
        <span>{t('compound.avgOperationsFooter', { count: tradeCount })}</span>
      </div>

      {!tradeCount ? <p className="empty-copy compound-capital-empty">{t('compound.capitalGrowthEmpty')}</p> : null}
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

function buildCompoundSummary(selectedTemporalities, overlapPairs = [], overlapResolutions = {}, options = {}) {
  const capitalMode = options?.capitalMode === 'full' ? 'full' : 'conservative'
  const eligibleTemporalities = selectedTemporalities.filter((temporality) => temporality?.compoundValidation?.isEligible)
  const validatedTemporalities = eligibleTemporalities.filter((temporality) => temporality.hasOutOfSampleValidation)
  const pendingValidationTemporalities = eligibleTemporalities.filter((temporality) => !temporality.hasOutOfSampleValidation)
  const rejectedTemporalities = selectedTemporalities.filter((temporality) => !temporality?.compoundValidation?.isEligible)
  const warningTemporalities = eligibleTemporalities.filter((temporality) => temporality?.compoundValidation?.warnings?.length)
  const coverageCounts = Array.from({ length: DAYS_IN_YEAR + 1 }, () => 0)
  const averagedOperations = buildAdjustedOperations(eligibleTemporalities, overlapPairs, overlapResolutions)
    .filter((operation) => operation.effectivePeriod && Number.isFinite(operation.returnPct) && operation.tradeCount > 0)

  averagedOperations.forEach((operation) => {
    expandPeriodToDays(operation.effectivePeriod).forEach((day) => {
      coverageCounts[day] += 1
    })
  })

  averagedOperations.sort((left, right) => toTimestamp(left.entryTimestamp) - toTimestamp(right.entryTimestamp))

  const optimisticCapital = compoundOperations(averagedOperations)
  const conservativeCapital = compoundOperations(averagedOperations, COMPOUND_REALISM_PROFILE)

  const coverageDays = coverageCounts.slice(1).filter((count) => count > 0).length
  const overlapDays = coverageCounts.slice(1).filter((count) => count > 1).length
  const uncoveredDays = DAYS_IN_YEAR - coverageDays
  const activeCapital = capitalMode === 'full' ? optimisticCapital : conservativeCapital
  const capitalTimeline = buildCapitalTimeline(averagedOperations, capitalMode === 'full' ? null : COMPOUND_REALISM_PROFILE)

  return {
    totalTrades: averagedOperations.length,
    compoundedReturnPct: (activeCapital - 1) * 100,
    capitalMultiple: activeCapital,
    conservativeCompoundedReturnPct: (conservativeCapital - 1) * 100,
    conservativeCapitalMultiple: conservativeCapital,
    optimisticCompoundedReturnPct: (optimisticCapital - 1) * 100,
    optimisticCapitalMultiple: optimisticCapital,
    coveragePct: (coverageDays / DAYS_IN_YEAR) * 100,
    overlapDays,
    uncoveredDays,
    monthCoverage: buildMonthCoverage(coverageCounts),
    capitalTimeline,
    chartSegments: buildChartSegments(averagedOperations),
    capitalTimelineTradeCount: capitalTimeline.filter((point) => point.kind === 'exit').length,
    gapLabels: describeDayRanges(coverageCounts, (count) => count === 0),
    overlapLabels: describeDayRanges(coverageCounts, (count) => count > 1),
    latestTrades: averagedOperations.slice(-8).reverse(),
    overlappingTrades: countOverlappingTrades(averagedOperations),
    eligibleTemporalities: eligibleTemporalities.length,
    warningTemporalities: warningTemporalities.length,
    validatedTemporalities: validatedTemporalities.length,
    pendingValidationTemporalities: pendingValidationTemporalities.length,
    rejectedTemporalities,
    rejectedTemporalityLabels: rejectedTemporalities.map((temporality) => `${temporality.assetLabel} · ${temporality.name}`),
    overlapPairs: overlapPairs.map((pair) => ({
      ...pair,
      resolution: getResolvedOverlapResolution(pair, overlapResolutions),
      resolutionLabel: describeOverlapResolution(pair, getResolvedOverlapResolution(pair, overlapResolutions)),
    })),
  }
}

function buildAdjustedOperations(selectedTemporalities, overlapPairs, overlapResolutions) {
  const operations = selectedTemporalities
    .filter((temporality) => temporality.period && Number.isFinite(temporality.averageReturnPct))
    .map((temporality) => createAverageOperation(temporality))

  const operationMap = new Map(operations.map((operation) => [operation.temporalityId, [operation]]))

  overlapPairs.forEach((pair) => {
    const firstOperations = operationMap.get(pair.first.id) || []
    const secondOperations = operationMap.get(pair.second.id) || []
    const activeOverlap = findActiveOverlapPair(firstOperations, secondOperations)
    if (!activeOverlap) {
      return
    }

    const { firstOperation: first, secondOperation: second, firstBounds, secondBounds } = activeOverlap

    if (secondBounds.startDay > firstBounds.endDay) {
      return
    }

    const resolution = getResolvedOverlapResolution(pair, overlapResolutions)

    if (pair.type === 'absorbed') {
      if (resolution === 'split-first-around-second') {
        const replacement = buildAbsorbedSplitOperations(first, secondBounds)
        operationMap.set(pair.first.id, replaceOperationInCollection(firstOperations, first.id, replacement))
      } else {
        operationMap.set(pair.second.id, [])
      }
      return
    }

    if (resolution === 'keep-second-entry') {
      const nextEnd = secondBounds.startDay - 1
      const updatedFirst = nextEnd >= firstBounds.startDay
        ? cloneOperationWithPeriod(first, {
          start: cloneMonthDay(first.effectivePeriod.start),
          end: dayOfYearToMonthDay(nextEnd),
        })
        : null
      operationMap.set(pair.first.id, replaceOperationInCollection(firstOperations, first.id, updatedFirst ? [updatedFirst] : []))
    } else {
      const nextStart = firstBounds.endDay + 1
      const updatedSecond = nextStart <= secondBounds.endDay
        ? cloneOperationWithPeriod(second, {
          start: dayOfYearToMonthDay(nextStart),
          end: cloneMonthDay(second.effectivePeriod.end),
        })
        : null
      operationMap.set(pair.second.id, replaceOperationInCollection(secondOperations, second.id, updatedSecond ? [updatedSecond] : []))
    }
  })

  return Array.from(operationMap.values()).flat().map((operation) => finalizeOperation(operation))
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
    const firstBounds = getLinearPeriodBounds(first.period)
    if (!firstBounds) {
      continue
    }

    for (let nextIndex = index + 1; nextIndex < ordered.length; nextIndex += 1) {
      const second = ordered[nextIndex]
      const secondBounds = getLinearPeriodBounds(second.period)
      if (!secondBounds) {
        continue
      }
      if (secondBounds.startDay > firstBounds.endDay) {
        break
      }

      pairs.push({
        id: `${first.id}__${second.id}`,
        first,
        second,
        type: secondBounds.endDay <= firstBounds.endDay ? 'absorbed' : 'partial',
        overlapLabel: `${formatDayOfYear(secondBounds.startDay)} -> ${formatDayOfYear(Math.min(firstBounds.endDay, secondBounds.endDay))}`,
      })
    }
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
  if (pair.type === 'absorbed') {
    if (resolution === 'split-first-around-second') {
      return `Se parte ${pair.first.assetLabel} en dos fragmentos para recorrer ${pair.second.assetLabel} en el medio.`
    }
    return `${pair.second.assetLabel} queda fuera porque su ventana queda absorbida dentro de ${pair.first.assetLabel}.`
  }

  if (resolution === 'keep-second-entry') {
    return `Se conserva la entrada de ${pair.second.assetLabel} y se recorta la salida de ${pair.first.assetLabel}.`
  }
  return `Se conserva la salida de ${pair.first.assetLabel} y se desplaza la entrada de ${pair.second.assetLabel}.`
}

function createAverageOperation(temporality, overrides = {}) {
  return finalizeOperation({
    id: overrides.id || `${temporality.id}-average`,
    temporalityId: temporality.id,
    temporalityName: overrides.temporalityName || temporality.name,
    assetLabel: temporality.assetLabel,
    sourcePeriod: clonePeriod(temporality.period),
    tradePeriod: clonePeriod(overrides.tradePeriod || temporality.period),
    effectivePeriod: clonePeriod(overrides.effectivePeriod || temporality.period),
    visualizationCandles: Array.isArray(temporality.visualizationCandles) ? temporality.visualizationCandles : [],
    trades: Array.isArray(temporality.trades) ? temporality.trades : [],
    fragmentLabel: overrides.fragmentLabel || '',
  })
}

function cloneOperationWithPeriod(operation, effectivePeriod, overrides = {}) {
  return finalizeOperation({
    ...operation,
    id: overrides.id || operation.id,
    temporalityName: overrides.temporalityName || operation.temporalityName,
    fragmentLabel: overrides.fragmentLabel ?? operation.fragmentLabel,
    sourcePeriod: clonePeriod(operation.sourcePeriod),
    tradePeriod: clonePeriod(overrides.tradePeriod || operation.tradePeriod || operation.sourcePeriod),
    effectivePeriod: clonePeriod(effectivePeriod),
    visualizationCandles: Array.isArray(operation.visualizationCandles) ? operation.visualizationCandles : [],
    trades: Array.isArray(operation.trades) ? operation.trades : [],
  })
}

function finalizeOperation(operation) {
  const effectivePeriod = clonePeriod(operation.effectivePeriod)
  const tradePeriod = clonePeriod(operation.tradePeriod || operation.sourcePeriod || effectivePeriod)
  const filteredTrades = filterTradesForPeriod(operation.trades, tradePeriod)
  const returnPct = resolveOperationReturnPct(operation, effectivePeriod, filteredTrades)
  const expectedReturnPct = computeConservativeOperationReturnPct(returnPct, COMPOUND_REALISM_PROFILE)
  const tradeCount = filteredTrades.length
  const fragmentPrefix = operation.fragmentLabel ? `${operation.fragmentLabel} · ` : ''

  return {
    ...operation,
    effectivePeriod,
    tradePeriod,
    returnPct,
    expectedReturnPct,
    tradeCount,
    filteredTrades,
    entryTimestamp: buildReferenceIsoFromMonthDay(effectivePeriod?.start),
    exitTimestamp: buildReferenceIsoFromMonthDay(effectivePeriod?.end, true),
    periodLabel: effectivePeriod
      ? `${formatMonthDay(effectivePeriod.start)} -> ${formatMonthDay(effectivePeriod.end)}`
      : 'Sin rango calendario',
    grossTimestampLabel: tradeCount
      ? `${fragmentPrefix}${tradeCount} trades · bruto ${formatSignedPercent(returnPct, 4)}`
      : `${fragmentPrefix}Sin trades promedio en el intervalo`,
    timestampLabel: tradeCount
      ? `${fragmentPrefix}${tradeCount} trades · neto esp. ${formatSignedPercent(expectedReturnPct, 4)}`
      : `${fragmentPrefix}Sin trades promedio en el intervalo`,
  }
}

function resolveOperationReturnPct(operation, effectivePeriod, fallbackTrades) {
  const tradeAdjustedReturnPct = computePeriodReturnFromTrades(
    fallbackTrades,
    operation.sourcePeriod || operation.tradePeriod || effectivePeriod,
    effectivePeriod,
  )
  if (Number.isFinite(tradeAdjustedReturnPct)) {
    return tradeAdjustedReturnPct
  }

  const seasonalReturnPct = computePeriodReturnFromCandles(operation.visualizationCandles, effectivePeriod)
  if (Number.isFinite(seasonalReturnPct)) {
    return seasonalReturnPct
  }

  return resolveAverageTradeReturnPct(fallbackTrades)
}

function computePeriodReturnFromCandles(candles, period) {
  const seasonalSeries = buildSeasonalAverageSeries(candles)
  const bounds = getLinearPeriodBounds(period)
  if (!seasonalSeries.length || !bounds) {
    return Number.NaN
  }

  const segment = seasonalSeries
    .map((point) => ({ ...point, dayOfYear: toDayOfYear(point) }))
    .filter((point) => point.dayOfYear >= bounds.startDay && point.dayOfYear <= bounds.endDay)

  if (!segment.length) {
    return Number.NaN
  }

  const factor = segment.reduce((capital, point) => {
    const dailyReturn = Number(point.averageReturn || 0)
    if (!Number.isFinite(dailyReturn)) {
      return capital
    }
    return capital * (1 + dailyReturn)
  }, 1)

  return Number.isFinite(factor) ? (factor - 1) * 100 : Number.NaN
}

function computePeriodReturnFromTrades(trades, sourcePeriod, effectivePeriod) {
  if (!Array.isArray(trades) || !trades.length) {
    return Number.NaN
  }

  const sourceBounds = getLinearPeriodBounds(sourcePeriod)
  const effectiveBounds = getLinearPeriodBounds(effectivePeriod)
  if (!sourceBounds || !effectiveBounds) {
    return Number.NaN
  }

  const entryOffsetDays = Math.max(0, effectiveBounds.startDay - sourceBounds.startDay)
  const exitOffsetDays = Math.max(0, sourceBounds.endDay - effectiveBounds.endDay)

  const adjustedReturns = trades
    .map((trade) => scaleTradeReturnToWindow(trade, entryOffsetDays, exitOffsetDays))
    .filter((value) => Number.isFinite(value))

  if (!adjustedReturns.length) {
    return Number.NaN
  }

  return adjustedReturns.reduce((sum, value) => sum + value, 0) / adjustedReturns.length
}

function scaleTradeReturnToWindow(trade, entryOffsetDays, exitOffsetDays) {
  const originalReturnPct = Number(trade?.return_pct ?? trade?.returnPct)
  const entryTimestamp = resolveTradeTimestamp(trade?.entry_timestamp || trade?.entryTimestamp)
  const exitTimestamp = resolveTradeTimestamp(trade?.exit_timestamp || trade?.exitTimestamp)
  if (!Number.isFinite(originalReturnPct) || !entryTimestamp || !exitTimestamp || exitTimestamp < entryTimestamp) {
    return Number.NaN
  }

  const fullDays = diffCalendarDaysInclusive(entryTimestamp, exitTimestamp)
  if (fullDays <= 0) {
    return Number.NaN
  }

  const adjustedEntry = addUtcDays(entryTimestamp, entryOffsetDays)
  const adjustedExit = addUtcDays(exitTimestamp, -exitOffsetDays)
  if (adjustedExit < adjustedEntry) {
    return Number.NaN
  }

  const effectiveDays = diffCalendarDaysInclusive(adjustedEntry, adjustedExit)
  const durationRatio = Math.max(0, Math.min(1, effectiveDays / fullDays))
  const factor = 1 + (originalReturnPct / 100)
  if (!Number.isFinite(factor)) {
    return Number.NaN
  }
  if (factor <= 0) {
    return originalReturnPct * durationRatio
  }

  return (Math.pow(factor, durationRatio) - 1) * 100
}

function resolveTradeTimestamp(value) {
  const timestamp = Date.parse(value || '')
  return Number.isFinite(timestamp) ? timestamp : 0
}

function addUtcDays(timestamp, dayDelta) {
  const date = new Date(timestamp)
  date.setUTCDate(date.getUTCDate() + dayDelta)
  return date.getTime()
}

function diffCalendarDaysInclusive(startTimestamp, endTimestamp) {
  const start = new Date(startTimestamp)
  const end = new Date(endTimestamp)
  const startUtc = Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), start.getUTCDate())
  const endUtc = Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), end.getUTCDate())
  return Math.floor((endUtc - startUtc) / 86400000) + 1
}

function findActiveOverlapPair(firstOperations, secondOperations) {
  const orderedFirst = [...firstOperations].reverse()

  for (const firstOperation of orderedFirst) {
    const firstBounds = getLinearPeriodBounds(firstOperation.effectivePeriod)
    if (!firstBounds) {
      continue
    }

    for (const secondOperation of secondOperations) {
      const secondBounds = getLinearPeriodBounds(secondOperation.effectivePeriod)
      if (!secondBounds) {
        continue
      }

      if (secondBounds.startDay > firstBounds.endDay || secondBounds.endDay < firstBounds.startDay) {
        continue
      }

      return {
        firstOperation,
        secondOperation,
        firstBounds,
        secondBounds,
      }
    }
  }

  return null
}

function replaceOperationInCollection(operations, targetId, replacementOperations) {
  const next = []
  operations.forEach((operation) => {
    if (operation.id === targetId) {
      replacementOperations.forEach((replacement) => next.push(replacement))
      return
    }
    next.push(operation)
  })
  return next
}

function buildAbsorbedSplitOperations(operation, secondBounds) {
  const firstBounds = getLinearPeriodBounds(operation.effectivePeriod)
  if (!firstBounds) {
    return [operation]
  }

  const fragments = []
  const beforeEnd = secondBounds.startDay - 1
  if (beforeEnd >= firstBounds.startDay) {
    fragments.push(cloneOperationWithPeriod(operation, {
      start: cloneMonthDay(operation.effectivePeriod.start),
      end: dayOfYearToMonthDay(beforeEnd),
    }, {
      id: `${operation.temporalityId}-segment-1-average`,
      temporalityName: `${operation.temporalityName} · tramo 1`,
      fragmentLabel: 'Fragmento 1',
    }))
  }

  const afterStart = secondBounds.endDay + 1
  if (afterStart <= firstBounds.endDay) {
    fragments.push(cloneOperationWithPeriod(operation, {
      start: dayOfYearToMonthDay(afterStart),
      end: cloneMonthDay(operation.effectivePeriod.end),
    }, {
      id: `${operation.temporalityId}-segment-2-average`,
      temporalityName: `${operation.temporalityName} · tramo 2`,
      fragmentLabel: 'Fragmento 2',
    }))
  }

  return fragments
}

function normalizeOverlapRulesForPairs(overlapPairs, overlapRules = {}) {
  const normalized = {}
  overlapPairs.forEach((pair) => {
    normalized[pair.id] = getResolvedOverlapResolution(pair, overlapRules)
  })
  return normalized
}

function getResolvedOverlapResolution(pair, overlapRules = {}) {
  const resolution = String(overlapRules?.[pair.id] || '').trim()
  return getOverlapResolutionOptions(pair).includes(resolution) ? resolution : getDefaultOverlapResolution(pair)
}

function getDefaultOverlapResolution(pair) {
  return pair.type === 'absorbed' ? 'remove-second' : 'keep-first-exit'
}

function getOverlapResolutionOptions(pair) {
  return pair.type === 'absorbed'
    ? ['remove-second', 'split-first-around-second']
    : ['keep-first-exit', 'keep-second-entry']
}

function buildOverlapChoiceDefinitions(pair) {
  if (pair.type === 'absorbed') {
    return [
      {
        value: 'remove-second',
        label: `Eliminar ${pair.second.assetLabel} porque queda absorbida dentro de ${pair.first.assetLabel}`,
      },
      {
        value: 'split-first-around-second',
        label: `Salir de ${pair.first.assetLabel}, recorrer ${pair.second.assetLabel} y volver a entrar en ${pair.first.assetLabel}`,
      },
    ]
  }

  return [
    {
      value: 'keep-first-exit',
      label: `Conservar salida del primero (${formatMonthDay(pair.first.period.end)}) y correr entrada del segundo`,
    },
    {
      value: 'keep-second-entry',
      label: `Conservar entrada del segundo (${formatMonthDay(pair.second.period.start)}) y recortar salida del primero`,
    },
  ]
}

function filterTradesForPeriod(trades, period) {
  const bounds = getLinearPeriodBounds(period)
  if (!Array.isArray(trades) || !bounds) {
    return []
  }

  return trades.filter((trade) => {
    const tradeBounds = resolveTradeBoundsDayOfYear(trade)
    return Boolean(tradeBounds && tradeBounds.endDay >= bounds.startDay && tradeBounds.startDay <= bounds.endDay)
  })
}

function resolveTradeBoundsDayOfYear(trade) {
  const entryTimestamp = resolveTradeTimestamp(trade?.entry_timestamp || trade?.entryTimestamp || trade?.timestamp)
  const exitTimestamp = resolveTradeTimestamp(trade?.exit_timestamp || trade?.exitTimestamp || trade?.entry_timestamp || trade?.entryTimestamp || trade?.timestamp)
  if (!entryTimestamp || !exitTimestamp) {
    return null
  }

  const entryDate = new Date(entryTimestamp)
  const exitDate = new Date(exitTimestamp)
  if (Number.isNaN(entryDate.getTime()) || Number.isNaN(exitDate.getTime())) {
    return null
  }

  return {
    startDay: toDayOfYear({ month: entryDate.getUTCMonth() + 1, day: entryDate.getUTCDate() }),
    endDay: toDayOfYear({ month: exitDate.getUTCMonth() + 1, day: exitDate.getUTCDate() }),
  }
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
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

function buildCapitalTimeline(trades, profile = null) {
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
    const points = buildOperationCurvePoints(trade, capitalMultiple, entryProgress, exitProgress, profile)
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

function buildChartSegments(operations) {
  if (!Array.isArray(operations) || !operations.length) {
    return []
  }

  return operations
    .map((operation, index) => {
      const entryTimestamp = toReferenceTimestamp(operation.entryTimestamp)
      const exitTimestamp = toReferenceTimestamp(operation.exitTimestamp)
      const bounds = getLinearPeriodBounds(operation.effectivePeriod)
      if (!entryTimestamp || !exitTimestamp) {
        return null
      }

      return {
        id: `${operation.id}-segment`,
        startProgress: toYearProgress(entryTimestamp, index),
        endProgress: toYearProgress(exitTimestamp, index + 1),
        startDay: bounds?.startDay || 0,
        endDay: bounds?.endDay || 0,
        shortLabel: buildOperationSegmentShortLabel(operation),
        fullLabel: `${operation.assetLabel} · ${operation.temporalityName}`,
        periodLabel: operation.periodLabel,
        durationLabel: formatSegmentDurationLabel(bounds),
        returnPct: operation.returnPct,
        tradeCount: operation.tradeCount,
        color: pickOperationSegmentColor(operation, index),
      }
    })
    .filter((segment) => segment && Number.isFinite(segment.startProgress) && Number.isFinite(segment.endProgress) && segment.endProgress >= segment.startProgress)
}

function buildProjectedCapitalSegments(segments, plotLeft, plotWidth, plotTop, plotHeight) {
  if (!Array.isArray(segments) || !segments.length) {
    return []
  }

  const lanes = []
  const laneHeight = 20
  const laneGap = 6

  return segments.map((segment) => {
    let laneIndex = lanes.findIndex((laneEnd) => segment.startProgress > laneEnd)
    if (laneIndex === -1) {
      laneIndex = lanes.length
      lanes.push(segment.endProgress)
    } else {
      lanes[laneIndex] = segment.endProgress
    }

    const x = plotLeft + segment.startProgress * plotWidth
    const width = Math.max(10, (segment.endProgress - segment.startProgress) * plotWidth)
    const y = plotTop + 8 + laneIndex * (laneHeight + laneGap)
    return {
      ...segment,
      laneIndex,
      x,
      y,
      width,
      height: plotHeight,
      showLabel: width >= 56,
    }
  })
}

function buildOperationSegmentShortLabel(operation) {
  const assetLabel = String(operation.assetLabel || '').trim()
  const fragmentLabel = String(operation.fragmentLabel || '').trim()
  if (fragmentLabel) {
    return `${assetLabel || operation.temporalityName} ${fragmentLabel.replace('Fragmento', 'F')}`
  }
  return assetLabel || operation.temporalityName
}

function pickOperationSegmentColor(operation, index) {
  const seed = `${operation.temporalityId || operation.id || index}`
  let hash = 0
  for (let charIndex = 0; charIndex < seed.length; charIndex += 1) {
    hash = seed.charCodeAt(charIndex) + ((hash << 5) - hash)
  }
  return COMPOUND_SEGMENT_PALETTE[Math.abs(hash) % COMPOUND_SEGMENT_PALETTE.length]
}

function resolveHoveredSegment(segments, dayOfYear) {
  return segments
    .filter((segment) => dayOfYear >= segment.startDay && dayOfYear <= segment.endDay)
    .sort((left, right) => {
      if (left.laneIndex !== right.laneIndex) {
        return right.laneIndex - left.laneIndex
      }
      return (left.endDay - left.startDay) - (right.endDay - right.startDay)
    })[0] || null
}

function formatSegmentDurationLabel(bounds) {
  if (!bounds?.startDay || !bounds?.endDay) {
    return 'duracion no disponible'
  }
  const totalDays = bounds.endDay - bounds.startDay + 1
  return `${totalDays} dias`
}

const COMPOUND_SEGMENT_PALETTE = [
  { fill: 'rgba(14, 165, 233, 0.09)', stroke: 'rgba(2, 132, 199, 0.52)', text: '#7dd3fc' },
  { fill: 'rgba(16, 185, 129, 0.09)', stroke: 'rgba(5, 150, 105, 0.5)', text: '#86efac' },
  { fill: 'rgba(249, 115, 22, 0.09)', stroke: 'rgba(234, 88, 12, 0.5)', text: '#fdba74' },
  { fill: 'rgba(239, 68, 68, 0.08)', stroke: 'rgba(220, 38, 38, 0.5)', text: '#fda4af' },
  { fill: 'rgba(168, 85, 247, 0.09)', stroke: 'rgba(147, 51, 234, 0.5)', text: '#d8b4fe' },
  { fill: 'rgba(234, 179, 8, 0.09)', stroke: 'rgba(202, 138, 4, 0.5)', text: '#fde68a' },
  { fill: 'rgba(20, 184, 166, 0.09)', stroke: 'rgba(13, 148, 136, 0.5)', text: '#99f6e4' },
  { fill: 'rgba(99, 102, 241, 0.09)', stroke: 'rgba(79, 70, 229, 0.5)', text: '#c7d2fe' },
]

function buildOperationCurvePoints(trade, capitalBase, entryProgress, exitProgress, profile = null) {
  const timelineReturnPct = Number.isFinite(trade.expectedReturnPct) && profile ? trade.expectedReturnPct : Number(trade.returnPct)
  const targetFactor = profile
    ? Math.max(0.05, 1 + (timelineReturnPct / 100))
    : resolveOperationCapitalFactor(timelineReturnPct, profile)
  const shapePoints = buildOperationShapeSeries(trade.visualizationCandles, trade.effectivePeriod, targetFactor)

  const points = [
    {
      id: `${trade.id}-entry`,
      kind: 'entry',
      progress: entryProgress,
      capitalMultiple: capitalBase,
      temporalityName: trade.temporalityName,
      returnPct: timelineReturnPct,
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
      returnPct: timelineReturnPct,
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
      returnPct: timelineReturnPct,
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

function sortTemporalities(items, sortBy, direction) {
  const multiplier = direction === 'desc' ? -1 : 1
  return [...(items || [])].sort((left, right) => {
    const comparison = compareTemporalities(left, right, sortBy)
    if (comparison !== 0) {
      return comparison * multiplier
    }
    return String(left?.name || '').localeCompare(String(right?.name || ''))
  })
}

function compareTemporalities(left, right, sortBy) {
  if (sortBy === 'exit_date') {
    return compareNumericValues(toDayOfYear(right?.period?.end), toDayOfYear(left?.period?.end)) * -1
  }
  if (sortBy === 'profit') {
    return compareNumericValues(left?.profitPct, right?.profitPct)
  }
  if (sortBy === 'days') {
    return compareNumericValues(left?.periodDayCount, right?.periodDayCount)
  }
  if (sortBy === 'score') {
    return compareNumericValues(left?.score, right?.score)
  }
  return compareNumericValues(toDayOfYear(left?.period?.start), toDayOfYear(right?.period?.start))
}

function compareNumericValues(left, right) {
  const leftValue = Number.isFinite(Number(left)) ? Number(left) : Number.MAX_SAFE_INTEGER
  const rightValue = Number.isFinite(Number(right)) ? Number(right) : Number.MAX_SAFE_INTEGER
  if (leftValue === rightValue) {
    return 0
  }
  return leftValue < rightValue ? -1 : 1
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
      if (!current || compareTemporalityJobs(job, current) > 0) {
        index.set(key, job)
      }
    })
  })

  return index
}

function compareTemporalityJobs(leftJob, rightJob) {
  const scoreDelta = resolveJobScore(leftJob) - resolveJobScore(rightJob)
  if (scoreDelta !== 0) {
    return scoreDelta
  }
  return resolveJobProfit(leftJob) - resolveJobProfit(rightJob)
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
  return Number(resolveJobMetricSource(job)?.net_profit_pct ?? 0)
}

function resolveJobScore(job) {
  const score = Number(resolveJobMetricSource(job)?.score)
  return Number.isFinite(score) ? score : resolveJobProfit(job)
}

function resolveJobTradeCount(job, trades = []) {
  const totalTrades = Number(resolveJobMetricSource(job)?.total_trades)
  if (Number.isFinite(totalTrades) && totalTrades >= 0) {
    return totalTrades
  }
  return Array.isArray(trades) ? trades.length : 0
}

function resolveJobPeriodDayCount(job) {
  const periodDayCount = Number(resolveJobMetricSource(job)?.period_day_count)
  return Number.isFinite(periodDayCount) && periodDayCount > 0 ? periodDayCount : Number.NaN
}

function resolveJobMetricSource(job) {
  return job?.result?.best_result?.test_metrics || job?.result?.best_result?.metrics || null
}

function resolveTemporalityMetricSource(algorithm, job) {
  return resolveJobMetricSource(job) || algorithm?.metrics || null
}

function resolveMetricNumber(value, fallback = Number.NaN) {
  const numeric = Number(value)
  if (numeric === Number.POSITIVE_INFINITY || numeric === Number.NEGATIVE_INFINITY) {
    return numeric
  }
  return Number.isFinite(numeric) ? numeric : fallback
}

function resolveTemporalityScore(metricSource, { averageReturnPct, trades, periodDayCount }) {
  const explicitScore = resolveMetricNumber(metricSource?.score, Number.NaN)
  if (Number.isFinite(explicitScore)) {
    return explicitScore
  }

  const annualizedProfitPct = resolveMetricNumber(metricSource?.annualized_profit_pct, computeAnnualizedTemporalityProfit(averageReturnPct, periodDayCount))
  const netProfitPct = resolveMetricNumber(metricSource?.net_profit_pct, averageReturnPct)
  const profitBasis = Number.isFinite(annualizedProfitPct) ? annualizedProfitPct : netProfitPct
  const maxDrawdownPct = Math.max(resolveMetricNumber(metricSource?.max_drawdown_pct, 0), 0)
  const profitFactor = resolveMetricNumber(metricSource?.profit_factor, computeTemporalityProfitFactor(trades))
  const totalTrades = Math.max(resolveMetricNumber(metricSource?.total_trades, Array.isArray(trades) ? trades.length : 0), 0)
  const effectivePeriodDays = Math.max(resolveMetricNumber(metricSource?.period_day_count, periodDayCount), 0)

  let score = (0.45 * profitBasis) + (0.35 * capTemporalityProfitFactor(profitFactor) * 100) - (0.20 * maxDrawdownPct) + (0.30 * Math.min(totalTrades, 40)) - (0.12 * effectivePeriodDays)
  if (!Number.isFinite(netProfitPct) || netProfitPct <= 0) {
    score -= 15
  }
  if (isProfitFactorBelowThreshold(profitFactor, 1)) {
    score -= 10
  }
  if (totalTrades < 8) {
    score -= (8 - totalTrades) * 1.5
  }
  return score
}

function computeAnnualizedTemporalityProfit(averageReturnPct, periodDayCount) {
  if (!Number.isFinite(averageReturnPct) || !Number.isFinite(periodDayCount) || periodDayCount <= 0) {
    return Number.NaN
  }
  const periodReturn = averageReturnPct / 100
  if (periodReturn <= -1) {
    return -100
  }
  return (Math.pow(1 + periodReturn, 365 / periodDayCount) - 1) * 100
}

function computeTemporalityProfitFactor(trades) {
  if (!Array.isArray(trades) || !trades.length) {
    return Number.NaN
  }
  const winningTrades = trades.filter((trade) => Number(trade?.net_pnl) > 0)
  const losingTrades = trades.filter((trade) => Number(trade?.net_pnl) < 0)
  const grossProfit = winningTrades.reduce((total, trade) => total + Number(trade?.net_pnl || 0), 0)
  const grossLoss = Math.abs(losingTrades.reduce((total, trade) => total + Number(trade?.net_pnl || 0), 0))
  if (grossLoss > 0) {
    return grossProfit / grossLoss
  }
  return trades.length ? Number.POSITIVE_INFINITY : Number.NaN
}

function capTemporalityProfitFactor(value) {
  if (value === Number.POSITIVE_INFINITY) {
    return 3
  }
  return Number.isFinite(value) ? Math.min(value, 3) : 0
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

function assessCompoundTemporality({ score, tradeCount, profitPct, profitFactor, maxDrawdownPct, hasOutOfSampleValidation }) {
  const hardReasons = []
  const warnings = []
  if (!Number.isFinite(score) || score < COMPOUND_REALISM_PROFILE.minScore) {
    hardReasons.push(`Score < ${COMPOUND_REALISM_PROFILE.minScore}`)
  }
  if (!Number.isFinite(tradeCount) || tradeCount < COMPOUND_REALISM_PROFILE.minTrades) {
    warnings.push(`${COMPOUND_REALISM_PROFILE.minTrades}+ trades`)
  }
  if (!Number.isFinite(profitPct) || profitPct <= 0) {
    hardReasons.push('Profit neto <= 0')
  }
  if (isProfitFactorBelowThreshold(profitFactor, COMPOUND_REALISM_PROFILE.minProfitFactor)) {
    hardReasons.push(`PF < ${COMPOUND_REALISM_PROFILE.minProfitFactor}`)
  }
  if (Number.isFinite(maxDrawdownPct) && maxDrawdownPct > COMPOUND_REALISM_PROFILE.maxDrawdownPct) {
    hardReasons.push(`DD > ${COMPOUND_REALISM_PROFILE.maxDrawdownPct}%`)
  }
  if (!hasOutOfSampleValidation) {
    warnings.push('Sin test OOS')
  }

  return {
    isEligible: hardReasons.length === 0,
    hardReasons,
    warnings,
    notes: [...hardReasons, ...warnings],
  }
}

function computeConservativeOperationReturnPct(returnPct, profile) {
  const tradeFactor = computeConservativeTradeFactor(returnPct, profile)
  return (tradeFactor - 1) * 100
}

function isProfitFactorBelowThreshold(value, threshold) {
  if (value === Number.POSITIVE_INFINITY) {
    return false
  }
  if (!Number.isFinite(value)) {
    return true
  }
  return value < threshold
}

function computeConservativeTradeFactor(returnPct, profile) {
  const grossFactor = 1 + (Number(returnPct) / 100)
  if (!Number.isFinite(grossFactor)) {
    return 1
  }

  const roundTripCostPct = 2 * ((profile?.commissionPctPerSide || 0) + (profile?.slippagePctPerSide || 0))
  const afterCostFactor = grossFactor * Math.max(0, 1 - (roundTripCostPct / 100))
  const tradeEdge = afterCostFactor - 1
  const capitalFraction = Math.max(0, Math.min(1, profile?.capitalFractionPerTrade ?? 1))
  return Math.max(0.05, 1 + (tradeEdge * capitalFraction))
}

function resolveOperationCapitalFactor(returnPct, profile = null) {
  if (!profile) {
    const directFactor = 1 + (Number(returnPct) / 100)
    return Number.isFinite(directFactor) ? Math.max(0.05, directFactor) : 1
  }
  return computeConservativeTradeFactor(returnPct, profile)
}

function compoundOperations(operations, profile = null) {
  return operations.reduce((capital, operation) => capital * resolveOperationCapitalFactor(operation.returnPct, profile), 1)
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