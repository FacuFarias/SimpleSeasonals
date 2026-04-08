export function mergeBacktestCatalog(baseCatalog, algorithmRows) {
  const baseAlgorithms = Array.isArray(baseCatalog?.algorithms) ? baseCatalog.algorithms : []
  const customAlgorithms = Array.isArray(algorithmRows)
    ? algorithmRows
        .filter((row) => String(row?.source_type || '') === 'custom_builder' && ['seasonal_strategy', 'custom_multi_indicator'].includes(String(row?.engine_name || '')))
        .map(buildCustomBacktestAlgorithm)
    : []

  const byId = new Map()
  for (const algorithm of [...baseAlgorithms, ...customAlgorithms]) {
    byId.set(algorithm.id, algorithm)
  }

  return {
    ...baseCatalog,
    algorithms: Array.from(byId.values()),
  }
}

export function resolveSeasonalVisualization(baseConfig, parameterOverrides = null) {
  if (!baseConfig) {
    return null
  }

  const overrides = parameterOverrides && typeof parameterOverrides === 'object' ? parameterOverrides : {}
  const nextConfig = {
    ...baseConfig,
    entry_dates: Array.isArray(baseConfig.entry_dates) ? [...baseConfig.entry_dates] : [],
    entry_window: cloneWindow(baseConfig.entry_window),
    take_profit_window: cloneWindow(baseConfig.take_profit_window),
    stop_loss_window: cloneWindow(baseConfig.stop_loss_window),
  }

  if (Number.isInteger(Number(overrides.entry_month)) && Number.isInteger(Number(overrides.entry_day))) {
    nextConfig.entry_dates = [{ month: Number(overrides.entry_month), day: Number(overrides.entry_day), label: 'Entrada' }]
    nextConfig.entry_window = null
  }

  const hasExactTakeProfitDate = Number.isInteger(Number(overrides.take_profit_month)) && Number.isInteger(Number(overrides.take_profit_day))
  if (Number.isInteger(Number(overrides.take_profit_month)) && Number.isInteger(Number(overrides.take_profit_day))) {
    nextConfig.take_profit_window = {
      start: { month: Number(overrides.take_profit_month), day: Number(overrides.take_profit_day) },
      end: { month: Number(overrides.take_profit_month), day: Number(overrides.take_profit_day) },
    }
  }

  const hasExactStopLossDate = Number.isInteger(Number(overrides.stop_loss_month)) && Number.isInteger(Number(overrides.stop_loss_day))
  if (Number.isInteger(Number(overrides.stop_loss_month)) && Number.isInteger(Number(overrides.stop_loss_day))) {
    nextConfig.stop_loss_window = {
      start: { month: Number(overrides.stop_loss_month), day: Number(overrides.stop_loss_day) },
      end: { month: Number(overrides.stop_loss_month), day: Number(overrides.stop_loss_day) },
    }
  }

  nextConfig.entry_window = overrideWindow(nextConfig.entry_window, overrides, 'start', 'end')
  nextConfig.take_profit_window = hasExactTakeProfitDate
    ? nextConfig.take_profit_window
    : overrideWindow(nextConfig.take_profit_window, overrides, 'take_profit_start', 'take_profit_end')
  nextConfig.stop_loss_window = hasExactStopLossDate
    ? nextConfig.stop_loss_window
    : overrideWindow(nextConfig.stop_loss_window, overrides, 'stop_loss_start', 'stop_loss_end')

  return nextConfig
}

function buildCustomBacktestAlgorithm(row) {
  const params = sanitizeSeasonalVisualizationParams(row?.params || {})
  const parameterRanges = params.parameter_ranges || {}
  const parameters = [
    ...Object.entries(params)
    .filter(([name, value]) => isRelevantCustomParameter(name, params) && isOptimizableParameter(name, value))
    .map(([name, value]) => buildParameterDefinition(name, value, parameterRanges[name])),
    ...buildSyntheticSeasonalParameters(params),
  ]

  const binding = row?.metrics?.binding || {}

  return {
    id: row.slug,
    slug: row.slug,
    name: row.name,
    description: row.description,
    engine_name: row.engine_name,
    history_limit: row.history_limit || 80,
    enabled: Boolean(row.enabled),
    compound_enabled: row.compound_enabled !== false,
    parameters,
    base_params: { ...params },
    source_type: row.source_type,
    template_slug: row.slug,
    bound_dataset_id: String(binding.dataset_id || params.dataset_id || ''),
    symbol: String(row?.symbol || binding.symbol || ''),
    timeframe: String(row?.timeframe || binding.timeframe || ''),
    market: String(row?.market || binding.market || ''),
    metrics: row?.metrics || {},
    optimization_summary: row?.metrics?.optimization || null,
    seasonal_visualization: buildSeasonalVisualizationConfig(params),
  }
}

function isOptimizableParameter(name, value) {
  if ([
    'best_parameters',
    'dataset_id',
    'parameter_modes',
    'parameter_ranges',
    'allowed_weekdays',
    'allowed_calendar_dates',
    'date_range_mode',
    'start_date',
    'end_date',
    'take_profit_date_mode',
    'take_profit_date',
    'take_profit_window_mode',
    'stop_loss_date_mode',
    'stop_loss_date',
    'stop_loss_window_mode',
    'take_profit_reference',
    'stop_loss_reference',
  ].includes(name)) {
    return false
  }
  if (typeof value === 'boolean') {
    return true
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return true
  }
  return false
}

function buildParameterDefinition(name, value, configuredRange) {
  const type = typeof value === 'boolean' ? 'bool' : Number.isInteger(value) ? 'int' : 'float'
  const resolvedBounds = resolveBounds(name, value, type, configuredRange)
  return {
    name,
    label: humanizeName(name),
    type,
    default: value,
    allow_range: type !== 'bool',
    allow_reference: true,
    help: {
      description: `Parametro ${humanizeName(name)} de la estrategia custom.`,
      common: type === 'bool' ? 'No tiene rango numerico; solo admite true o false.' : `Rango sugerido ${resolvedBounds.min} a ${resolvedBounds.max} con paso ${resolvedBounds.step}.`,
      limits: type === 'bool' ? 'No tiene rango numerico; solo admite true o false.' : `Rango sugerido ${resolvedBounds.min} a ${resolvedBounds.max} con paso ${resolvedBounds.step}.`,
    },
    ...(type !== 'bool' ? resolvedBounds : {}),
  }
}

function resolveBounds(name, value, type, configuredRange) {
  if (configuredRange) {
    return {
      min: configuredRange.start,
      max: configuredRange.end,
      step: configuredRange.step,
    }
  }
  const customBounds = resolveDateParameterBounds(name, value)
  if (customBounds) {
    return customBounds
  }
  if (type === 'int') {
    const base = Number(value)
    return {
      min: Math.max(1, Math.floor(base / 2)),
      max: Math.max(base + 2, base * 2),
      step: 1,
    }
  }
  const base = Number(value)
  const min = base >= 0 ? 0 : base * 2
  const max = Math.max(base * 2, min + 1)
  return {
    min: roundNumber(min),
    max: roundNumber(max),
    step: Math.abs(base) >= 0.1 ? 0.1 : 0.01,
  }
}

function humanizeName(name) {
  return String(name || '').replace(/_/g, ' ').replace(/\b\w/g, (letter) => letter.toUpperCase())
}

function roundNumber(value) {
  return Math.round(Number(value) * 1000000) / 1000000
}

function isRelevantCustomParameter(name, params) {
  const rsiParameters = new Set(['rsi_length', 'rsi_long_threshold', 'rsi_short_threshold'])
  const macdParameters = new Set(['macd_fast_length', 'macd_slow_length', 'macd_signal_length'])
  const atrParameters = new Set(['atr_length', 'atr_min_ratio'])
  const dateRangeDayParameters = new Set(['start_day', 'end_day'])
  const dateRangeMonthParameters = new Set(['start_month', 'end_month'])
  const dateRangeYearParameters = new Set(['start_year', 'end_year'])
  const staticExitDateParameters = new Set([
    'take_profit_date_day',
    'take_profit_date_month',
    'take_profit_date_year',
    'stop_loss_date_day',
    'stop_loss_date_month',
    'stop_loss_date_year',
  ])
  const structuralParameters = new Set([
    'best_parameters',
    'dataset_id',
    'enable_rsi',
    'enable_macd',
    'enable_atr',
    'enable_vwap',
    'enable_weekday_filter',
    'enable_date_range',
    'enable_calendar_dates',
    'take_profit_reference',
    'stop_loss_reference',
  ])

  if (structuralParameters.has(name)) {
    return false
  }

  if (rsiParameters.has(name)) {
    return Boolean(params.enable_rsi)
  }
  if (macdParameters.has(name)) {
    return Boolean(params.enable_macd)
  }
  if (atrParameters.has(name)) {
    return Boolean(params.enable_atr)
  }
  if (dateRangeDayParameters.has(name)) {
    return Boolean(params.enable_date_range)
  }
  if (dateRangeMonthParameters.has(name)) {
    return Boolean(params.enable_date_range) && ['day_month', 'full_date'].includes(String(params.date_range_mode || '').toLowerCase())
  }
  if (dateRangeYearParameters.has(name)) {
    return Boolean(params.enable_date_range) && String(params.date_range_mode || '').toLowerCase() === 'full_date'
  }
  if (staticExitDateParameters.has(name)) {
    return false
  }
  if (name.startsWith('take_profit_') && ['take_profit_start_day', 'take_profit_start_month', 'take_profit_end_day', 'take_profit_end_month'].includes(name)) {
    return String(params.take_profit_type || '').toLowerCase() === 'date'
  }
  if (name.startsWith('stop_loss_') && ['stop_loss_start_day', 'stop_loss_start_month', 'stop_loss_end_day', 'stop_loss_end_month'].includes(name)) {
    return String(params.stop_loss_type || '').toLowerCase() === 'date'
  }
  if (name === 'take_profit_value') {
    return ['bars', 'price_pct'].includes(String(params.take_profit_type || '').toLowerCase())
  }
  if (name === 'stop_loss_value') {
    return ['bars', 'price_pct'].includes(String(params.stop_loss_type || '').toLowerCase())
  }
  return true
}

function resolveDateParameterBounds(name, value) {
  if (['entry_day', 'start_day', 'end_day', 'take_profit_start_day', 'take_profit_end_day', 'stop_loss_start_day', 'stop_loss_end_day'].includes(name)) {
    return { min: 1, max: 31, step: 1 }
  }
  if (['entry_month', 'start_month', 'end_month', 'take_profit_start_month', 'take_profit_end_month', 'stop_loss_start_month', 'stop_loss_end_month'].includes(name)) {
    return { min: 1, max: 12, step: 1 }
  }
  if (['start_day', 'end_day'].includes(name)) {
    return { min: 1, max: 31, step: 1 }
  }
  if (['start_month', 'end_month'].includes(name)) {
    return { min: 1, max: 12, step: 1 }
  }
  if (['start_year', 'end_year'].includes(name)) {
    const numericValue = Number(value)
    const year = Number.isFinite(numericValue) && numericValue > 1900 ? numericValue : new Date().getFullYear()
    return { min: year - 10, max: year + 10, step: 1 }
  }
  return null
}

function buildSyntheticSeasonalParameters(params) {
  const definitions = []
  const calendarDates = Array.isArray(params.allowed_calendar_dates)
    ? params.allowed_calendar_dates.map((value) => String(value || '').trim()).filter(Boolean)
    : []
  if (params.enable_calendar_dates && calendarDates.length === 1) {
    const parsed = parseMonthDay(calendarDates[0])
    if (parsed) {
      definitions.push(
        buildSyntheticParameterDefinition('entry_month', parsed.month, { min: 1, max: 12, step: 1 }, 'Mes de entrada seasonal.'),
        buildSyntheticParameterDefinition('entry_day', parsed.day, { min: 1, max: 31, step: 1 }, 'Dia de entrada seasonal.'),
      )
    }
  }

  if (String(params.take_profit_type || '').toLowerCase() === 'date') {
    const tpMonth = Number(params.take_profit_start_month)
    const tpDay = Number(params.take_profit_start_day)
    if (Number.isInteger(tpMonth) && Number.isInteger(tpDay)) {
      definitions.push(
        buildSyntheticParameterDefinition('take_profit_month', tpMonth, { min: 1, max: 12, step: 1 }, 'Mes exacto de take profit seasonal.'),
        buildSyntheticParameterDefinition('take_profit_day', tpDay, { min: 1, max: 31, step: 1 }, 'Dia exacto de take profit seasonal.'),
      )
    }
  }

  if (String(params.stop_loss_type || '').toLowerCase() === 'date') {
    const slMonth = Number(params.stop_loss_start_month)
    const slDay = Number(params.stop_loss_start_day)
    if (Number.isInteger(slMonth) && Number.isInteger(slDay)) {
      definitions.push(
        buildSyntheticParameterDefinition('stop_loss_month', slMonth, { min: 1, max: 12, step: 1 }, 'Mes exacto de stop loss seasonal.'),
        buildSyntheticParameterDefinition('stop_loss_day', slDay, { min: 1, max: 31, step: 1 }, 'Dia exacto de stop loss seasonal.'),
      )
    }
  }

  return definitions
}

function buildSyntheticParameterDefinition(name, value, bounds, description) {
  return {
    name,
    label: humanizeName(name),
    type: 'int',
    default: value,
    allow_range: true,
    allow_reference: true,
    help: {
      description,
      common: `Rango sugerido ${bounds.min} a ${bounds.max} con paso ${bounds.step}.`,
      limits: `Rango sugerido ${bounds.min} a ${bounds.max} con paso ${bounds.step}.`,
    },
    ...bounds,
  }
}

function parseMonthDay(value) {
  const match = String(value || '').trim().match(/^(\d{2})-(\d{2})$/)
  if (!match) {
    return null
  }
  const month = Number(match[1])
  const day = Number(match[2])
  if (!Number.isInteger(month) || !Number.isInteger(day)) {
    return null
  }
  return { month, day }
}

function buildSeasonalVisualizationConfig(params) {
  const normalizedParams = sanitizeSeasonalVisualizationParams(params)
  const entryDates = Array.isArray(normalizedParams.allowed_calendar_dates)
    ? normalizedParams.allowed_calendar_dates
        .map((value) => parseMonthDay(value))
        .filter(Boolean)
        .map((item, index) => ({ ...item, label: index === 0 ? 'Entrada' : `Entrada ${index + 1}` }))
    : []

  return {
    entry_dates: entryDates,
    entry_window: buildWindowFromParams(normalizedParams, 'start', 'end', Boolean(normalizedParams.enable_date_range)),
    take_profit_window: buildWindowFromParams(normalizedParams, 'take_profit_start', 'take_profit_end', String(normalizedParams.take_profit_type || '').toLowerCase() === 'date'),
    stop_loss_window: buildWindowFromParams(normalizedParams, 'stop_loss_start', 'stop_loss_end', String(normalizedParams.stop_loss_type || '').toLowerCase() === 'date'),
  }
}

function sanitizeSeasonalVisualizationParams(params) {
  const nextParams = { ...(params || {}) }

  if (nextParams.enable_calendar_dates && Array.isArray(nextParams.allowed_calendar_dates) && nextParams.allowed_calendar_dates.length) {
    delete nextParams.entry_month
    delete nextParams.entry_day
  }

  if (String(nextParams.take_profit_type || '').toLowerCase() === 'date') {
    delete nextParams.take_profit_month
    delete nextParams.take_profit_day
  }

  if (String(nextParams.stop_loss_type || '').toLowerCase() === 'date') {
    delete nextParams.stop_loss_month
    delete nextParams.stop_loss_day
  }

  return nextParams
}

function buildWindowFromParams(params, startPrefix, endPrefix, enabled) {
  if (!enabled) {
    return null
  }
  const startMonth = Number(params[`${startPrefix}_month`])
  const startDay = Number(params[`${startPrefix}_day`])
  const endMonth = Number(params[`${endPrefix}_month`])
  const endDay = Number(params[`${endPrefix}_day`])
  if (![startMonth, startDay, endMonth, endDay].every(Number.isInteger)) {
    return null
  }
  return {
    start: { month: startMonth, day: startDay },
    end: { month: endMonth, day: endDay },
  }
}

function cloneWindow(windowConfig) {
  if (!windowConfig) {
    return null
  }
  return {
    start: windowConfig.start ? { ...windowConfig.start } : null,
    end: windowConfig.end ? { ...windowConfig.end } : null,
  }
}

function overrideWindow(windowConfig, overrides, startPrefix, endPrefix) {
  if (!windowConfig) {
    return null
  }
  const nextWindow = cloneWindow(windowConfig)
  const startMonth = Number(overrides[`${startPrefix}_month`])
  const startDay = Number(overrides[`${startPrefix}_day`])
  const endMonth = Number(overrides[`${endPrefix}_month`])
  const endDay = Number(overrides[`${endPrefix}_day`])
  if (Number.isInteger(startMonth) && Number.isInteger(startDay)) {
    nextWindow.start = { month: startMonth, day: startDay }
  }
  if (Number.isInteger(endMonth) && Number.isInteger(endDay)) {
    nextWindow.end = { month: endMonth, day: endDay }
  }
  return nextWindow
}