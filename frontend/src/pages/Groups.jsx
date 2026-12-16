import { useState, useEffect } from 'react'
import { Link } from 'react-router-dom'
import API from '../services/api'
import { useAuth } from '../context/AuthContext'
import { UsersRound, Plus, Trash2 } from 'lucide-react'

export default function Groups() {
  const { user } = useAuth()
  const [groups, setGroups] = useState([])
  const [friends, setFriends] = useState([])
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const [loading, setLoading] = useState(true)
  const [addSelections, setAddSelections] = useState({})

  useEffect(() => { load() }, [])

  async function load() {
    setLoading(true)
    try {
      const [g, f] = await Promise.all([API.get('/groups/'), API.get('/friends/').catch(() => ({ data: [] }))])
      setGroups(g.data || [])
      setFriends(f.data || [])
    } catch (e) { setError('Не удалось загрузить группы') } finally { setLoading(false) }
  }

  async function createGroup() {
    setError(''); setSuccess('')
    if (!name.trim()) { setError('Название группы обязательно'); return }
    try {
      await API.post('/groups/', { name: name.trim(), description: description.trim() || null })
      setName(''); setDescription('')
      setSuccess('Группа создана')
      load()
    } catch (e) { setError(e.response?.data?.detail || 'Не удалось создать группу') }
  }

  async function addMember(gid) {
    setError(''); setSuccess('')
    const uid = addSelections[gid]
    if (!uid) { setError('Выберите друга для добавления'); return }
    try {
      await API.post('/groups/' + gid + '/members', { user_id: Number(uid) })
      setSuccess('Участник добавлен')
      load()
    } catch (e) { setError(e.response?.data?.detail || 'Не удалось добавить') }
  }

  async function removeMember(gid, uid, username) {
    if (!window.confirm('Убрать ' + username + ' из группы?')) return
    try { await API.delete('/groups/' + gid + '/members/' + uid); load() }
    catch (e) { setError(e.response?.data?.detail || 'Ошибка') }
  }

  if (loading) return (
    <div className="flex items-center justify-center min-h-[400px]">
      <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600" />
    </div>
  )

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-gray-800 flex items-center gap-2"><UsersRound className="w-6 h-6 text-purple-600" /> Группы</h1>
        <p className="text-gray-600 text-sm mt-1">Группа — объединение друзей. Задачи группы видят только её участники и помечаются группой; один человек может быть в нескольких группах, задачи разных групп не смешиваются.</p>
      </div>
      {error && <div className="p-3 bg-red-50 border border-red-200 rounded text-red-700 text-sm">{error}</div>}
      {success && <div className="p-3 bg-green-50 border border-green-200 rounded text-green-700 text-sm">{success}</div>}

      <div className="bg-white border border-gray-200 rounded-lg p-5">
        <h2 className="font-bold text-gray-800 mb-3">Создать группу</h2>
        <div className="flex flex-col md:flex-row gap-2">
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Название группы" className="flex-1 px-3 py-2 border border-gray-300 rounded-md" data-testid="group-name-input" />
          <input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Описание (необязательно)" className="flex-1 px-3 py-2 border border-gray-300 rounded-md" />
          <button onClick={createGroup} className="bg-purple-600 text-white px-4 py-2 rounded hover:bg-purple-700 text-sm font-medium flex items-center gap-1 justify-center"><Plus className="w-4 h-4" /> Создать</button>
        </div>
      </div>

      <div className="space-y-4">
        {groups.length === 0 && <p className="text-sm text-gray-500 bg-white border border-gray-200 rounded-lg p-5">Групп пока нет. Создайте первую: потом можно будет создавать групповые и командные задачи, а также живую проверку внутри группы.</p>}
        {groups.map((g) => (
          <div key={g.id} className="bg-white border border-gray-200 rounded-lg p-5">
            <div className="flex flex-wrap justify-between gap-2 mb-2">
              <div>
                <span className="font-bold text-gray-800">{g.name}</span>
                {g.description && <span className="text-sm text-gray-500 ml-2">{g.description}</span>}
              </div>
              <span className="text-xs text-gray-500">участников: {g.members_count} · задач группы: {g.tasks_count}</span>
            </div>
            <div className="flex flex-wrap gap-1.5 mb-3">
              {g.members.map((m) => (
                <span key={m.id} className="inline-flex items-center gap-1 text-xs bg-purple-50 border border-purple-200 text-purple-800 rounded-full px-2.5 py-1">
                  {m.username}{m.role === 'owner' ? ' 👑' : ''}
                  {(g.my_role === 'owner' || m.id === user?.id) && (
                    <button onClick={() => removeMember(g.id, m.id, m.username)} title="Убрать из группы" className="text-purple-400 hover:text-red-600"><Trash2 className="w-3 h-3" /></button>
                  )}
                </span>
              ))}
            </div>
            <div className="flex flex-wrap gap-2 items-center">
              <select value={addSelections[g.id] || ''} onChange={(e) => setAddSelections({ ...addSelections, [g.id]: e.target.value })}
                className="text-sm border border-gray-300 rounded px-2 py-1.5 bg-white" data-testid={'group-add-' + g.id}>
                <option value="">Друг для добавления…</option>
                {friends.filter((f) => !g.members.some((m) => m.id === f.friend_id)).map((f) => (
                  <option key={f.friend_id} value={f.friend_id}>{f.username} (id {f.friend_id})</option>
                ))}
              </select>
              <button onClick={() => addMember(g.id)} className="text-sm bg-purple-600 text-white px-3 py-1.5 rounded hover:bg-purple-700">Добавить друга</button>
              <Link to="/tasks/create" className="text-sm text-blue-600 hover:underline">Создать задачу группы →</Link>
            </div>
            {friends.length === 0 && <p className="text-xs text-gray-400 mt-2">В группу можно добавлять только друзей — сначала добавьте друзей на странице «Друзья».</p>}
          </div>
        ))}
      </div>
    </div>
  )
}
