import { useState, useEffect, useCallback } from 'react'
import API from '../services/api'
import { Settings as SettingsIcon, AlertCircle, CheckCircle, Plus, BookOpen, Compass, Trash2 } from 'lucide-react'
import { TelegramLogin } from '../components/TelegramLogin'
import TelegramDigest from '../components/TelegramDigest'
import GoogleConnect from '../components/GoogleConnect'
import ItmoConnection from '../components/ItmoConnection'

export default function Settings() {
  const [telegramVersion, setTelegramVersion] = useState(0)
  const refreshDigest = useCallback(() => setTelegramVersion(value => value + 1), [])
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const [subjects, setSubjects] = useState([])
  const [directions, setDirections] = useState([])
  const [newSubject, setNewSubject] = useState({ name: '', description: '', color: 'blue' })
  const [newDirection, setNewDirection] = useState({ name: '', description: '' })

  useEffect(() => {
    loadRefs()
  }, [])

  async function loadRefs() {
    try {
      const [subjectsRes, directionsRes] = await Promise.all([
        API.get('/subjects/'),
        API.get('/subjects/directions'),
      ])
      setSubjects(subjectsRes.data)
      setDirections(directionsRes.data)
    } catch (e) {
      console.error('Не удалось загрузить справочники:', e)
      setError('Не удалось загрузить справочники')
    }
  }

  async function createSubject(e) {
    e.preventDefault()
    setError('')
    setSuccess('')
    try {
      await API.post('/subjects/', newSubject)
      setNewSubject({ name: '', description: '', color: 'blue' })
      setSuccess('Предмет создан')
      loadRefs()
    } catch (err) {
      setError(err.response?.data?.detail || 'Не удалось создать предмет')
    }
  }

  async function createDirection(e) {
    e.preventDefault()
    setError('')
    setSuccess('')
    try {
      await API.post('/subjects/directions', newDirection)
      setNewDirection({ name: '', description: '' })
      setSuccess('Направление создано')
      loadRefs()
    } catch (err) {
      setError(err.response?.data?.detail || 'Не удалось создать направление')
    }
  }

  async function deleteSubject(s) {
    if (!window.confirm('Удалить предмет «' + s.name + '»? Задачи с этим предметом останутся, но без предмета.')) return
    setError('')
    try {
      await API.delete('/subjects/' + s.id)
      setSuccess('Предмет удалён')
      loadRefs()
    } catch (err) {
      setError(err.response?.data?.detail || 'Не удалось удалить предмет')
    }
  }

  async function deleteDirection(d) {
    if (!window.confirm('Удалить направление «' + d.name + '»? Задачи с этим направлением останутся, но без направления.')) return
    setError('')
    try {
      await API.delete('/subjects/directions/' + d.id)
      setSuccess('Направление удалено')
      loadRefs()
    } catch (err) {
      setError(err.response?.data?.detail || 'Не удалось удалить направление')
    }
  }

  const inputClass = 'w-full px-3 py-2 border border-gray-300 rounded-md text-sm'

  return (
    <div className="max-w-4xl mx-auto">
      <div className="mb-6">
        <h1 className="text-2xl font-bold text-gray-800 flex items-center gap-2">
          <SettingsIcon className="w-5 h-5 text-blue-600" /> Настройки
        </h1>
        <p className="text-sm text-gray-500 mt-1">Подключения аккаунта и общие учебные справочники.</p>
      </div>

      {error && <div className="mb-4 p-3 bg-red-50 border border-red-200 rounded text-red-700 text-sm flex items-center gap-2"><AlertCircle className="w-4 h-4 shrink-0" />{error}</div>}
      {success && <div className="mb-4 p-3 bg-green-50 border border-green-200 rounded text-green-700 text-sm flex items-center gap-2"><CheckCircle className="w-4 h-4 shrink-0" />{success}</div>}

      <details open className="mb-4 rounded-lg border bg-white p-4">
        <summary className="cursor-pointer font-semibold">Аккаунт и интеграции</summary>
        <div className="mt-3 space-y-3">
          <TelegramLogin mode="link" onLinkChange={refreshDigest} />
          <TelegramDigest refreshKey={telegramVersion} />
          <GoogleConnect />
          <ItmoConnection />
        </div>
      </details>
      <details className="rounded-lg border bg-white p-4">
        <summary className="cursor-pointer font-semibold">Учебные справочники</summary>
        <p className="mb-3 mt-2 text-sm text-gray-500">Предметы и направления общие для всех пользователей и используются при создании задач.</p>
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white border border-gray-200 rounded-lg p-5">
          <h2 className="text-lg font-bold text-gray-800 mb-3 flex items-center gap-2">
            <BookOpen className="w-5 h-5 text-blue-600" /> Предметы
          </h2>
          <div className="space-y-1 mb-4">
            {subjects.length === 0 ? (
              <span className="text-sm text-gray-500">Предметов пока нет</span>
            ) : subjects.map((s) => (
              <div key={s.id} className="flex justify-between items-center bg-blue-50 border border-blue-100 rounded px-3 py-1.5">
                <span className="text-sm text-blue-800">{s.name}{s.description ? ' — ' + s.description : ''}</span>
                <button
                  onClick={() => deleteSubject(s)}
                  title="Удалить предмет"
                  className="text-red-500 hover:text-red-700 ml-2 shrink-0"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            ))}
          </div>
          <form onSubmit={createSubject} className="space-y-2">
            <input
              required
              placeholder="Новый предмет"
              className={inputClass}
              value={newSubject.name}
              onChange={(e) => setNewSubject({ ...newSubject, name: e.target.value })}
            />
            <input
              placeholder="Описание (необязательно)"
              className={inputClass}
              value={newSubject.description}
              onChange={(e) => setNewSubject({ ...newSubject, description: e.target.value })}
            />
            <button type="submit" className="text-sm bg-blue-600 text-white px-3 py-2 rounded hover:bg-blue-700 flex items-center gap-1">
              <Plus className="w-4 h-4" /> Создать предмет
            </button>
          </form>
        </div>

        <div className="bg-white border border-gray-200 rounded-lg p-5">
          <h2 className="text-lg font-bold text-gray-800 mb-3 flex items-center gap-2">
            <Compass className="w-5 h-5 text-green-600" /> Направления
          </h2>
          <div className="space-y-1 mb-4">
            {directions.length === 0 ? (
              <span className="text-sm text-gray-500">Направлений пока нет</span>
            ) : directions.map((d) => (
              <div key={d.id} className="flex justify-between items-center bg-green-50 border border-green-100 rounded px-3 py-1.5">
                <span className="text-sm text-green-800">{d.name}{d.description ? ' — ' + d.description : ''}</span>
                <button
                  onClick={() => deleteDirection(d)}
                  title="Удалить направление"
                  className="text-red-500 hover:text-red-700 ml-2 shrink-0"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            ))}
          </div>
          <form onSubmit={createDirection} className="space-y-2">
            <input
              required
              placeholder="Новое направление"
              className={inputClass}
              value={newDirection.name}
              onChange={(e) => setNewDirection({ ...newDirection, name: e.target.value })}
            />
            <input
              placeholder="Описание (необязательно)"
              className={inputClass}
              value={newDirection.description}
              onChange={(e) => setNewDirection({ ...newDirection, description: e.target.value })}
            />
            <button type="submit" className="text-sm bg-green-600 text-white px-3 py-2 rounded hover:bg-green-700 flex items-center gap-1">
              <Plus className="w-4 h-4" /> Создать направление
            </button>
          </form>
        </div>
      </div>
      </details>
    </div>
  )
}
