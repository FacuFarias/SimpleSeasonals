import { createContext, startTransition, useCallback, useContext, useEffect, useState } from 'react'
import {
  activateBillingSubscriptionDev,
  cancelBillingSubscription,
  createBillingCheckout,
  createEmailRecipient,
  createUser,
  createCustomAlgorithm,
  createTelegramChat,
  deleteEmailRecipient,
  deleteTelegramChat,
  fetchBillingStatus,
  fetchEmailSettings,
  fetchAlgorithms,
  fetchSignals,
  fetchTelegramSettings,
  fetchUsersContext,
  loginUser,
  logoutUser,
  pingTelegram,
  pingEmail,
  saveEmailSettings,
  saveTelegramSettings,
  setApiLocale,
  toggleAlgorithm,
  updateUser,
  updateCustomAlgorithm,
  updateEmailRecipient,
  updateTelegramChat,
} from './api'
import { getInitialLocale, getIntlLocale, LOCALE_OPTIONS, setActiveLocale, translate } from './i18n'
import { INITIAL_EMAIL_SETTINGS, INITIAL_TELEGRAM } from './platformUtils'

const PlatformContext = createContext(null)
const TOAST_LIFETIME_MS = 4200
const PLATFORM_REFRESH_INTERVAL_MS = 15000

export function PlatformProvider({ children }) {
  const [locale, setLocaleState] = useState(() => getInitialLocale())
  const [algorithms, setAlgorithms] = useState([])
  const [billing, setBilling] = useState(null)
  const [signals, setSignals] = useState([])
  const [telegram, setTelegram] = useState(INITIAL_TELEGRAM)
  const [emailSettings, setEmailSettings] = useState(INITIAL_EMAIL_SETTINGS)
  const [users, setUsers] = useState([])
  const [currentUser, setCurrentUser] = useState(null)
  const [loading, setLoading] = useState(true)
  const [authLoading, setAuthLoading] = useState(true)
  const [loggingIn, setLoggingIn] = useState(false)
  const [savingTelegram, setSavingTelegram] = useState(false)
  const [testingTelegram, setTestingTelegram] = useState(false)
  const [savingEmail, setSavingEmail] = useState(false)
  const [testingEmail, setTestingEmail] = useState(false)
  const [savingChat, setSavingChat] = useState(false)
  const [savingRecipient, setSavingRecipient] = useState(false)
  const [creatingUser, setCreatingUser] = useState(false)
  const [savingUser, setSavingUser] = useState(false)
  const [startingBillingProvider, setStartingBillingProvider] = useState('')
  const [cancelingBilling, setCancelingBilling] = useState(false)
  const [activatingBillingDev, setActivatingBillingDev] = useState(false)
  const [busyChatId, setBusyChatId] = useState(null)
  const [busyRecipientId, setBusyRecipientId] = useState(null)
  const [busySlug, setBusySlug] = useState('')
  const [toasts, setToasts] = useState([])
  const intlLocale = getIntlLocale(locale)

  const setLocale = useCallback((nextLocale) => {
    setLocaleState(setActiveLocale(nextLocale))
  }, [])

  const t = useCallback((key, params = {}) => translate(key, params, locale), [locale])

  useEffect(() => {
    setApiLocale(locale)
    setActiveLocale(locale)
  }, [locale])

  const clearPlatformState = useCallback(() => {
    startTransition(() => {
      setAlgorithms([])
      setBilling(null)
      setSignals([])
      setTelegram(INITIAL_TELEGRAM)
      setEmailSettings(INITIAL_EMAIL_SETTINGS)
      setUsers([])
      setCurrentUser(null)
    })
  }, [])

  function pushToast(text, tone = 'success') {
    const id = `${Date.now()}-${Math.random().toString(16).slice(2)}`
    setToasts((current) => [...current, { id, text, tone }])
    window.setTimeout(() => {
      setToasts((current) => current.filter((toast) => toast.id !== id))
    }, TOAST_LIFETIME_MS)
  }

  function dismissToast(id) {
    setToasts((current) => current.filter((toast) => toast.id !== id))
  }

  const refreshAll = useCallback(async (options = {}) => {
    const silent = Boolean(options.silent)
    if (!silent) {
      setLoading(true)
    }
    try {
      const userContext = await fetchUsersContext()
      const [algorithmRows, signalRows, telegramSettings, emailPayload, billingPayload] = await Promise.all([
        fetchAlgorithms(),
        fetchSignals(25),
        fetchTelegramSettings(),
        fetchEmailSettings(),
        fetchBillingStatus().catch((error) => {
          if (error?.status === 404) {
            return null
          }
          throw error
        }),
      ])
      startTransition(() => {
        setUsers(Array.isArray(userContext?.users) ? userContext.users : [])
        setCurrentUser(userContext?.current_user || null)
        setAlgorithms(algorithmRows)
        setBilling(billingPayload || null)
        setSignals(signalRows)
        setTelegram({ ...INITIAL_TELEGRAM, ...telegramSettings })
        setEmailSettings({ ...INITIAL_EMAIL_SETTINGS, ...emailPayload })
      })
      return userContext
    } catch (error) {
      if (error.status === 401) {
        clearPlatformState()
      } else if (!silent) {
        pushToast(t('toast.loadPlatformError', { message: error.message }), 'error')
      }
      throw error
    } finally {
      if (!silent) {
        setLoading(false)
      }
    }
  }, [clearPlatformState, t])

  const bootstrap = useCallback(async () => {
    setAuthLoading(true)
    try {
      await refreshAll({ silent: true })
    } catch (error) {
      if (error.status !== 401) {
        pushToast(t('toast.initializeError', { message: error.message }), 'error')
      }
    } finally {
      setLoading(false)
      setAuthLoading(false)
    }
  }, [refreshAll, t])

  useEffect(() => {
    bootstrap()
  }, [bootstrap])

  useEffect(() => {
    if (!currentUser) {
      return undefined
    }
    const intervalId = window.setInterval(() => {
      refreshAll({ silent: true }).catch(() => undefined)
    }, PLATFORM_REFRESH_INTERVAL_MS)

    return () => {
      window.clearInterval(intervalId)
    }
  }, [currentUser, refreshAll])

  async function login(credentials) {
    setLoggingIn(true)
    try {
      await loginUser(credentials)
      await refreshAll({ silent: true })
      pushToast(t('toast.loginSuccess'), 'success')
    } catch (error) {
      pushToast(t('toast.loginError', { message: error.message }), 'error')
      throw error
    } finally {
      setLoggingIn(false)
      setAuthLoading(false)
    }
  }

  async function logout() {
    try {
      await logoutUser()
    } finally {
      clearPlatformState()
    }
  }

  async function toggleAlgorithmEnabled(slug, enabled) {
    setBusySlug(slug)
    try {
      const updated = await toggleAlgorithm(slug, enabled)
      setAlgorithms((current) => current.map((item) => (item.slug === slug ? updated : item)))
    } catch (error) {
      pushToast(`No se pudo actualizar ${slug}: ${error.message}`, 'error')
    } finally {
      setBusySlug('')
    }
  }

  async function createAlgorithm(payload) {
    const created = await createCustomAlgorithm(payload)
    await refreshAll()
    return created
  }

  async function createPlatformUser(payload) {
    setCreatingUser(true)
    try {
      const created = await createUser(payload)
      await refreshAll()
      pushToast(`Usuario ${created.name} creado.`, 'success')
      return created
    } catch (error) {
      pushToast(`No se pudo crear el usuario: ${error.message}`, 'error')
      throw error
    } finally {
      setCreatingUser(false)
    }
  }

  async function updatePlatformUser(userId, payload) {
    setSavingUser(true)
    try {
      const updated = await updateUser(userId, payload)
      await refreshAll()
      pushToast(`Usuario ${updated.name} actualizado.`, 'success')
      return updated
    } catch (error) {
      pushToast(`No se pudo actualizar el usuario: ${error.message}`, 'error')
      throw error
    } finally {
      setSavingUser(false)
    }
  }

  async function updateAlgorithm(slug, payload) {
    const updated = await updateCustomAlgorithm(slug, payload)
    await refreshAll()
    return updated
  }

  async function startBillingCheckout(provider) {
    setStartingBillingProvider(provider)
    try {
      const created = await createBillingCheckout({ provider })
      await refreshAll({ silent: true })
      pushToast(`Checkout ${provider} inicializado.`, 'success')
      const checkoutUrl = created?.subscription?.checkout_url || created?.checkout_url
      if (checkoutUrl) {
        window.location.assign(checkoutUrl)
      }
      return created
    } catch (error) {
      pushToast(`No se pudo iniciar el checkout: ${error.message}`, 'error')
      throw error
    } finally {
      setStartingBillingProvider('')
    }
  }

  async function cancelCurrentBillingSubscription() {
    setCancelingBilling(true)
    try {
      const response = await cancelBillingSubscription()
      await refreshAll({ silent: true })
      pushToast('Suscripcion actualizada.', 'success')
      return response
    } catch (error) {
      pushToast(`No se pudo cancelar la suscripcion: ${error.message}`, 'error')
      throw error
    } finally {
      setCancelingBilling(false)
    }
  }

  async function activateBillingDev(provider) {
    setActivatingBillingDev(true)
    try {
      const response = await activateBillingSubscriptionDev({ provider })
      await refreshAll({ silent: true })
      pushToast('Suscripcion activada en modo dev.', 'success')
      return response
    } catch (error) {
      pushToast(`No se pudo activar en modo dev: ${error.message}`, 'error')
      throw error
    } finally {
      setActivatingBillingDev(false)
    }
  }

  async function saveTelegramState() {
    setSavingTelegram(true)
    try {
      const saved = await saveTelegramSettings(telegram)
      setTelegram({ ...INITIAL_TELEGRAM, ...saved })
      pushToast('Configuración de Telegram guardada.', 'success')
      return saved
    } catch (error) {
      pushToast(`No se pudo guardar Telegram: ${error.message}`, 'error')
      throw error
    } finally {
      setSavingTelegram(false)
    }
  }

  async function pingTelegramState() {
    setTestingTelegram(true)
    try {
      await pingTelegram(telegram)
      pushToast('Ping enviado a los chats habilitados correctamente.', 'success')
    } catch (error) {
      pushToast(`No se pudo enviar el ping de Telegram: ${error.message}`, 'error')
      throw error
    } finally {
      setTestingTelegram(false)
    }
  }

  async function saveEmailState() {
    setSavingEmail(true)
    try {
      const saved = await saveEmailSettings(emailSettings)
      setEmailSettings({ ...INITIAL_EMAIL_SETTINGS, ...saved })
      pushToast('Configuración de email guardada.', 'success')
      return saved
    } catch (error) {
      pushToast(`No se pudo guardar email: ${error.message}`, 'error')
      throw error
    } finally {
      setSavingEmail(false)
    }
  }

  async function pingEmailState() {
    setTestingEmail(true)
    try {
      await pingEmail(emailSettings)
      pushToast('Ping enviado a los emails habilitados correctamente.', 'success')
    } catch (error) {
      pushToast(`No se pudo enviar el ping de email: ${error.message}`, 'error')
      throw error
    } finally {
      setTestingEmail(false)
    }
  }

  async function addTelegramChat(payload) {
    setSavingChat(true)
    try {
      const created = await createTelegramChat(payload)
      setTelegram((current) => ({
        ...current,
        chats: [...current.chats, created].sort((left, right) => left.name.localeCompare(right.name)),
      }))
      pushToast(`Chat ${created.name} agregado correctamente.`, 'success')
      return created
    } catch (error) {
      pushToast(`No se pudo agregar el chat: ${error.message}`, 'error')
      throw error
    } finally {
      setSavingChat(false)
    }
  }

  async function addEmailRecipient(payload) {
    setSavingRecipient(true)
    try {
      const created = await createEmailRecipient(payload)
      setEmailSettings((current) => ({
        ...current,
        recipients: [...current.recipients, created].sort((left, right) => left.name.localeCompare(right.name)),
      }))
      pushToast(`Email ${created.email} agregado correctamente.`, 'success')
      return created
    } catch (error) {
      pushToast(`No se pudo agregar el email: ${error.message}`, 'error')
      throw error
    } finally {
      setSavingRecipient(false)
    }
  }

  async function toggleTelegramChatEnabled(chatId, enabled) {
    setBusyChatId(chatId)
    try {
      const updated = await updateTelegramChat(chatId, { enabled })
      setTelegram((current) => ({
        ...current,
        chats: current.chats.map((chat) => (chat.id === chatId ? updated : chat)),
      }))
    } catch (error) {
      pushToast(`No se pudo actualizar el chat: ${error.message}`, 'error')
    } finally {
      setBusyChatId(null)
    }
  }

  async function deleteTelegramChatById(chatId) {
    setBusyChatId(chatId)
    try {
      await deleteTelegramChat(chatId)
      setTelegram((current) => ({
        ...current,
        chats: current.chats.filter((chat) => chat.id !== chatId),
      }))
      pushToast('Chat eliminado correctamente.', 'success')
    } catch (error) {
      pushToast(`No se pudo eliminar el chat: ${error.message}`, 'error')
    } finally {
      setBusyChatId(null)
    }
  }

  async function toggleEmailRecipientEnabled(recipientId, enabled) {
    setBusyRecipientId(recipientId)
    try {
      const updated = await updateEmailRecipient(recipientId, { enabled })
      setEmailSettings((current) => ({
        ...current,
        recipients: current.recipients.map((recipient) => (recipient.id === recipientId ? updated : recipient)),
      }))
    } catch (error) {
      pushToast(`No se pudo actualizar el email: ${error.message}`, 'error')
    } finally {
      setBusyRecipientId(null)
    }
  }

  async function deleteEmailRecipientById(recipientId) {
    setBusyRecipientId(recipientId)
    try {
      await deleteEmailRecipient(recipientId)
      setEmailSettings((current) => ({
        ...current,
        recipients: current.recipients.filter((recipient) => recipient.id !== recipientId),
      }))
      pushToast('Email eliminado correctamente.', 'success')
    } catch (error) {
      pushToast(`No se pudo eliminar el email: ${error.message}`, 'error')
    } finally {
      setBusyRecipientId(null)
    }
  }

  return (
    <PlatformContext.Provider
      value={{
        algorithms,
        billing,
        signals,
        telegram,
        emailSettings,
        users,
        currentUser,
        setTelegram,
        setEmailSettings,
        loading,
        authLoading,
        loggingIn,
        savingTelegram,
        testingTelegram,
        savingEmail,
        testingEmail,
        savingChat,
        savingRecipient,
        creatingUser,
        savingUser,
        startingBillingProvider,
        cancelingBilling,
        activatingBillingDev,
        busyChatId,
        busyRecipientId,
        busySlug,
        toasts,
        locale,
        intlLocale,
        localeOptions: LOCALE_OPTIONS,
        setLocale,
        t,
        refreshAll,
        login,
        logout,
        createPlatformUser,
        updatePlatformUser,
        toggleAlgorithmEnabled,
        createAlgorithm,
        updateAlgorithm,
        startBillingCheckout,
        cancelCurrentBillingSubscription,
        activateBillingDev,
        saveTelegramState,
        pingTelegramState,
        saveEmailState,
        pingEmailState,
        addTelegramChat,
        addEmailRecipient,
        toggleTelegramChatEnabled,
        deleteTelegramChatById,
        toggleEmailRecipientEnabled,
        deleteEmailRecipientById,
        pushToast,
        dismissToast,
      }}
    >
      {children}
    </PlatformContext.Provider>
  )
}

export function usePlatformData() {
  const context = useContext(PlatformContext)
  if (!context) {
    throw new Error('usePlatformData debe usarse dentro de PlatformProvider')
  }
  return context
}