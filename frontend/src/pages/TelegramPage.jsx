import { useState } from 'react'
import { usePlatformData } from '../PlatformContext'
import { INITIAL_CHAT_FORM, INITIAL_EMAIL_RECIPIENT_FORM } from '../platformUtils'

export default function TelegramPage() {
  const {
    busyChatId,
    busyRecipientId,
    currentUser,
    emailSettings,
    telegram,
    setEmailSettings,
    setTelegram,
    savingEmail,
    testingEmail,
    savingRecipient,
    savingChat,
    savingTelegram,
    testingTelegram,
    addEmailRecipient,
    addTelegramChat,
    deleteEmailRecipientById,
    deleteTelegramChatById,
    pingEmailState,
    pingTelegramState,
    saveEmailState,
    saveTelegramState,
    toggleEmailRecipientEnabled,
    toggleTelegramChatEnabled,
    t,
  } = usePlatformData()
  const [newChat, setNewChat] = useState(INITIAL_CHAT_FORM)
  const [newRecipient, setNewRecipient] = useState(INITIAL_EMAIL_RECIPIENT_FORM)
  const enabledChats = telegram.chats.filter((chat) => chat.enabled)
  const pausedChats = telegram.chats.length - enabledChats.length
  const enabledRecipients = emailSettings.recipients.filter((recipient) => recipient.enabled)
  const pausedRecipients = emailSettings.recipients.length - enabledRecipients.length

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

  async function handleSaveEmail(event) {
    event.preventDefault()
    await saveEmailState()
  }

  async function handleAddRecipient() {
    const created = await addEmailRecipient(newRecipient)
    if (created) {
      setNewRecipient(INITIAL_EMAIL_RECIPIENT_FORM)
    }
  }

  return (
    <section className="mono-grid-page mono-grid-page-telegram">
      <header className="mono-grid-hero panel">
        <div className="mono-grid-hero-copy">
          <p className="section-kicker">{t('alerts.userAlerts')}</p>
          <h1>{t('alerts.title')}</h1>
          <p className="hero-copy">
            {t('alerts.heroCopy', { user: currentUser?.name || t('alerts.unresolvedUser') })}
          </p>
        </div>
        <div className="mono-grid-metrics">
          <article className="mono-grid-metric-panel">
            <span>{t('alerts.status')}</span>
            <strong>{telegram.enabled ? t('alerts.online') : t('alerts.paused')}</strong>
            <small>{telegram.has_bot_token ? t('alerts.botTokenPresent') : t('alerts.botTokenMissing')}</small>
          </article>
          <article className="mono-grid-metric-panel">
            <span>{t('alerts.activeChannels')}</span>
            <strong>{enabledChats.length}</strong>
            <small>{t('alerts.pausedCount', { count: pausedChats })}</small>
          </article>
          <article className="mono-grid-metric-panel">
            <span>{t('alerts.activeMail')}</span>
            <strong>{enabledRecipients.length}</strong>
            <small>{t('alerts.pausedCount', { count: pausedRecipients })}</small>
          </article>
        </div>
      </header>

      <section className="mono-grid-layout mono-grid-telegram-layout">
        <form className="panel mono-grid-rail telegram-mission-panel" onSubmit={handleSaveTelegram}>
          <div className="mono-grid-panel-head">
            <div>
              <p className="section-kicker">{t('alerts.commandRail')}</p>
              <h2>{t('alerts.relayStatus')}</h2>
            </div>
          </div>

          <label className="checkbox-row mono-grid-checkbox-row">
            <input
              type="checkbox"
              checked={telegram.enabled}
              onChange={(event) => setTelegram((current) => ({ ...current, enabled: event.target.checked }))}
            />
            <span>{t('alerts.enableNotifications')}</span>
          </label>

          <div className="mono-grid-status-stack">
            <span className={`badge ${telegram.has_bot_token ? 'success' : 'danger'}`}>
              {telegram.has_bot_token ? t('alerts.botConfigured') : t('alerts.botWithoutToken')}
            </span>
            <span className={`badge ${telegram.enabled ? 'info' : 'neutral'}`}>
              {telegram.enabled ? t('alerts.relayOpen') : t('alerts.relayPaused')}
            </span>
          </div>

          <div className="mono-grid-note-block">
            <strong>{t('alerts.flow')}</strong>
            <p>{t('alerts.flowCopy')}</p>
          </div>

          <div className="mono-grid-note-block">
            <strong>{t('alerts.capacity')}</strong>
            <p>{t('alerts.capacityCopy', { enabled: enabledChats.length, paused: pausedChats })}</p>
          </div>

          <div className="form-actions mono-grid-inline-actions">
            <button className="primary-button" type="submit" disabled={savingTelegram || testingTelegram || savingChat}>
              {savingTelegram ? t('alerts.saving') : t('alerts.saveState')}
            </button>
            <button className="ghost-button" type="button" onClick={pingTelegramState} disabled={savingTelegram || testingTelegram || savingChat}>
              {testingTelegram ? t('alerts.sendingPing') : t('alerts.sendPing')}
            </button>
          </div>
        </form>

        <section className="panel mono-grid-core telegram-destination-panel">
          <div className="mono-grid-panel-head">
            <div>
              <p className="section-kicker">{t('alerts.destinationMatrix')}</p>
              <h2>{t('alerts.destinationChats')}</h2>
            </div>
            <div className="mono-grid-panel-meta">
              <span className="badge info">{t('alerts.routesCount', { count: telegram.chats.length })}</span>
            </div>
          </div>

          <div className="mono-grid-ledger">
            {telegram.chats.length ? (
              <div className="chat-list mono-grid-chat-list">
                {telegram.chats.map((chat) => (
                  <article key={chat.id} className="chat-item mono-grid-chat-item">
                    <div className="mono-grid-chat-main">
                      <strong>{chat.name}</strong>
                      <p>{chat.chat_id}</p>
                    </div>
                    <div className="mono-grid-chat-state">
                      <span className={`badge ${chat.enabled ? 'success' : 'neutral'}`}>
                        {chat.enabled ? t('alerts.active') : t('alerts.paused')}
                      </span>
                      <small>{chat.enabled ? t('alerts.chatReceivesAlerts') : t('alerts.outOfDispatch')}</small>
                    </div>
                    <div className="chat-actions mono-grid-chat-actions">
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
                        {t('alerts.remove')}
                      </button>
                    </div>
                  </article>
                ))}
              </div>
            ) : (
              <p className="empty-copy">{t('alerts.noChatsConfigured')}</p>
            )}
          </div>

          <div className="mono-grid-note-block mono-grid-note-block-inline">
            <strong>{t('alerts.dispatch')}</strong>
            <p>{t('alerts.dispatchCopy')}</p>
          </div>
        </section>

        <section className="panel mono-grid-side telegram-editor-panel">
          <div className="mono-grid-panel-head">
            <div>
              <p className="section-kicker">{t('alerts.provisioning')}</p>
              <h2>{t('alerts.addDestination')}</h2>
            </div>
          </div>

          <div className="chat-form mono-grid-chat-form">
            <label>
              {t('alerts.chatName')}
              <input
                type="text"
                value={newChat.name}
                onChange={(event) => setNewChat((current) => ({ ...current, name: event.target.value }))}
                autoComplete="off"
                placeholder="Facundo"
              />
            </label>
            <label>
              {t('alerts.chatId')}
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
            <button className="primary-button" type="button" onClick={handleAddChat} disabled={savingChat || savingTelegram || testingTelegram}>
              {savingChat ? t('alerts.adding') : t('alerts.addChat')}
            </button>
          </div>

          <div className="mono-grid-note-block">
            <strong>{t('alerts.convention')}</strong>
            <p>{t('alerts.conventionCopy')}</p>
          </div>

          <div className="mono-grid-side-list">
            <div>
              <span>{t('alerts.activeChats')}</span>
              <strong>{enabledChats.map((chat) => chat.name).join(' / ') || t('alerts.noDestinations')}</strong>
            </div>
            <div>
              <span>{t('alerts.nextAction')}</span>
              <strong>{telegram.has_bot_token ? t('alerts.validatePing') : t('alerts.configureToken')}</strong>
            </div>
          </div>
        </section>
      </section>

      <section className="mono-grid-layout mono-grid-telegram-layout">
        <form className="panel mono-grid-rail telegram-mission-panel" onSubmit={handleSaveEmail}>
          <div className="mono-grid-panel-head">
            <div>
              <p className="section-kicker">{t('alerts.mailRail')}</p>
              <h2>{t('alerts.mailStatus')}</h2>
            </div>
          </div>

          <label className="checkbox-row mono-grid-checkbox-row">
            <input
              type="checkbox"
              checked={emailSettings.enabled}
              onChange={(event) => setEmailSettings((current) => ({ ...current, enabled: event.target.checked }))}
            />
            <span>{t('alerts.enableMailNotifications')}</span>
          </label>

          <label>
            {t('alerts.subjectPrefix')}
            <input
              type="text"
              value={emailSettings.subject_prefix || ''}
              onChange={(event) => setEmailSettings((current) => ({ ...current, subject_prefix: event.target.value }))}
              placeholder="SimpleSeasonal"
            />
          </label>

          <div className="mono-grid-status-stack">
            <span className={`badge ${emailSettings.enabled ? 'info' : 'neutral'}`}>
              {emailSettings.enabled ? t('alerts.mailEnabled') : t('alerts.mailPaused')}
            </span>
            <span className={`badge ${enabledRecipients.length ? 'success' : 'danger'}`}>
              {enabledRecipients.length ? t('alerts.activeDestinationsCount', { count: enabledRecipients.length }) : t('alerts.noActiveDestinations')}
            </span>
          </div>

          <div className="form-actions mono-grid-inline-actions">
            <button className="primary-button" type="submit" disabled={savingEmail || testingEmail || savingRecipient}>
              {savingEmail ? t('alerts.saving') : t('alerts.saveEmail')}
            </button>
            <button className="ghost-button" type="button" onClick={pingEmailState} disabled={savingEmail || testingEmail || savingRecipient}>
              {testingEmail ? t('alerts.sendingPing') : t('alerts.sendMailPing')}
            </button>
          </div>
        </form>

        <section className="panel mono-grid-core telegram-destination-panel">
          <div className="mono-grid-panel-head">
            <div>
              <p className="section-kicker">{t('alerts.mailMatrix')}</p>
              <h2>{t('alerts.recipients')}</h2>
            </div>
            <div className="mono-grid-panel-meta">
              <span className="badge info">{t('alerts.emailsCount', { count: emailSettings.recipients.length })}</span>
            </div>
          </div>

          <div className="mono-grid-ledger">
            {emailSettings.recipients.length ? (
              <div className="chat-list mono-grid-chat-list">
                {emailSettings.recipients.map((recipient) => (
                  <article key={recipient.id} className="chat-item mono-grid-chat-item">
                    <div className="mono-grid-chat-main">
                      <strong>{recipient.name}</strong>
                      <p>{recipient.email}</p>
                    </div>
                    <div className="mono-grid-chat-state">
                      <span className={`badge ${recipient.enabled ? 'success' : 'neutral'}`}>
                        {recipient.enabled ? t('alerts.active') : t('alerts.paused')}
                      </span>
                    </div>
                    <div className="chat-actions mono-grid-chat-actions">
                      <label className="toggle small-toggle">
                        <input
                          type="checkbox"
                          checked={recipient.enabled}
                          onChange={(event) => toggleEmailRecipientEnabled(recipient.id, event.target.checked)}
                          disabled={busyRecipientId === recipient.id}
                        />
                        <span className="toggle-track" />
                      </label>
                      <button className="ghost-button compact-button" type="button" onClick={() => deleteEmailRecipientById(recipient.id)} disabled={busyRecipientId === recipient.id}>
                        {t('alerts.remove')}
                      </button>
                    </div>
                  </article>
                ))}
              </div>
            ) : (
              <p className="empty-copy">{t('alerts.noEmailsConfigured')}</p>
            )}
          </div>
        </section>

        <section className="panel mono-grid-side telegram-editor-panel">
          <div className="mono-grid-panel-head">
            <div>
              <p className="section-kicker">{t('alerts.mailProvisioning')}</p>
              <h2>{t('alerts.addEmail')}</h2>
            </div>
          </div>

          <div className="chat-form mono-grid-chat-form">
            <label>
              {t('alerts.alias')}
              <input
                type="text"
                value={newRecipient.name}
                onChange={(event) => setNewRecipient((current) => ({ ...current, name: event.target.value }))}
                autoComplete="off"
                placeholder="Mesa NY"
              />
            </label>
            <label>
              Email
              <input
                type="email"
                value={newRecipient.email}
                onChange={(event) => setNewRecipient((current) => ({ ...current, email: event.target.value }))}
                autoComplete="off"
                placeholder="alerts@desk.com"
              />
            </label>
            <button className="primary-button" type="button" onClick={handleAddRecipient} disabled={savingRecipient || savingEmail || testingEmail}>
              {savingRecipient ? t('alerts.adding') : t('alerts.addEmail')}
            </button>
          </div>
        </section>
      </section>
    </section>
  )
}