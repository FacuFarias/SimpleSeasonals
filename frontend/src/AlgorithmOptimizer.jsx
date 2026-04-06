import { useEffect, useMemo, useState } from 'react'
import { captureAlgorithmOptimization, createBacktestJob, fetchAlgorithms, fetchBacktestCatalog, fetchBacktestJob } from './api'
import { mergeBacktestCatalog } from './backtestCatalog'

export default function AlgorithmOptimizer({ pushToast, onOptimizationCaptured }) {
  const [catalog, setCatalog] = useState({ algorithms: [], datasets: [] })
  const [algorithmRows, setAlgorithmRows] = useState([])
  const [loading, setLoading] = useState(true)
  const [selectedAlgorithmId, setSelectedAlgorithmId] = useState('')
  const [selectedSymbol, setSelectedSymbol] = useState('')
  const [selectedTimeframe, setSelectedTimeframe] = useState('')
  const [optimizationConfig, setOptimizationConfig] = useState({})
  const [submitting, setSubmitting] = useState(false)
  const [currentJobId, setCurrentJobId] = useState('')
  const [currentJob, setCurrentJob] = useState(null)
  const [capturing, setCapturing] = useState(false)
  const [capturedJobId, setCapturedJobId] = useState('')

  useEffect(() => {
    let cancelled = false

    async function loadCatalog() {
      setLoading(true)
      try {
        const [catalogPayload, algorithmsPayload] = await Promise.all([fetchBacktestCatalog(), fetchAlgorithms()])
        const payload = mergeBacktestCatalog(catalogPayload, algorithmsPayload)
        if (cancelled) {
          return
        }
        setCatalog(payload)
        setAlgorithmRows(algorithmsPayload)
        const preferredAlgorithm = payload.algorithms.find((algorithm) => algorithm.source_type === 'custom_builder') || payload.algorithms[0]
        setSelectedAlgorithmId(preferredAlgorithm?.id || '')
        setSelectedSymbol(payload.datasets[0]?.symbol || '')
        setSelectedTimeframe(payload.datasets[0]?.timeframe || '')
      } catch (error) {
        if (!cancelled) {
          pushToast?.(`No se pudo cargar el catalogo de optimizacion: ${error.message}`, 'error')
        }
      } finally {
        if (!cancelled) {
          setLoading(false)
        }
      }
    }

    loadCatalog()
    return () => {
      cancelled = true
    }
  }, [pushToast])

  const symbolOptions = useMemo(
    () => uniqueValues(catalog.datasets.map((dataset) => dataset.symbol).filter(Boolean)),
    [catalog.datasets],
  )

  const timeframeOptions = useMemo(
    () => uniqueValues(catalog.datasets.filter((dataset) => dataset.symbol === selectedSymbol).map((dataset) => dataset.timeframe).filter(Boolean)),
    [catalog.datasets, selectedSymbol],
  )

  useEffect(() => {
    if (!symbolOptions.length) {
      return
    }
    if (!selectedSymbol || !symbolOptions.includes(selectedSymbol)) {
      setSelectedSymbol(symbolOptions[0])
    }
  }, [selectedSymbol, symbolOptions])

  useEffect(() => {
    if (!timeframeOptions.length) {
      return
    }
    if (!selectedTimeframe || !timeframeOptions.includes(selectedTimeframe)) {
      setSelectedTimeframe(timeframeOptions[0])
    }
  }, [selectedTimeframe, timeframeOptions])

  const selectedAlgorithm = useMemo(
    () => catalog.algorithms.find((algorithm) => algorithm.id === selectedAlgorithmId) || null,
    [catalog.algorithms, selectedAlgorithmId],
  )

  const selectedAlgorithmRow = useMemo(
    () => algorithmRows.find((algorithm) => algorithm.slug === selectedAlgorithmId) || null,
    [algorithmRows, selectedAlgorithmId],
  )

  const boundDataset = useMemo(() => {
    const binding = selectedAlgorithmRow?.metrics?.binding || {}
    const directDatasetId = String(binding.dataset_id || selectedAlgorithmRow?.params?.dataset_id || '').trim()
    if (directDatasetId) {
      return catalog.datasets.find((dataset) => dataset.id === directDatasetId) || null
    }
    const symbol = String(selectedAlgorithmRow?.symbol || '').trim().toUpperCase()
    const timeframe = String(selectedAlgorithmRow?.timeframe || '').trim().toLowerCase()
    const market = String(selectedAlgorithmRow?.market || '').trim().toLowerCase()
    if (!symbol || !timeframe) {
      return null
    }
    return catalog.datasets.find((dataset) => dataset.symbol === symbol && dataset.timeframe === timeframe && String(dataset.market || '').toLowerCase() === market) || null
  }, [catalog.datasets, selectedAlgorithmRow])

  const selectedDataset = useMemo(() => {
    if (boundDataset) {
      return boundDataset
    }
    return catalog.datasets.find((dataset) => dataset.symbol === selectedSymbol && dataset.timeframe === selectedTimeframe) || null
  }, [boundDataset, catalog.datasets, selectedSymbol, selectedTimeframe])

  useEffect(() => {
    if (!boundDataset) {
      return
    }
    setSelectedSymbol(boundDataset.symbol)
    setSelectedTimeframe(boundDataset.timeframe)
  }, [boundDataset])

  useEffect(() => {
    if (!selectedAlgorithm) {
      setOptimizationConfig({})
      return
    }
    setOptimizationConfig(buildInitialOptimizationConfig(selectedAlgorithm, selectedAlgorithmRow))
  }, [selectedAlgorithm, selectedAlgorithmRow])

  const optimizationPlan = useMemo(
    () => buildOptimizationPlan(selectedAlgorithm, optimizationConfig),
    [selectedAlgorithm, optimizationConfig],
  )

  useEffect(() => {
    if (!currentJobId) {
      setCurrentJob(null)
      return undefined
    }

    let cancelled = false
    let timerId = 0

    async function syncJob() {
      try {
        const job = await fetchBacktestJob(currentJobId)
        if (cancelled) {
          return
        }
        setCurrentJob(job)
        if (job.status === 'pending' || job.status === 'running') {
          timerId = window.setTimeout(syncJob, 1500)
        }
      } catch (error) {
        if (!cancelled) {
          pushToast?.(`No se pudo refrescar la optimizacion: ${error.message}`, 'error')
        }
      }
    }

    syncJob()
    return () => {
      cancelled = true
      if (timerId) {
        window.clearTimeout(timerId)
      }
    }
  }, [currentJobId, pushToast])

  useEffect(() => {
    if (!selectedAlgorithmRow || !currentJob || currentJob.status !== 'completed' || !currentJob.result?.best_result?.parameters) {
      return
    }
    if (capturing || capturedJobId === currentJob.id) {
      return
    }

    let cancelled = false

    async function captureBestParameters() {
      setCapturing(true)
      try {
        const metrics = currentJob.result.best_result.test_metrics || currentJob.result.best_result.metrics || {}
        const updated = await captureAlgorithmOptimization(selectedAlgorithmRow.slug, {
          best_parameters: currentJob.result.best_result.parameters,
          optimization_summary: {
            job_id: currentJob.id,
            dataset_id: currentJob.dataset?.id || selectedDataset?.id || '',
            dataset_label: `${currentJob.dataset?.symbol || selectedSymbol} · ${currentJob.dataset?.timeframe || selectedTimeframe}`,
            metrics,
            captured_at: new Date().toISOString(),
          },
        })
        if (cancelled) {
          return
        }
        setCapturedJobId(currentJob.id)
        setAlgorithmRows((current) => current.map((algorithm) => (algorithm.slug === updated.slug ? updated : algorithm)))
        pushToast?.(`Optimizacion capturada en ${updated.name}.`, 'success')
        await onOptimizationCaptured?.({
          algorithm: updated,
          algorithmId: selectedAlgorithmId,
          datasetId: selectedDataset?.id || currentJob.dataset?.id || '',
          jobId: currentJob.id,
        })
      } catch (error) {
        if (!cancelled) {
          pushToast?.(`No se pudo capturar el mejor set: ${error.message}`, 'error')
        }
      } finally {
        if (!cancelled) {
          setCapturing(false)
        }
      }
    }

    captureBestParameters()
    return () => {
      cancelled = true
    }
  }, [capturedJobId, capturing, currentJob, onOptimizationCaptured, pushToast, selectedAlgorithmRow, selectedDataset, selectedSymbol, selectedTimeframe])

  async function handleRunOptimization() {
    if (!selectedAlgorithmId || !selectedDataset?.id || !optimizationPlan) {
      return
    }
    setSubmitting(true)
    try {
      const job = await createBacktestJob({
        algorithm_id: selectedAlgorithmId,
        dataset_id: selectedDataset.id,
        parameters: optimizationPlan.parameters,
        train_test: { enabled: false, train_percent: 70 },
      })
      setCurrentJobId(job.id)
      setCurrentJob(job)
      setCapturedJobId('')
      pushToast?.('Optimizacion lanzada. El barrido se ejecuta en esta misma vista.', 'success')
    } catch (error) {
      pushToast?.(`No se pudo lanzar la optimizacion: ${error.message}`, 'error')
    } finally {
      setSubmitting(false)
    }
  }

  function updateParameterMode(name, mode) {
    setOptimizationConfig((current) => {
      const existing = current[name]
      if (!existing) {
        return current
      }
      return {
        ...current,
        [name]: {
          ...existing,
          mode,
        },
      }
    })
  }

  function updateParameterValue(name, field, value) {
    setOptimizationConfig((current) => {
      const existing = current[name]
      if (!existing) {
        return current
      }
      return {
        ...current,
        [name]: {
          ...existing,
          [field]: coerceValue(value, existing.type),
        },
      }
    })
  }

  return (
    <section className="algorithm-builder optimizer-launcher">
      <section className="builder-hero-shell">
        <div>
          <p className="section-kicker">Optimizacion</p>
          <h3>Generar optimizacion</h3>
          <p className="builder-copy">Aqui mismo se ejecuta el barrido usando los parametros que dejaste en rango al crear la estrategia. Antes de correr no se conocen los valores estrella: salen del mejor resultado del backtest sobre ese activo y temporalidad.</p>
        </div>
        <span className="badge neutral">Barrido directo</span>
      </section>

      <section className="builder-section">
        <div className="panel-header compact">
          <div>
            <p className="section-kicker">Setup</p>
            <h3>Variables iniciales</h3>
          </div>
        </div>

        <div className="builder-grid optimizer-grid">
          <label className="chart-control select-control">
            <span>Algoritmo</span>
            <select value={selectedAlgorithmId} onChange={(event) => setSelectedAlgorithmId(event.target.value)} disabled={loading || !catalog.algorithms.length}>
              {catalog.algorithms.map((algorithm) => (
                <option key={algorithm.id} value={algorithm.id}>{algorithm.name}</option>
              ))}
            </select>
          </label>

          <label className="chart-control select-control">
            <span>Activo</span>
            <select value={selectedDataset?.symbol || selectedSymbol} onChange={(event) => setSelectedSymbol(event.target.value)} disabled={Boolean(boundDataset) || loading || !symbolOptions.length}>
              {symbolOptions.map((symbol) => (
                <option key={symbol} value={symbol}>{symbol}</option>
              ))}
            </select>
          </label>

          <label className="chart-control select-control">
            <span>Temporalidad</span>
            <select value={selectedDataset?.timeframe || selectedTimeframe} onChange={(event) => setSelectedTimeframe(event.target.value)} disabled={Boolean(boundDataset) || loading || !timeframeOptions.length}>
              {timeframeOptions.map((timeframe) => (
                <option key={timeframe} value={timeframe}>{timeframe}</option>
              ))}
            </select>
          </label>
        </div>

        <div className="optimizer-summary-grid">
          <article className="builder-indicator-card">
            <div className="builder-card-header">
              <strong>Seleccion actual</strong>
            </div>
            <div className="optimizer-summary-stack">
              <p><strong>Algoritmo:</strong> {selectedAlgorithm?.name || '--'}</p>
              <p><strong>Activo:</strong> {selectedDataset?.symbol || selectedSymbol || '--'}</p>
              <p><strong>Temporalidad:</strong> {selectedDataset?.timeframe || selectedTimeframe || '--'}</p>
              <p><strong>Parametros en rango:</strong> {optimizationPlan?.rangeCount ?? 0}</p>
            </div>
          </article>
          <article className="builder-indicator-card">
            <div className="builder-card-header">
              <strong>Dataset objetivo</strong>
            </div>
            <div className="optimizer-summary-stack">
              <p><strong>ID:</strong> {selectedDataset?.id || '--'}</p>
              <p><strong>Mercado:</strong> {selectedDataset?.asset_class || '--'}</p>
              <p><strong>Velas disponibles:</strong> {selectedDataset?.candle_count ?? '--'}</p>
              <p><strong>Combinaciones:</strong> {optimizationPlan?.combinationEstimate ?? 0}</p>
            </div>
          </article>
        </div>

        <article className="builder-indicator-card optimizer-plan-card">
          <div className="builder-card-header">
            <strong>Plan de optimizacion</strong>
          </div>
          {optimizationPlan?.rangeEntries?.length ? (
            <div className="optimizer-summary-stack">
              {optimizationPlan.rangeEntries.map((entry) => (
                <p key={entry.name}><strong>{entry.label}:</strong> {entry.start} a {entry.end} paso {entry.step}</p>
              ))}
            </div>
          ) : <p className="metrics-caption">No hay parametros en rango configurados. Igual puedes lanzar una corrida unica con la configuracion fija ligada a este activo.</p>}
        </article>

        <article className="builder-indicator-card optimizer-plan-card">
          <div className="builder-card-header">
            <strong>Parametros del barrido</strong>
          </div>
          {selectedAlgorithm?.parameters?.length ? (
            <div className="builder-inline-grid">
              {selectedAlgorithm.parameters.filter((parameter) => parameter.type !== 'bool').map((parameter) => {
                const config = optimizationConfig[parameter.name]
                if (!config) {
                  return null
                }
                return (
                  <div key={parameter.name} className="builder-param-field">
                    <div className="builder-param-header">
                      <span className="builder-param-label">{parameter.label}</span>
                      <div className="builder-mode-toggle" role="group" aria-label={`Modo de ${parameter.label}`}>
                        <button type="button" className={`builder-mode-button ${config.mode === 'fixed' ? 'active' : ''}`} onClick={() => updateParameterMode(parameter.name, 'fixed')}>
                          Fijo
                        </button>
                        <button type="button" className={`builder-mode-button ${config.mode === 'range' ? 'active' : ''}`} onClick={() => updateParameterMode(parameter.name, 'range')}>
                          Rango
                        </button>
                      </div>
                    </div>
                    {config.mode === 'range' ? (
                      <div className="builder-range-grid">
                        <label className="chart-control compact-control">
                          <span>Desde</span>
                          <input type="number" value={config.start} step={parameter.step} min={parameter.min} max={parameter.max} onChange={(event) => updateParameterValue(parameter.name, 'start', event.target.value)} />
                        </label>
                        <label className="chart-control compact-control">
                          <span>Hasta</span>
                          <input type="number" value={config.end} step={parameter.step} min={parameter.min} max={parameter.max} onChange={(event) => updateParameterValue(parameter.name, 'end', event.target.value)} />
                        </label>
                        <label className="chart-control compact-control">
                          <span>Paso</span>
                          <input type="number" value={config.step} step={parameter.step} min={parameter.step} onChange={(event) => updateParameterValue(parameter.name, 'step', event.target.value)} />
                        </label>
                      </div>
                    ) : (
                      <div className="builder-input-shell">
                        <input type="number" value={config.value} step={parameter.step} min={parameter.min} max={parameter.max} onChange={(event) => updateParameterValue(parameter.name, 'value', event.target.value)} />
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          ) : <p className="metrics-caption">No hay parametros numericos disponibles para optimizar.</p>}
        </article>

        <div className="form-actions optimizer-actions">
          <button className="primary-button" type="button" onClick={handleRunOptimization} disabled={loading || submitting || !selectedAlgorithmId || !selectedDataset?.id}>
            {submitting ? 'Generando...' : 'Generar optimizacion'}
          </button>
          <span className="badge neutral">El mejor set se captura automaticamente en la estrategia, incluso si solo hay una combinacion</span>
        </div>

        {currentJob ? (
          <article className="builder-indicator-card optimizer-plan-card">
            <div className="builder-card-header">
              <strong>Estado actual</strong>
            </div>
            <div className="optimizer-progress-shell" aria-live="polite">
              <div className="progress-track optimizer-progress-track">
                <div
                  className="progress-bar optimizer-progress-bar"
                  style={{ width: `${Math.max(0, Math.min(100, Number(currentJob.progress_pct || 0)))}%` }}
                />
              </div>
              <div className="optimizer-progress-meta">
                <span>{Math.round(currentJob.progress_pct || 0)}%</span>
                <span>{currentJob.progress_message || '--'}</span>
              </div>
            </div>
            <div className="optimizer-summary-stack">
              <p><strong>Job:</strong> {currentJob.id}</p>
              <p><strong>Estado:</strong> {currentJob.status}</p>
              <p><strong>Progreso:</strong> {Math.round(currentJob.progress_pct || 0)}%</p>
              <p><strong>Mensaje:</strong> {currentJob.progress_message || '--'}</p>
              {currentJob.error ? <p><strong>Error:</strong> {currentJob.error}</p> : null}
              {currentJob.result?.best_result?.parameters ? <p><strong>Mejor set:</strong> {JSON.stringify(currentJob.result.best_result.parameters)}</p> : null}
              {currentJob.result?.best_result?.test_metrics || currentJob.result?.best_result?.metrics ? (
                <p><strong>Rendimiento:</strong> {formatNetProfitPct(currentJob.result.best_result.test_metrics || currentJob.result.best_result.metrics)}</p>
              ) : null}
              {capturing ? <p><strong>Captura:</strong> guardando valores estrella...</p> : null}
              {capturedJobId === currentJob.id ? <p><strong>Captura:</strong> completada</p> : null}
            </div>
          </article>
        ) : null}
      </section>
    </section>
  )
}

function uniqueValues(values) {
  return [...new Set(values)]
}

function buildInitialOptimizationConfig(selectedAlgorithm, algorithmRow) {
  if (!selectedAlgorithm) {
    return {}
  }
  const rawParams = algorithmRow?.params || {}
  const bestParameters = rawParams.best_parameters || {}
  const parameterModes = rawParams.parameter_modes || {}
  const parameterRanges = rawParams.parameter_ranges || {}
  return (selectedAlgorithm.parameters || []).reduce((accumulator, parameter) => {
    const currentValue = bestParameters[parameter.name] ?? rawParams[parameter.name] ?? parameter.default
    if (parameter.type === 'bool') {
      accumulator[parameter.name] = { type: 'bool', mode: 'fixed', value: Boolean(currentValue) }
      return accumulator
    }
    const storedMode = normalizeMode(parameterModes[parameter.name])
    const storedRange = parameterRanges[parameter.name]
    accumulator[parameter.name] = {
      type: parameter.type,
      mode: storedMode === 'range' && storedRange ? 'range' : 'fixed',
      value: currentValue,
      start: storedRange?.start ?? currentValue,
      end: storedRange?.end ?? currentValue,
      step: storedRange?.step ?? parameter.step ?? 1,
    }
    return accumulator
  }, {})
}

function buildOptimizationPlan(selectedAlgorithm, optimizationConfig) {
  if (!selectedAlgorithm) {
    return null
  }
  const parameters = {}
  const rangeEntries = []
  let combinationEstimate = 1

  for (const parameter of selectedAlgorithm.parameters || []) {
    const config = optimizationConfig[parameter.name]
    if (!config) {
      continue
    }
    if (parameter.type === 'bool') {
      parameters[parameter.name] = { mode: 'fixed', value: Boolean(config.value) }
      continue
    }
    if (config.mode === 'range') {
      parameters[parameter.name] = {
        mode: 'range',
        start: config.start,
        end: config.end,
        step: config.step,
      }
      const count = Math.floor((Number(config.end) - Number(config.start)) / Number(config.step)) + 1
      combinationEstimate *= Math.max(count, 1)
      rangeEntries.push({
        name: parameter.name,
        label: parameter.label,
        start: config.start,
        end: config.end,
        step: config.step,
      })
      continue
    }
    parameters[parameter.name] = { mode: 'fixed', value: config.value }
  }

  return {
    parameters,
    rangeEntries,
    rangeCount: rangeEntries.length,
    combinationEstimate,
  }
}

function normalizeMode(mode) {
  return String(mode || 'fixed').toLowerCase() === 'range' ? 'range' : 'fixed'
}

function formatNetProfitPct(metrics) {
  const value = Number(metrics?.net_profit_pct)
  if (!Number.isFinite(value)) {
    return '--'
  }
  return `${value.toFixed(2)}%`
}

function coerceValue(value, type) {
  if (type === 'int') {
    return value === '' ? '' : Number.parseInt(value, 10)
  }
  if (type === 'float') {
    return value === '' ? '' : Number(value)
  }
  return value
}