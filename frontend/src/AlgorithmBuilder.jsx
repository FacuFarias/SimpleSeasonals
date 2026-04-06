import { useEffect, useMemo, useState } from 'react'
import { fetchChartCatalog } from './api'

const WEEKDAY_OPTIONS = [
  { value: 0, label: 'Lun' },
  { value: 1, label: 'Mar' },
  { value: 2, label: 'Mie' },
  { value: 3, label: 'Jue' },
  { value: 4, label: 'Vie' },
  { value: 5, label: 'Sab' },
  { value: 6, label: 'Dom' },
]

const ENTRY_COMPONENT_OPTIONS = [
  { id: 'weekday_filter', label: 'Dias de la semana' },
  { id: 'date_range', label: 'Rango de fechas' },
  { id: 'calendar_dates', label: 'Fechas recurrentes' },
]

const EXIT_TYPE_OPTIONS = [
  { id: 'none', label: 'Sin usar' },
  { id: 'bars', label: 'Numero de velas' },
  { id: 'price_pct', label: 'Porcentaje del precio' },
  { id: 'date', label: 'Fecha' },
]

const DATE_GRANULARITY_OPTIONS = [
  { id: 'day', label: 'Solo dia' },
  { id: 'day_month', label: 'Dia y mes' },
  { id: 'full_date', label: 'Dia, mes y ano' },
]

const PARAMETER_HELP = {
  date_range_mode: 'Define si el filtro de fechas usa solo dia, dia y mes, o una fecha completa.',
  start_day: 'Dia inicial del filtro de fechas.',
  start_month: 'Mes inicial del filtro de fechas cuando el formato lo requiere.',
  start_year: 'Ano inicial del filtro de fechas cuando el formato lo requiere.',
  end_day: 'Dia final del filtro de fechas.',
  end_month: 'Mes final del filtro de fechas cuando el formato lo requiere.',
  end_year: 'Ano final del filtro de fechas cuando el formato lo requiere.',
  allowed_calendar_dates_text: 'Fechas recurrentes del ano en formato MM-DD separadas por coma.',
  take_profit_type: 'Define como se calcula el take profit: sin usar, numero de velas, porcentaje del precio o una fecha configurable.',
  take_profit_value: 'Valor usado por el take profit segun el tipo elegido.',
  take_profit_start_month: 'Mes inicial de la ventana MM-DD del take profit.',
  take_profit_start_day: 'Dia inicial de la ventana MM-DD del take profit.',
  take_profit_end_month: 'Mes final de la ventana MM-DD del take profit.',
  take_profit_end_day: 'Dia final de la ventana MM-DD del take profit.',
  stop_loss_type: 'Define como se calcula el stop loss: sin usar, numero de velas, porcentaje del precio o una fecha configurable.',
  stop_loss_value: 'Valor usado por el stop loss segun el tipo elegido.',
  stop_loss_start_month: 'Mes inicial de la ventana MM-DD del stop loss.',
  stop_loss_start_day: 'Dia inicial de la ventana MM-DD del stop loss.',
  stop_loss_end_month: 'Mes final de la ventana MM-DD del stop loss.',
  stop_loss_end_day: 'Dia final de la ventana MM-DD del stop loss.',
  range_start: 'Valor inicial del barrido para este parametro.',
  range_end: 'Valor final del barrido para este parametro.',
  range_step: 'Salto entre un valor y el siguiente durante la optimizacion.',
}

const INITIAL_FORM = {
  name: '',
  description: '',
  dataset_id: '',
  params: {
    use_longs: true,
    use_shorts: false,
    enable_weekday_filter: false,
    allowed_weekdays: [0, 1, 2, 3, 4],
    enable_date_range: false,
    date_range_mode: 'day',
    start_day: '',
    start_month: '',
    start_year: '',
    end_day: '',
    end_month: '',
    end_year: '',
    enable_calendar_dates: false,
    allowed_calendar_dates_text: '',
    take_profit_type: 'none',
    take_profit_value: 0,
    take_profit_start_day: '',
    take_profit_start_month: '',
    take_profit_end_day: '',
    take_profit_end_month: '',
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

export default function AlgorithmBuilder({ pushToast, onCreated, editingAlgorithm = null, onCancelEdit }) {
  const [form, setForm] = useState(() => buildFormFromAlgorithm())
  const [submitting, setSubmitting] = useState(false)
  const [datasets, setDatasets] = useState([])
  const [datasetsLoading, setDatasetsLoading] = useState(true)
  const [entryComponentToAdd, setEntryComponentToAdd] = useState(() => resolveNextEntryComponent(INITIAL_FORM.params))
  const isEditing = Boolean(editingAlgorithm?.slug)

  useEffect(() => {
    let cancelled = false

    async function loadDatasets() {
      setDatasetsLoading(true)
      try {
        const rows = await fetchChartCatalog()
        if (cancelled) {
          return
        }
        setDatasets(rows)
      } catch (error) {
        if (!cancelled) {
          pushToast?.(`No se pudo cargar el catalogo de activos: ${error.message}`, 'error')
        }
      } finally {
        if (!cancelled) {
          setDatasetsLoading(false)
        }
      }
    }

    loadDatasets()
    return () => {
      cancelled = true
    }
  }, [pushToast])

  useEffect(() => {
    const nextForm = buildFormFromAlgorithm(editingAlgorithm)
    setForm(nextForm)
    setEntryComponentToAdd(resolveNextEntryComponent(nextForm.params))
  }, [editingAlgorithm])

  useEffect(() => {
    if (!datasets.length) {
      return
    }
    setForm((current) => {
      if (current.dataset_id && datasets.some((dataset) => dataset.id === current.dataset_id)) {
        return current
      }
      return {
        ...current,
        dataset_id: datasets[0].id,
      }
    })
  }, [datasets])

  const selectedDataset = useMemo(
    () => datasets.find((dataset) => dataset.id === form.dataset_id) || null,
    [datasets, form.dataset_id],
  )

  const selectedEntryComponents = ENTRY_COMPONENT_OPTIONS.filter((component) => isEntryComponentEnabled(form.params, component.id))
  const availableEntryComponents = ENTRY_COMPONENT_OPTIONS.filter((component) => !isEntryComponentEnabled(form.params, component.id))
  const entryPickerValue = availableEntryComponents.some((component) => component.id === entryComponentToAdd)
    ? entryComponentToAdd
    : (availableEntryComponents[0]?.id || '')

  function updateField(name, value) {
    setForm((current) => ({ ...current, [name]: value }))
  }

  function updateParam(name, value) {
    setForm((current) => ({
      ...current,
      params: {
        ...current.params,
        [name]: value,
      },
    }))
  }

  function updateParameterMode(name, value, step = '1') {
    setForm((current) => ({
      ...current,
      params: {
        ...current.params,
        parameter_modes: {
          ...current.params.parameter_modes,
          [name]: value,
        },
        parameter_ranges: value === 'range'
          ? {
              ...current.params.parameter_ranges,
              [name]: current.params.parameter_ranges?.[name] || buildRangeConfig(current.params[name], step),
            }
          : current.params.parameter_ranges,
      },
    }))
  }

  function updateParameterRange(name, field, value, type) {
    setForm((current) => {
      const existing = current.params.parameter_ranges?.[name] || buildRangeConfig(current.params[name], '1')
      const nextValue = coerceValue(value, type)
      return {
        ...current,
        params: {
          ...current.params,
          ...(field === 'start' ? { [name]: nextValue } : {}),
          parameter_ranges: {
            ...current.params.parameter_ranges,
            [name]: {
              ...existing,
              [field]: nextValue,
            },
          },
        },
      }
    })
  }

  function toggleWeekday(value) {
    setForm((current) => {
      const currentDays = current.params.allowed_weekdays
      const nextDays = currentDays.includes(value)
        ? currentDays.filter((item) => item !== value)
        : [...currentDays, value].sort((left, right) => left - right)
      return {
        ...current,
        params: {
          ...current.params,
          allowed_weekdays: nextDays,
        },
      }
    })
  }

  function addEntryComponent(componentId) {
    if (!componentId) {
      return
    }
    setForm((current) => ({
      ...current,
      params: {
        ...current.params,
        ...entryComponentStatePatch(componentId, true),
      },
    }))
    const nextAvailable = availableEntryComponents.find((component) => component.id !== componentId)
    setEntryComponentToAdd(nextAvailable?.id || '')
  }

  function removeEntryComponent(componentId) {
    setForm((current) => ({
      ...current,
      params: {
        ...current.params,
        ...entryComponentStatePatch(componentId, false),
      },
    }))
    setEntryComponentToAdd(componentId)
  }

  async function handleSubmit(event) {
    event.preventDefault()
    setSubmitting(true)
    try {
      const payload = {
        name: form.name,
        description: form.description,
        dataset_id: form.dataset_id,
        params: {
          ...form.params,
          allowed_calendar_dates: form.params.allowed_calendar_dates_text
            .split(',')
            .map((item) => item.trim())
            .filter(Boolean),
        },
      }
      delete payload.params.allowed_calendar_dates_text
      const created = await onCreated?.(payload)
      pushToast?.(`${isEditing ? 'Seasonal actualizada' : 'Seasonal creada'}: ${created?.name || form.name}`, 'success')
      const emptyForm = buildFormFromAlgorithm()
      setForm(emptyForm)
      setEntryComponentToAdd(resolveNextEntryComponent(emptyForm.params))
    } catch (error) {
      pushToast?.(`No se pudo ${isEditing ? 'actualizar' : 'crear'} la seasonal: ${error.message}`, 'error')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <form className="algorithm-builder" onSubmit={handleSubmit}>
      <section className="builder-hero-shell">
        <div>
          <p className="section-kicker">Builder seasonal</p>
          <h3>{isEditing ? 'Editar seasonal' : 'Crear seasonal'}</h3>
          <p className="builder-copy">La entrada se define solo con ventanas estacionales: dias de la semana, rango de fechas o fechas recurrentes. La salida se gestiona con take profit y stop loss por velas, porcentaje del precio o fecha. Los parametros numericos de salida pueden quedar fijos o en rango para futuros barridos.</p>
        </div>
        <span className="badge neutral">{isEditing ? `Editando ${editingAlgorithm?.name || 'seasonal'}` : 'Plantilla seasonal'}</span>
      </section>

      <section className="builder-grid">
        <label className="chart-control select-control">
          <span>Activo ligado</span>
          <select value={form.dataset_id || ''} onChange={(event) => updateField('dataset_id', event.target.value)} disabled={datasetsLoading || !datasets.length}>
            {datasets.map((dataset) => (
              <option key={dataset.id} value={dataset.id}>{dataset.label}</option>
            ))}
          </select>
        </label>
        <label className="chart-control">
          <span>Nombre</span>
          <input type="text" value={form.name} onChange={(event) => updateField('name', event.target.value)} placeholder="Seasonal Q1 long" />
        </label>
        <label className="chart-control builder-description-control">
          <span>Descripcion opcional</span>
          <input type="text" value={form.description} onChange={(event) => updateField('description', event.target.value)} placeholder="Si la dejas vacia, el backend genera una automaticamente." />
        </label>
      </section>
      <p className="metrics-caption">Activo ligado: {selectedDataset ? `${selectedDataset.symbol} · ${selectedDataset.timeframe} · ${selectedDataset.market}` : 'selecciona un dataset para esta seasonal'}.</p>

      <section className="builder-section">
        <div className="panel-header compact">
          <div>
            <p className="section-kicker">Direccionalidad</p>
            <h3>Sesion operativa</h3>
          </div>
        </div>
        <div className="builder-switch-grid">
          <label className="checkbox-row compact-checkbox-row builder-chip-toggle">
            <input type="checkbox" checked={form.params.use_longs} onChange={(event) => updateParam('use_longs', event.target.checked)} />
            <span>Operar longs</span>
          </label>
          <label className="checkbox-row compact-checkbox-row builder-chip-toggle">
            <input type="checkbox" checked={form.params.use_shorts} onChange={(event) => updateParam('use_shorts', event.target.checked)} />
            <span>Operar shorts</span>
          </label>
        </div>
        <p className="metrics-caption">SimpleSeasonal exige una sola direccion activa por estrategia.</p>
      </section>

      <section className="builder-section">
        <div className="panel-header compact">
          <div>
            <p className="section-kicker">Entrada</p>
            <h3>Ventanas seasonals</h3>
          </div>
        </div>
        <ComponentSelector
          availableComponents={availableEntryComponents}
          pickerValue={entryPickerValue}
          setPickerValue={setEntryComponentToAdd}
          onAdd={() => addEntryComponent(entryPickerValue)}
        />
        <div className="builder-tag-row">
          {selectedEntryComponents.length ? selectedEntryComponents.map((component) => (
            <span key={component.id} className="builder-tag">{component.label}</span>
          )) : <span className="metrics-caption">Agrega al menos una ventana seasonal desde la lista desplegable.</span>}
        </div>
        <div className="builder-indicator-grid">
          {selectedEntryComponents.map((component) => renderEntryComponentCard(component.id, form.params, updateParam, updateParameterMode, updateParameterRange, toggleWeekday, removeEntryComponent))}
        </div>
      </section>

      <section className="builder-section">
        <div className="panel-header compact">
          <div>
            <p className="section-kicker">Salida</p>
            <h3>Take profit y stop loss</h3>
          </div>
        </div>
        <div className="builder-indicator-grid">
          <article className="builder-indicator-card">
            <CardHeader title="Take profit" />
            <div className="builder-inline-grid two-columns">
              <label className="chart-control compact-control select-control">
                <span className="builder-label-with-help">Tipo<HelpTip text={PARAMETER_HELP.take_profit_type} /></span>
                <select value={form.params.take_profit_type} onChange={(event) => updateParam('take_profit_type', event.target.value)}>
                  {EXIT_TYPE_OPTIONS.map((option) => (
                    <option key={option.id} value={option.id}>{option.label}</option>
                  ))}
                </select>
              </label>
              {form.params.take_profit_type === 'date' ? (
                <MonthDayWindowField
                  label="Ventana MM-DD"
                  startDayName="take_profit_start_day"
                  startMonthName="take_profit_start_month"
                  endDayName="take_profit_end_day"
                  endMonthName="take_profit_end_month"
                  params={form.params}
                  updateParam={updateParam}
                />
              ) : form.params.take_profit_type !== 'none' ? (
                <ParameterField
                  name="take_profit_value"
                  label={exitValueLabel(form.params.take_profit_type)}
                  value={form.params.take_profit_value}
                  type="number"
                  step={form.params.take_profit_type === 'price_pct' ? '0.1' : '1'}
                  updateParam={updateParam}
                  parameterModes={form.params.parameter_modes}
                  parameterRanges={form.params.parameter_ranges}
                  updateParameterMode={updateParameterMode}
                  updateParameterRange={updateParameterRange}
                />
              ) : <p className="metrics-caption">Sin take profit configurado.</p>}
            </div>
          </article>
          <article className="builder-indicator-card">
            <CardHeader title="Stop loss" />
            <div className="builder-inline-grid two-columns">
              <label className="chart-control compact-control select-control">
                <span className="builder-label-with-help">Tipo<HelpTip text={PARAMETER_HELP.stop_loss_type} /></span>
                <select value={form.params.stop_loss_type} onChange={(event) => updateParam('stop_loss_type', event.target.value)}>
                  {EXIT_TYPE_OPTIONS.map((option) => (
                    <option key={option.id} value={option.id}>{option.label}</option>
                  ))}
                </select>
              </label>
              {form.params.stop_loss_type === 'date' ? (
                <MonthDayWindowField
                  label="Ventana MM-DD"
                  startDayName="stop_loss_start_day"
                  startMonthName="stop_loss_start_month"
                  endDayName="stop_loss_end_day"
                  endMonthName="stop_loss_end_month"
                  params={form.params}
                  updateParam={updateParam}
                />
              ) : form.params.stop_loss_type !== 'none' ? (
                <ParameterField
                  name="stop_loss_value"
                  label={exitValueLabel(form.params.stop_loss_type)}
                  value={form.params.stop_loss_value}
                  type="number"
                  step={form.params.stop_loss_type === 'price_pct' ? '0.1' : '1'}
                  updateParam={updateParam}
                  parameterModes={form.params.parameter_modes}
                  parameterRanges={form.params.parameter_ranges}
                  updateParameterMode={updateParameterMode}
                  updateParameterRange={updateParameterRange}
                />
              ) : <p className="metrics-caption">Sin stop loss configurado.</p>}
            </div>
          </article>
        </div>
        <p className="metrics-caption">Numero de velas cuenta cierres posteriores a la entrada. Porcentaje del precio usa el precio de entrada como base. Fecha usa una ventana fija MM-DD a MM-DD.</p>
      </section>

      <div className="form-actions">
        <button className="primary-button" type="submit" disabled={submitting}>
          {submitting ? (isEditing ? 'Guardando...' : 'Creando...') : (isEditing ? 'Guardar cambios' : 'Crear seasonal')}
        </button>
        {isEditing ? (
          <button className="ghost-button" type="button" onClick={onCancelEdit} disabled={submitting}>
            Cancelar edicion
          </button>
        ) : null}
        <span className="badge neutral">Los parametros en rango quedaran listos para futuros barridos de backtesting</span>
      </div>
    </form>
  )
}

function buildFormFromAlgorithm(algorithm = null) {
  const baseForm = cloneInitialForm()
  if (!algorithm) {
    return baseForm
  }
  const rawParams = algorithm?.params || {}
  const {
    allowed_calendar_dates,
    allowed_weekdays,
    parameter_modes,
    parameter_ranges,
    best_parameters: _bestParameters,
    take_profit_window_mode: _takeProfitWindowMode,
    take_profit_start_day: _takeProfitStartDay,
    take_profit_start_month: _takeProfitStartMonth,
    take_profit_end_day: _takeProfitEndDay,
    take_profit_end_month: _takeProfitEndMonth,
    stop_loss_window_mode: _stopLossWindowMode,
    stop_loss_start_day: _stopLossStartDay,
    stop_loss_start_month: _stopLossStartMonth,
    stop_loss_end_day: _stopLossEndDay,
    stop_loss_end_month: _stopLossEndMonth,
    enable_rsi: _enableRsi,
    enable_macd: _enableMacd,
    enable_atr: _enableAtr,
    enable_vwap: _enableVwap,
    rsi_length: _rsiLength,
    rsi_long_threshold: _rsiLongThreshold,
    rsi_short_threshold: _rsiShortThreshold,
    macd_fast_length: _macdFastLength,
    macd_slow_length: _macdSlowLength,
    macd_signal_length: _macdSignalLength,
    atr_length: _atrLength,
    atr_min_ratio: _atrMinRatio,
    take_profit_reference: _takeProfitReference,
    stop_loss_reference: _stopLossReference,
    take_profit_date_mode: _takeProfitDateMode,
    take_profit_date_day: _takeProfitDateDay,
    take_profit_date_month: _takeProfitDateMonth,
    take_profit_date_year: _takeProfitDateYear,
    stop_loss_date_mode: _stopLossDateMode,
    stop_loss_date_day: _stopLossDateDay,
    stop_loss_date_month: _stopLossDateMonth,
    stop_loss_date_year: _stopLossDateYear,
    ...restParams
  } = rawParams

  const takeProfitWindow = resolveMonthDayWindow(rawParams, 'take_profit')
  const stopLossWindow = resolveMonthDayWindow(rawParams, 'stop_loss')

  return {
    name: String(algorithm?.name || ''),
    description: String(algorithm?.description || ''),
    dataset_id: resolveDatasetId(algorithm),
    params: {
      ...baseForm.params,
      ...restParams,
      take_profit_start_day: takeProfitWindow.start.day,
      take_profit_start_month: takeProfitWindow.start.month,
      take_profit_end_day: takeProfitWindow.end.day,
      take_profit_end_month: takeProfitWindow.end.month,
      stop_loss_start_day: stopLossWindow.start.day,
      stop_loss_start_month: stopLossWindow.start.month,
      stop_loss_end_day: stopLossWindow.end.day,
      stop_loss_end_month: stopLossWindow.end.month,
      allowed_weekdays: Array.isArray(allowed_weekdays) ? allowed_weekdays.map((item) => Number(item)).filter(Number.isInteger) : [...baseForm.params.allowed_weekdays],
      allowed_calendar_dates_text: Array.isArray(allowed_calendar_dates) ? allowed_calendar_dates.join(', ') : '',
      parameter_modes: filterParameterModes(parameter_modes || {}),
      parameter_ranges: cloneParameterRanges(parameter_ranges || {}),
    },
  }
}

function filterParameterModes(parameterModes) {
  return Object.fromEntries(
    Object.entries(parameterModes || {}).filter(([name]) => ['take_profit_value', 'stop_loss_value'].includes(name)),
  )
}

function cloneInitialForm() {
  return {
    name: '',
    description: '',
    dataset_id: '',
    params: {
      ...INITIAL_FORM.params,
      allowed_weekdays: [...INITIAL_FORM.params.allowed_weekdays],
      parameter_modes: { ...INITIAL_FORM.params.parameter_modes },
      parameter_ranges: cloneParameterRanges(INITIAL_FORM.params.parameter_ranges),
    },
  }
}

function cloneParameterRanges(parameterRanges) {
  return Object.fromEntries(
    Object.entries(parameterRanges || {})
      .filter(([name]) => ['take_profit_value', 'stop_loss_value'].includes(name))
      .map(([name, config]) => [name, { ...config }]),
  )
}

function resolveMonthDayWindow(rawParams, prefix) {
  const startDay = readOptionalInteger(rawParams[`${prefix}_start_day`])
  const startMonth = readOptionalInteger(rawParams[`${prefix}_start_month`])
  const endDay = readOptionalInteger(rawParams[`${prefix}_end_day`])
  const endMonth = readOptionalInteger(rawParams[`${prefix}_end_month`])
  const legacyDay = readOptionalInteger(rawParams[`${prefix}_date_day`])
  const legacyMonth = readOptionalInteger(rawParams[`${prefix}_date_month`])
  return {
    start: {
      day: startDay ?? legacyDay ?? '',
      month: startMonth ?? legacyMonth ?? '',
    },
    end: {
      day: endDay ?? legacyDay ?? '',
      month: endMonth ?? legacyMonth ?? '',
    },
  }
}

function resolveDatasetId(algorithm) {
  const binding = algorithm?.metrics?.binding || {}
  return String(binding.dataset_id || algorithm?.params?.dataset_id || '')
}

function resolveNextEntryComponent(params) {
  return ENTRY_COMPONENT_OPTIONS.find((component) => !isEntryComponentEnabled(params, component.id))?.id || ''
}

function ComponentSelector({ availableComponents, pickerValue, setPickerValue, onAdd }) {
  return (
    <div className="builder-component-toolbar">
      <label className="chart-control select-control builder-component-picker">
        <span>Lista desplegable</span>
        <select value={pickerValue} onChange={(event) => setPickerValue(event.target.value)} disabled={!availableComponents.length}>
          {availableComponents.length ? availableComponents.map((component) => (
            <option key={component.id} value={component.id}>{component.label}</option>
          )) : <option value="">No quedan componentes</option>}
        </select>
      </label>
      <button className="ghost-button" type="button" onClick={onAdd} disabled={!pickerValue}>
        Agregar
      </button>
    </div>
  )
}

function renderEntryComponentCard(componentId, params, updateParam, updateParameterMode, updateParameterRange, toggleWeekday, removeComponent) {
  switch (componentId) {
    case 'weekday_filter':
      return (
        <article key={componentId} className="builder-calendar-card full-span">
          <CardHeader title="Dias de la semana" onRemove={() => removeComponent(componentId)} />
          <div className="weekday-chip-grid">
            {WEEKDAY_OPTIONS.map((weekday) => (
              <button
                key={weekday.value}
                type="button"
                className={`weekday-chip ${params.allowed_weekdays.includes(weekday.value) ? 'active' : ''}`}
                onClick={() => toggleWeekday(weekday.value)}
              >
                {weekday.label}
              </button>
            ))}
          </div>
        </article>
      )
    case 'date_range':
      return (
        <article key={componentId} className="builder-calendar-card full-span">
          <CardHeader title="Rango de fechas" onRemove={() => removeComponent(componentId)} />
          <div className="builder-inline-grid two-columns">
            <label className="chart-control compact-control select-control">
              <span className="builder-label-with-help">Formato<HelpTip text={PARAMETER_HELP.date_range_mode} /></span>
              <select value={params.date_range_mode} onChange={(event) => updateParam('date_range_mode', event.target.value)}>
                {DATE_GRANULARITY_OPTIONS.map((option) => (
                  <option key={option.id} value={option.id}>{option.label}</option>
                ))}
              </select>
            </label>
          </div>
          <div className="builder-inline-grid two-columns">
            <DateRangeBoundaryField label="Desde" boundary="start" mode={params.date_range_mode} params={params} updateParam={updateParam} />
            <DateRangeBoundaryField label="Hasta" boundary="end" mode={params.date_range_mode} params={params} updateParam={updateParam} />
          </div>
        </article>
      )
    case 'calendar_dates':
      return (
        <article key={componentId} className="builder-calendar-card full-span">
          <CardHeader title="Fechas recurrentes del ano" onRemove={() => removeComponent(componentId)} />
          <ParameterField name="allowed_calendar_dates_text" label="MM-DD separados por coma" value={params.allowed_calendar_dates_text} type="text" placeholder="01-15, 03-20, 12-01" updateParam={updateParam} parameterModes={params.parameter_modes} parameterRanges={params.parameter_ranges} updateParameterMode={updateParameterMode} updateParameterRange={updateParameterRange} />
        </article>
      )
    default:
      return null
  }
}

function CardHeader({ title, onRemove }) {
  return (
    <div className="builder-card-header">
      <strong>{title}</strong>
      {onRemove ? <button className="ghost-button compact-button" type="button" onClick={onRemove}>Quitar</button> : null}
    </div>
  )
}

function ParameterField({ name, label, value, type, updateParam, parameterModes, parameterRanges, updateParameterMode, updateParameterRange, placeholder = '', step }) {
  const supportsRange = type === 'number'
  const mode = normalizeParameterMode(parameterModes?.[name], supportsRange)
  const isRange = mode === 'range'
  const rangeConfig = parameterRanges?.[name] || buildRangeConfig(value, step)
  const helpText = PARAMETER_HELP[name] || `Descripcion de ${label}.`
  return (
    <div className="builder-param-field">
      <div className="builder-param-header">
        <span className="builder-param-label builder-label-with-help">{label}<HelpTip text={helpText} /></span>
        {supportsRange ? (
          <div className="builder-mode-toggle" role="group" aria-label={`Modo de ${label}`}>
            <button type="button" className={`builder-mode-button ${mode === 'fixed' ? 'active' : ''}`} onClick={() => updateParameterMode(name, 'fixed', step)}>
              Fijo
            </button>
            <button type="button" className={`builder-mode-button ${mode === 'range' ? 'active' : ''}`} onClick={() => updateParameterMode(name, 'range', step)}>
              Rango
            </button>
          </div>
        ) : null}
      </div>
      {supportsRange && isRange ? (
        <div className="builder-range-grid">
          <label className="chart-control compact-control">
            <span className="builder-label-with-help">Desde<HelpTip text={PARAMETER_HELP.range_start} /></span>
            <input type="number" value={rangeConfig.start} step={step} onChange={(event) => updateParameterRange(name, 'start', event.target.value, type)} />
          </label>
          <label className="chart-control compact-control">
            <span className="builder-label-with-help">Hasta<HelpTip text={PARAMETER_HELP.range_end} /></span>
            <input type="number" value={rangeConfig.end} step={step} onChange={(event) => updateParameterRange(name, 'end', event.target.value, type)} />
          </label>
          <label className="chart-control compact-control">
            <span className="builder-label-with-help">Paso<HelpTip text={PARAMETER_HELP.range_step} /></span>
            <input type="number" value={rangeConfig.step} step={step} onChange={(event) => updateParameterRange(name, 'step', event.target.value, type)} />
          </label>
        </div>
      ) : (
        <div className="builder-input-shell">
          <input
            type={type}
            value={value}
            step={step}
            placeholder={placeholder}
            onChange={(event) => updateParam(name, coerceValue(event.target.value, type))}
          />
        </div>
      )}
    </div>
  )
}

function MonthDayWindowField({ label, startDayName, startMonthName, endDayName, endMonthName, params, updateParam }) {
  return (
    <div className="builder-date-rule-field">
      <div className="builder-param-header">
        <span className="builder-param-label">{label}</span>
      </div>
      <div className="builder-inline-grid two-columns">
        <MonthDayPointField label="Desde" monthName={startMonthName} dayName={startDayName} params={params} updateParam={updateParam} />
        <MonthDayPointField label="Hasta" monthName={endMonthName} dayName={endDayName} params={params} updateParam={updateParam} />
      </div>
    </div>
  )
}

function MonthDayPointField({ label, monthName, dayName, params, updateParam }) {
  return (
    <div className="builder-param-field">
      <div className="builder-param-header">
        <span className="builder-param-label">{label}</span>
      </div>
      <div className="builder-date-parts-grid">
        <label className="chart-control compact-control">
          <span className="builder-label-with-help">Mes<HelpTip text={PARAMETER_HELP[monthName] || 'Mes del ano.'} /></span>
          <input type="number" min="1" max="12" value={params[monthName] ?? ''} onChange={(event) => updateParam(monthName, coerceInteger(event.target.value))} placeholder="4" />
        </label>
        <label className="chart-control compact-control">
          <span className="builder-label-with-help">Dia<HelpTip text={PARAMETER_HELP[dayName] || 'Dia del mes.'} /></span>
          <input type="number" min="1" max="31" value={params[dayName] ?? ''} onChange={(event) => updateParam(dayName, coerceInteger(event.target.value))} placeholder="30" />
        </label>
      </div>
    </div>
  )
}

function DateRangeBoundaryField({ label, boundary, mode, params, updateParam }) {
  return (
    <DatePartsField
      label={label}
      mode={mode}
      dayName={`${boundary}_day`}
      monthName={`${boundary}_month`}
      yearName={`${boundary}_year`}
      params={params}
      updateParam={updateParam}
    />
  )
}

function DatePartsField({ label, mode, dayName, monthName, yearName, params, updateParam }) {
  return (
    <div className="builder-param-field">
      <div className="builder-param-header">
        <span className="builder-param-label">{label}</span>
      </div>
      <div className="builder-date-parts-grid">
        <label className="chart-control compact-control">
          <span className="builder-label-with-help">Dia<HelpTip text={PARAMETER_HELP[dayName] || 'Dia del mes.'} /></span>
          <input type="number" min="1" max="31" value={params[dayName] ?? ''} onChange={(event) => updateParam(dayName, coerceInteger(event.target.value))} placeholder="5" />
        </label>
        {mode !== 'day' ? (
          <label className="chart-control compact-control">
            <span className="builder-label-with-help">Mes<HelpTip text={PARAMETER_HELP[monthName] || 'Mes del ano.'} /></span>
            <input type="number" min="1" max="12" value={params[monthName] ?? ''} onChange={(event) => updateParam(monthName, coerceInteger(event.target.value))} placeholder="3" />
          </label>
        ) : null}
        {mode === 'full_date' ? (
          <label className="chart-control compact-control">
            <span className="builder-label-with-help">Ano<HelpTip text={PARAMETER_HELP[yearName] || 'Ano exacto.'} /></span>
            <input type="number" min="1900" max="2100" value={params[yearName] ?? ''} onChange={(event) => updateParam(yearName, coerceInteger(event.target.value))} placeholder="2026" />
          </label>
        ) : null}
      </div>
    </div>
  )
}

function normalizeParameterMode(mode, supportsRange) {
  if (!supportsRange) {
    return 'fixed'
  }
  if (mode === 'range' || mode === 'star') {
    return 'range'
  }
  return 'fixed'
}

function buildRangeConfig(value, step = '1') {
  const numericValue = value === '' || value === null || value === undefined ? '' : Number(value)
  const numericStep = step === '' || step === null || step === undefined ? 1 : Number(step)
  return {
    start: numericValue,
    end: numericValue,
    step: Number.isFinite(numericStep) && numericStep > 0 ? numericStep : 1,
  }
}

function isEntryComponentEnabled(params, componentId) {
  switch (componentId) {
    case 'weekday_filter':
      return Boolean(params.enable_weekday_filter)
    case 'date_range':
      return Boolean(params.enable_date_range)
    case 'calendar_dates':
      return Boolean(params.enable_calendar_dates)
    default:
      return false
  }
}

function entryComponentStatePatch(componentId, enabled) {
  switch (componentId) {
    case 'weekday_filter':
      return { enable_weekday_filter: enabled }
    case 'date_range':
      return { enable_date_range: enabled }
    case 'calendar_dates':
      return { enable_calendar_dates: enabled }
    default:
      return {}
  }
}

function coerceValue(value, type) {
  if (type === 'number') {
    return value === '' ? '' : Number(value)
  }
  return value
}

function coerceInteger(value) {
  return value === '' ? '' : Number.parseInt(value, 10)
}

function readOptionalInteger(value) {
  if (value === '' || value === null || value === undefined) {
    return null
  }
  const parsed = Number.parseInt(value, 10)
  return Number.isNaN(parsed) ? null : parsed
}

function exitValueLabel(type) {
  switch (type) {
    case 'bars':
      return 'Velas'
    case 'price_pct':
      return '% precio'
    case 'date':
      return 'Fecha'
    default:
      return 'Valor'
  }
}

function HelpTip({ text }) {
  return (
    <span className="help-tip" tabIndex={0} aria-label={text} data-tooltip={text}>
      ?
    </span>
  )
}
