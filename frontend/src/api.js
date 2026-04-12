const JSON_HEADERS = {
  'Content-Type': 'application/json',
}

let currentRequestLocale = 'es'

export function setApiLocale(locale) {
  currentRequestLocale = String(locale || 'es').trim() || 'es'
}

async function request(path, options = {}) {
  const response = await fetch(path, {
    credentials: 'include',
    ...options,
    headers: {
      'Accept-Language': currentRequestLocale,
      'X-Locale': currentRequestLocale,
      ...(options.headers || {}),
    },
  })
  if (!response.ok) {
    const rawMessage = await response.text()
    let payload = null
    try {
      payload = rawMessage ? JSON.parse(rawMessage) : null
    } catch {
      payload = null
    }
    const message = payload && typeof payload.error === 'string' ? payload.error : rawMessage
    const error = new Error(message || `Request failed: ${response.status}`)
    error.status = response.status
    if (payload) {
      error.payload = payload
    }
    throw error
  }
  if (response.status === 204) {
    return null
  }
  return response.json()
}

export function fetchAuthSession() {
  return request('/api/auth/session')
}

export function loginUser(payload) {
  return request('/api/auth/login', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(payload),
  })
}

export function logoutUser() {
  return request('/api/auth/logout', {
    method: 'POST',
  })
}

export function fetchUsersContext() {
  return request('/api/users/context')
}

export function createUser(payload) {
  return request('/api/users', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(payload),
  })
}

export function updateUser(userId, payload) {
  return request(`/api/users/${userId}`, {
    method: 'PUT',
    headers: JSON_HEADERS,
    body: JSON.stringify(payload),
  })
}

export function fetchBillingStatus() {
  return request('/api/billing/status')
}

export function createBillingCheckout(payload) {
  return request('/api/billing/checkout', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(payload),
  })
}

export function cancelBillingSubscription() {
  return request('/api/billing/cancel', {
    method: 'POST',
  })
}

export function activateBillingSubscriptionDev(payload = {}) {
  return request('/api/billing/dev/activate', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(payload),
  })
}

export function fetchAlgorithms() {
  return request('/api/algorithms')
}

export function fetchCompoundStrategies() {
  return request('/api/compound-strategies')
}

export function createCompoundStrategy(payload) {
  return request('/api/compound-strategies', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(payload),
  })
}

export function updateCompoundStrategy(slug, payload) {
  return request(`/api/compound-strategies/${slug}`, {
    method: 'PUT',
    headers: JSON_HEADERS,
    body: JSON.stringify(payload),
  })
}

export function toggleAlgorithm(slug, enabledOrPayload) {
  const payload = enabledOrPayload && typeof enabledOrPayload === 'object'
    ? enabledOrPayload
    : { enabled: enabledOrPayload }
  return request(`/api/algorithms/${slug}`, {
    method: 'PATCH',
    headers: JSON_HEADERS,
    body: JSON.stringify(payload),
  })
}

export function createCustomAlgorithm(payload) {
  return request('/api/algorithms/custom', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(payload),
  })
}

export function updateCustomAlgorithm(slug, payload) {
  return request(`/api/algorithms/custom/${slug}`, {
    method: 'PUT',
    headers: JSON_HEADERS,
    body: JSON.stringify(payload),
  })
}

export function deleteCustomAlgorithm(slug) {
  return request(`/api/algorithms/custom/${slug}`, {
    method: 'DELETE',
  })
}

export function captureAlgorithmOptimization(slug, payload) {
  return request(`/api/algorithms/${slug}/optimization-capture`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(payload),
  })
}

export function fetchTelegramSettings() {
  return request('/api/settings/telegram')
}

export function saveTelegramSettings(payload) {
  return request('/api/settings/telegram', {
    method: 'PUT',
    headers: JSON_HEADERS,
    body: JSON.stringify(payload),
  })
}

export function createTelegramChat(payload) {
  return request('/api/settings/telegram/chats', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(payload),
  })
}

export function updateTelegramChat(id, payload) {
  return request(`/api/settings/telegram/chats/${id}`, {
    method: 'PATCH',
    headers: JSON_HEADERS,
    body: JSON.stringify(payload),
  })
}

export function deleteTelegramChat(id) {
  return request(`/api/settings/telegram/chats/${id}`, {
    method: 'DELETE',
  })
}

export function pingTelegram(payload) {
  return request('/api/settings/telegram/ping', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(payload),
  })
}

export function fetchEmailSettings() {
  return request('/api/settings/email')
}

export function saveEmailSettings(payload) {
  return request('/api/settings/email', {
    method: 'PUT',
    headers: JSON_HEADERS,
    body: JSON.stringify(payload),
  })
}

export function createEmailRecipient(payload) {
  return request('/api/settings/email/recipients', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(payload),
  })
}

export function updateEmailRecipient(id, payload) {
  return request(`/api/settings/email/recipients/${id}`, {
    method: 'PATCH',
    headers: JSON_HEADERS,
    body: JSON.stringify(payload),
  })
}

export function deleteEmailRecipient(id) {
  return request(`/api/settings/email/recipients/${id}`, {
    method: 'DELETE',
  })
}

export function pingEmail(payload) {
  return request('/api/settings/email/ping', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(payload),
  })
}

export function fetchSignals(limit = 30) {
  return request(`/api/signals?limit=${limit}`)
}

export function fetchChartCatalog() {
  return request('/api/charts/catalog')
}

export function fetchChartData(datasetId) {
  return request(`/api/charts/ohlcv?dataset_id=${encodeURIComponent(datasetId)}`)
}

export function fetchChartBacktest(datasetId, rangeStart = '', rangeEnd = '') {
  const query = new URLSearchParams({ dataset_id: datasetId })
  if (rangeStart) {
    query.set('range_start', rangeStart)
  }
  if (rangeEnd) {
    query.set('range_end', rangeEnd)
  }
  return request(`/api/charts/backtest?${query.toString()}`)
}

export function runEvaluationCycle() {
  return request('/api/runtime/run-once', {
    method: 'POST',
  })
}

export function fetchBacktestCatalog() {
  return request('/api/backtests/catalog')
}

export function fetchYahooBatchCatalog() {
  return request('/api/batches/yahoo/catalog')
}

export function fetchBatchesIndex(params = {}) {
  const query = new URLSearchParams()
  Object.entries(params).forEach(([key, value]) => {
    if (value === undefined || value === null || value === '' || value === 'all') {
      return
    }
    query.set(key, String(value))
  })
  const suffix = query.toString() ? `?${query.toString()}` : ''
  return request(`/api/batches${suffix}`)
}

export function updateBatchMetadata(payload) {
  return request('/api/batches/metadata', {
    method: 'PATCH',
    headers: JSON_HEADERS,
    body: JSON.stringify(payload),
  })
}

export function createBatchTag(payload) {
  return request('/api/batches/tags', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(payload),
  })
}

export function fetchBatchAutomationStatus() {
  return request('/api/batches/automation/status')
}

export function updateBatchAutomationConfig(payload) {
  return request('/api/batches/automation/config', {
    method: 'PATCH',
    headers: JSON_HEADERS,
    body: JSON.stringify(payload),
  })
}

export function runBatchAutomation() {
  return request('/api/batches/automation/run', {
    method: 'POST',
  })
}

export function fetchYahooBatchStatus(symbol, interval) {
  const query = new URLSearchParams({ symbol, interval })
  return request(`/api/batches/yahoo/status?${query.toString()}`)
}

export function downloadYahooBatch(payload) {
  return request('/api/batches/yahoo/download', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(payload),
  })
}

export function fetchBinanceBatchCatalog() {
  return request('/api/batches/binance/catalog')
}

export function fetchBinanceBatchStatus(symbol, interval, market, startMonth, endMonth) {
  const query = new URLSearchParams({ symbol, interval, market })
  if (startMonth) {
    query.set('start_month', startMonth)
  }
  if (endMonth) {
    query.set('end_month', endMonth)
  }
  return request(`/api/batches/binance/status?${query.toString()}`)
}

export function downloadBinanceBatch(payload) {
  return request('/api/batches/binance/download', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(payload),
  })
}

export function fetchBacktestJobs(limit = 200, options = {}) {
  const query = new URLSearchParams({ limit: String(limit) })
  if (options.detail) {
    query.set('detail', 'full')
  }
  return request(`/api/backtests/jobs?${query.toString()}`)
}

export function fetchBacktestJob(jobId) {
  return request(`/api/backtests/jobs/${jobId}`)
}

export function deleteBacktestJob(jobId) {
  return request(`/api/backtests/jobs/${jobId}`, {
    method: 'DELETE',
  })
}

export function createBacktestJob(payload) {
  return request('/api/backtests/jobs', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(payload),
  })
}

export function findBestBacktestPair(payload) {
  return request('/api/backtests/best-pair', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(payload),
  })
}

export function fetchBestBacktestPair(taskId) {
  return request(`/api/backtests/best-pair/${taskId}`)
}

export function promoteBacktestJob(jobId, payload = {}) {
  return request(`/api/backtests/jobs/${jobId}/promote`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(payload),
  })
}