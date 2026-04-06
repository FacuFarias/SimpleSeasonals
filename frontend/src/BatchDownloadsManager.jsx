import { useEffect, useState } from 'react'
import {
  createBatchTag,
  downloadBinanceBatch,
  downloadYahooBatch,
  fetchBatchesIndex,
  fetchBinanceBatchCatalog,
  fetchBinanceBatchStatus,
  fetchYahooBatchCatalog,
  fetchYahooBatchStatus,
  updateBatchMetadata,
} from './api'

const CUSTOM_YAHOO_SYMBOLS_STORAGE_KEY = 'batch-downloads.yahoo.custom-symbols'
const CUSTOM_BINANCE_SYMBOLS_STORAGE_KEY = 'batch-downloads.binance.custom-symbols'

const SOURCE_OPTIONS = [
  { id: 'yahoo', label: 'Yahoo Finance' },
  { id: 'binance', label: 'Binance' },
]

const DEFAULT_YAHOO_CATALOG = {
  symbols: [],
  intervals: [],
  intraday_limit_days: 60,
  recommended_intraday_days: 58,
  warning: '',
}

const DEFAULT_BINANCE_CATALOG = {
  symbols: [],
  intervals: [],
  markets: [],
  default_start_month: '',
  default_end_month: '',
  warning: '',
}

const BATCH_PAGE_SIZE = 15

export default function BatchDownloadsManager({ pushToast }) {
  const [batchView, setBatchView] = useState('list')
  const [source, setSource] = useState('yahoo')
  const [availableBatches, setAvailableBatches] = useState([])
  const [batchTags, setBatchTags] = useState([])
  const [batchFilterOptions, setBatchFilterOptions] = useState({ sources: [], markets: [], intervals: [] })
  const [sourceFilter, setSourceFilter] = useState('all')
  const [marketFilter, setMarketFilter] = useState('all')
  const [intervalFilter, setIntervalFilter] = useState('all')
  const [tagFilter, setTagFilter] = useState('all')
  const [currentPage, setCurrentPage] = useState(1)
  const [totalPages, setTotalPages] = useState(1)
  const [totalItems, setTotalItems] = useState(0)
  const [savingBatchPath, setSavingBatchPath] = useState('')
  const [creatingTag, setCreatingTag] = useState(false)
  const [newTagName, setNewTagName] = useState('')
  const [yahooCatalog, setYahooCatalog] = useState(DEFAULT_YAHOO_CATALOG)
  const [binanceCatalog, setBinanceCatalog] = useState(DEFAULT_BINANCE_CATALOG)
  const [customYahooSymbols, setCustomYahooSymbols] = useState([])
  const [customBinanceSymbols, setCustomBinanceSymbols] = useState([])
  const [symbol, setSymbol] = useState('NVDA')
  const [interval, setInterval] = useState('30m')
  const [market, setMarket] = useState('spot')
  const [startMonth, setStartMonth] = useState('')
  const [endMonth, setEndMonth] = useState('')
  const [status, setStatus] = useState(null)
  const [loadingBatchIndex, setLoadingBatchIndex] = useState(true)
  const [loadingCatalog, setLoadingCatalog] = useState(true)
  const [checking, setChecking] = useState(false)
  const [downloading, setDownloading] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    loadCatalogs()
  }, [])

  useEffect(() => {
    void refreshBatchIndex()
  }, [sourceFilter, marketFilter, intervalFilter, tagFilter, currentPage])

  useEffect(() => {
    setCustomYahooSymbols(readCustomSymbols(CUSTOM_YAHOO_SYMBOLS_STORAGE_KEY))
    setCustomBinanceSymbols(readCustomBinanceSymbols())
  }, [])

  useEffect(() => {
    if (typeof window === 'undefined') {
      return
    }
    window.localStorage.setItem(CUSTOM_YAHOO_SYMBOLS_STORAGE_KEY, JSON.stringify(customYahooSymbols))
  }, [customYahooSymbols])

  useEffect(() => {
    if (typeof window === 'undefined') {
      return
    }
    window.localStorage.setItem(CUSTOM_BINANCE_SYMBOLS_STORAGE_KEY, JSON.stringify(customBinanceSymbols))
  }, [customBinanceSymbols])

  async function loadCatalogs() {
    setLoadingCatalog(true)
    setError('')
    try {
      const [yahooPayload, binancePayload] = await Promise.all([fetchYahooBatchCatalog(), fetchBinanceBatchCatalog()])
      const nextYahooCatalog = { ...DEFAULT_YAHOO_CATALOG, ...yahooPayload }
      const nextBinanceCatalog = { ...DEFAULT_BINANCE_CATALOG, ...binancePayload }
      setYahooCatalog(nextYahooCatalog)
      setBinanceCatalog(nextBinanceCatalog)
      hydrateDefaults(nextYahooCatalog, nextBinanceCatalog)
    } catch (loadError) {
      setError(loadError.message)
      pushToast(`No se pudieron cargar los catálogos de batches: ${loadError.message}`, 'error')
    } finally {
      setLoadingCatalog(false)
    }
  }

  async function refreshBatchIndex() {
    setLoadingBatchIndex(true)
    try {
      const payload = await fetchBatchesIndex({
        source: sourceFilter,
        market: marketFilter,
        interval: intervalFilter,
        tag: tagFilter,
        page: currentPage,
        page_size: BATCH_PAGE_SIZE,
      })
      setAvailableBatches(Array.isArray(payload?.items) ? payload.items : [])
      setBatchTags(Array.isArray(payload?.tags) ? payload.tags : [])
      setBatchFilterOptions(payload?.filter_options || { sources: [], markets: [], intervals: [] })
      setCurrentPage(Number(payload?.page) || 1)
      setTotalPages(Number(payload?.total_pages) || 1)
      setTotalItems(Number(payload?.total_items) || 0)
    } catch (loadError) {
      setError(loadError.message)
      pushToast(`No se pudo actualizar el listado de batches: ${loadError.message}`, 'error')
    } finally {
      setLoadingBatchIndex(false)
    }
  }

  function hydrateDefaults(nextYahooCatalog, nextBinanceCatalog) {
    const preferredYahooSymbol = nextYahooCatalog.symbols?.includes('NVDA') ? 'NVDA' : nextYahooCatalog.symbols?.[0] || 'NVDA'
    const preferredYahooInterval = nextYahooCatalog.intervals?.some((item) => item.id === '30m') ? '30m' : nextYahooCatalog.intervals?.[0]?.id || '1d'
    const preferredBinanceMarket = nextBinanceCatalog.markets?.[0]?.id || 'spot'
    const preferredBinanceSymbol = nextBinanceCatalog.symbols?.includes('BTCUSDT') ? 'BTCUSDT' : nextBinanceCatalog.symbols?.[0] || 'BTCUSDT'
    const preferredBinanceInterval = nextBinanceCatalog.intervals?.some((item) => item.id === '1h') ? '1h' : nextBinanceCatalog.intervals?.[0]?.id || '1d'

    setSymbol(source === 'yahoo' ? preferredYahooSymbol : preferredBinanceSymbol)
    setInterval(source === 'yahoo' ? preferredYahooInterval : preferredBinanceInterval)
    setMarket(preferredBinanceMarket)
    setStartMonth(nextBinanceCatalog.default_start_month || '')
    setEndMonth(nextBinanceCatalog.default_end_month || '')
    if (source === 'yahoo') {
      void checkYahooStatus(preferredYahooSymbol, preferredYahooInterval)
    } else {
      void checkBinanceStatus(
        preferredBinanceSymbol,
        preferredBinanceInterval,
        preferredBinanceMarket,
        nextBinanceCatalog.default_start_month || '',
        nextBinanceCatalog.default_end_month || '',
      )
    }
  }

  async function handleSourceChange(nextSource) {
    setSource(nextSource)
    setStatus(null)
    setError('')
    if (nextSource === 'yahoo') {
      const nextSymbol = yahooCatalog.symbols?.includes('NVDA') ? 'NVDA' : yahooCatalog.symbols?.[0] || 'NVDA'
      const nextInterval = yahooCatalog.intervals?.some((item) => item.id === '30m') ? '30m' : yahooCatalog.intervals?.[0]?.id || '1d'
      setSymbol(nextSymbol)
      setInterval(nextInterval)
      await checkYahooStatus(nextSymbol, nextInterval)
      return
    }
    const nextMarket = binanceCatalog.markets?.[0]?.id || 'spot'
    const nextSymbol = binanceCatalog.symbols?.includes('BTCUSDT') ? 'BTCUSDT' : binanceCatalog.symbols?.[0] || 'BTCUSDT'
    const nextInterval = binanceCatalog.intervals?.some((item) => item.id === '1h') ? '1h' : binanceCatalog.intervals?.[0]?.id || '1d'
    setMarket(nextMarket)
    setSymbol(nextSymbol)
    setInterval(nextInterval)
    setStartMonth(binanceCatalog.default_start_month || '')
    setEndMonth(binanceCatalog.default_end_month || '')
    await checkBinanceStatus(nextSymbol, nextInterval, nextMarket, binanceCatalog.default_start_month || '', binanceCatalog.default_end_month || '')
  }

  async function checkYahooStatus(nextSymbol = symbol, nextInterval = interval) {
    const normalizedSymbol = nextSymbol.trim().toUpperCase()
    if (!normalizedSymbol) {
      setError('Debes indicar un simbolo.')
      return
    }
    setChecking(true)
    setError('')
    rememberCustomYahooSymbol(normalizedSymbol)
    try {
      const payload = await fetchYahooBatchStatus(normalizedSymbol, nextInterval)
      setStatus(payload)
    } catch (statusError) {
      setStatus(null)
      setError(statusError.message)
      pushToast(`No se pudo verificar el batch de Yahoo: ${statusError.message}`, 'error')
    } finally {
      setChecking(false)
    }
  }

  async function checkBinanceStatus(nextSymbol = symbol, nextInterval = interval, nextMarket = market, nextStartMonth = startMonth, nextEndMonth = endMonth) {
    const normalizedSymbol = nextSymbol.trim().toUpperCase()
    if (!normalizedSymbol) {
      setError('Debes indicar un simbolo.')
      return
    }
    if (!nextStartMonth || !nextEndMonth) {
      setError('Debes indicar el rango mensual a verificar.')
      return
    }
    if (nextStartMonth > nextEndMonth) {
      setError('El mes inicial no puede ser mayor que el mes final.')
      return
    }
    setChecking(true)
    setError('')
    rememberCustomBinanceSymbol(normalizedSymbol)
    try {
      const payload = await fetchBinanceBatchStatus(normalizedSymbol, nextInterval, nextMarket, nextStartMonth, nextEndMonth)
      setStatus(payload)
    } catch (statusError) {
      setStatus(null)
      setError(statusError.message)
      pushToast(`No se pudo verificar el batch de Binance: ${statusError.message}`, 'error')
    } finally {
      setChecking(false)
    }
  }

  async function handleCheckStatus() {
    if (source === 'yahoo') {
      await checkYahooStatus()
      return
    }
    await checkBinanceStatus()
  }

  async function handleDownload() {
    const normalizedSymbol = symbol.trim().toUpperCase()
    if (!normalizedSymbol) {
      setError('Debes indicar un simbolo.')
      return
    }

    setDownloading(true)
    setError('')
    try {
      if (source === 'yahoo') {
        rememberCustomYahooSymbol(normalizedSymbol)
        const payload = await downloadYahooBatch({ symbol: normalizedSymbol, interval })
        setStatus(payload)
        await refreshBatchIndex()
        const resolvedSymbol = String(payload?.resolved_symbol || normalizedSymbol)
        const symbolCopy = resolvedSymbol !== normalizedSymbol ? `${normalizedSymbol} -> ${resolvedSymbol}` : resolvedSymbol
        pushToast(`CSV descargado desde Yahoo: ${symbolCopy} ${interval}.`, 'success')
      } else {
        rememberCustomBinanceSymbol(normalizedSymbol)
        const payload = await downloadBinanceBatch({
          symbol: normalizedSymbol,
          interval,
          market,
          start_month: startMonth,
          end_month: endMonth,
        })
        setStatus(payload)
        await refreshBatchIndex()
        pushToast(`CSV descargado desde Binance: ${normalizedSymbol} ${interval} ${market}.`, 'success')
      }
    } catch (downloadError) {
      setError(downloadError.message)
      pushToast(`No se pudo descargar el batch: ${downloadError.message}`, 'error')
    } finally {
      setDownloading(false)
    }
  }

  const activeCatalog = source === 'yahoo' ? yahooCatalog : binanceCatalog
  const activeSymbolOptions = source === 'yahoo' ? mergeSymbolSuggestions(yahooCatalog.symbols, customYahooSymbols) : mergeSymbolSuggestions(binanceCatalog.symbols, customBinanceSymbols)
  const disableActions = loadingCatalog || checking || downloading
  const sourceFilterOptions = [{ id: 'all', label: 'Todos' }, ...batchFilterOptions.sources.map((item) => ({ id: item, label: item === 'yahoo' ? 'Yahoo Finance' : item === 'binance' ? 'Binance' : item }))]
  const marketFilterOptions = [{ id: 'all', label: 'Todos' }, ...batchFilterOptions.markets.map((item) => ({ id: item, label: item }))]
  const intervalFilterOptions = [{ id: 'all', label: 'Todos' }, ...batchFilterOptions.intervals.map((item) => ({ id: item, label: String(item).toUpperCase() }))]
  const tagFilterOptions = [{ id: 'all', label: 'Todos' }, ...batchTags.map((item) => ({ id: item, label: item }))]

  function rememberCustomYahooSymbol(nextSymbol) {
    const normalizedSymbol = normalizeAssetSymbol(nextSymbol)
    if (!normalizedSymbol) {
      return
    }
    setCustomYahooSymbols((current) => {
      if (current.includes(normalizedSymbol) || yahooCatalog.symbols.includes(normalizedSymbol)) {
        return current
      }
      return [normalizedSymbol, ...current].slice(0, 20)
    })
  }

  function rememberCustomBinanceSymbol(nextSymbol) {
    const normalizedSymbol = normalizeAssetSymbol(nextSymbol)
    if (!normalizedSymbol) {
      return
    }
    setCustomBinanceSymbols((current) => {
      if (current.includes(normalizedSymbol) || binanceCatalog.symbols.includes(normalizedSymbol)) {
        return current
      }
      return [normalizedSymbol, ...current].slice(0, 20)
    })
  }

  async function handleBatchTagsSave(path, nextTags) {
    setSavingBatchPath(path)
    try {
      const updated = await updateBatchMetadata({ path, tags: nextTags })
      setAvailableBatches((current) => current.map((item) => (item.path === path ? updated : item)))
      pushToast('Tags del batch actualizados.', 'success')
    } catch (saveError) {
      pushToast(`No se pudieron guardar los tags: ${saveError.message}`, 'error')
    } finally {
      setSavingBatchPath('')
    }
  }

  async function handleCreateTag() {
    const name = newTagName.trim()
    if (!name) {
      return
    }
    setCreatingTag(true)
    try {
      const payload = await createBatchTag({ name })
      setBatchTags(Array.isArray(payload?.tags) ? payload.tags : [])
      setNewTagName('')
      pushToast('Tag creado.', 'success')
    } catch (createError) {
      pushToast(`No se pudo crear el tag: ${createError.message}`, 'error')
    } finally {
      setCreatingTag(false)
    }
  }

  return (
    <section className="panel batch-panel">
      <div className="panel-header compact">
        <div>
          <p className="section-kicker">Batches</p>
          <h2>{batchView === 'list' ? 'Batches disponibles' : batchView === 'tags' ? 'Tags de batches' : 'Descarga de historicos'}</h2>
        </div>
        <div className="panel-header-actions">
          <div className="view-switch" role="tablist" aria-label="Vista de batches">
            <button className={`view-switch-button ${batchView === 'list' ? 'active' : ''}`} type="button" onClick={() => setBatchView('list')}>
              Disponibles
            </button>
            <button className={`view-switch-button ${batchView === 'tags' ? 'active' : ''}`} type="button" onClick={() => setBatchView('tags')}>
              Tags
            </button>
            <button className={`view-switch-button ${batchView === 'new' ? 'active' : ''}`} type="button" onClick={() => setBatchView('new')}>
              Agregar
            </button>
          </div>
          {batchView === 'new' ? (
          <div className="view-switch" role="tablist" aria-label="Fuente de batches">
            {SOURCE_OPTIONS.map((item) => (
              <button
                key={item.id}
                className={`view-switch-button ${source === item.id ? 'active' : ''}`}
                type="button"
                onClick={() => void handleSourceChange(item.id)}
              >
                {item.label}
              </button>
            ))}
          </div>
          ) : null}
          {batchView === 'new' ? <span className="badge info">{source === 'yahoo' ? 'Yahoo Finance' : 'Binance'}</span> : null}
          {batchView === 'list' ? (
            <button className="primary-button" type="button" onClick={() => setBatchView('new')}>
              Agregar batch
            </button>
          ) : null}
          {loadingCatalog || loadingBatchIndex ? <span className="badge neutral">Cargando</span> : null}
          <button className="icon-button" type="button" onClick={loadCatalogs} aria-label="Actualizar batches">
            <RefreshGlyph />
          </button>
        </div>
      </div>

      {batchView === 'list' ? (
        <section className="strategy-report-panel batch-library-panel">
          <div className="panel-header compact">
            <div>
              <p className="section-kicker">Inventario</p>
              <h2>CSV disponibles en workspace</h2>
            </div>
            <div className="panel-header-actions">
              <span className="badge neutral">{formatCount(totalItems)} batches</span>
              <button className="ghost-button" type="button" onClick={() => setBatchView('new')}>
                Agregar batch
              </button>
            </div>
          </div>

          <div className="batch-library-filters">
            <label className="chart-control compact-control">
              <span>Origen</span>
              <select value={sourceFilter} onChange={(event) => {
                setSourceFilter(event.target.value)
                setCurrentPage(1)
              }}>
                {sourceFilterOptions.map((item) => (
                  <option key={item.id} value={item.id}>{item.label}</option>
                ))}
              </select>
            </label>
            <label className="chart-control compact-control">
              <span>Mercado</span>
              <select value={marketFilter} onChange={(event) => {
                setMarketFilter(event.target.value)
                setCurrentPage(1)
              }}>
                {marketFilterOptions.map((item) => (
                  <option key={item.id} value={item.id}>{item.label}</option>
                ))}
              </select>
            </label>
            <label className="chart-control compact-control">
              <span>Intervalo</span>
              <select value={intervalFilter} onChange={(event) => {
                setIntervalFilter(event.target.value)
                setCurrentPage(1)
              }}>
                {intervalFilterOptions.map((item) => (
                  <option key={item.id} value={item.id}>{item.label}</option>
                ))}
              </select>
            </label>
            <label className="chart-control compact-control">
              <span>Tags</span>
              <select value={tagFilter} onChange={(event) => {
                setTagFilter(event.target.value)
                setCurrentPage(1)
              }}>
                {tagFilterOptions.map((item) => (
                  <option key={item.id} value={item.id}>{item.label}</option>
                ))}
              </select>
            </label>
          </div>

          {availableBatches.length ? <AvailableBatchesTable rows={availableBatches} availableTags={batchTags} savingBatchPath={savingBatchPath} onSaveTags={handleBatchTagsSave} /> : <p className="empty-copy">No hay batches para los filtros elegidos. Ajusta origen, mercado, intervalo o tags, o usa Agregar batch.</p>}

          <div className="batch-pagination">
            <button className="ghost-button compact-button" type="button" onClick={() => setCurrentPage((current) => Math.max(1, current - 1))} disabled={currentPage <= 1 || loadingBatchIndex}>
              Anterior
            </button>
            <span>Página {currentPage} de {totalPages}</span>
            <button className="ghost-button compact-button" type="button" onClick={() => setCurrentPage((current) => Math.min(totalPages, current + 1))} disabled={currentPage >= totalPages || loadingBatchIndex}>
              Siguiente
            </button>
          </div>
        </section>
      ) : batchView === 'tags' ? (
        <section className="strategy-report-panel batch-tags-panel">
          <div className="panel-header compact">
            <div>
              <p className="section-kicker">Registro</p>
              <h2>Tags disponibles</h2>
            </div>
            <div className="panel-header-actions">
              <span className="badge neutral">{formatCount(batchTags.length)} tags</span>
            </div>
          </div>

          <div className="batch-tag-create-row">
            <label className="chart-control select-control">
              <span>Nuevo tag</span>
              <input value={newTagName} onChange={(event) => setNewTagName(event.target.value)} placeholder="industria, europa, industrial" />
            </label>
            <button className="primary-button" type="button" onClick={() => void handleCreateTag()} disabled={creatingTag || !newTagName.trim()}>
              {creatingTag ? 'Creando...' : 'Crear tag'}
            </button>
          </div>

          <div className="batch-tag-registry">
            {batchTags.length ? batchTags.map((tag) => <span key={tag} className="badge neutral">{tag}</span>) : <p className="empty-copy">Todavia no hay tags. Crealos aqui y luego asignalos desde Disponibles.</p>}
          </div>
        </section>
      ) : (
        <>

      <section className="strategy-report-panel batch-alert-panel">
        <div className="batch-alert-copy">
          <span className={`badge ${source === 'yahoo' ? 'danger' : 'info'}`}>{source === 'yahoo' ? 'Limite Yahoo' : 'Fuente Binance'}</span>
          <p>{activeCatalog.warning || 'Sin advertencias.'}</p>
        </div>
        <div className="batch-alert-metrics">
          {source === 'yahoo' ? (
            <>
              <span className="badge info">Limite fuerte: {yahooCatalog.intraday_limit_days} dias</span>
              <span className="badge neutral">Ventana segura usada: {yahooCatalog.recommended_intraday_days} dias</span>
            </>
          ) : (
            <>
              <span className="badge info">Mercados: {binanceCatalog.markets.length || 0}</span>
              <span className="badge neutral">Intervalos: {binanceCatalog.intervals.length || 0}</span>
            </>
          )}
        </div>
      </section>

      <section className="strategy-report-panel batch-control-panel">
        <div className="panel-header compact">
          <div>
            <p className="section-kicker">Consulta</p>
            <h2>Estado del dataset</h2>
          </div>
        </div>

        <div className="batch-control-grid">
          <label className="chart-control select-control">
            <span>Activo</span>
            <input
              list={`batch-symbols-${source}`}
              value={symbol}
              onChange={(event) => setSymbol(event.target.value.toUpperCase())}
              placeholder={source === 'yahoo' ? 'NVDA' : 'BTCUSDT o ADAUSDT'}
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
            />
            <datalist id={`batch-symbols-${source}`}>
              {activeSymbolOptions.map((item) => (
                <option key={item} value={item} />
              ))}
            </datalist>
            <small className="chart-control-hint">
              {source === 'yahoo'
                ? 'Puedes escribir cualquier ticker de accion manualmente. Las sugerencias no limitan la busqueda.'
                : 'Puedes escribir cualquier par de Binance manualmente. Las sugerencias solo aceleran la carga.'}
            </small>
          </label>

          <label className="chart-control compact-control">
            <span>Temporalidad</span>
            <select value={interval} onChange={(event) => setInterval(event.target.value)}>
              {activeCatalog.intervals.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.label}
                </option>
              ))}
            </select>
          </label>

          {source === 'binance' ? (
            <label className="chart-control compact-control">
              <span>Mercado</span>
              <select value={market} onChange={(event) => setMarket(event.target.value)}>
                {binanceCatalog.markets.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.label}
                  </option>
                ))}
              </select>
            </label>
          ) : null}

          {source === 'binance' ? (
            <label className="chart-control compact-control">
              <span>Desde</span>
              <input type="month" value={startMonth} onChange={(event) => setStartMonth(event.target.value)} />
            </label>
          ) : null}

          {source === 'binance' ? (
            <label className="chart-control compact-control">
              <span>Hasta</span>
              <input type="month" value={endMonth} onChange={(event) => setEndMonth(event.target.value)} />
            </label>
          ) : null}

          <div className="batch-action-row">
            <button className="ghost-button" type="button" onClick={() => void handleCheckStatus()} disabled={disableActions}>
              {checking ? 'Verificando...' : 'Verificar'}
            </button>
            <button className="primary-button" type="button" onClick={() => void handleDownload()} disabled={disableActions}>
              {downloading ? 'Descargando...' : status?.exists ? 'Actualizar CSV' : 'Descargar CSV'}
            </button>
          </div>
        </div>

        <div className="backtesting-meta-strip">
          <MetaPill label="Simbolo" value={symbol || '--'} />
          <MetaPill label="Intervalo" value={interval || '--'} />
          <MetaPill label="Origen" value={source === 'yahoo' ? 'Yahoo Finance' : 'Binance'} tone="info" />
          {source === 'binance' ? <MetaPill label="Mercado" value={market || '--'} /> : null}
        </div>

        {error ? <p className="runtime-error is-visible">{error}</p> : null}
      </section>

      <section className="strategy-report-panel batch-status-panel">
        <div className="panel-header compact">
          <div>
            <p className="section-kicker">Resultado</p>
            <h2>Disponibilidad local</h2>
          </div>
          {status ? <span className={`badge ${resolveStatusTone(status, source)}`}>{resolveStatusLabel(status, source)}</span> : null}
        </div>

        {status ? (
          <div className="batch-status-grid">
            <StatusCard label="Archivo" value={status.path || '--'} tone="info" />
            <StatusCard label="Filas" value={formatCount(status.row_count)} tone="neutral" />
            <StatusCard label="Desde" value={formatDateTime(status.dataset_start)} tone="neutral" />
            <StatusCard label="Hasta" value={formatDateTime(status.dataset_end)} tone="neutral" />
            <StatusCard label="Actualizado" value={formatDateTime(status.updated_at)} tone="neutral" />
            <StatusCard
              label={source === 'yahoo' ? 'Cobertura esperada' : 'Rango solicitado'}
              value={source === 'yahoo' ? (status.interval === '1d' ? 'Historico diario maximo' : `${status.recommended_intraday_days} dias recientes`) : describeBinanceCoverage(status)}
              tone={source === 'yahoo' ? 'danger' : 'info'}
            />
            {source === 'binance' ? <StatusCard label="Verificacion" value={describeRequestedCoverage(status)} tone={resolveCoverageTone(status)} /> : null}

            <div className="batch-status-note">
              <strong>{status.exists ? 'El CSV ya existe en el workspace.' : 'El CSV todavia no existe.'}</strong>
              {source === 'yahoo' && status.symbol_was_resolved ? <p>Yahoo resolvio el ticker solicitado {status.requested_symbol} como {status.resolved_symbol}.</p> : null}
              <p>
                {source === 'yahoo'
                  ? status.exists
                    ? 'Puedes volver a descargarlo para refrescar los datos con la ultima ventana disponible en Yahoo Finance.'
                    : 'Si descargas 30m o 1h, el backend pedira una ventana segura para no exceder el limite intradia de Yahoo Finance.'
                  : status.exists
                    ? 'Puedes volver a descargarlo para refrescar el CSV con el rango mensual seleccionado desde Binance.'
                    : 'La descarga de Binance unifica archivos mensuales y deja el CSV listo para usar en backtesting.'}
              </p>
              {status.download_start && status.download_end ? (
                <p>Rango descargado: {formatDateTime(status.download_start)} a {formatDateTime(status.download_end)}.</p>
              ) : null}
              {status.download_start_month && status.download_end_month ? (
                <p>Meses descargados: {status.download_start_month} a {status.download_end_month}.</p>
              ) : null}
              {status.dataset_start && status.dataset_end ? <p>Rango local del dataset: {formatDateTime(status.dataset_start)} a {formatDateTime(status.dataset_end)}.</p> : null}
              {source === 'binance' && status.requested_start_month && status.requested_end_month ? <p>{describeCoverageNote(status)}</p> : null}
            </div>
          </div>
        ) : (
          <p className="empty-copy">Selecciona una fuente, un activo y una temporalidad para verificar si el CSV ya fue descargado.</p>
        )}
      </section>
        </>
      )}
    </section>
  )
}

function AvailableBatchesTable({ rows, availableTags, savingBatchPath, onSaveTags }) {
  return (
    <div className="algorithm-table-wrap">
      <table className="algorithm-table batch-library-table">
        <thead>
          <tr>
            <th>Simbolo</th>
            <th>Origen</th>
            <th>Intervalo</th>
            <th>Mercado</th>
            <th>Filas</th>
            <th>Desde</th>
            <th>Hasta</th>
            <th>Actualizado</th>
            <th>Tags</th>
            <th>Archivo</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={`${row.path}-${row.updated_at || ''}`}>
              <td>
                <div className="table-name-cell">
                  <strong>{row.symbol || '--'}</strong>
                  <span>{row.source === 'yahoo' ? 'stocks' : 'crypto'}</span>
                </div>
              </td>
              <td>{row.source_label || '--'}</td>
              <td>{String(row.interval || '--').toUpperCase()}</td>
              <td>{row.market || '--'}</td>
              <td>{formatCount(row.row_count)}</td>
              <td>{formatDateTime(row.dataset_start)}</td>
              <td>{formatDateTime(row.dataset_end)}</td>
              <td>{formatDateTime(row.updated_at)}</td>
              <td>
                <BatchTagsEditor
                  path={row.path}
                  tags={Array.isArray(row.tags) ? row.tags : []}
                  availableTags={availableTags}
                  saving={savingBatchPath === row.path}
                  onSave={onSaveTags}
                />
              </td>
              <td><span className="batch-table-path">{row.path || '--'}</span></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function BatchTagsEditor({ path, tags, availableTags, saving, onSave }) {
  const [draftTags, setDraftTags] = useState(Array.isArray(tags) ? tags : [])
  const [selectedTag, setSelectedTag] = useState('')

  useEffect(() => {
    setDraftTags(Array.isArray(tags) ? tags : [])
    setSelectedTag('')
  }, [tags])

  const addableTags = availableTags.filter((tag) => !draftTags.some((item) => normalizeTagValue(item) === normalizeTagValue(tag)))

  function handleRemoveTag(tagToRemove) {
    const nextTags = draftTags.filter((item) => normalizeTagValue(item) !== normalizeTagValue(tagToRemove))
    setDraftTags(nextTags)
    onSave(path, nextTags)
  }

  return (
    <div className="batch-tags-editor">
      <div className="batch-tags-list">
        {draftTags.length ? draftTags.map((tag) => (
          <button key={`${path}-${tag}`} className="batch-tag-chip" type="button" onClick={() => handleRemoveTag(tag)} disabled={saving}>
            <span>{tag}</span>
            <span className="batch-tag-chip-remove" aria-hidden="true">X</span>
          </button>
        )) : <span className="batch-tags-empty">Sin tags</span>}
      </div>
      <div className="batch-tags-form">
        <select
          className="batch-tag-picker"
          value={selectedTag}
          onChange={(event) => {
            const nextValue = event.target.value
            setSelectedTag(nextValue)
            if (!nextValue || saving) {
              return
            }
            const nextTags = [...draftTags, nextValue]
            setDraftTags(nextTags)
            setSelectedTag('')
            onSave(path, nextTags)
          }}
          disabled={!addableTags.length || saving}
          aria-label="Agregar tag al batch"
          title="Agregar tag"
        >
          <option value="">v</option>
          {addableTags.map((tag) => <option key={`${path}-option-${tag}`} value={tag}>{tag}</option>)}
        </select>
      </div>
    </div>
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

function StatusCard({ label, value, tone = 'neutral' }) {
  return (
    <article className={`chart-summary-card ${tone}`}>
      <span>{label}</span>
      <strong>{value}</strong>
    </article>
  )
}

function describeBinanceCoverage(status) {
  if (status.requested_start_month && status.requested_end_month) {
    return `${formatMonthLabel(status.requested_start_month)} a ${formatMonthLabel(status.requested_end_month)}`
  }
  if (status.download_start_month && status.download_end_month) {
    return `${formatMonthLabel(status.download_start_month)} a ${formatMonthLabel(status.download_end_month)}`
  }
  return 'Rango mensual configurable'
}

function describeRequestedCoverage(status) {
  if (!status.exists) {
    return 'Sin CSV local'
  }
  if (status.requested_start_month && status.requested_end_month) {
    return status.covers_requested_range ? 'Completa' : 'Incompleta'
  }
  return 'Sin validar'
}

function describeCoverageNote(status) {
  if (!status.exists) {
    return `No hay CSV local para cubrir el rango solicitado de ${formatMonthLabel(status.requested_start_month)} a ${formatMonthLabel(status.requested_end_month)}.`
  }
  if (status.covers_requested_range) {
    return `El CSV local cubre completamente el rango solicitado de ${formatMonthLabel(status.requested_start_month)} a ${formatMonthLabel(status.requested_end_month)}.`
  }
  const availableStart = status.dataset_start_month ? formatMonthLabel(status.dataset_start_month) : formatDateTime(status.dataset_start)
  const availableEnd = status.dataset_end_month ? formatMonthLabel(status.dataset_end_month) : formatDateTime(status.dataset_end)
  return `El rango solicitado va de ${formatMonthLabel(status.requested_start_month)} a ${formatMonthLabel(status.requested_end_month)}, pero localmente solo hay datos desde ${availableStart || '--'} hasta ${availableEnd || '--'}.`
}

function resolveCoverageTone(status) {
  if (!status.exists) {
    return 'neutral'
  }
  if (status.requested_start_month && status.requested_end_month) {
    return status.covers_requested_range ? 'success' : 'danger'
  }
  return 'neutral'
}

function resolveStatusTone(status, source) {
  if (!status.exists) {
    return 'neutral'
  }
  if (source === 'binance' && status.requested_start_month && status.requested_end_month && !status.covers_requested_range) {
    return 'danger'
  }
  return 'success'
}

function resolveStatusLabel(status, source) {
  if (!status.exists) {
    return 'No descargado'
  }
  if (source === 'binance' && status.requested_start_month && status.requested_end_month) {
    return status.covers_requested_range ? 'Cobertura completa' : 'Cobertura incompleta'
  }
  return 'Disponible'
}

function formatCount(value) {
  if (!Number.isFinite(Number(value))) {
    return '--'
  }
  return new Intl.NumberFormat('es-AR').format(Number(value))
}

function formatDateTime(value) {
  if (!value) {
    return '--'
  }
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) {
    return String(value)
  }
  return date.toLocaleString('es-AR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function formatMonthLabel(value) {
  if (!value) {
    return '--'
  }
  const date = new Date(`${value}-01T00:00:00`)
  if (Number.isNaN(date.getTime())) {
    return String(value)
  }
  return date.toLocaleDateString('es-AR', {
    month: 'long',
    year: 'numeric',
  })
}

function readCustomSymbols(storageKey) {
  if (typeof window === 'undefined') {
    return []
  }
  try {
    const rawValue = window.localStorage.getItem(storageKey)
    if (!rawValue) {
      return []
    }
    const parsedValue = JSON.parse(rawValue)
    if (!Array.isArray(parsedValue)) {
      return []
    }
    return parsedValue.map((item) => normalizeAssetSymbol(item)).filter(Boolean)
  } catch {
    return []
  }
}

function readCustomBinanceSymbols() {
  return readCustomSymbols(CUSTOM_BINANCE_SYMBOLS_STORAGE_KEY)
}

function mergeSymbolSuggestions(catalogSymbols, customSymbols) {
  const merged = [...customSymbols, ...catalogSymbols].map((item) => normalizeAssetSymbol(item)).filter(Boolean)
  return Array.from(new Set(merged))
}

function normalizeAssetSymbol(value) {
  return String(value || '').trim().toUpperCase()
}

function normalizeTagValue(value) {
  return String(value || '').trim().toLocaleLowerCase('es-AR')
}

function RefreshGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className="refresh-icon">
      <path d="M20 12a8 8 0 1 1-2.34-5.66" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M20 4v6h-6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}
