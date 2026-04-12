import { useMemo, useState } from 'react'
import { usePlatformData } from '../PlatformContext'
import { INITIAL_USER_FORM } from '../platformUtils'

export default function UsersPage() {
  const { users, createPlatformUser, updatePlatformUser, creatingUser, savingUser } = usePlatformData()
  const [userForm, setUserForm] = useState(INITIAL_USER_FORM)
  const [editingUserId, setEditingUserId] = useState(null)
  const [searchTerm, setSearchTerm] = useState('')
  const [roleFilter, setRoleFilter] = useState('all')
  const [tierFilter, setTierFilter] = useState('all')

  const summary = useMemo(() => {
    const admins = users.filter((user) => user.role === 'admin').length
    const premium = users.filter((user) => user.account_tier === 'premium').length
    return {
      total: users.length,
      admins,
      premium,
    }
  }, [users])

  const filteredUsers = useMemo(() => {
    const query = searchTerm.trim().toLowerCase()
    return users.filter((user) => {
      if (roleFilter !== 'all' && user.role !== roleFilter) {
        return false
      }
      if (tierFilter !== 'all' && (user.account_tier || 'normal') !== tierFilter) {
        return false
      }
      if (!query) {
        return true
      }
      const haystack = [user.name, user.slug, user.email].filter(Boolean).join(' ').toLowerCase()
      return haystack.includes(query)
    })
  }, [users, searchTerm, roleFilter, tierFilter])

  async function handleSubmitUser(event) {
    event.preventDefault()
    const payload = {
      ...userForm,
      slug: userForm.slug || userForm.name,
    }
    if (editingUserId) {
      const updated = await updatePlatformUser(editingUserId, payload)
      if (updated) {
        resetForm()
      }
      return
    }
    const created = await createPlatformUser(payload)
    if (created) {
      resetForm()
    }
  }

  function resetForm() {
    setUserForm(INITIAL_USER_FORM)
    setEditingUserId(null)
  }

  function startEditing(user) {
    setEditingUserId(user.id)
    setUserForm({
      name: user.name || '',
      slug: user.slug || '',
      role: user.role || 'user',
      account_tier: user.account_tier || 'normal',
      email: user.email || '',
      password: '',
    })
  }

  return (
    <section className="mono-grid-page mono-grid-page-users">
      <header className="mono-grid-hero panel">
        <div className="mono-grid-hero-copy">
          <p className="section-kicker">Usuarios</p>
          <h1>Administracion de accesos</h1>
          <p className="hero-copy">Alta centralizada de perfiles para seasonals, estrategias compuestas, alertas y backtests privados.</p>
        </div>
        <div className="mono-grid-metrics">
          <article className="mono-grid-metric-panel">
            <span>Total</span>
            <strong>{summary.total}</strong>
            <small>usuarios visibles</small>
          </article>
          <article className="mono-grid-metric-panel">
            <span>Admins</span>
            <strong>{summary.admins}</strong>
            <small>con permisos globales</small>
          </article>
          <article className="mono-grid-metric-panel">
            <span>Premium</span>
            <strong>{summary.premium}</strong>
            <small>con cuenta avanzada</small>
          </article>
        </div>
      </header>

      <section className="users-admin-grid">
        <section className="panel users-admin-form-panel">
          <div className="panel-header compact">
            <div>
              <p className="section-kicker">Provisioning</p>
              <h2>{editingUserId ? 'Editar usuario' : 'Crear usuario'}</h2>
            </div>
          </div>

          <div className="topbar-user-admin-panel">
            <div className="topbar-user-admin-copy">
              <strong>{editingUserId ? 'Perfil seleccionado' : 'Nuevo perfil'}</strong>
              <small>{editingUserId ? 'La password es opcional. Solo cargala si queres reemplazarla.' : 'El slug se completa automaticamente con el nombre si lo dejas vacio.'}</small>
            </div>

            <form className="topbar-user-admin-form" onSubmit={handleSubmitUser}>
              <input type="text" value={userForm.name} onChange={(event) => setUserForm((current) => ({ ...current, name: event.target.value }))} placeholder="Nombre" required />
              <input type="text" value={userForm.slug} onChange={(event) => setUserForm((current) => ({ ...current, slug: event.target.value }))} placeholder="slug" />
              <input type="email" value={userForm.email} onChange={(event) => setUserForm((current) => ({ ...current, email: event.target.value }))} placeholder="email" />
              <input type="password" value={userForm.password} onChange={(event) => setUserForm((current) => ({ ...current, password: event.target.value }))} placeholder={editingUserId ? 'nueva password (opcional)' : 'password'} required={!editingUserId} />
              <select value={userForm.role} onChange={(event) => setUserForm((current) => ({ ...current, role: event.target.value }))}>
                <option value="user">user</option>
                <option value="admin">admin</option>
              </select>
              <select value={userForm.account_tier} onChange={(event) => setUserForm((current) => ({ ...current, account_tier: event.target.value }))}>
                <option value="normal">normal</option>
                <option value="premium">premium</option>
              </select>
              <div className="users-admin-form-actions">
                <button className="primary-button" type="submit" disabled={creatingUser || savingUser}>
                  {editingUserId ? (savingUser ? 'Guardando...' : 'Guardar cambios') : (creatingUser ? 'Creando...' : 'Crear usuario')}
                </button>
                {editingUserId ? (
                  <button className="ghost-button" type="button" onClick={resetForm}>
                    Cancelar
                  </button>
                ) : null}
              </div>
            </form>
          </div>
        </section>

        <section className="panel users-admin-list-panel">
          <div className="panel-header compact">
            <div>
              <p className="section-kicker">Directory</p>
              <h2>Perfiles activos</h2>
            </div>
            <div className="mono-grid-panel-meta">
              <span className="badge info">{filteredUsers.length} registros</span>
            </div>
          </div>

          <div className="users-filters-toolbar">
            <input
              type="search"
              value={searchTerm}
              onChange={(event) => setSearchTerm(event.target.value)}
              placeholder="Buscar por nombre, slug o email"
            />
            <select value={roleFilter} onChange={(event) => setRoleFilter(event.target.value)}>
              <option value="all">todos los roles</option>
              <option value="admin">admin</option>
              <option value="user">user</option>
            </select>
            <select value={tierFilter} onChange={(event) => setTierFilter(event.target.value)}>
              <option value="all">todos los niveles</option>
              <option value="normal">normal</option>
              <option value="premium">premium</option>
            </select>
          </div>

          <div className="users-admin-list">
            {filteredUsers.map((user) => (
              <article key={user.id} className={`user-card ${editingUserId === user.id ? 'is-selected' : ''}`}>
                <div className="user-card-header">
                  <div>
                    <strong>{user.name}</strong>
                    <span>@{user.slug}</span>
                  </div>
                  <div className="user-card-badges">
                    <span className={`badge ${user.account_tier === 'premium' ? 'success' : 'neutral'}`}>{user.account_tier || 'normal'}</span>
                    <span className={`badge ${user.role === 'admin' ? 'warning' : 'neutral'}`}>{user.role}</span>
                  </div>
                </div>
                <div className="user-card-meta">
                  <span>{user.email || 'Sin email'}</span>
                  <span>Creado: {user.created_at || '--'}</span>
                  <span>Actualizado: {user.updated_at || '--'}</span>
                </div>
                <div className="user-card-actions">
                  <button className="ghost-button" type="button" onClick={() => startEditing(user)}>
                    Editar
                  </button>
                </div>
              </article>
            ))}
            {!filteredUsers.length ? <p className="empty-copy">No hay usuarios que coincidan con los filtros.</p> : null}
          </div>
        </section>
      </section>
    </section>
  )
}