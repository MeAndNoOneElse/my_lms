import { useState, useEffect } from 'react'
import { useParams, useNavigate } from 'react-router-dom'
import API from '../services/api'
import { Clock, AlertCircle, CheckCircle, List } from 'lucide-react'

export default function DeadlineExtension() {
  const [tasks, setTasks] = useState([])
  const [loading, setLoading] = useState(true)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')

  useEffect(() => {
    loadTasks()
  }, [])

  async function loadTasks() {
    try {
      const res = await API.get('/tasks/')
      setTasks(res.data.filter((t) => !t.is_locked))
    } catch (e) {
      setError('Не удалось загрузить задачи')
    } finally {
      setLoading(false)
    }
  }

  async function extend(taskId) {
    setMessage('')
    setError('')
    try {
      const res = await API.post(`/tasks/${taskId}/extend-deadline`, { task_id: taskId })
      setMessage(`Дедлайн перенесён! Стоимость: ${res.data.cost} монет, новый срок: ${new Date(res.data.new_deadline).toLocaleDateString()}`)
      loadTasks()
    } catch (err) {
      setError(err.response?.data?.detail || 'Ошибка переноса дедлайна')
    }
  }

  if (loading) return (
    <div className="flex items-center justify-center min-h-[400px]">
      <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600" />
    </div>
  )

  return (
    <div className="max-w-4xl mx-auto">
      <div className="mb-6 flex justify-between items-center">
        <h1 className="text-2xl font-bold text-gray-800 flex items-center gap-2">
          <Clock className="w-5 h-5 text-blue-600" /> Перенос дедлайна
        </h1>
      </div>

      {message && (
        <div className="mb-4 p-3 bg-green-50 border border-green-200 rounded text-green-700 text-sm">
          {message}
        </div>
      )}
      {error && (
        <div className="mb-4 p-3 bg-red-50 border border-red-200 rounded text-red-700 text-sm">
          {error}
        </div>
      )}

      <div className="bg-white border border-gray-200 rounded-lg overflow-hidden">
        <div className="px-6 py-4 border-b border-gray-200">
          <h2 className="text-lg font-bold text-gray-800 flex items-center gap-2">
            <List className="w-5 h-5" /> Задачи с дедлайном
          </h2>
          <p className="text-sm text-gray-500 mt-1">
            Лимит: 2 переноса в месяц. Каждый следующий перенос стоит в 2 раза больше.
          </p>
        </div>
        <div className="divide-y divide-gray-200">
          {tasks.length === 0 ? (
            <div className="px-6 py-8 text-center text-gray-500">
              Нет доступных задач для переноса дедлайна
            </div>
          ) : (
            tasks.map((task) => (
              <div key={task.id} className="px-6 py-4 flex justify-between items-center">
                <div>
                  <div className="font-medium text-gray-800">{task.title}</div>
                  <div className="text-sm text-gray-500">
                    Дедлайн: {task.deadline ? new Date(task.deadline).toLocaleDateString() : 'не установлен'}
                  </div>
                </div>
                <button
                  onClick={() => extend(task.id)}
                  className="bg-blue-600 text-white px-4 py-2 rounded-md hover:bg-blue-700 transition text-sm"
                >
                  Перенести на 7 дней
                </button>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  )
}
