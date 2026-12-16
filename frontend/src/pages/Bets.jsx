import { useState, useEffect } from 'react'
import { Link } from 'react-router-dom'
import API from '../services/api'
import { useAuth } from '../context/AuthContext'
import { Swords, Trophy } from 'lucide-react'

const TYPES = {
  race: 'Кто раньше зачтётся',
  quality: 'Кто лучше (выше балл)',
  combo: 'Комбо: качество, при равенстве — раньше',
  challenge: 'Вызов: «не сделает до срока»',
}

export default function Bets() {
  const { user, refreshUser } = useAuth()
  const [bets, setBets] = useState([])
  const [tasks, setTasks] = useState([])
  const [friends, setFriends] = useState([])
  const [form, setForm] = useState({ opponent_id: '', task_id: '', bet_type: 'race', amount: 100, deadline: '' })
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const [loading, setLoading] = useState(true)

  useEffect(() => { load() }, [])

  async function load() {
    setLoading(true)
    try {
      const [b, t, f] = await Promise.all([
        API.get('/bets/'),
        API.get('/tasks/').catch(() => ({ data: [] })),
        API.get('/friends/').catch(() => ({ data: [] })),
      ])
      setBets(b.data || [])
      setTasks(t.data || [])
      setFriends(f.data || [])
    } catch (e) { setError('Не удалось загрузить пари') } finally { setLoading(false) }
  }

  async function createBet() {
    setError(''); setSuccess('')
    if (!form.opponent_id || !form.task_id) { setError('Выберите соперника и задачу'); return }
    try {
      await API.post('/bets/', {
        opponent_id: Number(form.opponent_id), task_id: Number(form.task_id),
        bet_type: form.bet_type, amount: Number(form.amount),
        deadline: form.bet_type === 'challenge' && form.deadline ? form.deadline : null,
      })
      setSuccess('Вызов отправлен: ваша ставка заморожена до ответа соперника')
      await refreshUser()
      load()
    } catch (e) { setError(e.response?.data?.detail || 'Не удалось создать пари') }
  }

  async function act(id, action) {
    setError(''); setSuccess('')
    try {
      await API.post('/bets/' + id + '/' + action)
      setSuccess('Выполнено: ' + action)
      await refreshUser()
      load()
    } catch (e) { setError(e.response?.data?.detail || 'Ошибка') }
  }

  if (loading) return (
    <div className="flex items-center justify-center min-h-[400px]">
      <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600" />
    </div>
  )

  const incoming = bets.filter((b) => b.status === 'pending' && b.opponent_id === user?.id)
  const outgoing = bets.filter((b) => b.status === 'pending' && b.challenger_id === user?.id)
  const active = bets.filter((b) => b.status === 'active')
  const history = bets.filter((b) => ['resolved', 'refunded', 'declined', 'cancelled'].includes(b.status))

  function BetCard(b, actions) {
    const iWon = b.winner_id && b.winner_id === user?.id
    return (
      <div key={b.id} className={'bg-white border rounded-lg p-4 ' + (iWon ? 'border-yellow-300 bg-yellow-50' : 'border-gray-200')}>
        <div className="flex flex-wrap justify-between gap-2">
          <div className="font-medium text-gray-800">
            {b.challenger_username} vs {b.opponent_username} · <span className="text-amber-700 font-bold">{b.amount} монет</span> каждый
          </div>
          <span className="text-xs bg-gray-100 border border-gray-200 rounded-full px-2 py-0.5">{b.status}{b.winner_id ? '' : ''}</span>
        </div>
        <div className="text-sm text-gray-600 mt-1">
          {TYPES[b.bet_type] || b.bet_type} · задача <Link to={'/tasks/' + b.task_id} className="text-blue-600 hover:underline">{b.task_title || ('#' + b.task_id)}</Link>
          {b.bet_type === 'challenge' && b.deadline ? <> · срок: {new Date(b.deadline).toLocaleString('ru-RU')}</> : null}
          {b.expires_at && b.status === 'active' ? <> · до: {new Date(b.expires_at).toLocaleString('ru-RU')}</> : null}
        </div>
        {b.result_note && <div className="text-sm text-gray-700 mt-1 flex items-center gap-1"><Trophy className="w-4 h-4 text-yellow-600" /> {b.result_note}{b.winner_id ? ` — победитель: ${b.winner_id === b.challenger_id ? b.challenger_username : b.opponent_username}` : ''}</div>}
        {actions && (
          <div className="flex gap-2 mt-3">
            {actions}
          </div>
        )}
      </div>
    )
  }

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-gray-800 flex items-center gap-2"><Swords className="w-6 h-6 text-red-600" /> Пари</h1>
        <p className="text-gray-600 text-sm mt-1">Пари только между двумя людьми и только монетами: ставки замораживаются на сервере, победитель получает банк. Гонка — кто раньше получит зачёт; качество — у кого выше итоговый рейтинг; комбо — качество, при равенстве раньше; вызов — «не сделает задачу до срока».</p>
      </div>
      {error && <div className="p-3 bg-red-50 border border-red-200 rounded text-red-700 text-sm">{error}</div>}
      {success && <div className="p-3 bg-green-50 border border-green-200 rounded text-green-700 text-sm">{success}</div>}

      <div className="bg-white border border-gray-200 rounded-lg p-5">
        <h2 className="font-bold text-gray-800 mb-3">Новый вызов</h2>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Соперник (друзья из списка)</label>
            <select data-testid="bet-opponent" value={form.opponent_id} onChange={(e) => setForm({ ...form, opponent_id: e.target.value })} className="w-full px-3 py-2 border border-gray-300 rounded-md bg-white">
              <option value="">Выберите соперника…</option>
              {friends.map((f) => <option key={f.friend_id} value={f.friend_id}>{f.username} (id {f.friend_id})</option>)}
            </select>
            {friends.length === 0 && <p className="text-xs text-gray-400 mt-1">Сначала добавьте друзей на странице «Друзья» (поиск по id).</p>}
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Задача</label>
            <select data-testid="bet-task" value={form.task_id} onChange={(e) => setForm({ ...form, task_id: e.target.value })} className="w-full px-3 py-2 border border-gray-300 rounded-md bg-white">
              <option value="">Выберите задачу…</option>
              {tasks.map((t) => <option key={t.id} value={t.id}>{t.title}</option>)}
            </select>
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Тип пари</label>
            <select data-testid="bet-type" value={form.bet_type} onChange={(e) => setForm({ ...form, bet_type: e.target.value })} className="w-full px-3 py-2 border border-gray-300 rounded-md bg-white">
              {Object.entries(TYPES).map(([v, label]) => <option key={v} value={v}>{label}</option>)}
            </select>
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Ставка каждого, монет</label>
            <input type="number" min="1" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} className="w-full px-3 py-2 border border-gray-300 rounded-md" data-testid="bet-amount" />
          </div>
          {form.bet_type === 'challenge' && (
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Срок вызова «не сделает до»</label>
              <input type="datetime-local" step="1800" value={form.deadline} onChange={(e) => setForm({ ...form, deadline: e.target.value })} className="w-full px-3 py-2 border border-gray-300 rounded-md" data-testid="bet-deadline" />
            </div>
          )}
        </div>
        <button onClick={createBet} className="mt-4 bg-red-600 text-white px-5 py-2 rounded hover:bg-red-700 text-sm font-medium">Отправить вызов и заморозить ставку</button>
      </div>

      {incoming.length > 0 && (
        <div className="space-y-3">
          <h2 className="font-bold text-gray-800">Входящие вызовы</h2>
          {incoming.map((b) => BetCard(b, <>
            <button onClick={() => act(b.id, 'accept')} className="text-sm bg-green-600 text-white px-3 py-1.5 rounded hover:bg-green-700">Принять и поставить {b.amount}</button>
            <button onClick={() => act(b.id, 'decline')} className="text-sm bg-gray-100 border border-gray-200 px-3 py-1.5 rounded hover:bg-gray-200">Отклонить</button>
          </>))}
        </div>
      )}
      {outgoing.length > 0 && (
        <div className="space-y-3">
          <h2 className="font-bold text-gray-800">Мои исходящие вызовы</h2>
          {outgoing.map((b) => BetCard(b, <>
            <button onClick={() => act(b.id, 'cancel')} className="text-sm bg-gray-100 border border-gray-200 px-3 py-1.5 rounded hover:bg-gray-200">Отменить (вернуть ставку)</button>
          </>))}
        </div>
      )}
      {active.length > 0 && (
        <div className="space-y-3">
          <h2 className="font-bold text-gray-800">Активные пари</h2>
          {active.map((b) => BetCard(b, null))}
        </div>
      )}
      {history.length > 0 && (
        <div className="space-y-3">
          <h2 className="font-bold text-gray-800">История</h2>
          {history.map((b) => BetCard(b, null))}
        </div>
      )}
      {bets.length === 0 && <p className="text-sm text-gray-500 bg-white border border-gray-200 rounded-lg p-5">Пари пока нет. Выберите друга и задачу выше — например, вызов «не сделает задачу X до завтра 23:00».</p>}
    </div>
  )
}
