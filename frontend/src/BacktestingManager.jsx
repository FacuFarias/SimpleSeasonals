import { useDeferredValue, useEffect, useMemo, useState } from 'react'
import BacktestVisualization from './BacktestVisualization'
import { usePlatformData } from './PlatformContext'
import {
  createBacktestJob,
  createCustomAlgorithm,
  deleteCustomAlgorithm,
  deleteBacktestJob,
  fetchAlgorithms,
  fetchBacktestCatalog,
  fetchBestBacktestPair,
  fetchChartData,
  fetchBacktestJob,
  fetchBacktestJobs,
  findBestBacktestPair,
  promoteBacktestJob,
  toggleAlgorithm,
  updateCustomAlgorithm,
} from './api'
import { mergeBacktestCatalog, resolveSeasonalVisualization } from './backtestCatalog'

const DEFAULT_WEIGHTED_AVERAGE_INTENSITY = 50
const SEASONAL_TEST_ONLY_YEAR = 2026
const STD_DEV_SCORE_WEIGHT = 0.75
const INITIAL_SAVED_TEMPORALITIES_LIMIT = 24
const SAVED_TEMPORALITIES_STEP = 16

export default function BacktestingManager({ pushToast, onAlgorithmSaved, initialSelection = null }) {
  const { t } = usePlatformData()
  const [catalog, setCatalog] = useState({ algorithms: [], datasets: [], max_combinations: 0 })
  const [catalogLoading, setCatalogLoading] = useState(true)
  const [jobsLoading, setJobsLoading] = useState(true)
  const [jobs, setJobs] = useState([])
  const [previewDatasetCandles, setPreviewDatasetCandles] = useState([])
  const [previewLoading, setPreviewLoading] = useState(false)
  const [selectedAssetKey, setSelectedAssetKey] = useState('')
  const [assetSearchQuery, setAssetSearchQuery] = useState('')
  const deferredAssetSearchQuery = useDeferredValue(assetSearchQuery)
  const [assetSearchOpen, setAssetSearchOpen] = useState(false)
  const [assetSourceFilter, setAssetSourceFilter] = useState('all')
  const [assetTagFilter, setAssetTagFilter] = useState('all')
  const [selectedAlgorithmId, setSelectedAlgorithmId] = useState('')
  const [selectedDatasetId, setSelectedDatasetId] = useState('')
  const [parameterConfig, setParameterConfig] = useState({})
  const [selectedJobId, setSelectedJobId] = useState('')
  const [selectedJob, setSelectedJob] = useState(null)
  const [selectedJobLoading, setSelectedJobLoading] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [promoting, setPromoting] = useState(false)
  const [togglingAlerts, setTogglingAlerts] = useState(false)
  const [togglingCompoundAvailabilityId, setTogglingCompoundAvailabilityId] = useState('')
  const [togglingSavedAlertId, setTogglingSavedAlertId] = useState('')
  const [deletingTemporalityId, setDeletingTemporalityId] = useState('')
  const [deletingJobId, setDeletingJobId] = useState('')
  const [onlySelectedAssetJobs, setOnlySelectedAssetJobs] = useState(false)
  const [sidebarTab, setSidebarTab] = useState('saved')
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false)
  const [error, setError] = useState('')
  const [manualSelectionRequestId, setManualSelectionRequestId] = useState(0)
  const [manualSelectionPeriod, setManualSelectionPeriod] = useState(null)
  const [saveModalOpen, setSaveModalOpen] = useState(false)
  const [manualTemporalityName, setManualTemporalityName] = useState('')
  const [savingManualTemporality, setSavingManualTemporality] = useState(false)
  const [draftingManualTemporality, setDraftingManualTemporality] = useState(false)
  const [previewConfig, setPreviewConfig] = useState(() => buildInitialPreviewConfig())
  const [weightedAverageConfig, setWeightedAverageConfig] = useState(() => buildInitialWeightedAverageConfig())
  const [scoreConfig, setScoreConfig] = useState(() => buildInitialScoreConfig())
  const [resolvingBestPair, setResolvingBestPair] = useState(false)
  const [bestPairProgressPct, setBestPairProgressPct] = useState(0)
  const [displayedTradesPreview, setDisplayedTradesPreview] = useState([])
  const [visibleSeasonalCandles, setVisibleSeasonalCandles] = useState([])
  const [restoringJob, setRestoringJob] = useState(false)
  const [savedTemporalitiesRenderCount, setSavedTemporalitiesRenderCount] = useState(INITIAL_SAVED_TEMPORALITIES_LIMIT)

  const assetOptions = useMemo(() => {
    const byKey = new Map()
    catalog.datasets.forEach((dataset) => {
      const symbol = String(dataset.symbol || '').trim()
      const market = String(dataset.market || '').trim()
      const key = `${symbol}::${market}`
      const source = resolveDatasetSource(dataset)
      const normalizedTags = Array.isArray(dataset.tags)
        ? dataset.tags.map((tag) => String(tag || '').trim()).filter(Boolean)
        : []
      if (!symbol) {
        return
      }

      const existing = byKey.get(key)
      if (existing) {
        normalizedTags.forEach((tag) => existing.tags.add(tag))
        if (!existing.source && source) {
          existing.source = source
        }
        return
      }

      byKey.set(key, {
        key,
        symbol,
        market,
        source,
        assetClass: String(dataset.asset_class || '').trim(),
        label: market ? `${symbol} · ${market}` : symbol,
        tags: new Set(normalizedTags),
      })
    })

    return Array.from(byKey.values()).map((item) => ({
      ...item,
      tags: Array.from(item.tags).sort((left, right) => left.localeCompare(right)),
    }))
  }, [catalog.datasets])

  const assetTagOptions = useMemo(() => {
    const values = new Set()
    assetOptions.forEach((item) => {
      item.tags.forEach((tag) => values.add(String(tag)))
    })
    return Array.from(values).sort((left, right) => left.localeCompare(right))
  }, [assetOptions])

  const assetSourceOptions = useMemo(
    () => [
      { id: 'all', label: 'Todos' },
      { id: 'yahoo', label: 'Yahoo' },
      { id: 'binance', label: 'Binance' },
    ],
    [],
  )

  const assetDatasets = useMemo(() => {
    if (!selectedAssetKey) {
      return []
    }
    return catalog.datasets.filter((dataset) => `${String(dataset.symbol || '').trim()}::${String(dataset.market || '').trim()}` === selectedAssetKey)
  }, [catalog.datasets, selectedAssetKey])

  const savedTemporalities = useMemo(() => {
    if (!selectedAssetKey) {
      return []
    }
    return catalog.algorithms
      .filter((algorithm) => `${String(algorithm.symbol || '').trim()}::${String(algorithm.market || '').trim()}` === selectedAssetKey)
      .sort((left, right) => String(left.name || '').localeCompare(String(right.name || '')))
  }, [catalog.algorithms, selectedAssetKey])

  const selectedAssetOption = useMemo(
    () => assetOptions.find((item) => item.key === selectedAssetKey) || null,
    [assetOptions, selectedAssetKey],
  )

  const filteredAssetOptions = useMemo(() => {
    const query = deferredAssetSearchQuery.trim().toLowerCase()
    return assetOptions.filter((item) => {
      if (assetSourceFilter !== 'all' && item.source !== assetSourceFilter) {
        return false
      }
      if (assetTagFilter !== 'all' && !item.tags.some((tag) => String(tag).toLowerCase() === assetTagFilter)) {
        return false
      }
      if (!query) {
        return true
      }
      const haystack = `${item.symbol} ${item.market} ${item.label} ${item.source} ${item.assetClass} ${item.tags.join(' ')}`.toLowerCase()
      return haystack.includes(query)
    })
  }, [assetOptions, deferredAssetSearchQuery, assetSourceFilter, assetTagFilter])

  const visibleSavedTemporalities = useMemo(
    () => savedTemporalities.slice(0, savedTemporalitiesRenderCount),
    [savedTemporalities, savedTemporalitiesRenderCount],
  )

  const selectedAlgorithm = useMemo(
    () => savedTemporalities.find((item) => item.id === selectedAlgorithmId) || catalog.algorithms.find((item) => item.id === selectedAlgorithmId) || null,
    [savedTemporalities, catalog.algorithms, selectedAlgorithmId],
  )

  const selectedDataset = useMemo(
    () => catalog.datasets.find((item) => item.id === selectedDatasetId) || null,
    [catalog.datasets, selectedDatasetId],
  )

  const selectedAlgorithmDataset = useMemo(() => {
    const boundDatasetId = String(selectedAlgorithm?.bound_dataset_id || '').trim()
    if (boundDatasetId) {
      return catalog.datasets.find((item) => item.id === boundDatasetId) || null
    }
    return selectedDataset
  }, [catalog.datasets, selectedAlgorithm, selectedDataset])

  const lockedDatasetId = selectedAlgorithm?.bound_dataset_id || ''
  const datasetOptions = lockedDatasetId
    ? catalog.datasets.filter((item) => item.id === lockedDatasetId)
    : assetDatasets

  const previewSegments = useMemo(
    () => buildDatasetPreviewSegments(previewDatasetCandles, selectedAlgorithm?.optimization_summary?.metrics || null),
    [previewDatasetCandles, selectedAlgorithm],
  )

  const canLaunchPreviewBacktest = useMemo(
    () => Boolean(selectedDatasetId) && isPreviewConfigValid(previewConfig),
    [previewConfig, selectedDatasetId],
  )

  useEffect(() => {
    loadInitialState()
  }, [])

  useEffect(() => {
    if (!assetOptions.length) {
      return
    }
    if (!selectedAssetKey || !assetOptions.some((item) => item.key === selectedAssetKey)) {
      setSelectedAssetKey(assetOptions[0].key)
    }
  }, [assetOptions, selectedAssetKey])

  useEffect(() => {
    if (!selectedAssetOption) {
      return
    }
    setAssetSearchQuery(selectedAssetOption.label)
  }, [selectedAssetOption])

  useEffect(() => {
    setSavedTemporalitiesRenderCount(INITIAL_SAVED_TEMPORALITIES_LIMIT)
  }, [selectedAssetKey, selectedAlgorithmId, sidebarTab])

  useEffect(() => {
    if (!savedTemporalities.length) {
      setSelectedAlgorithmId('')
      setSelectedJobId('')
      return
    }
    if (!selectedAlgorithmId || !savedTemporalities.some((item) => item.id === selectedAlgorithmId)) {
      setSelectedAlgorithmId(savedTemporalities[0].id)
    }
  }, [savedTemporalities, selectedAlgorithmId])

  useEffect(() => {
    if (!selectedAlgorithm) {
      return
    }
    setParameterConfig(buildInitialParameterConfig(selectedAlgorithm.parameters))
  }, [selectedAlgorithm])

  useEffect(() => {
    if (!selectedAlgorithmId) {
      setWeightedAverageConfig(buildInitialWeightedAverageConfig())
      setScoreConfig(buildInitialScoreConfig())
      return
    }
    setWeightedAverageConfig(buildInitialWeightedAverageConfig(selectedAlgorithm?.base_params || selectedAlgorithm?.params || null))
    setScoreConfig(buildInitialScoreConfig(selectedAlgorithm?.base_params || selectedAlgorithm?.params || null))
  }, [selectedAlgorithmId, selectedAlgorithm])

  useEffect(() => {
    const resultParameters = selectedJob?.result?.best_result?.parameters
    if (!resultParameters || typeof resultParameters !== 'object') {
      return
    }
    setWeightedAverageConfig(buildInitialWeightedAverageConfig(resultParameters))
    setScoreConfig(buildInitialScoreConfig(resultParameters))
  }, [selectedJobId, selectedJob])

  useEffect(() => {
    setManualSelectionPeriod(null)
    setSaveModalOpen(false)
  }, [selectedAlgorithmId, selectedJobId])

  useEffect(() => {
    setDraftingManualTemporality(false)
  }, [selectedAlgorithmId, selectedJobId, selectedAssetKey])

  useEffect(() => {
    if (selectedAlgorithmId || !manualSelectionPeriod) {
      return
    }
    const entryRange = expandMonthDayRange(manualSelectionPeriod.start, 3)
    const takeProfitRange = expandMonthDayRange(manualSelectionPeriod.end, 3)
    setPreviewConfig((current) => ({
      ...current,
      entryStartMonth: String(entryRange.start.month),
      entryStartDay: String(entryRange.start.day),
      entryEndMonth: String(entryRange.end.month),
      entryEndDay: String(entryRange.end.day),
      takeProfitType: 'date',
      takeProfitStartMonth: String(takeProfitRange.start.month),
      takeProfitStartDay: String(takeProfitRange.start.day),
      takeProfitEndMonth: String(takeProfitRange.end.month),
      takeProfitEndDay: String(takeProfitRange.end.day),
    }))
  }, [manualSelectionPeriod, selectedAlgorithmId])

  useEffect(() => {
    if (!selectedAlgorithmId) {
      setPreviewConfig(buildInitialPreviewConfig())
    }
  }, [selectedAssetKey, selectedAlgorithmId])

  useEffect(() => {
    if (!selectedAlgorithm?.bound_dataset_id) {
      if (!datasetOptions.length) {
        return
      }
      if (!datasetOptions.some((item) => item.id === selectedDatasetId)) {
        setSelectedDatasetId(datasetOptions[0].id)
      }
      return
    }
    if (!catalog.datasets.some((item) => item.id === selectedAlgorithm.bound_dataset_id)) {
      return
    }
    setSelectedDatasetId(selectedAlgorithm.bound_dataset_id)
  }, [catalog.datasets, datasetOptions, selectedAlgorithm, selectedDatasetId])

  useEffect(() => {
    if (!selectedDatasetId) {
      setPreviewDatasetCandles([])
      setPreviewLoading(false)
      return
    }
    let cancelled = false
    let timerId = 0

    async function loadPreview() {
      setPreviewLoading(true)
      try {
        const payload = await fetchChartData(selectedDatasetId)
        if (!cancelled) {
          setPreviewDatasetCandles(Array.isArray(payload?.candles) ? payload.candles : [])
        }
      } catch (previewError) {
        if (!cancelled) {
          setPreviewDatasetCandles([])
          setError(previewError.message)
        }
      } finally {
        if (!cancelled) {
          setPreviewLoading(false)
        }
      }
    }

    timerId = window.setTimeout(loadPreview, selectedJob?.result?.best_result ? 220 : 0)
    return () => {
      cancelled = true
      if (timerId) {
        window.clearTimeout(timerId)
      }
    }
  }, [selectedDatasetId, selectedJob?.result?.best_result])

  useEffect(() => {
    if (!initialSelection || !catalog.algorithms.length || !catalog.datasets.length) {
      return
    }
    const matchedInitialAlgorithm = initialSelection.algorithmId && catalog.algorithms.find((item) => item.id === initialSelection.algorithmId)
      ? catalog.algorithms.find((item) => item.id === initialSelection.algorithmId)
      : null
    if (matchedInitialAlgorithm) {
      setSelectedAssetKey(`${String(matchedInitialAlgorithm.symbol || '').trim()}::${String(matchedInitialAlgorithm.market || '').trim()}`)
    }
    if (initialSelection.algorithmId && catalog.algorithms.some((item) => item.id === initialSelection.algorithmId)) {
      setSelectedAlgorithmId(initialSelection.algorithmId)
    }
    if (initialSelection.datasetId && catalog.datasets.some((item) => item.id === initialSelection.datasetId)) {
      setSelectedDatasetId(initialSelection.datasetId)
    }
    if (initialSelection.jobId) {
      setSelectedJobId(initialSelection.jobId)
    }
  }, [initialSelection, catalog.algorithms, catalog.datasets])

  useEffect(() => {
    if (!selectedJobId) {
      setSelectedJob(null)
      setSelectedJobLoading(false)
      return
    }
    let cancelled = false
    let timerId = 0
    let isFirstSync = true

    async function syncJob() {
      if (!cancelled && isFirstSync) {
        setSelectedJobLoading(true)
      }
      try {
        const job = await fetchBacktestJob(selectedJobId)
        if (cancelled) {
          return
        }
        setSelectedJob(job)
        setJobs((current) => current.map((item) => (item.id === job.id ? job : item)))
        if (job.status === 'pending' || job.status === 'running') {
          timerId = window.setTimeout(syncJob, 1500)
        }
      } catch (loadError) {
        if (!cancelled) {
          setError(loadError.message)
        }
      } finally {
        if (!cancelled) {
          setSelectedJobLoading(false)
        }
        isFirstSync = false
      }
    }

    syncJob()
    return () => {
      cancelled = true
      if (timerId) {
        window.clearTimeout(timerId)
      }
    }
  }, [selectedJobId])

  const matchingTemporalityJobs = useMemo(() => {
    if (!selectedAlgorithm) {
      return []
    }
    return jobs
      .filter((job) => isSameAlgorithmFamily(selectedAlgorithm, job))
      .sort((left, right) => compareMatchingJobs(left, right, selectedAlgorithmDataset))
  }, [jobs, selectedAlgorithm, selectedAlgorithmDataset])

  useEffect(() => {
    if (!selectedAlgorithmId) {
      setSelectedJobId('')
      return
    }
    const preferredJob = matchingTemporalityJobs.find((job) => job.status === 'completed' && !isJobStaleForDataset(job, selectedAlgorithmDataset))
      || matchingTemporalityJobs.find((job) => !isJobStaleForDataset(job, selectedAlgorithmDataset))
      || matchingTemporalityJobs.find((job) => job.id === selectedJobId)
      || matchingTemporalityJobs.find((job) => job.status === 'completed')
      || matchingTemporalityJobs[0]
      || null
    setSelectedJobId(preferredJob?.id || '')
  }, [selectedAlgorithmDataset, selectedAlgorithmId, selectedJobId, matchingTemporalityJobs])

  useEffect(() => {
    const hasFreshCompletedMatchingJob = matchingTemporalityJobs.some((job) => job.status === 'completed' && !isJobStaleForDataset(job, selectedAlgorithmDataset))
    if (!selectedAlgorithmId || !selectedDatasetId || !selectedAlgorithm || hasFreshCompletedMatchingJob || restoringJob) {
      return
    }
    if (!selectedAlgorithm.parameters?.length) {
      return
    }
    const referenceValues = selectedAlgorithm.base_params?.best_parameters || selectedAlgorithm.base_params || null
    if (!referenceValues || typeof referenceValues !== 'object') {
      return
    }

    let cancelled = false

    async function restoreMissingJob() {
      setRestoringJob(true)
      try {
        const job = await createBacktestJob({
          algorithm_id: selectedAlgorithmId,
          dataset_id: selectedDatasetId,
          parameters: buildReferenceJobParameters(selectedAlgorithm.parameters, referenceValues),
        })
        if (cancelled) {
          return
        }
        setJobs((current) => [job, ...current.filter((item) => item.id !== job.id)])
        setSelectedJobId(job.id)
      } catch (restoreError) {
        if (!cancelled) {
          setError(restoreError.message)
        }
      } finally {
        if (!cancelled) {
          setRestoringJob(false)
        }
      }
    }

    restoreMissingJob()
    return () => {
      cancelled = true
    }
  }, [matchingTemporalityJobs, restoringJob, selectedAlgorithm, selectedAlgorithmDataset, selectedAlgorithmId, selectedDatasetId])

  async function loadInitialState(preferredSelection = null) {
    setCatalogLoading(true)
    setJobsLoading(true)
    setError('')
    let hasReportedError = false
    const selection = preferredSelection || initialSelection || {}
    const reportLoadError = (loadError) => {
      if (!hasReportedError) {
        hasReportedError = true
        setError(loadError.message)
      }
      return null
    }

    const catalogPromise = Promise.all([fetchBacktestCatalog(), fetchAlgorithms()])
      .then(([catalogPayload, algorithmsPayload]) => {
        const mergedCatalog = mergeBacktestCatalog(catalogPayload, algorithmsPayload)
        const firstAlgorithm = mergedCatalog.algorithms[0]
        const firstDataset = mergedCatalog.datasets[0]
        const resolvedAlgorithm = selection.algorithmId && mergedCatalog.algorithms.some((item) => item.id === selection.algorithmId)
          ? mergedCatalog.algorithms.find((item) => item.id === selection.algorithmId)
          : (firstAlgorithm || null)
        const fallbackAssetKey = resolvedAlgorithm
          ? `${String(resolvedAlgorithm.symbol || '').trim()}::${String(resolvedAlgorithm.market || '').trim()}`
          : (firstDataset ? `${String(firstDataset.symbol || '').trim()}::${String(firstDataset.market || '').trim()}` : '')
        const resolvedAssetKey = selection.assetKey && mergedCatalog.datasets.some((item) => `${String(item.symbol || '').trim()}::${String(item.market || '').trim()}` === selection.assetKey)
          ? selection.assetKey
          : fallbackAssetKey
        const datasetsForAsset = mergedCatalog.datasets.filter((item) => `${String(item.symbol || '').trim()}::${String(item.market || '').trim()}` === resolvedAssetKey)
        const resolvedDatasetId = selection.datasetId && mergedCatalog.datasets.some((item) => item.id === selection.datasetId)
          ? selection.datasetId
          : (resolvedAlgorithm?.bound_dataset_id || datasetsForAsset[0]?.id || firstDataset?.id || '')

        setCatalog(mergedCatalog)
        setSelectedAssetKey(resolvedAssetKey)
        setSelectedAlgorithmId(resolvedAlgorithm?.id || '')
        setSelectedDatasetId(resolvedDatasetId)
      })
      .catch(reportLoadError)
      .finally(() => {
        setCatalogLoading(false)
      })

    const jobsPromise = fetchBacktestJobs()
      .then((jobsPayload) => {
        const nextJobs = Array.isArray(jobsPayload) ? jobsPayload : []
        setJobs(nextJobs)
        if (selection.jobId && nextJobs.some((item) => item.id === selection.jobId)) {
          setSelectedJobId(selection.jobId)
        }
      })
      .catch(reportLoadError)
      .finally(() => {
        setJobsLoading(false)
      })

    await Promise.allSettled([catalogPromise, jobsPromise])
  }

  function handleOpenSaveModal() {
    if (!manualSelectionPeriod || !selectedDataset) {
      return
    }
    setManualTemporalityName(buildManualTemporalityName(selectedDataset, manualSelectionPeriod))
    setSaveModalOpen(true)
  }

  function handleCloseSaveModal() {
    if (savingManualTemporality) {
      return
    }
    setSaveModalOpen(false)
  }

  async function handleSaveManualTemporality(event) {
    event.preventDefault()
    if (!manualSelectionPeriod || !selectedDataset) {
      pushToast('Primero define una temporalidad manual sobre el grafico.', 'error')
      return
    }

    const trimmedName = manualTemporalityName.trim()
    if (!trimmedName) {
      pushToast('Ingresa un nombre para la temporalidad.', 'error')
      return
    }

    setSavingManualTemporality(true)
    try {
      const created = await createCustomAlgorithm(buildManualTemporalityPayload({
        name: trimmedName,
        dataset: selectedDataset,
        period: manualSelectionPeriod,
        weightedAverageConfig,
        scoreConfig,
      }))
      const createdAlgorithmId = String(created?.id || created?.slug || '').trim()
      if (!createdAlgorithmId) {
        throw new Error('La temporalidad se creo sin identificador valido')
      }
      const createdJob = await createBacktestJob({
        algorithm_id: createdAlgorithmId,
        dataset_id: selectedDataset.id,
        parameters: buildManualJobParameters(manualSelectionPeriod),
      })

      setSaveModalOpen(false)
      setSidebarTab('saved')
      setJobs((current) => [createdJob, ...current.filter((item) => item.id !== createdJob.id)])
      await loadInitialState({
        assetKey: `${String(created.symbol || selectedDataset.symbol || '').trim()}::${String(created.market || selectedDataset.market || '').trim()}`,
        algorithmId: createdAlgorithmId,
        datasetId: selectedDataset.id,
        jobId: createdJob.id,
      })
      await onAlgorithmSaved?.()
      pushToast(`Temporalidad guardada y lanzada: ${created.name || trimmedName}`, 'success')
    } catch (saveError) {
      pushToast(`No se pudo guardar la temporalidad: ${saveError.message}`, 'error')
    } finally {
      setSavingManualTemporality(false)
    }
  }

  async function handleCreateJob() {
    setSubmitting(true)
    setError('')
    try {
      if (!selectedAlgorithmId) {
        if (!selectedDataset || !isPreviewConfigValid(previewConfig)) {
          throw new Error('Completa al menos la entrada MM-DD para lanzar el backtest')
        }
        const created = await createCustomAlgorithm(buildPreviewTemporalityPayload({
          dataset: selectedDataset,
          config: previewConfig,
          weightedAverageConfig,
          scoreConfig,
        }))
        const createdAlgorithmId = String(created?.id || created?.slug || '').trim()
        if (!createdAlgorithmId) {
          throw new Error('La temporalidad rapida se creo sin identificador valido')
        }
        const job = await createBacktestJob({
          algorithm_id: createdAlgorithmId,
          dataset_id: selectedDatasetId,
          parameters: buildPreviewJobParameters(previewConfig),
        })
        setJobs((current) => [job, ...current.filter((item) => item.id !== job.id)])
        await loadInitialState({
          assetKey: `${String(created.symbol || selectedDataset.symbol || '').trim()}::${String(created.market || selectedDataset.market || '').trim()}`,
          algorithmId: createdAlgorithmId,
          datasetId: selectedDatasetId,
          jobId: job.id,
        })
        pushToast('Temporalidad creada y backtest lanzado desde la configuracion rapida.', 'success')
        return
      }

      if (selectedAlgorithm && selectedAlgorithm.source_type === 'custom_builder' && hasSeasonalConfigChanged(selectedAlgorithm.base_params || selectedAlgorithm.params || {}, weightedAverageConfig, scoreConfig)) {
        const datasetForPersistence = selectedAlgorithmDataset || selectedDataset
        if (!datasetForPersistence) {
          throw new Error('No se pudo resolver el dataset para persistir la configuracion seasonal')
        }
        const updatedAlgorithm = await updateCustomAlgorithm(
          selectedAlgorithm.id,
          buildExistingTemporalityPayload({
            algorithm: selectedAlgorithm,
            dataset: datasetForPersistence,
            weightedAverageConfig,
            scoreConfig,
          }),
        )
        if (updatedAlgorithm?.id) {
          setCatalog((current) => ({
            ...current,
            algorithms: current.algorithms.map((item) => (item.id === updatedAlgorithm.id ? updatedAlgorithm : item)),
          }))
        }
      }

      const job = await createBacktestJob({
        algorithm_id: selectedAlgorithmId,
        dataset_id: selectedDatasetId,
        parameters: parameterConfig,
      })
      setJobs((current) => [job, ...current.filter((item) => item.id !== job.id)])
      setSelectedJobId(job.id)
      pushToast('Job seasonal creado. El progreso se actualiza automaticamente.', 'success')
    } catch (submitError) {
      setError(submitError.message)
      pushToast(`No se pudo crear el job: ${submitError.message}`, 'error')
    } finally {
      setSubmitting(false)
    }
  }

  async function handlePromote() {
    if (!selectedJob) {
      return
    }
    setPromoting(true)
    try {
      const algorithm = await promoteBacktestJob(selectedJob.id)
      pushToast(`Variante guardada para alertas: ${algorithm.name}`, 'success')
      await onAlgorithmSaved?.()
      const refreshed = await fetchBacktestJob(selectedJob.id)
      setSelectedJob(refreshed)
      setJobs((current) => current.map((item) => (item.id === refreshed.id ? refreshed : item)))
    } catch (promotionError) {
      pushToast(`No se pudo guardar la variante: ${promotionError.message}`, 'error')
    } finally {
      setPromoting(false)
    }
  }

  function handleAssetSearchSelect(assetKey) {
    setSelectedAssetKey(assetKey)
    setAssetSearchOpen(false)
  }

  function updatePreviewConfig(field, value) {
    setPreviewConfig((current) => ({
      ...current,
      [field]: value,
    }))
  }

  async function handleToggleAlerts() {
    if (!selectedAlgorithm?.id) {
      return
    }
    if (!selectedAlgorithm.compound_enabled) {
      pushToast('La temporalidad debe estar habilitada para poder activar notificaciones.', 'error')
      return
    }
    const nextEnabled = !Boolean(selectedAlgorithm.enabled)
    setTogglingAlerts(true)
    try {
      await toggleAlgorithm(selectedAlgorithm.id, nextEnabled)
      const algorithmsPayload = await fetchAlgorithms()
      setCatalog((current) => mergeBacktestCatalog(current, algorithmsPayload))
      pushToast(nextEnabled ? 'Alertas activadas para la temporalidad seleccionada.' : 'Alertas desactivadas para la temporalidad seleccionada.', 'success')
      await onAlgorithmSaved?.()
    } catch (toggleError) {
      pushToast(`No se pudo actualizar las alertas: ${toggleError.message}`, 'error')
    } finally {
      setTogglingAlerts(false)
    }
  }

  async function handleToggleSavedTemporalityAlerts(algorithm) {
    const algorithmId = String(algorithm?.id || '').trim()
    if (!algorithmId) {
      return
    }
    if (!algorithm?.compound_enabled) {
      pushToast('La temporalidad debe estar habilitada para poder activar notificaciones.', 'error')
      return
    }

    const nextEnabled = !Boolean(algorithm.enabled)
    setTogglingSavedAlertId(algorithmId)
    try {
      await toggleAlgorithm(algorithmId, nextEnabled)
      const algorithmsPayload = await fetchAlgorithms()
      setCatalog((current) => mergeBacktestCatalog(current, algorithmsPayload))
      pushToast(nextEnabled ? 'Alertas activadas para la temporalidad.' : 'Alertas desactivadas para la temporalidad.', 'success')
      await onAlgorithmSaved?.()
    } catch (toggleError) {
      pushToast(`No se pudo actualizar las alertas: ${toggleError.message}`, 'error')
    } finally {
      setTogglingSavedAlertId('')
    }
  }

  async function handleToggleSavedTemporalityCompoundAvailability(algorithm) {
    const algorithmId = String(algorithm?.id || '').trim()
    if (!algorithmId) {
      return
    }

    const nextCompoundEnabled = !Boolean(algorithm.compound_enabled)
    setTogglingCompoundAvailabilityId(algorithmId)
    try {
      await toggleAlgorithm(algorithmId, { compound_enabled: nextCompoundEnabled })
      const algorithmsPayload = await fetchAlgorithms()
      setCatalog((current) => mergeBacktestCatalog(current, algorithmsPayload))
      pushToast(nextCompoundEnabled ? 'Temporalidad habilitada para estrategias compuestas.' : 'Temporalidad deshabilitada para estrategias compuestas y alertas.', 'success')
      await onAlgorithmSaved?.()
    } catch (toggleError) {
      pushToast(`No se pudo actualizar la habilitacion: ${toggleError.message}`, 'error')
    } finally {
      setTogglingCompoundAvailabilityId('')
    }
  }

  async function handleDeleteTemporality(algorithm) {
    const algorithmId = String(algorithm?.id || '').trim()
    const algorithmName = String(algorithm?.name || algorithmId).trim()
    if (!algorithmId) {
      return
    }
    const confirmed = window.confirm(`Eliminar la temporalidad ${algorithmName}? Esto tambien elimina sus backtests guardados.`)
    if (!confirmed) {
      return
    }

    setDeletingTemporalityId(algorithmId)
    try {
      await deleteCustomAlgorithm(algorithmId)
      const [catalogPayload, algorithmsPayload, jobsPayload] = await Promise.all([fetchBacktestCatalog(), fetchAlgorithms(), fetchBacktestJobs()])
      setCatalog(mergeBacktestCatalog(catalogPayload, algorithmsPayload))
      setJobs(jobsPayload)
      if (selectedAlgorithmId === algorithmId) {
        setSelectedAlgorithmId('')
        setSelectedJobId('')
      }
      pushToast(`Temporalidad eliminada: ${algorithmName}`, 'success')
      await onAlgorithmSaved?.()
    } catch (deleteError) {
      pushToast(`No se pudo eliminar la temporalidad: ${deleteError.message}`, 'error')
    } finally {
      setDeletingTemporalityId('')
    }
  }

  async function handleDeleteJob(jobId) {
    const targetJob = jobs.find((item) => item.id === jobId)
    if (!targetJob || !isJobDeletable(targetJob.status)) {
      pushToast('Solo se pueden eliminar jobs completados o fallidos.', 'error')
      return
    }
    const confirmed = window.confirm(`Eliminar el job ${jobId.slice(0, 8)}? Esta accion limpia el historial de esa ejecucion.`)
    if (!confirmed) {
      return
    }
    setDeletingJobId(jobId)
    try {
      await deleteBacktestJob(jobId)
      const nextJobs = jobs.filter((item) => item.id !== jobId)
      setJobs(nextJobs)
      if (selectedJobId === jobId) {
        setSelectedJobId(nextJobs[0]?.id || '')
        if (!nextJobs.length) {
          setSelectedJob(null)
        }
      }
      pushToast('Job eliminado del historial.', 'success')
    } catch (deleteError) {
      pushToast(`No se pudo eliminar el job: ${deleteError.message}`, 'error')
    } finally {
      setDeletingJobId('')
    }
  }

  function updateParameterMode(name, mode) {
    setParameterConfig((current) => {
      const next = { ...current }
      const definition = selectedAlgorithm?.parameters.find((item) => item.name === name)
      if (!definition) {
        return current
      }
      if (mode === 'best') {
        next[name] = {
          ...current[name],
          mode: 'best',
          value: definition.default,
          start: current[name]?.start ?? definition.default,
          end: current[name]?.end ?? definition.default,
          step: current[name]?.step ?? definition.step,
        }
      } else if (mode === 'range') {
        next[name] = {
          mode: 'range',
          start: current[name]?.start ?? definition.default,
          end: current[name]?.end ?? definition.default,
          step: current[name]?.step ?? definition.step,
        }
      } else {
        next[name] = {
          mode: 'fixed',
          value: current[name]?.value ?? definition.default,
          start: current[name]?.start ?? definition.default,
          end: current[name]?.end ?? definition.default,
          step: current[name]?.step ?? definition.step,
        }
      }
      return next
    })
  }

  function updateParameterValue(name, field, value) {
    setParameterConfig((current) => ({
      ...current,
      [name]: {
        ...current[name],
        [field]: value,
      },
    }))
  }

  const parameterGroups = useMemo(
    () => groupParameters(selectedAlgorithm?.parameters || []),
    [selectedAlgorithm],
  )

  const bestReferenceJob = useMemo(
    () => findBestReferenceJob(jobs, selectedAlgorithm, selectedDatasetId),
    [jobs, selectedAlgorithm, selectedDatasetId],
  )

  const visibleJobs = useMemo(() => {
    if (!onlySelectedAssetJobs || !selectedDataset?.symbol) {
      return jobs
    }
    return jobs.filter((job) => job.dataset?.symbol === selectedDataset.symbol)
  }, [jobs, onlySelectedAssetJobs, selectedDataset])

  const loadingOverlayLabel = catalogLoading
    ? t('backtesting.loadingSeasonalsInfo')
    : selectedJobLoading
      ? t('backtesting.loadingBacktestDetail')
      : ''

  const showLoadingOverlay = Boolean(loadingOverlayLabel)

  const bestReferenceParameters = useMemo(
    () => bestReferenceJob?.result?.best_result?.parameters || selectedAlgorithm?.base_params?.best_parameters || selectedAlgorithm?.base_params || {},
    [bestReferenceJob, selectedAlgorithm],
  )

  const estimatedCombinations = useMemo(() => {
    if (!selectedAlgorithm) {
      return 0
    }
    return selectedAlgorithm.parameters.reduce((total, parameter) => {
      const config = parameterConfig[parameter.name]
      if (!config || config.mode !== 'range' || parameter.type === 'bool') {
        return total
      }
      const start = Number(config.start)
      const end = Number(config.end)
      const step = Number(config.step)
      if (!Number.isFinite(start) || !Number.isFinite(end) || !Number.isFinite(step) || step <= 0 || end < start) {
        return total
      }
      const count = Math.floor((end - start) / step) + 1
      return total * Math.max(count, 1)
    }, 1)
  }, [parameterConfig, selectedAlgorithm])

  const canPromote = Boolean(
    selectedJob &&
      selectedJob.status === 'completed' &&
      selectedJob.dataset?.asset_class === 'crypto' &&
      !selectedJob.created_algorithm_slug,
  )

  const selectedJobSegments = useMemo(
    () => (selectedJob?.result?.best_result ? buildVisualizationSegments(selectedJob.result.best_result) : null),
    [selectedJob],
  )

  const hasVisibleSelectedJobResult = Boolean(selectedJobSegments)
  const hasVisiblePreviewResult = Boolean(previewSegments)
  const visualizationDetailLoading = (selectedJobLoading || previewLoading) && !hasVisibleSelectedJobResult && !hasVisiblePreviewResult
  const visualizationBackgroundLoading = (selectedJobLoading || previewLoading) && (hasVisibleSelectedJobResult || hasVisiblePreviewResult)
  const visualizationDetailLoadingLabel = selectedJobLoading
      ? t('backtesting.loadingBacktestDetail')
      : previewLoading
        ? t('backtesting.loadingBaseChart')
        : ''

  const weightedAverageYearDistribution = useMemo(() => {
    const candles = visibleSeasonalCandles.length
      ? visibleSeasonalCandles
      : (selectedJobSegments?.full?.candles || previewSegments?.full?.candles || [])
    return buildWeightedAverageYearDistribution(candles, weightedAverageConfig)
  }, [selectedJobSegments, previewSegments, visibleSeasonalCandles, weightedAverageConfig])

  const activeSeasonalVisualization = useMemo(
    () => (draftingManualTemporality
      ? null
      : resolveSeasonalVisualization(selectedAlgorithm?.seasonal_visualization, selectedJob?.result?.best_result?.parameters || null)),
    [draftingManualTemporality, selectedAlgorithm, selectedJob],
  )

  const dashboardSummary = useMemo(() => {
    if (selectedAssetOption?.label) {
      return t('backtesting.dashboardSummaryAsset', { asset: selectedAssetOption.label })
    }
    return t('backtesting.dashboardSummaryDefault')
  }, [selectedAssetOption, t])

  function handleDisplayedTradesChange(nextTrades) {
    setDisplayedTradesPreview((current) => {
      if (areTradeCollectionsEqual(current, nextTrades)) {
        return current
      }
      return Array.isArray(nextTrades) ? nextTrades : []
    })
  }

  function handleVisibleSeasonalCandlesChange(nextCandles) {
    setVisibleSeasonalCandles((current) => {
      const normalized = Array.isArray(nextCandles) ? nextCandles : []
      if (current.length === normalized.length && current[0]?.timestamp === normalized[0]?.timestamp && current[current.length - 1]?.timestamp === normalized[normalized.length - 1]?.timestamp) {
        return current
      }
      return normalized
    })
  }

  async function handleResolveBestPair(visibleRange) {
    if (!selectedDatasetId) {
      throw new Error('No hay dataset seleccionado para evaluar el mejor par')
    }

    const baseParams = selectedAlgorithmId
      ? {
          ...(selectedAlgorithm?.base_params || {}),
          ...((selectedJob?.result?.best_result?.parameters || {})),
          ...buildWeightedAverageParams(weightedAverageConfig),
          ...buildScoreParams(scoreConfig),
        }
      : buildPreviewTemporalityPayload({ dataset: selectedDataset, config: previewConfig, weightedAverageConfig, scoreConfig }).params

    setResolvingBestPair(true)
    setBestPairProgressPct(0)
    try {
      const quarterDefinitions = [
        { quarter: 1, name: 'MEJOR PAR 1Q' },
        { quarter: 2, name: 'MEJOR PAR 2Q' },
        { quarter: 3, name: 'MEJOR PAR 3Q' },
        { quarter: 4, name: 'MEJOR PAR 4Q' },
      ]
      const savedAlgorithmIds = []

      for (let index = 0; index < quarterDefinitions.length; index += 1) {
        const quarterDefinition = quarterDefinitions[index]
        const task = await findBestBacktestPair({
          dataset_id: selectedDatasetId,
          base_params: baseParams,
          range_start: visibleRange?.start || '',
          range_end: visibleRange?.end || '',
          entry_quarter: quarterDefinition.quarter,
        })
        const taskId = String(task?.id || '').trim()
        if (!taskId) {
          throw new Error(`La busqueda de ${quarterDefinition.name} se inicio sin identificador`)
        }

        let currentTask = task
        while (currentTask && currentTask.status !== 'completed') {
          if (currentTask.status === 'failed') {
            throw new Error(currentTask.error || currentTask.message || `La busqueda de ${quarterDefinition.name} fallo`)
          }
          const quarterProgress = Number(currentTask.progress_pct || 0)
          setBestPairProgressPct((((index * 100) + quarterProgress) / quarterDefinitions.length))
          await waitForBestPairPoll(700)
          currentTask = await fetchBestBacktestPair(taskId)
        }

        const payload = currentTask?.result || null
        if (!payload?.period) {
          throw new Error(`No se pudo resolver ${quarterDefinition.name}`)
        }

        setBestPairProgressPct(82 + (((index + 1) / quarterDefinitions.length) * 10))
        const algorithmId = await saveBestPairTemporality({
          name: quarterDefinition.name,
          dataset: selectedDataset,
          baseParams,
          result: payload,
        })
        savedAlgorithmIds.push(algorithmId)
      }

      setBestPairProgressPct(96)
      setSidebarTab('saved')
      await loadInitialState({
        assetKey: selectedAssetKey,
        algorithmId: selectedAlgorithmId,
        datasetId: selectedDatasetId,
        jobId: selectedJobId,
      })
      await onAlgorithmSaved?.()
      setBestPairProgressPct(100)
      pushToast('Se guardaron MEJOR PAR 1Q, 2Q, 3Q y 4Q en temporalidades.', 'success')
      return null
    } catch (resolveError) {
      pushToast(`No se pudo resolver el mejor par: ${resolveError.message}`, 'error')
      throw resolveError
    } finally {
      setResolvingBestPair(false)
      setTimeout(() => setBestPairProgressPct(0), 250)
    }
  }

  async function saveBestPairTemporality({ name, dataset, baseParams, result }) {
    const payload = buildBestPairTemporalityPayload({ name, dataset, baseParams, result })
    const existing = savedTemporalities.find((item) => String(item.name || '').trim().toUpperCase() === name.toUpperCase())
    const algorithm = existing
      ? await updateCustomAlgorithm(existing.id, payload)
      : await createCustomAlgorithm(payload)
    const algorithmId = String(algorithm?.id || algorithm?.slug || existing?.id || '').trim()
    if (!algorithmId) {
      throw new Error(`No se pudo obtener el identificador de ${name}`)
    }

    const job = await createBacktestJob({
      algorithm_id: algorithmId,
      dataset_id: dataset.id,
      parameters: buildBestPairJobParameters(result),
    })
    setJobs((current) => [job, ...current.filter((item) => item.id !== job.id)])
    return algorithmId
  }

  return (
    <section className="panel backtesting-panel loading-surface">
      {showLoadingOverlay ? <LoadingWheelOverlay label={loadingOverlayLabel} /> : null}
      {error ? <p className="runtime-error is-visible">{error}</p> : null}

      <div className={`backtesting-layout ${sidebarCollapsed ? 'is-sidebar-collapsed' : ''}`}>
        <div className="backtesting-main-column">
          <section className="strategy-report-panel backtesting-selection-panel seasonals-mono-grid-shell">
            <div className="seasonals-mono-grid-hero">
              <div className="seasonals-mono-grid-copy">
                <div className="seasonals-mono-grid-title-row">
                  <h2>{t('backtesting.seasonals')}</h2>
                </div>
              </div>

              <div className="seasonals-mono-grid-controls">
                <div className="seasonals-mono-grid-toolbar">
                  <label className="chart-control select-control backtesting-header-select seasonals-mono-grid-search">
                    <span>{t('backtesting.asset')}</span>
                    <div className={`asset-search-combobox ${assetSearchOpen ? 'is-open' : ''}`}>
                      <div className="asset-search-field-shell">
                        <span className="asset-search-icon" aria-hidden="true"><SearchGlyph /></span>
                        <input
                          type="text"
                          value={assetSearchQuery}
                          onFocus={() => setAssetSearchOpen(true)}
                          onBlur={() => window.setTimeout(() => setAssetSearchOpen(false), 120)}
                          onChange={(event) => {
                            setAssetSearchQuery(event.target.value)
                            setAssetSearchOpen(true)
                          }}
                          onKeyDown={(event) => {
                            if (event.key === 'Enter' && filteredAssetOptions.length) {
                              event.preventDefault()
                              handleAssetSearchSelect(filteredAssetOptions[0].key)
                            }
                            if (event.key === 'Escape') {
                              setAssetSearchOpen(false)
                              setAssetSearchQuery(selectedAssetOption?.label || '')
                            }
                          }}
                          placeholder={t('backtesting.searchAsset')}
                          disabled={catalogLoading || !assetOptions.length}
                          aria-label={t('backtesting.searchAsset')}
                          autoComplete="off"
                        />
                      </div>

                      {assetSearchOpen ? (
                        <div className="asset-search-results" role="listbox" aria-label={t('backtesting.assetResults')}>
                          <div className="asset-search-toolbar">
                            <div className="asset-search-filter-group" aria-label={t('backtesting.filterSource')}>
                              {assetSourceOptions.map((option) => (
                                <button
                                  key={option.id}
                                  type="button"
                                  className={`asset-search-filter-chip ${assetSourceFilter === option.id ? 'active' : ''}`}
                                  onMouseDown={(event) => event.preventDefault()}
                                  onClick={() => setAssetSourceFilter(option.id)}
                                  aria-pressed={assetSourceFilter === option.id}
                                >
                                  {option.label}
                                </button>
                              ))}
                            </div>

                            <div className="asset-search-filter-group" aria-label={t('backtesting.filterTag')}>
                              <button
                                type="button"
                                className={`asset-search-filter-chip ${assetTagFilter === 'all' ? 'active' : ''}`}
                                onMouseDown={(event) => event.preventDefault()}
                                onClick={() => setAssetTagFilter('all')}
                                aria-pressed={assetTagFilter === 'all'}
                              >
                                {t('backtesting.allTags')}
                              </button>
                              {assetTagOptions.map((tag) => (
                                <button
                                  key={tag}
                                  type="button"
                                  className={`asset-search-filter-chip ${assetTagFilter === tag.toLowerCase() ? 'active' : ''}`}
                                  onMouseDown={(event) => event.preventDefault()}
                                  onClick={() => setAssetTagFilter((current) => (current === tag.toLowerCase() ? 'all' : tag.toLowerCase()))}
                                  aria-pressed={assetTagFilter === tag.toLowerCase()}
                                >
                                  {tag}
                                </button>
                              ))}
                            </div>

                            <div className="asset-search-results-meta">
                              <span className="badge neutral">{t('backtesting.assetsCount', { count: filteredAssetOptions.length })}</span>
                            </div>
                          </div>

                          {filteredAssetOptions.slice(0, 8).map((asset) => (
                            <button
                              key={asset.key}
                              type="button"
                              className={`asset-search-option ${asset.key === selectedAssetKey ? 'active' : ''}`}
                              onMouseDown={(event) => event.preventDefault()}
                              onClick={() => handleAssetSearchSelect(asset.key)}
                            >
                              <strong>{asset.symbol}</strong>
                              <span>{formatAssetOptionMeta(asset)}</span>
                            </button>
                          ))}
                          {!filteredAssetOptions.length ? <p className="asset-search-empty">{t('backtesting.noAssets')}</p> : null}
                        </div>
                      ) : null}
                    </div>
                  </label>
                </div>
              </div>
            </div>
          </section>

          <section className="strategy-report-panel backtest-result-panel seasonals-radar-panel">
            <div className="panel-header compact">
              <div className="panel-header-title-with-action">
                <h2>{t('backtesting.radar')}</h2>
                <button
                  className="ghost-button compact-action-button seasonals-toolbar-button is-new"
                  type="button"
                  onClick={() => {
                    setDraftingManualTemporality(true)
                    setManualSelectionRequestId((current) => current + 1)
                  }}
                  aria-label={t('backtesting.newTemporality')}
                  title={t('backtesting.newTemporality')}
                >
                  <span aria-hidden="true">+</span>
                </button>
                <button
                  className="primary-button compact-action-button seasonals-toolbar-button is-save"
                  type="button"
                  onClick={handleOpenSaveModal}
                  disabled={!manualSelectionPeriod || !selectedDataset || savingManualTemporality}
                  aria-label={t('backtesting.saveTemporality')}
                  title={t('backtesting.saveTemporality')}
                >
                  <DiskGlyph />
                </button>
                <button
                  className={`${selectedAlgorithm?.enabled ? 'ghost-button' : 'primary-button'} compact-action-button seasonals-toolbar-button is-alerts ${selectedAlgorithm?.enabled ? 'is-enabled' : ''}`}
                  type="button"
                  onClick={handleToggleAlerts}
                  disabled={!selectedAlgorithm?.id || togglingAlerts}
                  aria-label={selectedAlgorithm?.enabled ? t('backtesting.disableAlerts') : t('backtesting.enableAlerts')}
                  title={selectedAlgorithm?.enabled ? t('backtesting.disableAlerts') : t('backtesting.enableAlerts')}
                >
                  <BellGlyph />
                </button>
              </div>
            </div>

            {selectedJob ? (
              <>
                {selectedJob.status === 'pending' || selectedJob.status === 'running' ? (
                  <div className="progress-track" aria-hidden="true">
                    <div className="progress-bar" style={{ width: `${Math.max(0, Math.min(100, Number(selectedJob.progress_pct || 0)))}%` }} />
                  </div>
                ) : null}
                {selectedJob.status !== 'completed' ? <p className="progress-copy">{selectedJob.progress_message || t('backtesting.noActivity')}</p> : null}
                {selectedJob.error ? <p className="runtime-error is-visible">{selectedJob.error}</p> : null}

                {selectedJob.result?.best_result ? (
                  <>
                    {selectedJobSegments ? (
                      <BacktestVisualization
                        segments={selectedJobSegments}
                        defaultSegment={selectedJob.result.best_result.test_visualization ? 'test' : 'full'}
                        seasonalVisualization={activeSeasonalVisualization}
                        weightedAverageConfig={weightedAverageConfig}
                        scoreConfig={scoreConfig}
                        onWeightedAverageConfigChange={setWeightedAverageConfig}
                        onScoreConfigChange={setScoreConfig}
                        layoutVersion={sidebarCollapsed ? 'collapsed' : 'expanded'}
                        manualSelectionRequestId={manualSelectionRequestId}
                        onManualPeriodChange={setManualSelectionPeriod}
                        onDisplayedTradesChange={handleDisplayedTradesChange}
                        onVisibleCandlesChange={handleVisibleSeasonalCandlesChange}
                        referenceCandles={previewDatasetCandles}
                        isDataLoading={visualizationDetailLoading}
                        isBackgroundLoading={visualizationBackgroundLoading}
                        loadingLabel={visualizationDetailLoadingLabel}
                        onBestPairRequest={handleResolveBestPair}
                        bestPairLoading={resolvingBestPair}
                        bestPairProgressPct={bestPairProgressPct}
                      />
                    ) : null}

                    <TopResultsTable rows={selectedJob.result.top_results || []} />
                  </>
                ) : previewSegments ? (
                  <BacktestVisualization
                    segments={previewSegments}
                    defaultSegment="full"
                    seasonalVisualization={activeSeasonalVisualization}
                    weightedAverageConfig={weightedAverageConfig}
                    scoreConfig={scoreConfig}
                    onWeightedAverageConfigChange={setWeightedAverageConfig}
                    onScoreConfigChange={setScoreConfig}
                    layoutVersion={sidebarCollapsed ? 'collapsed' : 'expanded'}
                    manualSelectionRequestId={manualSelectionRequestId}
                    onManualPeriodChange={setManualSelectionPeriod}
                    onDisplayedTradesChange={handleDisplayedTradesChange}
                    onVisibleCandlesChange={handleVisibleSeasonalCandlesChange}
                    referenceCandles={previewDatasetCandles}
                    isDataLoading={visualizationDetailLoading}
                    isBackgroundLoading={visualizationBackgroundLoading}
                    loadingLabel={visualizationDetailLoadingLabel}
                    onBestPairRequest={handleResolveBestPair}
                    bestPairLoading={resolvingBestPair}
                    bestPairProgressPct={bestPairProgressPct}
                  />
                ) : (
                  <p className="empty-copy">Selecciona un job terminado para ver sus metricas.</p>
                )}
              </>
            ) : previewLoading ? (
              <p className="empty-copy">Cargando grafico base del activo seleccionado...</p>
            ) : previewSegments ? (
              <>
                <BacktestVisualization
                  segments={previewSegments}
                  defaultSegment="full"
                  seasonalVisualization={activeSeasonalVisualization}
                  weightedAverageConfig={weightedAverageConfig}
                  scoreConfig={scoreConfig}
                  onWeightedAverageConfigChange={setWeightedAverageConfig}
                  onScoreConfigChange={setScoreConfig}
                  layoutVersion={sidebarCollapsed ? 'collapsed' : 'expanded'}
                  manualSelectionRequestId={manualSelectionRequestId}
                  onManualPeriodChange={setManualSelectionPeriod}
                  onDisplayedTradesChange={handleDisplayedTradesChange}
                  onVisibleCandlesChange={handleVisibleSeasonalCandlesChange}
                  referenceCandles={previewDatasetCandles}
                  isDataLoading={visualizationDetailLoading}
                  isBackgroundLoading={visualizationBackgroundLoading}
                  loadingLabel={visualizationDetailLoadingLabel}
                  onBestPairRequest={handleResolveBestPair}
                  bestPairLoading={resolvingBestPair}
                  bestPairProgressPct={bestPairProgressPct}
                />
                <div className="form-actions">
                  <span className="badge info">{selectedAlgorithmId ? 'No hay jobs historicos para esta temporalidad. Se muestra el grafico base mientras se reconstruye el resultado.' : 'No hay temporalidades guardadas para este activo todavia. Puedes crear una desde este grafico.'}</span>
                </div>
              </>
            ) : (
              <p className="empty-copy">No hay un job seleccionado.</p>
            )}
          </section>
        </div>

        <div className="backtesting-sidebar-rail">
          <button
            type="button"
            className="backtesting-sidebar-toggle"
            onClick={() => setSidebarCollapsed((current) => !current)}
            aria-label={sidebarCollapsed ? 'Abrir panel lateral' : 'Ocultar panel lateral'}
            title={sidebarCollapsed ? 'Abrir panel lateral' : 'Ocultar panel lateral'}
          >
            <span aria-hidden="true">{sidebarCollapsed ? '<' : '>'}</span>
          </button>
        </div>

        <aside className={`backtesting-sidebar ${sidebarCollapsed ? 'is-collapsed' : ''}`}>
          <section className="strategy-report-panel backtesting-side-panel seasonals-sidebar-panel">
            <div className="panel-header compact">
              <h2>{sidebarTab === 'saved' ? 'Temporalidades' : sidebarTab === 'config' ? 'Config' : 'Historial'}</h2>
              <div className="view-switch seasonals-sidebar-tabs" role="tablist" aria-label="Panel de seasonals">
                <button className={`view-switch-button ${sidebarTab === 'saved' ? 'active' : ''}`} type="button" onClick={() => setSidebarTab('saved')}>
                  TEMP
                </button>
                <button className={`view-switch-button ${sidebarTab === 'config' ? 'active' : ''}`} type="button" onClick={() => setSidebarTab('config')}>
                  CONF
                </button>
                <button className={`view-switch-button ${sidebarTab === 'history' ? 'active' : ''}`} type="button" onClick={() => setSidebarTab('history')}>
                  HIST
                </button>
              </div>
            </div>

            {sidebarTab === 'saved' ? (
              <div className="backtesting-side-scroll saved-temporalities-scroll">
                <div className="saved-temporalities-list">
                  {visibleSavedTemporalities.map((algorithm) => (
                    <div
                      key={algorithm.id}
                      className={`saved-temporality-item ${selectedAlgorithmId === algorithm.id && !draftingManualTemporality ? 'active' : ''}`}
                      onClick={() => {
                        setDraftingManualTemporality(false)
                        setSelectedJobId('')
                        setSelectedJob(null)
                        setSelectedAlgorithmId(algorithm.id)
                      }}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' || event.key === ' ') {
                          event.preventDefault()
                          setDraftingManualTemporality(false)
                          setSelectedJobId('')
                          setSelectedJob(null)
                          setSelectedAlgorithmId(algorithm.id)
                        }
                      }}
                      role="button"
                      tabIndex={0}
                    >
                      <div className="saved-temporality-item-head">
                        <strong>{algorithm.name}</strong>
                        <div className="saved-temporality-item-actions">
                          <button
                            type="button"
                            className={`saved-temporality-status is-button ${algorithm.enabled ? 'is-enabled' : 'is-disabled'}`}
                            onMouseDown={(event) => event.preventDefault()}
                            onClick={(event) => {
                              event.stopPropagation()
                              handleToggleSavedTemporalityAlerts(algorithm)
                            }}
                            disabled={togglingSavedAlertId === algorithm.id}
                            title={algorithm.compound_enabled ? 'Alternar notificaciones' : 'Habilita la temporalidad para poder activar notificaciones'}
                          >
                            {togglingSavedAlertId === algorithm.id ? '...' : algorithm.enabled ? 'Activa' : 'Inactiva'}
                          </button>
                          <button
                            type="button"
                            className={`saved-temporality-status is-button ${algorithm.compound_enabled ? 'is-enabled' : 'is-disabled'}`}
                            onMouseDown={(event) => event.preventDefault()}
                            onClick={(event) => {
                              event.stopPropagation()
                              handleToggleSavedTemporalityCompoundAvailability(algorithm)
                            }}
                            disabled={togglingCompoundAvailabilityId === algorithm.id}
                            title="Alternar visibilidad en estrategias compuestas"
                          >
                            {togglingCompoundAvailabilityId === algorithm.id ? '...' : algorithm.compound_enabled ? 'Habilitada' : 'Deshabilitada'}
                          </button>
                          <button
                            type="button"
                            className="saved-temporality-delete"
                            onMouseDown={(event) => event.preventDefault()}
                            onClick={(event) => {
                              event.stopPropagation()
                              handleDeleteTemporality(algorithm)
                            }}
                            disabled={deletingTemporalityId === algorithm.id}
                            aria-label={`Eliminar ${algorithm.name}`}
                            title="Eliminar temporalidad"
                          >
                            {deletingTemporalityId === algorithm.id ? '...' : 'X'}
                          </button>
                        </div>
                      </div>
                      <span>{algorithm.symbol} · {algorithm.market} · {algorithm.timeframe || 'ligada'}</span>
                      {buildSavedTemporalityMetricsLabel(algorithm) ? <span>{buildSavedTemporalityMetricsLabel(algorithm)}</span> : null}
                      {selectedAlgorithmId === algorithm.id && !draftingManualTemporality ? (
                        <MiniTradeReturnsPreview trades={displayedTradesPreview.length ? displayedTradesPreview : resolveJobTradePreview(selectedJob)} />
                      ) : null}
                    </div>
                  ))}
                  {savedTemporalities.length > visibleSavedTemporalities.length ? (
                    <button
                      type="button"
                      className="ghost-button compound-list-more"
                      onClick={() => setSavedTemporalitiesRenderCount((current) => current + SAVED_TEMPORALITIES_STEP)}
                    >
                      {t('backtesting.showingItems', { visible: visibleSavedTemporalities.length, total: savedTemporalities.length })}
                      <span>{t('backtesting.loadMore')}</span>
                    </button>
                  ) : null}
                  {!savedTemporalities.length ? <p className="empty-copy">No hay temporalidades guardadas para este activo.</p> : null}
                </div>
              </div>
            ) : sidebarTab === 'config' ? (
              <>
                <section className="backtesting-control-shell">
                  {!selectedAlgorithmId ? (
                    <section className="backtesting-preview-builder">
                      <div className="panel-header compact">
                        <h2>Setup rapido</h2>
                      </div>

                      <div className="backtesting-preview-grid">
                        <article className="backtesting-preview-card">
                          <strong>Entrada</strong>
                          <div className="backtesting-monthday-grid">
                            <label className="chart-control compact-control">
                              <span>Desde mes</span>
                              <input type="number" min="1" max="12" value={previewConfig.entryStartMonth} onChange={(event) => updatePreviewConfig('entryStartMonth', event.target.value)} placeholder="4" />
                            </label>
                            <label className="chart-control compact-control">
                              <span>Desde dia</span>
                              <input type="number" min="1" max="31" value={previewConfig.entryStartDay} onChange={(event) => updatePreviewConfig('entryStartDay', event.target.value)} placeholder="1" />
                            </label>
                            <label className="chart-control compact-control">
                              <span>Hasta mes</span>
                              <input type="number" min="1" max="12" value={previewConfig.entryEndMonth} onChange={(event) => updatePreviewConfig('entryEndMonth', event.target.value)} placeholder="6" />
                            </label>
                            <label className="chart-control compact-control">
                              <span>Hasta dia</span>
                              <input type="number" min="1" max="31" value={previewConfig.entryEndDay} onChange={(event) => updatePreviewConfig('entryEndDay', event.target.value)} placeholder="30" />
                            </label>
                          </div>
                        </article>

                        <article className="backtesting-preview-card">
                          <strong>Take profit</strong>
                          <div className="backtesting-preview-card-body">
                            <label className="chart-control compact-control select-control">
                              <span>Tipo</span>
                              <select value={previewConfig.takeProfitType} onChange={(event) => updatePreviewConfig('takeProfitType', event.target.value)}>
                                <option value="none">Sin usar</option>
                                <option value="bars">Numero de velas</option>
                                <option value="price_pct">Porcentaje del precio</option>
                                <option value="date">Fecha</option>
                              </select>
                            </label>
                            {previewConfig.takeProfitType === 'date' ? (
                              <div className="backtesting-monthday-grid">
                                <label className="chart-control compact-control">
                                  <span>Desde mes</span>
                                  <input type="number" min="1" max="12" value={previewConfig.takeProfitStartMonth} onChange={(event) => updatePreviewConfig('takeProfitStartMonth', event.target.value)} />
                                </label>
                                <label className="chart-control compact-control">
                                  <span>Desde dia</span>
                                  <input type="number" min="1" max="31" value={previewConfig.takeProfitStartDay} onChange={(event) => updatePreviewConfig('takeProfitStartDay', event.target.value)} />
                                </label>
                                <label className="chart-control compact-control">
                                  <span>Hasta mes</span>
                                  <input type="number" min="1" max="12" value={previewConfig.takeProfitEndMonth} onChange={(event) => updatePreviewConfig('takeProfitEndMonth', event.target.value)} />
                                </label>
                                <label className="chart-control compact-control">
                                  <span>Hasta dia</span>
                                  <input type="number" min="1" max="31" value={previewConfig.takeProfitEndDay} onChange={(event) => updatePreviewConfig('takeProfitEndDay', event.target.value)} />
                                </label>
                              </div>
                            ) : previewConfig.takeProfitType !== 'none' ? (
                              <label className="chart-control compact-control">
                                <span>{previewConfig.takeProfitType === 'bars' ? 'Velas' : 'Porcentaje'}</span>
                                <input type="number" min="0" step={previewConfig.takeProfitType === 'price_pct' ? '0.1' : '1'} value={previewConfig.takeProfitValue} onChange={(event) => updatePreviewConfig('takeProfitValue', event.target.value)} />
                              </label>
                            ) : null}
                          </div>
                        </article>

                        <article className="backtesting-preview-card">
                          <strong>Stop loss</strong>
                          <div className="backtesting-preview-card-body">
                            <label className="chart-control compact-control select-control">
                              <span>Tipo</span>
                              <select value={previewConfig.stopLossType} onChange={(event) => updatePreviewConfig('stopLossType', event.target.value)}>
                                <option value="none">Sin usar</option>
                                <option value="bars">Numero de velas</option>
                                <option value="price_pct">Porcentaje del precio</option>
                                <option value="date">Fecha</option>
                              </select>
                            </label>
                            {previewConfig.stopLossType === 'date' ? (
                              <div className="backtesting-monthday-grid">
                                <label className="chart-control compact-control">
                                  <span>Desde mes</span>
                                  <input type="number" min="1" max="12" value={previewConfig.stopLossStartMonth} onChange={(event) => updatePreviewConfig('stopLossStartMonth', event.target.value)} />
                                </label>
                                <label className="chart-control compact-control">
                                  <span>Desde dia</span>
                                  <input type="number" min="1" max="31" value={previewConfig.stopLossStartDay} onChange={(event) => updatePreviewConfig('stopLossStartDay', event.target.value)} />
                                </label>
                                <label className="chart-control compact-control">
                                  <span>Hasta mes</span>
                                  <input type="number" min="1" max="12" value={previewConfig.stopLossEndMonth} onChange={(event) => updatePreviewConfig('stopLossEndMonth', event.target.value)} />
                                </label>
                                <label className="chart-control compact-control">
                                  <span>Hasta dia</span>
                                  <input type="number" min="1" max="31" value={previewConfig.stopLossEndDay} onChange={(event) => updatePreviewConfig('stopLossEndDay', event.target.value)} />
                                </label>
                              </div>
                            ) : previewConfig.stopLossType !== 'none' ? (
                              <label className="chart-control compact-control">
                                <span>{previewConfig.stopLossType === 'bars' ? 'Velas' : 'Porcentaje'}</span>
                                <input type="number" min="0" step={previewConfig.stopLossType === 'price_pct' ? '0.1' : '1'} value={previewConfig.stopLossValue} onChange={(event) => updatePreviewConfig('stopLossValue', event.target.value)} />
                              </label>
                            ) : null}
                          </div>
                        </article>
                      </div>
                    </section>
                  ) : null}

                  <section className="backtesting-weighted-average-section">
                    <article className="backtesting-preview-card backtesting-weighted-average-card">
                      <strong>Promedio ponderado</strong>
                      <div className="backtesting-preview-card-body">
                        <label className="checkbox-row compact-checkbox-row backtesting-weighted-average-toggle">
                          <input
                            type="checkbox"
                            checked={weightedAverageConfig.enabled}
                            onChange={(event) => setWeightedAverageConfig((current) => ({ ...current, enabled: event.target.checked }))}
                          />
                          <span>Dar mas peso a los ultimos anos</span>
                        </label>
                        <p className="backtesting-weighted-average-copy">Cuando esta activo, el seasonal prioriza anos recientes tanto en el grafico como en el score.</p>
                        {weightedAverageConfig.enabled ? (
                          <div className="backtesting-weighted-average-slider-shell">
                            <div className="backtesting-weighted-average-slider-head">
                              <span>Intensidad</span>
                              <strong>{`${weightedAverageConfig.intensity}%`}</strong>
                            </div>
                            <input
                              type="range"
                              min="0"
                              max="100"
                              step="1"
                              value={weightedAverageConfig.intensity}
                              onChange={(event) => setWeightedAverageConfig((current) => ({
                                ...current,
                                intensity: sanitizeWeightedAverageIntensity(event.target.value),
                              }))}
                            />
                            <div className="backtesting-weighted-average-slider-scale" aria-hidden="true">
                              <span>Uniforme</span>
                              <span>Mas recencia</span>
                            </div>
                          </div>
                        ) : null}
                        <label className="checkbox-row compact-checkbox-row backtesting-weighted-average-toggle">
                          <input
                            type="checkbox"
                            checked={scoreConfig.stdDevScoreEnabled}
                            onChange={(event) => setScoreConfig({ stdDevScoreEnabled: event.target.checked })}
                          />
                          <span>Usar desviacion estandar en el score</span>
                        </label>
                        <p className="backtesting-weighted-average-copy">Si esta activo, el score penaliza seasonals con retornos por trade mas dispersos.</p>
                        <WeightedAverageYearDistributionChart items={weightedAverageYearDistribution} enabled={weightedAverageConfig.enabled} />
                      </div>
                    </article>
                  </section>

                  <div className="backtesting-control-grid compact-sidebar-control-grid">
                    <label className="chart-control select-control">
                      <span>Activo</span>
                      <select
                        value={selectedDatasetId}
                        onChange={(event) => setSelectedDatasetId(event.target.value)}
                        disabled={Boolean(lockedDatasetId) || catalogLoading || !datasetOptions.length}
                      >
                        {datasetOptions.map((dataset) => (
                          <option key={dataset.id} value={dataset.id}>
                            {dataset.label}
                          </option>
                        ))}
                      </select>
                    </label>

                    <div className="backtesting-submit-slot full-width">
                      <button className="primary-button backtesting-submit-button" type="button" onClick={handleCreateJob} disabled={submitting || (selectedAlgorithmId ? estimatedCombinations > catalog.max_combinations || !selectedDatasetId : !canLaunchPreviewBacktest)}>
                        {submitting ? 'Creando job...' : 'Lanzar backtest'}
                      </button>
                    </div>
                  </div>

                  <div className="backtesting-meta-strip">
                    <MetaPill label="Combinaciones" value={String(estimatedCombinations || 0)} tone={estimatedCombinations > catalog.max_combinations ? 'danger' : 'info'} />
                    <MetaPill label="Limite" value={String(catalog.max_combinations || '--')} />
                  </div>

                  <div className="form-actions backtesting-launch-row">
                    {selectedAlgorithmId
                      ? (lockedDatasetId ? <span className="badge info">El activo queda bloqueado porque esta seasonal ya esta ligada a un solo dataset.</span> : <span className="badge info">Selecciona el dataset historico sobre el que quieres correr la seasonal.</span>)
                      : <span className="badge info">Configura una entrada MM-DD y, si quieres, agrega take profit o stop loss antes de lanzar el backtest.</span>}
                    {estimatedCombinations > catalog.max_combinations ? <span className="badge danger">Reduce combinaciones para continuar</span> : null}
                  </div>
                </section>

                {selectedAlgorithmId && parameterGroups.booleanParameters.length ? (
                  <section className="backtesting-bool-section">
                    <div className="panel-header compact">
                      <h2>Switches</h2>
                    </div>
                    <div className="backtesting-bool-grid">
                      {parameterGroups.booleanParameters.map((parameter) => {
                        const config = parameterConfig[parameter.name] || buildParameterConfig(parameter)
                        const resolvedValue = resolveDisplayedParameterValue(parameter, config, bestReferenceParameters)
                        return (
                          <article key={parameter.name} className="backtesting-bool-chip">
                            <div className="backtesting-bool-head">
                              <div className="backtesting-title-line">
                                <span>{parameter.label}</span>
                                <HelpTip parameter={parameter} />
                              </div>
                              <div className="view-switch compact-view-switch" role="tablist" aria-label={`Modo para ${parameter.label}`}>
                                <button
                                  className={`view-switch-button ${config.mode === 'best' ? 'active' : ''}`}
                                  type="button"
                                  onClick={() => updateParameterMode(parameter.name, 'best')}
                                  title="Usar el valor del mejor set por profit"
                                >
                                  ★
                                </button>
                                <button
                                  className={`view-switch-button ${config.mode === 'fixed' ? 'active' : ''}`}
                                  type="button"
                                  onClick={() => updateParameterMode(parameter.name, 'fixed')}
                                >
                                  Fijo
                                </button>
                                <button className="view-switch-button is-disabled" type="button" disabled title="Rango no aplica a parametros booleanos">
                                  Rango
                                </button>
                              </div>
                            </div>

                            {config.mode === 'fixed' ? (
                              <label className="checkbox-row compact-checkbox-row">
                                <input
                                  type="checkbox"
                                  checked={Boolean(config.value)}
                                  onChange={(event) => updateParameterValue(parameter.name, 'value', event.target.checked)}
                                />
                                <span>Usar valor {config.value ? 'true' : 'false'}</span>
                              </label>
                            ) : (
                              <div className="backtesting-star-value">
                                <span>Valor estrella</span>
                                <strong>{resolvedValue ? 'true' : 'false'}</strong>
                              </div>
                            )}
                          </article>
                        )
                      })}
                    </div>
                  </section>
                ) : null}

                {selectedAlgorithmId ? parameterGroups.numericGroups.map((group) => (
                  <details key={group.id} className="backtesting-group" open>
                    <summary className="backtesting-group-summary">
                      <div>
                        <h2>{group.title}</h2>
                      </div>
                      <span className="badge neutral">{group.parameters.length} parametros</span>
                    </summary>

                    <div className="backtesting-parameters-grid compact-parameters-grid sidebar-parameters-grid">
                      {group.parameters.map((parameter) => {
                        const config = parameterConfig[parameter.name] || buildParameterConfig(parameter)
                        return (
                          <article key={parameter.name} className="backtesting-parameter-card compact-parameter-card">
                            <div className="backtesting-parameter-header compact-parameter-header">
                              <div>
                                <div className="backtesting-title-line">
                                  <strong>{parameter.label}</strong>
                                  <HelpTip parameter={parameter} />
                                </div>
                                <p>{parameter.name}</p>
                              </div>
                              <div className="view-switch compact-view-switch" role="tablist" aria-label={`Modo para ${parameter.label}`}>
                                <button
                                  className={`view-switch-button ${config.mode === 'best' ? 'active' : ''}`}
                                  type="button"
                                  onClick={() => updateParameterMode(parameter.name, 'best')}
                                  title="Usar el valor del mejor set por profit"
                                >
                                  ★
                                </button>
                                <button
                                  className={`view-switch-button ${config.mode === 'fixed' ? 'active' : ''}`}
                                  type="button"
                                  onClick={() => updateParameterMode(parameter.name, 'fixed')}
                                >
                                  Fijo
                                </button>
                                <button
                                  className={`view-switch-button ${config.mode === 'range' ? 'active' : ''}`}
                                  type="button"
                                  onClick={() => updateParameterMode(parameter.name, 'range')}
                                >
                                  Rango
                                </button>
                              </div>
                            </div>

                            {config.mode === 'best' ? (
                              <div className="backtesting-star-value">
                                <span>Valor estrella</span>
                                <strong>{formatReferenceValue(resolveDisplayedParameterValue(parameter, config, bestReferenceParameters))}</strong>
                                <small>{bestReferenceJob ? `Desde ${bestReferenceJob.dataset?.symbol} · ${Math.round(bestReferenceJob.result?.best_result?.test_metrics?.net_profit_pct ?? bestReferenceJob.result?.best_result?.metrics?.net_profit_pct ?? 0)}%` : 'Sin referencia previa, se usa el default'}</small>
                              </div>
                            ) : config.mode === 'range' ? (
                              <div className="backtesting-range-grid compact-range-grid">
                                <label className="chart-control compact-control">
                                  <span>Inicio</span>
                                  <input type="number" step={parameter.step} min={parameter.min} max={parameter.max} value={config.start} onChange={(event) => updateParameterValue(parameter.name, 'start', event.target.value)} />
                                </label>
                                <label className="chart-control compact-control">
                                  <span>Fin</span>
                                  <input type="number" step={parameter.step} min={parameter.min} max={parameter.max} value={config.end} onChange={(event) => updateParameterValue(parameter.name, 'end', event.target.value)} />
                                </label>
                                <label className="chart-control compact-control">
                                  <span>Paso</span>
                                  <input type="number" step={parameter.step} min={parameter.step} value={config.step} onChange={(event) => updateParameterValue(parameter.name, 'step', event.target.value)} />
                                </label>
                              </div>
                            ) : (
                              <label className="chart-control compact-control">
                                <span>Valor</span>
                                <input type="number" step={parameter.step} min={parameter.min} max={parameter.max} value={config.value} onChange={(event) => updateParameterValue(parameter.name, 'value', event.target.value)} />
                              </label>
                            )}
                          </article>
                        )
                      })}
                    </div>
                  </details>
                )) : null}
              </>
            ) : (
              <>
                <label className="checkbox-row compact-checkbox-row backtesting-jobs-filter">
                  <input type="checkbox" checked={onlySelectedAssetJobs} onChange={(event) => setOnlySelectedAssetJobs(event.target.checked)} />
                  <span>Solo activo seleccionado</span>
                </label>

                <div className="job-list-meta">
                  <span className="badge info">Mostrando {visibleJobs.length}</span>
                  {onlySelectedAssetJobs ? <span className="badge neutral">Filtro: {selectedDataset?.symbol || '--'}</span> : null}
                </div>

                <div className="job-list-scroll backtesting-side-scroll">
                  <div className="job-list">
                    {visibleJobs.map((job) => (
                      <article key={job.id} className={`job-list-item ${selectedJobId === job.id ? 'active' : ''}`}>
                        <button type="button" className="job-list-main" onClick={() => setSelectedJobId(job.id)}>
                          <div className="signal-row">
                            <strong>{job.algorithm_id}</strong>
                          </div>
                          <p>{job.dataset?.symbol} · {job.dataset?.timeframe}</p>
                          <small>{Math.round(job.progress_pct || 0)}% · {job.progress_message || 'Sin estado'}</small>
                        </button>
                        <div className="job-item-actions">
                          <span className={`badge ${resolveJobTone(job.status)}`}>{job.status}</span>
                          {isJobDeletable(job.status) ? (
                            <button
                              type="button"
                              className="job-delete-button"
                              onClick={() => handleDeleteJob(job.id)}
                              disabled={deletingJobId === job.id}
                              aria-label={`Eliminar job ${job.id}`}
                              title="Eliminar ejecucion"
                            >
                              {deletingJobId === job.id ? '…' : 'X'}
                            </button>
                          ) : null}
                        </div>
                      </article>
                    ))}
                    {!visibleJobs.length ? <p className="empty-copy">No hay ejecuciones para el filtro actual.</p> : null}
                  </div>
                </div>
              </>
            )}
          </section>
        </aside>
      </div>

      {saveModalOpen ? (
        <div className="seasonal-save-modal-backdrop" role="presentation" onClick={handleCloseSaveModal}>
          <div className="seasonal-save-modal" role="dialog" aria-modal="true" aria-labelledby="seasonal-save-modal-title" onClick={(event) => event.stopPropagation()}>
            <form className="seasonal-save-form" onSubmit={handleSaveManualTemporality}>
              <div className="seasonal-save-modal-header">
                <div>
                  <p className="section-kicker">Nueva temporalidad</p>
                  <h2 id="seasonal-save-modal-title">Guardar seleccion manual</h2>
                </div>
                <button className="icon-button seasonal-save-close" type="button" onClick={handleCloseSaveModal} aria-label="Cerrar modal de guardado">
                  X
                </button>
              </div>

              <div className="seasonal-save-period-pill">
                <strong>{selectedDataset?.symbol || '--'}</strong>
                <span>{formatMonthDayLabel(manualSelectionPeriod?.start)} a {formatMonthDayLabel(manualSelectionPeriod?.end)}</span>
              </div>

              <label className="chart-control seasonal-save-name-control">
                <span>Nombre</span>
                <input
                  type="text"
                  value={manualTemporalityName}
                  onChange={(event) => setManualTemporalityName(event.target.value)}
                  placeholder="Ej. HAS Q2 LONG"
                  autoFocus
                />
              </label>

              <div className="form-actions seasonal-save-actions">
                <button className="ghost-button" type="button" onClick={handleCloseSaveModal} disabled={savingManualTemporality}>
                  Cancelar
                </button>
                <button className="primary-button" type="submit" disabled={savingManualTemporality || !manualTemporalityName.trim()}>
                  {savingManualTemporality ? 'Guardando...' : 'Guardar temporalidad'}
                </button>
              </div>
            </form>
          </div>
        </div>
      ) : null}
    </section>
  )
}

function resolveJobTone(status) {
  if (status === 'completed') {
    return 'success'
  }
  if (status === 'failed') {
    return 'danger'
  }
  if (status === 'running') {
    return 'info'
  }
  return 'neutral'
}

function buildManualTemporalityPayload({ name, dataset, period, weightedAverageConfig, scoreConfig }) {
  const startMonthDay = toMonthDayToken(period?.start)
  return {
    name,
    description: `Temporalidad manual ${formatMonthDayLabel(period?.start)} a ${formatMonthDayLabel(period?.end)} sobre ${dataset.symbol} ${dataset.timeframe}.`,
    dataset_id: dataset.id,
    params: {
      ...buildWeightedAverageParams(weightedAverageConfig),
      ...buildScoreParams(scoreConfig),
      use_longs: true,
      use_shorts: false,
      enable_weekday_filter: false,
      allowed_weekdays: [0, 1, 2, 3, 4],
      enable_date_range: false,
      date_range_mode: 'day_month',
      start_day: '',
      start_month: '',
      start_year: '',
      end_day: '',
      end_month: '',
      end_year: '',
      enable_calendar_dates: true,
      allowed_calendar_dates: startMonthDay ? [startMonthDay] : [],
      take_profit_type: 'date',
      take_profit_value: 0,
      take_profit_start_day: Number(period?.end?.day || 0),
      take_profit_start_month: Number(period?.end?.month || 0),
      take_profit_end_day: Number(period?.end?.day || 0),
      take_profit_end_month: Number(period?.end?.month || 0),
      stop_loss_type: 'none',
      stop_loss_value: 0,
      stop_loss_start_day: '',
      stop_loss_start_month: '',
      stop_loss_end_day: '',
      stop_loss_end_month: '',
      parameter_modes: {},
      parameter_ranges: {},
    },
  }
}

function resolveDatasetSource(dataset) {
  const rawId = String(dataset?.id || '').trim().toLowerCase()
  if (rawId.startsWith('binance:') || rawId.startsWith('crypto:')) {
    return 'binance'
  }
  if (rawId.startsWith('yahoo:') || rawId.startsWith('stocks:')) {
    return 'yahoo'
  }
  return ''
}

function formatAssetOptionMeta(asset) {
  const segments = []
  if (asset.source) {
    segments.push(asset.source === 'yahoo' ? 'Yahoo' : asset.source === 'binance' ? 'Binance' : asset.source)
  }
  if (asset.market) {
    segments.push(asset.market)
  }
  if (asset.assetClass) {
    segments.push(asset.assetClass)
  }
  if (asset.tags.length) {
    segments.push(asset.tags.slice(0, 2).join(' · '))
  }
  return segments.join(' · ')
}

function buildInitialPreviewConfig() {
  return {
    entryStartMonth: '',
    entryStartDay: '',
    entryEndMonth: '',
    entryEndDay: '',
    takeProfitType: 'none',
    takeProfitValue: '',
    takeProfitStartMonth: '',
    takeProfitStartDay: '',
    takeProfitEndMonth: '',
    takeProfitEndDay: '',
    stopLossType: 'none',
    stopLossValue: '',
    stopLossStartMonth: '',
    stopLossStartDay: '',
    stopLossEndMonth: '',
    stopLossEndDay: '',
  }
}

function buildInitialWeightedAverageConfig(params = null) {
  return {
    enabled: Boolean(params?.weighted_average_enabled),
    intensity: sanitizeWeightedAverageIntensity(params?.weighted_average_intensity ?? DEFAULT_WEIGHTED_AVERAGE_INTENSITY),
  }
}

function buildInitialScoreConfig(params = null) {
  return {
    stdDevScoreEnabled: Boolean(params?.std_dev_score_enabled),
  }
}

function sanitizeWeightedAverageIntensity(value) {
  const numeric = Number(value)
  if (!Number.isFinite(numeric)) {
    return DEFAULT_WEIGHTED_AVERAGE_INTENSITY
  }
  return Math.max(0, Math.min(100, Math.round(numeric)))
}

function buildWeightedAverageParams(config) {
  return {
    weighted_average_enabled: Boolean(config?.enabled),
    weighted_average_intensity: sanitizeWeightedAverageIntensity(config?.intensity ?? DEFAULT_WEIGHTED_AVERAGE_INTENSITY),
  }
}

function buildScoreParams(config) {
  return {
    std_dev_score_enabled: Boolean(config?.stdDevScoreEnabled),
  }
}

function hasWeightedAverageConfigChanged(parameters, config) {
  const current = buildInitialWeightedAverageConfig(parameters)
  const next = buildInitialWeightedAverageConfig(buildWeightedAverageParams(config))
  return current.enabled !== next.enabled || current.intensity !== next.intensity
}

function hasScoreConfigChanged(parameters, config) {
  const current = buildInitialScoreConfig(parameters)
  const next = buildInitialScoreConfig(buildScoreParams(config))
  return current.stdDevScoreEnabled !== next.stdDevScoreEnabled
}

function hasSeasonalConfigChanged(parameters, weightedAverageConfig, scoreConfig) {
  return hasWeightedAverageConfigChanged(parameters, weightedAverageConfig) || hasScoreConfigChanged(parameters, scoreConfig)
}

function buildExistingTemporalityPayload({ algorithm, dataset, weightedAverageConfig, scoreConfig }) {
  return {
    name: String(algorithm?.name || '').trim(),
    description: String(algorithm?.description || '').trim(),
    dataset_id: dataset.id,
    params: {
      ...(algorithm?.base_params || algorithm?.params || {}),
      ...buildWeightedAverageParams(weightedAverageConfig),
      ...buildScoreParams(scoreConfig),
    },
  }
}

function isPreviewConfigValid(config) {
  return hasMonthDayValues(config.entryStartMonth, config.entryStartDay) && hasMonthDayValues(config.entryEndMonth, config.entryEndDay)
}

function hasMonthDayValues(month, day) {
  const numericMonth = Number(month)
  const numericDay = Number(day)
  return Number.isInteger(numericMonth) && numericMonth >= 1 && numericMonth <= 12 && Number.isInteger(numericDay) && numericDay >= 1 && numericDay <= 31
}

function buildPreviewTemporalityPayload({ dataset, config, weightedAverageConfig, scoreConfig }) {
  const entryStartLabel = `${String(config.entryStartMonth).padStart(2, '0')}-${String(config.entryStartDay).padStart(2, '0')}`
  const entryEndLabel = `${String(config.entryEndMonth).padStart(2, '0')}-${String(config.entryEndDay).padStart(2, '0')}`
  return {
    name: `${dataset.symbol} ${entryStartLabel} a ${entryEndLabel}`,
    description: `Temporalidad rapida ${entryStartLabel} a ${entryEndLabel} sobre ${dataset.symbol} ${dataset.timeframe}.`,
    dataset_id: dataset.id,
    params: {
      ...buildWeightedAverageParams(weightedAverageConfig),
      ...buildScoreParams(scoreConfig),
      use_longs: true,
      use_shorts: false,
      enable_weekday_filter: false,
      allowed_weekdays: [0, 1, 2, 3, 4],
      enable_date_range: false,
      date_range_mode: 'day_month',
      start_day: '',
      start_month: '',
      start_year: '',
      end_day: '',
      end_month: '',
      end_year: '',
      enable_calendar_dates: true,
      allowed_calendar_dates: [entryStartLabel],
      take_profit_type: config.takeProfitType,
      take_profit_value: config.takeProfitType === 'bars' || config.takeProfitType === 'price_pct' ? Number(config.takeProfitValue || 0) : 0,
      take_profit_start_day: config.takeProfitType === 'date' ? Number(config.takeProfitStartDay || config.takeProfitEndDay) : '',
      take_profit_start_month: config.takeProfitType === 'date' ? Number(config.takeProfitStartMonth || config.takeProfitEndMonth) : '',
      take_profit_end_day: config.takeProfitType === 'date' ? Number(config.takeProfitStartDay || config.takeProfitEndDay) : '',
      take_profit_end_month: config.takeProfitType === 'date' ? Number(config.takeProfitStartMonth || config.takeProfitEndMonth) : '',
      stop_loss_type: config.stopLossType,
      stop_loss_value: config.stopLossType === 'bars' || config.stopLossType === 'price_pct' ? Number(config.stopLossValue || 0) : 0,
      stop_loss_start_day: config.stopLossType === 'date' ? Number(config.stopLossStartDay || config.stopLossEndDay) : '',
      stop_loss_start_month: config.stopLossType === 'date' ? Number(config.stopLossStartMonth || config.stopLossEndMonth) : '',
      stop_loss_end_day: config.stopLossType === 'date' ? Number(config.stopLossStartDay || config.stopLossEndDay) : '',
      stop_loss_end_month: config.stopLossType === 'date' ? Number(config.stopLossStartMonth || config.stopLossEndMonth) : '',
      parameter_modes: {},
      parameter_ranges: {},
    },
  }
}

function buildBestPairTemporalityPayload({ name, dataset, baseParams, result }) {
  const nextParams = {
    ...baseParams,
    dataset_id: dataset.id,
    parameter_modes: {},
    parameter_ranges: {},
    enable_calendar_dates: true,
    allowed_calendar_dates: [toMonthDayToken(result?.period?.start)].filter(Boolean),
    take_profit_type: 'date',
    take_profit_start_month: Number(result?.period?.end?.month || 0),
    take_profit_start_day: Number(result?.period?.end?.day || 0),
    take_profit_end_month: Number(result?.period?.end?.month || 0),
    take_profit_end_day: Number(result?.period?.end?.day || 0),
  }

  delete nextParams.entry_month
  delete nextParams.entry_day
  delete nextParams.take_profit_month
  delete nextParams.take_profit_day
  delete nextParams.stop_loss_month
  delete nextParams.stop_loss_day

  return {
    name,
    description: `${name} sobre ${dataset.symbol} ${dataset.timeframe}. Entrada ${formatMonthDayLabel(result?.period?.start)} y salida ${formatMonthDayLabel(result?.period?.end)}.`,
    dataset_id: dataset.id,
    params: nextParams,
  }
}

function buildBestPairJobParameters(result) {
  return {
    entry_month: {
      mode: 'fixed',
      value: Number(result?.parameters?.entry_month || result?.period?.start?.month || 0),
    },
    entry_day: {
      mode: 'fixed',
      value: Number(result?.parameters?.entry_day || result?.period?.start?.day || 0),
    },
    take_profit_month: {
      mode: 'fixed',
      value: Number(result?.parameters?.take_profit_month || result?.period?.end?.month || 0),
    },
    take_profit_day: {
      mode: 'fixed',
      value: Number(result?.parameters?.take_profit_day || result?.period?.end?.day || 0),
    },
  }
}

function buildPreviewJobParameters(config) {
  const parameters = {
    entry_month: buildMonthDayParameterMode(config.entryStartMonth, config.entryEndMonth, 1, 12),
    entry_day: buildMonthDayParameterMode(config.entryStartDay, config.entryEndDay, 1, 31),
  }

  if (config.takeProfitType === 'bars' || config.takeProfitType === 'price_pct') {
    parameters.take_profit_value = { mode: 'fixed', value: Number(config.takeProfitValue || 0) }
  }
  if (config.takeProfitType === 'date') {
    parameters.take_profit_month = buildMonthDayParameterMode(config.takeProfitStartMonth, config.takeProfitEndMonth, 1, 12)
    parameters.take_profit_day = buildMonthDayParameterMode(config.takeProfitStartDay, config.takeProfitEndDay, 1, 31)
  }
  if (config.stopLossType === 'bars' || config.stopLossType === 'price_pct') {
    parameters.stop_loss_value = { mode: 'fixed', value: Number(config.stopLossValue || 0) }
  }
  if (config.stopLossType === 'date') {
    parameters.stop_loss_month = buildMonthDayParameterMode(config.stopLossStartMonth, config.stopLossEndMonth, 1, 12)
    parameters.stop_loss_day = buildMonthDayParameterMode(config.stopLossStartDay, config.stopLossEndDay, 1, 31)
  }

  return parameters
}

function buildMonthDayParameterMode(startValue, endValue, fallbackMin, fallbackMax) {
  const start = Number(startValue || fallbackMin)
  const end = Number(endValue || start || fallbackMax)
  if (start === end) {
    return { mode: 'fixed', value: start }
  }
  return {
    mode: 'range',
    start: Math.min(start, end),
    end: Math.max(start, end),
    step: 1,
  }
}

function expandMonthDayRange(value, deltaDays) {
  const baseDate = toReferenceDate(value)
  if (!baseDate) {
    return {
      start: { month: 1, day: 1 },
      end: { month: 1, day: 1 },
    }
  }
  return {
    start: toMonthDay(addDays(baseDate, -deltaDays)),
    end: toMonthDay(addDays(baseDate, deltaDays)),
  }
}

function toReferenceDate(value) {
  const month = Number(value?.month || 0)
  const day = Number(value?.day || 0)
  if (!Number.isInteger(month) || !Number.isInteger(day) || month < 1 || month > 12 || day < 1 || day > 31) {
    return null
  }
  const candidate = new Date(Date.UTC(2023, month - 1, day))
  if (candidate.getUTCMonth() + 1 !== month || candidate.getUTCDate() !== day) {
    return null
  }
  return candidate
}

function addDays(date, amount) {
  const result = new Date(date.getTime())
  result.setUTCDate(result.getUTCDate() + amount)
  return result
}

function toMonthDay(date) {
  return {
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
  }
}

function buildManualJobParameters(period) {
  return {
    entry_month: {
      mode: 'fixed',
      value: Number(period?.start?.month || 0),
    },
    entry_day: {
      mode: 'fixed',
      value: Number(period?.start?.day || 0),
    },
  }
}

function buildManualTemporalityName(dataset, period) {
  return `${dataset.symbol} ${toMonthDayToken(period?.start)} a ${toMonthDayToken(period?.end)}`
}

function toMonthDayToken(value) {
  const month = Number(value?.month || 0)
  const day = Number(value?.day || 0)
  if (!month || !day) {
    return ''
  }
  return `${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

function formatMonthDayLabel(value) {
  const month = Number(value?.month || 0)
  const day = Number(value?.day || 0)
  if (!month || !day) {
    return '--'
  }
  return `${String(day).padStart(2, '0')}/${String(month).padStart(2, '0')}`
}

function isJobDeletable(status) {
  return status === 'completed' || status === 'failed'
}

function findBestReferenceJob(jobs, algorithm, datasetId) {
  return jobs
    .filter((job) => isSameAlgorithmFamily(algorithm, job) && job.dataset?.id === datasetId && job.status === 'completed' && job.result?.best_result?.parameters)
    .sort((left, right) => resolveJobProfit(right) - resolveJobProfit(left))[0] || null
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

  const algorithmSymbol = String(algorithm.symbol || '').trim().toUpperCase()
  const algorithmMarket = String(algorithm.market || '').trim().toLowerCase()
  const jobSymbol = String(job.dataset?.symbol || '').trim().toUpperCase()
  const jobMarket = String(job.dataset?.market || '').trim().toLowerCase()

  if (algorithmSymbol && jobSymbol && algorithmSymbol !== jobSymbol) {
    return false
  }
  if (algorithmMarket && jobMarket && algorithmMarket !== jobMarket) {
    return false
  }

  return true
}

function normalizeAlgorithmFamilyKey(value) {
  return String(value || '').trim().toLowerCase().replace(/-\d{14}$/, '')
}

function compareMatchingJobs(leftJob, rightJob, dataset) {
  const leftIsFresh = !isJobStaleForDataset(leftJob, dataset)
  const rightIsFresh = !isJobStaleForDataset(rightJob, dataset)
  if (leftIsFresh !== rightIsFresh) {
    return leftIsFresh ? -1 : 1
  }

  const leftCompleted = leftJob?.status === 'completed'
  const rightCompleted = rightJob?.status === 'completed'
  if (leftCompleted !== rightCompleted) {
    return leftCompleted ? -1 : 1
  }

  const leftCompletedAt = parseComparableTimestamp(leftJob?.completed_at || leftJob?.updated_at || leftJob?.created_at)
  const rightCompletedAt = parseComparableTimestamp(rightJob?.completed_at || rightJob?.updated_at || rightJob?.created_at)
  if (leftCompletedAt !== rightCompletedAt) {
    return rightCompletedAt - leftCompletedAt
  }

  return resolveJobProfit(rightJob) - resolveJobProfit(leftJob)
}

function isJobStaleForDataset(job, dataset) {
  const datasetUpdatedAt = parseComparableTimestamp(dataset?.updated_at)
  const jobCompletedAt = parseComparableTimestamp(job?.completed_at || job?.updated_at || job?.created_at)
  if (!Number.isFinite(datasetUpdatedAt) || !Number.isFinite(jobCompletedAt)) {
    return false
  }
  return jobCompletedAt < datasetUpdatedAt
}

function parseComparableTimestamp(value) {
  const timestamp = Date.parse(String(value || '').trim())
  return Number.isFinite(timestamp) ? timestamp : Number.NaN
}

function resolveJobProfit(job) {
  return Number(job?.result?.best_result?.test_metrics?.net_profit_pct ?? job?.result?.best_result?.metrics?.net_profit_pct ?? 0)
}

function resolveDisplayedScore(metrics) {
  const explicitScore = Number(metrics?.score)
  if (Number.isFinite(explicitScore)) {
    return explicitScore
  }
  const annualizedProfitPct = Number(metrics?.annualized_profit_pct)
  const netProfitPct = Number(metrics?.net_profit_pct)
  const profitBasis = Number.isFinite(annualizedProfitPct) ? annualizedProfitPct : (Number.isFinite(netProfitPct) ? netProfitPct : 0)
  const maxDrawdownPct = Number.isFinite(Number(metrics?.max_drawdown_pct)) ? Number(metrics.max_drawdown_pct) : 0
  const rawProfitFactor = Number(metrics?.profit_factor)
  const cappedProfitFactor = rawProfitFactor === Number.POSITIVE_INFINITY ? 3 : (Number.isFinite(rawProfitFactor) ? Math.min(rawProfitFactor, 3) : 0)
  const standardDeviationPct = Number.isFinite(Number(metrics?.standard_deviation_pct)) ? Math.max(Number(metrics.standard_deviation_pct), 0) : 0
  const stdDevScoreEnabled = Boolean(metrics?.std_dev_score_enabled)
  const totalTrades = Number.isFinite(Number(metrics?.total_trades)) ? Math.max(Number(metrics.total_trades), 0) : 0
  const periodDayCount = Number.isFinite(Number(metrics?.period_day_count)) ? Math.max(Number(metrics.period_day_count), 0) : 0

  let score = (0.45 * profitBasis) + (0.35 * cappedProfitFactor * 100) - (0.20 * maxDrawdownPct) + (0.30 * Math.min(totalTrades, 40)) - (0.12 * periodDayCount)
  if (!Number.isFinite(netProfitPct) || netProfitPct <= 0) {
    score -= 15
  }
  if (!Number.isFinite(rawProfitFactor) || rawProfitFactor < 1) {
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

function buildSavedTemporalityMetricsLabel(algorithm) {
  const metrics = algorithm?.metrics || null
  if (!metrics) {
    return ''
  }
  const parts = []
  const score = resolveDisplayedScore(metrics)
  if (Number.isFinite(score)) {
    parts.push(`Score ${formatMetric(score, '', 1)}`)
  }
  if (metrics.net_profit_pct !== undefined && metrics.net_profit_pct !== null && !Number.isNaN(Number(metrics.net_profit_pct))) {
    parts.push(`${formatMetric(metrics.net_profit_pct, '%', 1)} profit`)
  }
  return parts.join(' · ')
}

function areTradeCollectionsEqual(currentTrades, nextTrades) {
  const left = Array.isArray(currentTrades) ? currentTrades : []
  const right = Array.isArray(nextTrades) ? nextTrades : []
  if (left.length !== right.length) {
    return false
  }
  for (let index = 0; index < left.length; index += 1) {
    const current = left[index]
    const next = right[index]
    if (
      current?.entry_timestamp !== next?.entry_timestamp
      || current?.exit_timestamp !== next?.exit_timestamp
      || Number(current?.return_pct) !== Number(next?.return_pct)
      || Number(current?.net_pnl) !== Number(next?.net_pnl)
    ) {
      return false
    }
  }
  return true
}

function MiniTradeReturnsPreview({ trades = [] }) {
  if (!trades.length) {
    return null
  }

  const rows = trades
    .map((trade, index) => {
      const returnPct = Number(trade?.return_pct)
      if (!Number.isFinite(returnPct)) {
        return null
      }
      return {
        id: `${trade?.entry_timestamp || 'entry'}-${trade?.exit_timestamp || 'exit'}-${index}`,
        returnPct,
      }
    })
    .filter(Boolean)

  if (!rows.length) {
    return null
  }

  const maxAbsValue = rows.reduce((maxValue, row) => Math.max(maxValue, Math.abs(row.returnPct)), 0) || 1

  return (
    <div className="saved-temporality-mini-returns" aria-label="Miniatura de retorno por trade">
      <div className="saved-temporality-mini-returns-baseline" aria-hidden="true" />
      <div className="saved-temporality-mini-returns-bars">
        {rows.map((row) => (
          <div
            key={row.id}
            className="saved-temporality-mini-returns-column"
            title={`${row.returnPct.toFixed(2)}%`}
            style={{ '--mini-return-height-ratio': Math.max(Math.abs(row.returnPct) / maxAbsValue, 0.12) }}
          >
            <div className={`saved-temporality-mini-returns-bar ${row.returnPct >= 0 ? 'is-profit' : 'is-loss'}`} />
          </div>
        ))}
      </div>
    </div>
  )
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

function waitForBestPairPoll(delayMs) {
  return new Promise((resolve) => {
    window.setTimeout(resolve, delayMs)
  })
}

function resolveDisplayedParameterValue(parameter, config, bestReferenceParameters) {
  if (config.mode === 'best') {
    return bestReferenceParameters[parameter.name] ?? parameter.default
  }
  if (config.mode === 'range') {
    return config.start
  }
  return config.value
}

function buildVisualizationSegments(bestResult) {
  const segments = {}
  if (bestResult?.visualization?.candles?.length) {
    segments.full = {
      ...filterSeasonalVisualizationSegment(bestResult.visualization),
      metrics: bestResult.metrics || {},
    }
  }
  if (bestResult?.train_visualization?.candles?.length) {
    segments.train = {
      ...filterSeasonalVisualizationSegment(bestResult.train_visualization),
      metrics: bestResult.train_metrics || {},
    }
  }
  if (bestResult?.test_visualization?.candles?.length) {
    segments.test = {
      ...filterSeasonalVisualizationSegment(bestResult.test_visualization),
      metrics: bestResult.test_metrics || {},
    }
  }
  return Object.keys(segments).length ? segments : null
}

function buildDatasetPreviewSegments(candles, metrics = null) {
  const analysisCandles = filterSeasonalAnalysisCandles(candles)
  if (!analysisCandles.length) {
    return null
  }
  return {
    full: {
      candles: analysisCandles,
      trades: [],
      equity_curve: [],
      metrics: metrics || {},
    },
  }
}

function filterSeasonalAnalysisCandles(candles) {
  return (Array.isArray(candles) ? candles : []).filter((candle) => {
    const date = new Date(candle?.timestamp)
    if (Number.isNaN(date.getTime())) {
      return true
    }
    return date.getUTCFullYear() !== SEASONAL_TEST_ONLY_YEAR
  })
}

function filterSeasonalVisualizationSegment(segment) {
  const candles = filterSeasonalAnalysisCandles(segment?.candles || [])
  const allowedTimestamps = new Set(candles.map((candle) => String(candle.timestamp || '')))
  const isAllowedTimestamp = (timestamp) => {
    const date = new Date(timestamp)
    if (Number.isNaN(date.getTime())) {
      return true
    }
    return date.getUTCFullYear() !== SEASONAL_TEST_ONLY_YEAR
  }

  return {
    ...segment,
    candles,
    equity_curve: (Array.isArray(segment?.equity_curve) ? segment.equity_curve : []).filter((point) => isAllowedTimestamp(point?.timestamp) || allowedTimestamps.has(String(point?.timestamp || ''))),
    trades: (Array.isArray(segment?.trades) ? segment.trades : []).filter((trade) => isAllowedTimestamp(trade?.entry_timestamp) && isAllowedTimestamp(trade?.exit_timestamp)),
  }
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

function buildReferenceJobParameters(parameters, referenceValues) {
  return (parameters || []).reduce((accumulator, parameter) => {
    accumulator[parameter.name] = {
      mode: 'fixed',
      value: referenceValues?.[parameter.name] ?? parameter.default,
    }
    return accumulator
  }, {})
}

function formatReferenceValue(value) {
  if (Array.isArray(value)) {
    return value.map((item) => formatReferenceValue(item)).join(', ')
  }
  if (typeof value === 'boolean') {
    return value ? 'true' : 'false'
  }
  if (value === undefined || value === null || Number.isNaN(Number(value))) {
    return '--'
  }
  return Number.isInteger(Number(value)) ? String(Number(value)) : Number(value).toFixed(4)
}

function groupParameters(parameters) {
  const booleanParameters = parameters.filter((parameter) => parameter.type === 'bool')
  const numericGroupsMap = new Map([
    ['entry', { id: 'entry', kicker: 'Entrada', title: 'Triggers y setup', parameters: [] }],
    ['trend', { id: 'trend', kicker: 'Tendencia', title: 'Tendencia y contexto', parameters: [] }],
    ['risk', { id: 'risk', kicker: 'Riesgo', title: 'Riesgo y salida', parameters: [] }],
    ['volatility', { id: 'volatility', kicker: 'Volatilidad', title: 'Volatilidad y adaptacion', parameters: [] }],
    ['other', { id: 'other', kicker: 'Extra', title: 'Otros parametros', parameters: [] }],
  ])

  parameters
    .filter((parameter) => parameter.type !== 'bool')
    .forEach((parameter) => {
      numericGroupsMap.get(resolveParameterGroup(parameter.name))?.parameters.push(parameter)
    })

  return {
    booleanParameters,
    numericGroups: Array.from(numericGroupsMap.values()).filter((group) => group.parameters.length > 0),
  }
}

function resolveParameterGroup(name) {
  if (name.startsWith('entry_')) {
    return 'entry'
  }
  if (name.includes('take_profit') || name.includes('stop_loss') || name.includes('exit')) {
    return 'risk'
  }
  if (name.includes('stop') || name.includes('target') || name.includes('exit')) {
    return 'risk'
  }
  if (name.includes('ema') || name.includes('macd') || name.includes('trend')) {
    return 'trend'
  }
  if (name.includes('volatility') || name.includes('regime') || name.includes('atr_min')) {
    return 'volatility'
  }
  if (name.includes('bb') || name.includes('rsi') || name.includes('zone') || name.includes('pullback') || name.includes('atr_length')) {
    return 'entry'
  }
  return 'other'
}

function SummaryCard({ label, value, tone = 'neutral' }) {
  return (
    <article className={`chart-summary-card ${tone}`}>
      <span>{label}</span>
      <strong>{value}</strong>
    </article>
  )
}

function MetaPill({ label, value, tone = 'neutral' }) {
  return (
    <div className={`backtesting-meta-pill ${tone}`}>
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  )
}

function HelpTip({ parameter }) {
  const help = parameter.help || {}
  const tooltip = [help.description, help.common, help.limits].filter(Boolean).join(' ')
  return (
    <span className="help-tip" tabIndex={0} aria-label={tooltip} data-tooltip={tooltip}>
      ?
    </span>
  )
}

function MetricsBlock({ metrics }) {
  const score = resolveDisplayedScore(metrics)
  return (
    <div className="metrics-block">
      <div className="chart-summary-grid metrics-mini-grid">
        <SummaryCard label="Profit %" value={formatMetric(metrics.net_profit_pct, '%')} tone={resolveMetricTone(metrics.net_profit_pct)} />
        <SummaryCard label="Score" value={formatMetric(score, '', 1)} tone={resolveMetricTone(score)} />
        <SummaryCard label="Drawdown %" value={formatMetric(metrics.max_drawdown_pct, '%')} tone="drawdown" />
        <SummaryCard label="Profit factor" value={formatMetric(metrics.profit_factor)} />
        <SummaryCard label="Trades" value={formatMetric(metrics.total_trades, '', 0)} />
      </div>
    </div>
  )
}

function WeightedAverageYearDistributionChart({ items, enabled }) {
  if (!items.length) {
    return null
  }

  return (
    <div className="weighted-year-distribution-panel">
      <div className="weighted-year-distribution-head">
        <strong>Distribucion por ano</strong>
        <span>{enabled ? 'Pesos activos' : 'Pesos uniformes'}</span>
      </div>
      <div className="weighted-year-distribution-bars" aria-label="Distribucion de ponderacion por ano">
        {items.map((item) => (
          <div key={item.year} className="weighted-year-distribution-bar-group" title={`${item.year}: ${item.shareLabel}`}>
            <span className="weighted-year-distribution-value">{item.shareLabel}</span>
            <div className="weighted-year-distribution-bar-track">
              <div className="weighted-year-distribution-bar-fill" style={{ height: `${Math.max(item.sharePct, 6)}%` }} />
            </div>
            <span className="weighted-year-distribution-year">{item.year}</span>
          </div>
        ))}
      </div>
    </div>
  )
}

function TopResultsTable({ rows }) {
  if (!rows.length) {
    return null
  }
  return (
    <div className="algorithm-table-wrap">
      <table className="algorithm-table top-results-table">
        <thead>
          <tr>
            <th>Profit %</th>
            <th>DD %</th>
            <th>PF</th>
            <th>Trades</th>
            <th>Parametros</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row, index) => (
            <tr key={`top-result-${index}`}>
              <td>{formatMetric(row.metrics?.net_profit_pct, '%')}</td>
              <td>{formatMetric(row.metrics?.max_drawdown_pct, '%')}</td>
              <td>{formatMetric(row.metrics?.profit_factor)}</td>
              <td>{formatMetric(row.metrics?.total_trades, '', 0)}</td>
              <td>
                <span className="top-result-params">{Object.entries(row.parameters || {}).slice(0, 4).map(([key, value]) => `${key}=${value}`).join(' · ')}</span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function buildInitialParameterConfig(parameters) {
  return (parameters || []).reduce((accumulator, parameter) => {
    accumulator[parameter.name] = buildParameterConfig(parameter)
    return accumulator
  }, {})
}

function buildParameterConfig(parameter) {
  return parameter.type === 'bool'
    ? { mode: 'best', value: Boolean(parameter.default) }
    : {
        mode: 'best',
        value: parameter.default,
        start: parameter.default,
        end: parameter.default,
        step: parameter.step,
      }
}

function buildWeightedAverageYearDistribution(candles, config) {
  const years = Array.from(new Set(
    (Array.isArray(candles) ? candles : [])
      .map((candle) => {
        const date = new Date(candle?.timestamp)
        return Number.isNaN(date.getTime()) ? null : date.getUTCFullYear()
      })
      .filter((year) => Number.isInteger(year)),
  )).sort((left, right) => left - right)

  if (!years.length) {
    return []
  }

  const weights = buildWeightedAverageYearWeights(years, config)
  const totalWeight = years.reduce((sum, year) => sum + (weights.get(year) || 0), 0)
  return years.map((year) => {
    const sharePct = totalWeight > 0 ? ((weights.get(year) || 0) / totalWeight) * 100 : 0
    return {
      year,
      sharePct,
      shareLabel: `${sharePct.toFixed(1)}%`,
    }
  })
}

function buildWeightedAverageYearWeights(years, config) {
  const orderedYears = [...years].sort((left, right) => left - right)
  const enabled = Boolean(config?.enabled)
  const intensity = sanitizeWeightedAverageIntensity(config?.intensity ?? DEFAULT_WEIGHTED_AVERAGE_INTENSITY)
  if (!enabled || intensity <= 0 || orderedYears.length <= 1) {
    return new Map(orderedYears.map((year) => [year, 1]))
  }

  const recentYears = orderedYears.slice(-Math.min(5, orderedYears.length))
  const olderYears = orderedYears.slice(0, Math.max(0, orderedYears.length - recentYears.length))
  const alpha = intensity / 100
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

function formatMetric(value, suffix = '', digits = 2) {
  if (value === undefined || value === null || Number.isNaN(Number(value))) {
    return '--'
  }
  return `${Number(value).toFixed(digits)}${suffix}`
}

function resolveMetricTone(value) {
  if (value === undefined || value === null || Number(value) === 0) {
    return 'neutral'
  }
  return Number(value) > 0 ? 'profit' : 'drawdown'
}

function RefreshGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className="refresh-icon">
      <path d="M20 12a8 8 0 1 1-2.34-5.66" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M20 4v6h-6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

function DiskGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className="seasonals-action-icon">
      <path d="M5 4h11l3 3v13H5z" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
      <path d="M8 4v6h7V4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
      <path d="M8 17h8" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  )
}

function BellGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className="seasonals-action-icon">
      <path d="M12 4a4 4 0 0 1 4 4v2.4c0 1 .32 1.98.91 2.79L18 15H6l1.09-1.81A5.4 5.4 0 0 0 8 10.4V8a4 4 0 0 1 4-4Z" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
      <path d="M10 18a2 2 0 0 0 4 0" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  )
}

function SearchGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className="search-icon">
      <circle cx="11" cy="11" r="6" fill="none" stroke="currentColor" strokeWidth="2" />
      <path d="M20 20l-4.2-4.2" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  )
}

