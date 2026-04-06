import { useState } from 'react'
import PageHero from '../layout/PageHero'
import { usePlatformData } from '../PlatformContext'
import { INITIAL_CHAT_FORM } from '../platformUtils'

export default function TelegramPage() {
  const {
    busyChatId,
    telegram,
    setTelegram,
    savingChat,
    savingTelegram,
    testingTelegram,
    addTelegramChat,
    deleteTelegramChatById,
    pingTelegramState,
    saveTelegramState,
    toggleTelegramChatEnabled,
  } = usePlatformData()
  const [newChat, setNewChat] = useState(INITIAL_CHAT_FORM)

  async function handleSaveTelegram(event) {
    event.preventDefault()
    await saveTelegramState()
  }

  async function handleAddChat() {
    const created = await addTelegramChat(newChat)
    if (created) {
      setNewChat(INITIAL_CHAT_FORM)
    }
  }

  return (
    <>
      <PageHero
        eyebrow="Telegram"
        title="Entrega de alertas"
        description="Cada chat ahora vive en una página con link estable, pero conserva la misma operatoria para alta, baja y verificación de envíos."
      />

      <section className="panel telegram-panel">
        <div className="panel-header compact">
          <div>
            <p className="section-kicker">Telegram</p>
            <h2>Entrega de alertas</h2>
          </div>
        </div>
        <form className="telegram-form" onSubmit={handleSaveTelegram}>
          <label className="checkbox-row">
            <input
              type="checkbox"
              checked={telegram.enabled}
              onChange={(event) => setTelegram((current) => ({ ...current, enabled: event.target.checked }))}
            />
            <span>Habilitar notificaciones</span>
          </label>
          <div className="telegram-status-row">
            <span className={`badge ${telegram.has_bot_token ? 'success' : 'danger'}`}>
              {telegram.has_bot_token ? 'Bot configurado' : 'Bot sin token'}
            </span>
            <span className="badge info">
              {telegram.chats.length} {telegram.chats.length === 1 ? 'chat' : 'chats'}
            </span>
          </div>
          <div className="chat-list-block">
            <p className="chat-list-title">Chats destino</p>
            {telegram.chats.length ? (
              <div className="chat-list">
                {telegram.chats.map((chat) => (
                  <article key={chat.id} className="chat-item">
                    <div>
                      <strong>{chat.name}</strong>
                      <p>{chat.enabled ? 'Habilitado para alertas' : 'Pausado'}</p>
                    </div>
                    <div className="chat-actions">
                      <label className="toggle small-toggle">
                        <input
                          type="checkbox"
                          checked={chat.enabled}
                          onChange={(event) => toggleTelegramChatEnabled(chat.id, event.target.checked)}
                          disabled={busyChatId === chat.id}
                        />
                        <span className="toggle-track" />
                      </label>
                      <button className="ghost-button compact-button" type="button" onClick={() => deleteTelegramChatById(chat.id)} disabled={busyChatId === chat.id}>
                        Quitar
                      </button>
                    </div>
                  </article>
                ))}
              </div>
            ) : (
              <p className="empty-copy">Aún no hay chats configurados.</p>
            )}
          </div>
          <div className="chat-form">
            <label>
              Chat name
              <input
                type="text"
                value={newChat.name}
                onChange={(event) => setNewChat((current) => ({ ...current, name: event.target.value }))}
                autoComplete="off"
                placeholder="Facundo"
              />
            </label>
            <label>
              Chat ID
              <input
                type="text"
                value={newChat.chat_id}
                onChange={(event) => setNewChat((current) => ({ ...current, chat_id: event.target.value }))}
                autoComplete="off"
                autoCapitalize="off"
                autoCorrect="off"
                spellCheck={false}
                placeholder="8098809048"
              />
            </label>
            <button className="ghost-button" type="button" onClick={handleAddChat} disabled={savingChat || savingTelegram || testingTelegram}>
              {savingChat ? 'Agregando...' : 'Agregar chat'}
            </button>
          </div>
          <div className="form-actions">
            <button className="primary-button" type="submit" disabled={savingTelegram || testingTelegram || savingChat}>
              {savingTelegram ? 'Guardando...' : 'Guardar estado'}
            </button>
            <button className="ghost-button" type="button" onClick={pingTelegramState} disabled={savingTelegram || testingTelegram || savingChat}>
              {testingTelegram ? 'Enviando ping...' : 'Enviar ping'}
            </button>
          </div>
        </form>
      </section>
    </>
  )
}