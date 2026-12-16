import { useState, useEffect } from 'react'
import API from '../services/api'
import { useAuth } from '../context/AuthContext'
import { ClipboardList, Gift, CheckCircle } from 'lucide-react'

export default function Quests() {
  const { refreshUser } = useAuth()
  const [quests, setQuests] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')

  useEffect(() => { load() }, [])

  async function load() {
    try {
      const res = await API.get('/quests/weekly')
      setQuests(res.data || [])
    } catch (e) { setError('Не удалось загрузить квесты недели') } finally { setLoading(false) }
  }

  async function claim(code) {
    setError(''); setSuccess('')
    try {
      const res = await API.post('/quests/weekly/' + code + '/claim')
      setSuccess(res.data.message || 'Награда получена')
      await refreshUser()
      load()
    } catch (e) { setError(e.response?.data?.detail || 'Не удалось забрать награду') }
  }

  if (loading) return (
    <div className="flex items-center justify-center min-h-[400px]">
      <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600" />
    </div>
  )

  return (
    <div className="max-w-4xl mx-auto">
      <div className="mb-6">
        <h1 className="text-2xl font-bold text-gray-800 flex items-center gap-2"><ClipboardList className="w-6 h-6 text-amber-600" /> Задания недели</h1>
        <p className="text-gray-600 text-sm mt-1">Каждую неделю система выдаёт три простых задания одинаковых для всех участников. Выполняйте в обычном режиме работы — прогресс считается сам, награда забирается кнопкой.</p>
      </div>
      {error && <div className="mb-4 p-3 bg-red-50 border border-red-200 rounded text-red-700 text-sm">{error}</div>}
      {success && <div className="mb-4 p-3 bg-green-50 border border-green-200 rounded text-green-700 text-sm">{success}</div>}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {quests.map((q) => (
          <div key={q.code} className={'bg-white border rounded-lg p-5 ' + (q.claimed ? 'border-green-300 bg-green-50' : q.completed ? 'border-yellow-300 bg-yellow-50' : 'border-gray-200')}>
            <div className="text-3xl mb-2">{q.icon || '🎯'}</div>
            <div className="font-bold text-gray-800">{q.title}</div>
            <p className="text-sm text-gray-600 mt-1 mb-3">{q.description}</p>
            <div className="flex justify-between text-xs text-gray-500 mb-1">
              <span>Прогресс</span><span className="font-medium text-gray-700">{q.current} / {q.target} · {q.percent}%</span>
            </div>
            <div className="w-full h-2.5 bg-gray-200 rounded-full overflow-hidden mb-3">
              <div className={'h-full rounded-full ' + (q.completed ? 'bg-yellow-400' : 'bg-blue-500')} style={{ width: Math.min(100, q.percent) + '%' }} />
            </div>
            <div className="flex items-center justify-between">
              <span className="text-sm font-medium text-amber-700 flex items-center gap-1"><Gift className="w-4 h-4" /> +{q.reward_coins} монет</span>
              {q.claimed ? (
                <span className="text-xs text-green-600 font-medium flex items-center gap-1"><CheckCircle className="w-4 h-4" /> Получено</span>
              ) : q.completed ? (
                <button onClick={() => claim(q.code)} className="text-sm bg-amber-500 text-white px-3 py-1.5 rounded hover:bg-amber-600 font-medium">Забрать награду</button>
              ) : (
                <span className="text-xs text-gray-400">В процессе</span>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
