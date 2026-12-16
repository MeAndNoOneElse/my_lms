import { useState, useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import API from '../services/api'
import { Key, User, Clock, Copy, AlertCircle, CheckCircle, Trash2, Flag, Users } from 'lucide-react'

export default function Invite() {
  const [invites, setInvites] = useState([])
  const [friends, setFriends] = useState([])
  const [newCode, setNewCode] = useState('')
  const [creating, setCreating] = useState(false)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const navigate = useNavigate()

  useEffect(() => {
    loadInvites()
  }, [])

  async function loadInvites() {
    try {
      const [invRes, friendsRes] = await Promise.all([
        API.get('/auth/invites'),
        API.get('/auth/friends').catch(() => ({ data: [] })),
      ])
      setInvites(invRes.data)
      setFriends(friendsRes.data || [])
    } catch (e) {
      setError('Не удалось загрузить приглашения')
    }
  }

  async function deleteInvite(inv) {
    if (!window.confirm('Удалить ключ ' + inv.code + '?')) return
    setError('')
    try {
      await API.delete('/auth/invites/' + inv.id)
      setSuccess('Ключ удалён')
      loadInvites()
    } catch (err) {
      setError(err.response?.data?.detail || 'Не удалось удалить ключ')
    }
  }

  async function markInviteUsed(inv) {
    if (!window.confirm('Пометить ключ ' + inv.code + ' как использованный?')) return
    setError('')
    try {
      await API.post('/auth/invites/' + inv.id + '/mark-used')
      setSuccess('Ключ помечен как использованный')
      loadInvites()
    } catch (err) {
      setError(err.response?.data?.detail || 'Не удалось пометить ключ')
    }
  }

  async function createInvite() {
    setError('')
    setSuccess('')
    setCreating(true)
    try {
      const res = await API.post('/auth/invite', { expires_in_days: 30 })
      setInvites([res.data, ...invites])
      setSuccess('Код приглашения создан!')
      setNewCode('')
    } catch (err) {
      setError(err.response?.data?.detail || 'Ошибка создания кода')
    } finally {
      setCreating(false)
    }
  }

  async function copyCode(code) {
    await navigator.clipboard.writeText(code)
    setSuccess('Скопировано в буфер обмена!')
    setTimeout(() => setSuccess(''), 2000)
  }

  return (
    <div className="max-w-4xl mx-auto">
      <div className="mb-6 flex justify-between items-center">
        <h1 className="text-2xl font-bold text-gray-800 flex items-center gap-2">
          <Key className="w-5 h-5 text-blue-600" /> Приглашения
        </h1>
        <button
          onClick={createInvite}
          disabled={creating}
          className="bg-blue-600 text-white px-4 py-2 rounded-md hover:bg-blue-700 transition disabled:opacity-60 flex items-center justify-center gap-2"
        >
          {creating ? <svg className="w-4 h-4 animate-spin" fill="none" viewBox="0 0 24 24"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938V12a6 6 0 016-6z" stroke="currentColor" strokeWidth="4"></path></svg> : <Key className="w-4 h-4" />} Создать код
        </button>
      </div>

      {error && <div className="mb-4 p-3 bg-red-50 border border-red-200 rounded text-red-700 text-sm">{error}</div>}
      {success && <div className="mb-4 p-3 bg-green-50 border border-green-200 rounded text-green-700 text-sm">{success}</div>}

      <div className="bg-white border border-gray-200 rounded-lg overflow-hidden">
        <div className="px-6 py-4 border-b border-gray-200">
          <h2 className="text-lg font-bold text-gray-800 flex items-center gap-2">
            <User className="w-5 h-5 text-blue-600" /> Мои приглашения
          </h2>
          <p className="text-sm text-gray-500 mt-1">
            Каждый код можно использовать один раз. Срок действия — 30 дней.
          </p>
        </div>
        <div className="divide-y divide-gray-200">
          {invites.length === 0 ? (
            <div className="px-6 py-8 text-center text-gray-500">
              У вас пока нет приглашений. Создайте первый код выше.
            </div>
          ) : (
            invites.map((inv) => (
              <div key={inv.id} className="px-6 py-4 flex justify-between items-center border-b border-gray-50/50 last:border-0">
                <div className="flex items-center gap-3">
                  <div className="w-8 h-8 rounded-lg bg-gray-100 flex items-center justify-center">
                    <Key className="w-4 h-4 text-gray-600" />
                  </div>
                  <div>
                    <div className="font-medium text-gray-800">{inv.code}</div>
                    <div className="text-xs text-gray-500">
                      {inv.is_used ? 'Использован' : 'Активен'}
                      {inv.expires_at && ` • истекает ${new Date(inv.expires_at).toLocaleDateString('ru-RU')}`}
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  {inv.is_used ? (
                    <span className="text-xs text-green-600 flex items-center gap-1">
                      <CheckCircle className="w-3 h-3" /> использован: {inv.used_by_username}
                    </span>
                  ) : (
                    <>
                      <button
                        onClick={() => copyCode(inv.code)}
                        className="text-xs bg-blue-50 text-blue-600 px-2 py-1 rounded hover:bg-blue-100"
                      >
                        Копировать
                      </button>
                      <button
                        onClick={() => markInviteUsed(inv)}
                        title="Пометить как использованный"
                        className="text-xs bg-yellow-50 text-yellow-700 px-2 py-1 rounded hover:bg-yellow-100 border border-yellow-200 flex items-center gap-1"
                      >
                        <Flag className="w-3 h-3" /> Использован
                      </button>
                      <button
                        onClick={() => deleteInvite(inv)}
                        title="Удалить ключ"
                        className="text-xs bg-red-50 text-red-600 px-2 py-1 rounded hover:bg-red-100 border border-red-200 flex items-center gap-1"
                      >
                        <Trash2 className="w-3 h-3" /> Удалить
                      </button>
                    </>
                  )}
                </div>
              </div>
            ))
          )}
        </div>
      </div>

      <div className="bg-white border border-gray-200 rounded-lg overflow-hidden mt-6">
        <div className="px-6 py-4 border-b border-gray-200">
          <h2 className="text-lg font-bold text-gray-800 flex items-center gap-2">
            <Users className="w-5 h-5 text-green-600" /> Друзья, которых я пригласил ({friends.length})
          </h2>
          <p className="text-sm text-gray-500 mt-1">Зарегистрированные по вашим кодам участники.</p>
        </div>
        <div className="divide-y divide-gray-200">
          {friends.length === 0 ? (
            <div className="px-6 py-8 text-center text-gray-500">
              Пока никого — создайте код выше и передайте другу.
            </div>
          ) : friends.map((f) => (
            <div key={f.id} className="px-6 py-4 flex justify-between items-center">
              <div className="flex items-center gap-3">
                <div className="w-8 h-8 rounded-full bg-green-100 flex items-center justify-center text-green-700 font-bold text-sm">
                  {f.username ? f.username[0].toUpperCase() : '?'}
                </div>
                <div>
                  <div className="font-medium text-gray-800">{f.username}</div>
                  <div className="text-xs text-gray-500">
                    с {f.created_at ? new Date(f.created_at).toLocaleDateString('ru-RU') : '—'} · сдач: {f.submissions_count} · рейтинга: {f.current_season_rating}
                  </div>
                </div>
              </div>
              <span className="text-xs text-green-600 flex items-center gap-1"><CheckCircle className="w-3 h-3" /> в команде</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
