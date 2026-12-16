import { useEffect, useState, useRef } from 'react'
import { Link } from 'react-router-dom'
import API from '../services/api'
import { FileText, Loader2, ChevronLeft, ChevronRight } from 'lucide-react'

const PAGE_SIZE = 25

const KIND_LABELS = {
  submission_check: 'Проверка сдачи',
  task_creation: 'Создание задачи',
  defense_generate: 'Генерация защиты',
  defense_evaluate: 'Оценка защиты',
}

const KIND_BADGE = {
  submission_check: 'bg-blue-100 text-blue-700',
  task_creation: 'bg-green-100 text-green-700',
  defense_generate: 'bg-indigo-100 text-indigo-700',
  defense_evaluate: 'bg-purple-100 text-purple-700',
}

function parseConstants(log) {
  if (!log.response) return []
  try {
    const parsed = JSON.parse(log.response)
    const chips = []
    if (parsed.D !== undefined) chips.push('D=' + parsed.D)
    if (parsed.K_hard !== undefined) chips.push('K_hard=' + parsed.K_hard)
    if (parsed.S_comp !== undefined) chips.push('S_comp=' + parsed.S_comp)
    if (parsed.K_match !== undefined) chips.push('K_match=' + parsed.K_match)
    if (parsed.AI !== undefined) chips.push('AI=' + parsed.AI)
    if (parsed.results !== undefined && Array.isArray(parsed.results)) {
      chips.push('results=' + parsed.results.map((r) => (r ? '✓' : '✗')).join(','))
    }
    return chips
  } catch (e) {
    return []
  }
}

function logStatus(log) {
  const resp = log.response || ''
  if (!resp || resp.includes('429') || resp.includes('Client error') || resp.includes('Error')) {
    return { label: 'Ошибка', cls: 'bg-red-100 text-red-700' }
  }
  return { label: 'Готово', cls: 'bg-green-100 text-green-700' }
}

export default function Logs() {
  const [logs, setLogs] = useState([])
  const [users, setUsers] = useState([])
  const [kind, setKind] = useState('')
  const [userId, setUserId] = useState('')
  const [query, setQuery] = useState('')
  const [page, setPage] = useState(0)
  const [loading, setLoading] = useState(true)
  const firstRun = useRef(true)

  // Автофильтрация без кнопки: при смене любого фильтра — запрос с небольшой задержкой для поиска
  useEffect(() => {
    const timer = setTimeout(() => {
      loadLogs()
    }, firstRun.current ? 0 : 350)
    firstRun.current = false
    return () => clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind, userId, query, page])

  async function loadLogs() {
    setLoading(true)
    try {
      const params = { limit: PAGE_SIZE, skip: page * PAGE_SIZE }
      if (kind) params.kind = kind
      if (userId) params.user_id = parseInt(userId, 10)
      if (query.trim()) params.q = query.trim()
      const res = await API.get('/logs/', { params })
      setLogs(res.data)
      const map = new Map()
      ;(res.data || []).forEach((l) => {
        if (l.user_id && l.username) map.set(l.user_id, l.username)
      })
      if (map.size > 0) {
        setUsers((prev) => {
          const merged = new Map(prev.map((u) => [u.id, u.username]))
          map.forEach((v, k) => merged.set(k, v))
          return Array.from(merged.entries()).map(([id, username]) => ({ id, username }))
        })
      }
    } catch (e) {
      console.error(e)
    } finally {
      setLoading(false)
    }
  }

  function resetFilters() {
    setKind('')
    setUserId('')
    setQuery('')
    setPage(0)
  }

  function changeFilter(setter, value) {
    setter(value)
    setPage(0)
  }

  return (
    <div className="max-w-7xl mx-auto">
      <div className="mb-6 flex justify-between items-center flex-wrap gap-2">
        <h1 className="text-2xl font-bold text-gray-800 flex items-center gap-2">
          <FileText className="w-5 h-5" /> Логи LLM
        </h1>
        <p className="text-gray-600 text-sm">Все запросы к Nemotron 3.5 Super VL: проверки сдач, создание задач и защита — от всех пользователей</p>
      </div>

      <form onSubmit={(e) => e.preventDefault()} className="bg-white border border-gray-200 rounded-lg p-4 mb-4 flex flex-wrap gap-2 items-end">
        <div>
          <label className="block text-xs font-medium text-gray-600 mb-1">Тип запроса</label>
          <select
            data-testid="log-kind-filter"
            className="px-3 py-2 border border-gray-300 rounded-md text-sm"
            value={kind}
            onChange={(e) => changeFilter(setKind, e.target.value)}
          >
            <option value="">Все типы</option>
            <option value="submission_check">Проверка сдачи</option>
            <option value="task_creation">Создание задачи</option>
            <option value="defense_generate">Генерация защиты</option>
            <option value="defense_evaluate">Оценка защиты</option>
          </select>
        </div>
        <div>
          <label className="block text-xs font-medium text-gray-600 mb-1">Пользователь</label>
          <select
            data-testid="log-user-filter"
            className="px-3 py-2 border border-gray-300 rounded-md text-sm"
            value={userId}
            onChange={(e) => changeFilter(setUserId, e.target.value)}
          >
            <option value="">Все пользователи</option>
            {users.map((u) => <option key={u.id} value={u.id}>{u.username}</option>)}
          </select>
        </div>
        <div className="flex-1 min-w-52">
          <label className="block text-xs font-medium text-gray-600 mb-1">Поиск по промпту / ответу (применяется автоматически)</label>
          <input
            className="w-full px-3 py-2 border border-gray-300 rounded-md text-sm"
            value={query}
            onChange={(e) => changeFilter(setQuery, e.target.value)}
            placeholder="Текст для поиска"
          />
        </div>
        <button type="button" onClick={resetFilters} className="bg-gray-100 text-gray-700 px-4 py-2 rounded-md hover:bg-gray-200 text-sm border border-gray-200">
          Сбросить
        </button>
      </form>

      {loading ? (
        <div className="flex items-center justify-center min-h-[300px]">
          <Loader2 className="w-8 h-8 animate-spin text-blue-600" />
        </div>
      ) : (
        <div className="bg-white border border-gray-200 rounded-lg overflow-hidden shadow-sm">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="bg-gray-50">
                <tr>
                  <th className="px-4 py-3 font-medium text-gray-600">#</th>
                  <th className="px-4 py-3 font-medium text-gray-600">Тип</th>
                  <th className="px-4 py-3 font-medium text-gray-600">Пользователь</th>
                  <th className="px-4 py-3 font-medium text-gray-600">Статус</th>
                  <th className="px-4 py-3 font-medium text-gray-600">Константы ответа LLM</th>
                  <th className="px-4 py-3 font-medium text-gray-600">Модель</th>
                  <th className="px-4 py-3 font-medium text-gray-600">Задача</th>
                  <th className="px-4 py-3 font-medium text-gray-600">Дата</th>
                  <th className="px-4 py-3 font-medium text-gray-600">Промпт и ответ</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-gray-200">
                {logs.length === 0 ? (
                  <tr>
                    <td colSpan="9" className="px-4 py-8 text-center text-gray-500">
                      Логов по выбранным фильтрам нет
                    </td>
                  </tr>
                ) : (
                  logs.map((log) => {
                    const chips = parseConstants(log)
                    const status = logStatus(log)
                    return (
                      <tr key={log.id} className="hover:bg-gray-50 align-top">
                        <td className="px-4 py-3 text-gray-600">{log.id}</td>
                        <td className="px-4 py-3">
                          <span className={'text-xs font-medium px-2 py-1 rounded whitespace-nowrap ' + (KIND_BADGE[log.kind] || 'bg-gray-100 text-gray-700')}>
                            {KIND_LABELS[log.kind] || log.kind || 'Запрос'}
                          </span>
                        </td>
                        <td className="px-4 py-3 font-medium whitespace-nowrap">{log.username}</td>
                        <td className="px-4 py-3">
                          <span className={'text-xs font-medium px-2 py-1 rounded whitespace-nowrap ' + status.cls}>{status.label}</span>
                        </td>
                        <td className="px-4 py-3">
                          {chips.length > 0 ? (
                            <span className="flex flex-wrap gap-1">
                              {chips.map((c) => (
                                <span key={c} className="text-xs font-mono bg-blue-50 text-blue-700 border border-blue-100 rounded px-1.5 py-0.5 whitespace-nowrap">{c}</span>
                              ))}
                            </span>
                          ) : log.score !== null && log.score !== undefined ? (
                            <span className="font-mono text-xs bg-gray-100 text-gray-700 rounded px-1.5 py-0.5">score={log.score}</span>
                          ) : (
                            <span className="text-gray-400">—</span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-gray-600 whitespace-nowrap">{log.model} · v{log.prompt_version}</td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          {log.task_id ? (
                            <Link to={'/tasks/' + log.task_id} className="text-blue-600 hover:underline">#{log.task_id}</Link>
                          ) : (
                            <span className="text-gray-400">—</span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-gray-500 whitespace-nowrap">{new Date(log.created_at).toLocaleString()}</td>
                        <td className="px-4 py-3">
                          <details>
                            <summary className="text-blue-600 cursor-pointer text-xs font-medium">Показать промпт и ответ</summary>
                            <div className="mt-2 space-y-2 max-w-xl">
                              <div>
                                <div className="text-xs font-bold text-gray-500 uppercase mb-1">Промпт</div>
                                <pre className="text-xs whitespace-pre-wrap break-words bg-gray-50 border border-gray-100 rounded p-2 max-h-64 overflow-auto">{log.prompt}</pre>
                              </div>
                              <div>
                                <div className="text-xs font-bold text-gray-500 uppercase mb-1">Ответ модели</div>
                                <pre className="text-xs whitespace-pre-wrap break-words bg-gray-50 border border-gray-100 rounded p-2 max-h-64 overflow-auto">{log.response || '—'}</pre>
                              </div>
                            </div>
                          </details>
                        </td>
                      </tr>
                    )
                  })
                )}
              </tbody>
            </table>
          </div>
          <div className="px-4 py-3 border-t border-gray-200 flex items-center justify-between">
            <span className="text-xs text-gray-500">Страница {page + 1} · по {PAGE_SIZE} записей</span>
            <div className="flex gap-2">
              <button
                onClick={() => setPage(Math.max(0, page - 1))}
                disabled={page === 0 || loading}
                className="px-3 py-1.5 border border-gray-300 rounded-md text-sm hover:bg-gray-50 disabled:opacity-40 flex items-center gap-1"
              >
                <ChevronLeft className="w-4 h-4" /> Назад
              </button>
              <button
                onClick={() => setPage(page + 1)}
                disabled={loading || logs.length < PAGE_SIZE}
                className="px-3 py-1.5 border border-gray-300 rounded-md text-sm hover:bg-gray-50 disabled:opacity-40 flex items-center gap-1"
              >
                Далее <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
