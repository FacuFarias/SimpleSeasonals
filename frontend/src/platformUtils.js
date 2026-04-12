import { getIntlLocale } from './i18n'

export const INITIAL_TELEGRAM = {
  enabled: false,
  has_bot_token: false,
  chats: [],
}

export const INITIAL_EMAIL_SETTINGS = {
  enabled: false,
  subject_prefix: 'SimpleSeasonal',
  recipients: [],
}

export const INITIAL_CHAT_FORM = {
  name: '',
  chat_id: '',
}

export const INITIAL_EMAIL_RECIPIENT_FORM = {
  name: '',
  email: '',
}

export const INITIAL_USER_FORM = {
  name: '',
  slug: '',
  role: 'user',
  account_tier: 'normal',
  email: '',
  password: '',
}

export const INITIAL_LOGIN_FORM = {
  identifier: '',
  password: '',
}

export const ALGORITHM_TABLE_STORAGE_KEY = 'algorithm-table-columns'

export const ALGORITHM_TABLE_COLUMNS = [
  { id: 'name', label: 'Activo' },
  { id: 'symbol', label: 'Simbolo' },
  { id: 'timeframe', label: 'TF' },
  { id: 'profit', label: 'Profit 6m' },
  { id: 'drawdown', label: 'DD 6m' },
  { id: 'profitFactor', label: 'PF' },
  { id: 'lastAction', label: 'Ultima accion' },
  { id: 'nextClose', label: 'Proximo cierre' },
  { id: 'lastSignal', label: 'Ultima senal' },
  { id: 'status', label: 'Estado' },
  { id: 'enabled', label: 'Activo' },
]

export const DEFAULT_ALGORITHM_COLUMNS = ALGORITHM_TABLE_COLUMNS.map((column) => column.id)

export function formatPercent(value) {
  if (value === undefined || value === null || Number.isNaN(Number(value))) {
    return '--'
  }
  return `${Number(value).toFixed(2)}%`
}

export function formatNumber(value) {
  if (value === undefined || value === null || Number.isNaN(Number(value))) {
    return '--'
  }
  return Number(value).toFixed(2)
}

export function formatTimestamp(timestamp) {
  if (!timestamp) {
    return '--'
  }
  const date = new Date(Number(timestamp))
  if (Number.isNaN(date.getTime())) {
    return '--'
  }
  return date.toLocaleString(getIntlLocale(), {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

export function formatNextEvaluation(timeframe) {
  const nextTimestamp = getNextEvaluationTimestamp(timeframe)
  if (!nextTimestamp) {
    return '--'
  }
  const now = Date.now()
  const minutesRemaining = Math.max(0, Math.round((nextTimestamp - now) / 60000))
  const label = formatTimestamp(nextTimestamp)
  if (minutesRemaining < 60) {
    return `${label} · ${minutesRemaining}m`
  }
  const hoursRemaining = (minutesRemaining / 60).toFixed(1)
  return `${label} · ${hoursRemaining}h`
}

export function loadStoredAlgorithmColumns() {
  try {
    const raw = window.localStorage.getItem(ALGORITHM_TABLE_STORAGE_KEY)
    if (!raw) {
      return DEFAULT_ALGORITHM_COLUMNS
    }
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) {
      return DEFAULT_ALGORITHM_COLUMNS
    }
    const allowed = new Set(ALGORITHM_TABLE_COLUMNS.map((column) => column.id))
    const filtered = parsed.filter((columnId) => allowed.has(columnId))
    return filtered.length ? filtered : DEFAULT_ALGORITHM_COLUMNS
  } catch {
    return DEFAULT_ALGORITHM_COLUMNS
  }
}

export function hasOperationalBinding(algorithm) {
  return Boolean(String(algorithm?.symbol || '').trim() && String(algorithm?.timeframe || '').trim())
}

export function isStrategyTemplate(algorithm) {
  return String(algorithm?.source_type || '') === 'custom_builder' && !hasOperationalBinding(algorithm)
}

export function hasIndicatorEntry(algorithm) {
  const params = algorithm?.params || {}
  return ['enable_rsi', 'enable_macd', 'enable_atr', 'enable_vwap'].some((key) => Boolean(params[key]))
}

export function hasSeasonalEntry(algorithm) {
  const params = algorithm?.params || {}
  return ['enable_weekday_filter', 'enable_date_range', 'enable_calendar_dates'].some((key) => Boolean(params[key]))
}

export function isSeasonalStrategy(algorithm) {
  return hasSeasonalEntry(algorithm)
}

export function hasBacktestMetrics(algorithm) {
  return algorithm?.metrics?.profit_pct !== undefined || algorithm?.metrics?.drawdown_pct !== undefined || algorithm?.metrics?.profit_factor !== undefined
}

export function formatAlgorithmScope(algorithm) {
  if (hasOperationalBinding(algorithm)) {
    return `${algorithm.symbol} · ${algorithm.timeframe}`
  }
  return 'Plantilla de estrategia'
}

export function formatFeatureSummary(algorithm) {
  const entryFeatures = Array.isArray(algorithm?.metrics?.features) ? algorithm.metrics.features : []
  const exitFeatures = Array.isArray(algorithm?.metrics?.exit_features) ? algorithm.metrics.exit_features : []
  if (!entryFeatures.length && !exitFeatures.length) {
    return algorithm.engine_name === 'seasonal_strategy' ? 'Seasonal' : algorithm.engine_name
  }
  const entryLabel = entryFeatures.length ? `IN ${entryFeatures.join(' + ')}` : ''
  const exitLabel = exitFeatures.length ? `OUT ${exitFeatures.join(' + ')}` : ''
  return [entryLabel, exitLabel].filter(Boolean).join(' | ')
}

function getNextEvaluationTimestamp(timeframe) {
  const intervalMs = getTimeframeIntervalMs(timeframe)
  if (!intervalMs) {
    return null
  }
  const now = Date.now()
  return Math.floor(now / intervalMs) * intervalMs + intervalMs
}

function getTimeframeIntervalMs(timeframe) {
  const normalized = String(timeframe || '').toLowerCase()
  const units = {
    m: 60 * 1000,
    h: 60 * 60 * 1000,
    d: 24 * 60 * 60 * 1000,
    w: 7 * 24 * 60 * 60 * 1000,
  }
  const match = normalized.match(/^(\d+)(m|h|d|w)$/)
  if (!match) {
    return null
  }
  const value = Number(match[1])
  const unit = units[match[2]]
  if (!value || !unit) {
    return null
  }
  return value * unit
}