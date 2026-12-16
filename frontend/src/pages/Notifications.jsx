import { useState, useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import API from '../services/api'
import { Bell, CheckCheck, ArrowRight } from 'lucide-react'

const TYPE_LABELS = {
  new_task: 'Новая задача',
  task_approved: 'Одобрение задачи',
  task_approved_all: 'Задача доступна',
  new_submission: 'Новая сдача',
  check_done: 'Проверка завершена',
  check_failed: 'Ошибка проверки',
  defense_ready: 'Защита готова',
  purchase: 'Покупка',
  box_opened: 'Открытие коробки',
  item_used: 'Предмет использован',
  rating_exchange: 'Обмен рейтинга',
  currency_bought: 'Реальная валюта',
  redemption_confirmed: 'Списание валюты',
  season_proposed: 'Предложение сезона',
  season_vote: 'Голос за сезон',
  season_started: 'Новый сезон',
  friend_joined: 'Новый друг',
}

export default function Notifications() {
  const [items, setItems] = useState([])
  const [loading, setLoading] = useState(true)
  const navigate = useNavigate()

  useEffect(() => {
    load()
  }, [])

  async function load() {
    try {
      const res = await API.get('/notifications/')
      setItems(res.data)
    } catch (e) {
      console.error(e)
    } finally {
      setLoading(false)
    }
  }

  async function openNotification(n) {
    if (!n.is_read) {
      try {
        await API.post('/notifications/' + n.id + '/read')
      } catch (e) { /* не блокируем переход */ }
      setItems((prev) => prev.map((x) => (x.id === n.id ? { ...x, is_read: true } : x)))
      window.dispatchEvent(new Event('notifications-read'))
    }
    if (n.link) navigate(n.link)
  }

  async function markAllRead() {
    try {
      await API.post('/notifications/read-all')
      setItems((prev) => prev.map((x) => ({ ...x, is_read: true })))
      window.dispatchEvent(new Event('notifications-read'))
    } catch (e) {
      console.error(e)
    }
  }

  if (loading) return (
    <div className="flex items-center justify-center min-h-[400px]">
      <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600" />
    </div>
  )

  const unread = items.filter((i) => !i.is_read).length

  return (
    <div className="max-w-3xl mx-auto">
      <div className="flex justify-between items-center mb-6">
        <h1 className="text-2xl font-bold text-gray-800 flex items-center gap-2">
          <Bell className="w-6 h-6 text-blue-600" /> Уведомления
          {unread > 0 && <span className="text-xs bg-red-500 text-white rounded-full px-2 py-0.5 font-bold">{unread} новых</span>}
        </h1>
        {unread > 0 && (
          <button
            onClick={markAllRead}
            className="text-sm bg-gray-100 text-gray-700 px-3 py-2 rounded-md hover:bg-gray-200 border border-gray-200 flex items-center gap-1"
          >
            <CheckCheck className="w-4 h-4" /> Отметить все как прочитанные
          </button>
        )}
      </div>

      {items.length === 0 ? (
        <p className="text-gray-500 bg-white border border-gray-200 rounded-lg p-8 text-center">Уведомлений пока нет</p>
      ) : (
        <div className="space-y-2">
          {items.map((n) => (
            <button
              key={n.id}
              onClick={() => openNotification(n)}
              className={'w-full text-left border rounded-lg px-4 py-3 transition hover:shadow-md flex items-start justify-between gap-3 ' + (n.is_read ? 'bg-white border-gray-200' : 'bg-blue-50 border-blue-200')}
            >
              <span className="min-w-0">
                <span className="block font-medium text-gray-800">
                  {!n.is_read && <span className="inline-block w-2 h-2 rounded-full bg-blue-600 mr-2" />}
                  {n.title}
                </span>
                {n.body && <span className="block text-sm text-gray-600 mt-0.5">{n.body}</span>}
                <span className="block text-xs text-gray-400 mt-1">
                  {TYPE_LABELS[n.type] || n.type} · {n.created_at ? new Date(n.created_at).toLocaleString('ru-RU') : ''}
                </span>
              </span>
              <ArrowRight className="w-4 h-4 text-gray-400 shrink-0 mt-1" />
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
