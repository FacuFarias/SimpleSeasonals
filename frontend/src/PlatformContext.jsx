import { createContext, startTransition, useContext, useEffect, useState } from 'react'
import {
  createCustomAlgorithm,
  createTelegramChat,
  deleteTelegramChat,
  fetchAlgorithms,
  fetchSignals,
  fetchTelegramSettings,
  pingTelegram,
  saveTelegramSettings,
  toggleAlgorithm,
  updateCustomAlgorithm,
  updateTelegramChat,
} from './api'
import { INITIAL_TELEGRAM } from './platformUtils'

const PlatformContext = createContext(null)
const TOAST_LIFETIME_MS = 4200

export function PlatformProvider({ children }) {
  const [algorithms, setAlgorithms] = useState([])
  const [signals, setSignals] = useState([])
  const [telegram, setTelegram] = useState(INITIAL_TELEGRAM)
  const [loading, setLoading] = useState(true)
  const [savingTelegram, setSavingTelegram] = useState(false)
  const [testingTelegram, setTestingTelegram] = useState(false)
  const [savingChat, setSavingChat] = useState(false)
  const [busyChatId, setBusyChatId] = useState(null)
  const [busySlug, setBusySlug] = useState('')
  const [toasts, setToasts] = useState([])

  useEffect(() => {
    refreshAll()
  }, [])

  async function refreshAll() {
    setLoading(true)
    try {
      const [algorithmRows, signalRows, telegramSettings] = await Promise.all([
        fetchAlgorithms(),
        fetchSignals(25),
        fetchTelegramSettings(),
      ])
      startTransition(() => {
        setAlgorithms(algorithmRows)
        setSignals(signalRows)
        setTelegram({ ...INITIAL_TELEGRAM, ...telegramSettings })
      })
    } catch (error) {
      pushToast(`No se pudo cargar la plataforma: ${error.message}`, 'error')
    } finally {
      setLoading(false)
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

  async function updateAlgorithm(slug, payload) {
    const updated = await updateCustomAlgorithm(slug, payload)
    await refreshAll()
    return updated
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

  return (
    <PlatformContext.Provider
      value={{
        algorithms,
        signals,
        telegram,
        setTelegram,
        loading,
        savingTelegram,
        testingTelegram,
        savingChat,
        busyChatId,
        busySlug,
        toasts,
        refreshAll,
        toggleAlgorithmEnabled,
        createAlgorithm,
        updateAlgorithm,
        saveTelegramState,
        pingTelegramState,
        addTelegramChat,
        toggleTelegramChatEnabled,
        deleteTelegramChatById,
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