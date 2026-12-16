import { useState, useEffect } from 'react'
import API from '../services/api'
import { Users, Search, UserPlus, Shield } from 'lucide-react'

const LEVELS = { 1: 'Только рейтинг', 2: 'Рейтинг + профиль', 3: 'Рейтинг + профиль + личные задачи' }

export default function Friends() {
  const [friends, setFriends] = useState([])
  const [requests, setRequests] = useState([])
  const [searchId, setSearchId] = useState('')
  const [found, setFound] = useState(null)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const [loading, setLoading] = useState(true)

  useEffect(() => { load() }, [])

  async function load() {
    setLoading(true)
    try {
      const [f, r] = await Promise.all([API.get('/friends/'), API.get('/friends/requests')])
      setFriends(f.data || [])
      setRequests(r.data || [])
    } catch (e) { setError('Не удалось загрузить друзей') } finally { setLoading(false) }
  }

  async function search() {
    setError(''); setFound(null)
    const id = parseInt(searchId, 10)
    if (!id) { setError('Введите числовой id пользователя'); return }
    try {
      const res = await API.get('/friends/search', { params: { user_id: id } })
      setFound(res.data)
    } catch (e) { setError(e.response?.data?.detail || 'Не удалось найти пользователя') }
  }

  async function sendRequest(toId) {
    setError(''); setSuccess('')
    try {
      await API.post('/friends/request', { to_user_id: toId })
      setSuccess('Заявка отправлена')
      load()
      search()
    } catch (e) { setError(e.response?.data?.detail || 'Не удалось отправить заявку') }
  }

  async function act(url, msg) {
    setError(''); setSuccess('')
    try { await API.post(url); setSuccess(msg); load() }
    catch (e) { setError(e.response?.data?.detail || 'Ошибка') }
  }

  async function setLevel(friendId, level) {
    setError(''); setSuccess('')
    try {
      await API.patch('/friends/access', { friend_id: friendId, level: Number(level) })
      setSuccess('Уровень доступа обновлён')
      load()
    } catch (e) { setError(e.response?.data?.detail || 'Не удалось обновить доступ') }
  }

  async function removeFriend(fid) {
    if (!window.confirm('Удалить друга? Доступы будут сброшены.')) return
    try { await API.delete('/friends/' + fid); load() } catch (e) { setError(e.response?.data?.detail || 'Ошибка') }
  }

  if (loading) return (
    <div className="flex items-center justify-center min-h-[400px]">
      <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600" />
    </div>
  )

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-gray-800 flex items-center gap-2"><Users className="w-6 h-6 text-blue-600" /> Друзья</h1>
        <p className="text-gray-600 text-sm mt-1">Друзья — те, кого вы пригласили по коду, и те, кого добавили по id с подтверждением. Уровень доступа решает, сколько друг видит из вашего профиля и задач.</p>
      </div>
      {error && <div className="p-3 bg-red-50 border border-red-200 rounded text-red-700 text-sm">{error}</div>}
      {success && <div className="p-3 bg-green-50 border border-green-200 rounded text-green-700 text-sm">{success}</div>}

      <div className="bg-white border border-gray-200 rounded-lg p-5">
        <h2 className="font-bold text-gray-800 mb-3 flex items-center gap-2"><Search className="w-4 h-4" /> Найти по id</h2>
        <div className="flex gap-2">
          <input type="number" value={searchId} onChange={(e) => setSearchId(e.target.value)} placeholder="Id пользователя, например 4"
            className="flex-1 px-3 py-2 border border-gray-300 rounded-md" data-testid="friend-search-input" />
          <button onClick={search} className="bg-blue-600 text-white px-4 py-2 rounded hover:bg-blue-700 text-sm font-medium">Найти</button>
        </div>
        {found && (
          <div className="mt-3 flex items-center justify-between bg-gray-50 border border-gray-200 rounded p-3">
            <div>
              <div className="font-medium text-gray-800">{found.username} <span className="text-xs text-gray-400">id {found.id}</span></div>
              <div className="text-xs text-gray-500">⭐ {found.current_season_rating} · {found.relation === 'friends' ? 'уже друзья' : found.relation === 'outgoing_pending' ? 'заявка отправлена' : found.relation === 'incoming_pending' ? 'ждёт вашего решения' : found.relation === 'self' ? 'это вы' : 'не друзья'}</div>
            </div>
            {found.relation === 'none' && (
              <button onClick={() => sendRequest(found.id)} className="text-sm bg-blue-600 text-white px-3 py-1.5 rounded hover:bg-blue-700 flex items-center gap-1"><UserPlus className="w-4 h-4" /> В друзья</button>
            )}
          </div>
        )}
      </div>

      {requests.length > 0 && (
        <div className="bg-white border border-gray-200 rounded-lg p-5">
          <h2 className="font-bold text-gray-800 mb-3">Входящие заявки</h2>
          <div className="space-y-2">
            {requests.map((r) => (
              <div key={r.link_id} className="flex items-center justify-between bg-gray-50 border border-gray-200 rounded p-3">
                <span className="font-medium text-gray-800">{r.from.username}</span>
                <div className="flex gap-2">
                  <button onClick={() => act('/friends/' + r.link_id + '/accept', 'Дружба подтверждена')} className="text-xs bg-green-600 text-white px-3 py-1.5 rounded hover:bg-green-700">Подтвердить</button>
                  <button onClick={() => act('/friends/' + r.link_id + '/decline', 'Заявка отклонена')} className="text-xs bg-gray-100 border border-gray-200 px-3 py-1.5 rounded hover:bg-gray-200">Отклонить</button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="bg-white border border-gray-200 rounded-lg p-5">
        <h2 className="font-bold text-gray-800 mb-3">Мои друзья ({friends.length})</h2>
        {friends.length === 0 ? (
          <p className="text-sm text-gray-500">Друзей пока нет. Найдите пользователя по id выше или пригласите по коду на странице «Приглашения» — приглашённый сразу становится другом.</p>
        ) : (
          <div className="space-y-2">
            {friends.map((f) => (
              <div key={f.friend_id} className="flex flex-wrap items-center justify-between gap-2 bg-gray-50 border border-gray-200 rounded p-3">
                <div>
                  <span className="font-medium text-gray-800">{f.username}</span>
                  <span className="text-xs text-gray-400 ml-2">id {f.friend_id} · ⭐ {f.current_season_rating}</span>
                  <div className="text-xs text-gray-500">Видит от меня: {LEVELS[f.my_access_level] || f.my_access_level} · я вижу от него: {LEVELS[f.their_access_level] || f.their_access_level}</div>
                </div>
                <div className="flex items-center gap-2">
                  <Shield className="w-4 h-4 text-gray-400" />
                  <select value={f.my_access_level} onChange={(e) => setLevel(f.friend_id, e.target.value)} data-testid={'access-' + f.friend_id}
                    className="text-sm border border-gray-300 rounded px-2 py-1.5 bg-white">
                    <option value={1}>1 — только рейтинг</option>
                    <option value={2}>2 — +профиль</option>
                    <option value={3}>3 — +личные задачи</option>
                  </select>
                  <button onClick={() => removeFriend(f.friend_id)} className="text-xs bg-red-50 border border-red-200 text-red-600 px-3 py-1.5 rounded hover:bg-red-100">Убрать</button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
