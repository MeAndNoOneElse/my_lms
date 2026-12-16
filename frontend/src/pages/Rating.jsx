import { useState, useEffect } from 'react'
import { Link } from 'react-router-dom'
import API from '../services/api'
import { Loader2 } from 'lucide-react'

const PERIODS = [
  { value: 'week', label: 'Неделя' },
  { value: 'month', label: 'Месяц' },
  { value: 'season', label: 'Сезон' },
  { value: 'all', label: 'Всё время' },
]

function placeBadge(place) {
  if (place === 1) return { emoji: '🥇', cls: 'bg-yellow-100 border-yellow-200' }
  if (place === 2) return { emoji: '🥈', cls: 'bg-gray-100 border-gray-200' }
  if (place === 3) return { emoji: '🥉', cls: 'bg-orange-50 border-orange-200' }
  return { emoji: '', cls: 'bg-white border-gray-100' }
}

export default function Rating() {
  const [period, setPeriod] = useState('season')
  const [rating, setRating] = useState([])
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    loadRating(period)
  }, [period])

  async function loadRating(p) {
    setLoading(true)
    try {
      const res = await API.get('/rating/', { params: { period: p } })
      setRating(res.data)
    } catch (e) {
      console.error(e)
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="max-w-5xl mx-auto">
      <div className="flex justify-between items-center mb-6 flex-wrap gap-3">
        <h1 className="text-2xl font-bold text-gray-800">Рейтинг</h1>
        <div className="flex gap-2">
          {PERIODS.map((p) => (
            <button
              key={p.value}
              onClick={() => setPeriod(p.value)}
              className={'px-3 py-1 rounded-md text-xs font-medium transition ' + (period === p.value ? 'bg-blue-600 text-white' : 'bg-gray-100 text-gray-600 hover:bg-gray-200')}
            >
              {p.label}
            </button>
          ))}
        </div>
      </div>

      <div className="bg-white border border-gray-200 rounded-lg overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full min-w-full text-left">
            <thead className="bg-gray-50">
              <tr>
                <th className="px-4 py-3 text-xs font-medium text-gray-500 w-14">Место</th>
                <th className="px-4 py-3 text-xs font-medium text-gray-500">Участник</th>
                <th className="px-4 py-3 text-xs font-medium text-gray-500 text-right">Рейтинг</th>
                <th className="px-4 py-3 text-xs font-medium text-gray-500 text-right">Сдач</th>
                <th className="px-4 py-3 text-xs font-medium text-gray-500 text-right">Лучшая сдача</th>
                <th className="px-4 py-3 text-xs font-medium text-gray-500">Топ-предмет</th>
                <th className="px-4 py-3 text-xs font-medium text-gray-500 text-center">Стрик</th>
                <th className="px-4 py-3 text-xs font-medium text-gray-500 text-right">Монеты</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-200">
              {loading ? (
                <tr>
                  <td colSpan="8" className="px-4 py-8 text-center text-gray-500">
                    <Loader2 className="w-6 h-6 animate-spin mx-auto text-blue-600" />
                  </td>
                </tr>
              ) : rating.length === 0 ? (
                <tr>
                  <td colSpan="8" className="px-4 py-8 text-center text-gray-500">
                    Нет данных для отображения
                  </td>
                </tr>
              ) : (
                rating.map((entry) => {
                  const badge = placeBadge(entry.place)
                  return (
                    <tr key={entry.username} className={'transition border-b ' + badge.cls + ' hover:brightness-95'}>
                      <td className="px-4 py-3 font-mono font-bold text-gray-700">
                        {badge.emoji ? badge.emoji + ' ' : ''}{entry.place}
                      </td>
                      <td className="px-4 py-3 font-medium">
                        {entry.user_id ? (
                          <Link to={'/profile/' + entry.user_id} className="text-blue-700 hover:underline">{entry.username}</Link>
                        ) : entry.username}
                      </td>
                      <td className="px-4 py-3 font-bold text-right text-blue-700">{entry.rating}</td>
                      <td className="px-4 py-3 text-right text-gray-600">{entry.submissions_count ?? '—'}</td>
                      <td className="px-4 py-3 text-right text-gray-600">{entry.best_score ?? '—'}</td>
                      <td className="px-4 py-3 text-gray-600">
                        {entry.top_subject_name ? (
                          <span>{entry.top_subject_name} <span className="text-gray-400">({entry.top_subject_rating})</span></span>
                        ) : '—'}
                      </td>
                      <td className="px-4 py-3 text-center text-gray-600">{entry.streak ? '🔥 ' + entry.streak : '—'}</td>
                      <td className="px-4 py-3 text-right text-gray-600">🪙 {entry.coins ?? 0}</td>
                    </tr>
                  )
                })
              )}
            </tbody>
          </table>
        </div>
        <div className="px-4 py-2 text-xs text-gray-500 bg-gray-50 border-t border-gray-200">
          Всего участников: {rating.length} · рейтинг — сумма итоговых рейтингов за проверенные задачи периода
        </div>
      </div>
    </div>
  )
}
