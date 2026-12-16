import { useState, useEffect, useMemo } from 'react'
import { useNavigate } from 'react-router-dom'
import API from '../services/api'
import { CalendarDays, ChevronLeft, ChevronRight, Loader2 } from 'lucide-react'

function startOfMonth(d) {
  return new Date(d.getFullYear(), d.getMonth(), 1)
}

function fmtDate(v) {
  if (!v) return 'нет'
  const d = new Date(v)
  return isNaN(d.getTime()) ? v : d.toLocaleString('ru-RU')
}

function ymd(d) {
  return d.getFullYear() + '-' + d.getMonth() + '-' + d.getDate()
}

export default function CalendarPage() {
  const navigate = useNavigate()
  const [tasks, setTasks] = useState([])
  const [seasons, setSeasons] = useState([])
  const [seasonFilter, setSeasonFilter] = useState('all')
  const [cursor, setCursor] = useState(() => startOfMonth(new Date()))
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    loadAll()
  }, [])

  async function loadAll() {
    try {
      const [tasksRes, seasonsRes] = await Promise.all([
        API.get('/tasks/'),
        API.get('/seasons/').catch(() => ({ data: [] })),
      ])
      setTasks(tasksRes.data)
      setSeasons(seasonsRes.data)
    } catch (e) {
      console.error(e)
    } finally {
      setLoading(false)
    }
  }

  const activeSeason = seasons.find((s) => s.is_active) || null

  const filteredTasks = useMemo(() => {
    if (seasonFilter === 'all') return tasks
    const season = seasonFilter === 'current' ? activeSeason : seasons.find((s) => String(s.id) === seasonFilter)
    if (!season) return tasks
    const ids = season.subject_ids || (season.subjects || []).map((s) => s.id)
    return tasks.filter((t) => ids.includes(t.subject_id))
  }, [tasks, seasonFilter, seasons, activeSeason])

  const monthTasks = useMemo(() => {
    return filteredTasks.filter((t) => {
      if (!t.deadline) return false
      const d = new Date(t.deadline)
      return d.getFullYear() === cursor.getFullYear() && d.getMonth() === cursor.getMonth()
    })
  }, [filteredTasks, cursor])

  const noDeadlineTasks = useMemo(() => filteredTasks.filter((t) => !t.deadline), [filteredTasks])

  const firstWeekday = (cursor.getDay() + 6) % 7 // понедельник = 0
  const daysInMonth = new Date(cursor.getFullYear(), cursor.getMonth() + 1, 0).getDate()
  const cells = []
  for (let i = 0; i < firstWeekday; i++) cells.push(null)
  for (let day = 1; day <= daysInMonth; day++) cells.push(day)

  const monthTitle = cursor.toLocaleString('ru-RU', { month: 'long', year: 'numeric' })

  function moveMonth(delta) {
    setCursor(new Date(cursor.getFullYear(), cursor.getMonth() + delta, 1))
  }

  if (loading) return (
    <div className="flex items-center justify-center min-h-[400px]">
      <Loader2 className="w-8 h-8 animate-spin text-blue-600" />
    </div>
  )

  return (
    <div className="max-w-6xl mx-auto">
      <div className="mb-4 flex justify-between items-center flex-wrap gap-3">
        <h1 className="text-2xl font-bold text-gray-800 flex items-center gap-2">
          <CalendarDays className="w-6 h-6 text-blue-600" /> Календарь задач
        </h1>
        <div className="flex items-center gap-2">
          <select
            className="px-3 py-2 border border-gray-300 rounded-md text-sm"
            value={seasonFilter}
            onChange={(e) => setSeasonFilter(e.target.value)}
          >
            <option value="all">Все задачи</option>
            {activeSeason && <option value="current">Текущий сезон: {activeSeason.name}</option>}
            {seasons.filter((s) => !s.is_active).map((s) => (
              <option key={s.id} value={String(s.id)}>{s.name}</option>
            ))}
          </select>
          <button onClick={() => moveMonth(-1)} className="p-2 border border-gray-300 rounded-md hover:bg-gray-100" title="Предыдущий месяц">
            <ChevronLeft className="w-4 h-4" />
          </button>
          <span className="font-semibold text-gray-800 capitalize min-w-36 text-center">{monthTitle}</span>
          <button onClick={() => moveMonth(1)} className="p-2 border border-gray-300 rounded-md hover:bg-gray-100" title="Следующий месяц">
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>
      </div>

      <p className="text-xs text-gray-500 mb-3">
        Размер карточки задачи в календаре соответствует её объёму (D от LLM): чем больше объём — тем крупнее карточка.
      </p>

      <div className="bg-white border border-gray-200 rounded-lg p-4 mb-6">
        <div className="grid grid-cols-7 gap-1 text-center text-xs font-semibold text-gray-500 mb-1">
          {['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'].map((d) => <div key={d} className="py-1">{d}</div>)}
        </div>
        <div className="grid grid-cols-7 gap-1">
          {cells.map((day, idx) => {
            if (day === null) return <div key={'empty-' + idx} className="min-h-24 bg-gray-50 rounded" />
            const date = new Date(cursor.getFullYear(), cursor.getMonth(), day)
            const dayTasks = monthTasks.filter((t) => {
              const td = new Date(t.deadline)
              return td.getFullYear() === date.getFullYear() && td.getMonth() === date.getMonth() && td.getDate() === date.getDate()
            })
            const isToday = ymd(date) === ymd(new Date())
            return (
              <div key={day} className={'min-h-24 border rounded p-1 ' + (isToday ? 'border-blue-400 bg-blue-50' : 'border-gray-100')}>
                <div className={'text-xs font-bold mb-1 ' + (isToday ? 'text-blue-600' : 'text-gray-500')}>{day}</div>
                <div className="space-y-1">
                  {dayTasks.map((t) => {
                    const vol = t.d || 1
                    return (
                      <button
                        key={t.id}
                        onClick={() => navigate('/tasks/' + t.id)}
                        title={t.title + ' · объём D=' + vol}
                        className="w-full text-left bg-blue-600 text-white rounded px-1.5 py-1 hover:bg-blue-700 transition overflow-hidden"
                        style={{ height: (vol * 14) + 'px', fontSize: '11px', lineHeight: 1.25 }}
                      >
                        <span className="font-semibold block truncate">{t.title}</span>
                        <span className="opacity-80">D={vol}</span>
                      </button>
                    )
                  })}
                </div>
              </div>
            )
          })}
        </div>
      </div>

      <h2 className="text-lg font-bold text-gray-800 mb-3">Задачи месяца ({monthTasks.length})</h2>
      {monthTasks.length === 0 ? (
        <p className="text-sm text-gray-500 mb-6">В этом месяце задач с дедлайном нет.</p>
      ) : (
        <div className="space-y-2 mb-6">
          {monthTasks.slice().sort((a, b) => new Date(a.deadline) - new Date(b.deadline)).map((t) => (
            <button
              key={t.id}
              onClick={() => navigate('/tasks/' + t.id)}
              className="w-full text-left bg-white border border-gray-200 rounded-lg px-4 py-3 hover:shadow-md transition"
              style={{ minHeight: (36 + (t.d || 1) * 4) + 'px' }}
            >
              <span className="font-semibold text-gray-800">{t.title}</span>
              <span className="block text-xs text-gray-500">
                {t.subject_name || '—'} · объём D={t.d ?? '—'} · сложность K_hard={t.k_hard ?? '—'} · дедлайн {fmtDate(t.deadline)}
              </span>
            </button>
          ))}
        </div>
      )}

      {noDeadlineTasks.length > 0 && (
        <div>
          <h2 className="text-lg font-bold text-gray-800 mb-2">Без дедлайна ({noDeadlineTasks.length})</h2>
          <p className="text-xs text-gray-500 mb-2">Старые задачи без дедлайна — отредактируйте их, чтобы поставить дату:</p>
          <ul className="space-y-1">
            {noDeadlineTasks.map((t) => (
              <li key={t.id} className="text-sm">
                <button onClick={() => navigate('/tasks/' + t.id)} className="text-blue-600 hover:underline font-medium">{t.title}</button>
                <span className="text-gray-500"> · {t.subject_name || 'без предмета'} · D={t.d ?? '—'}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}
