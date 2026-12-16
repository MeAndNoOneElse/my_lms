import { useState, useEffect } from 'react'
import { useNavigate, Link } from 'react-router-dom'
import API from '../services/api'
import { FileText, Clock, Loader2, BookOpen, Compass, Gauge, BarChart3 } from 'lucide-react'

function statusOf(task) {
  if (task.has_submitted_by_me) {
    return { label: 'Уже решено', cls: 'bg-gray-100 text-gray-700' }
  }
  if (!task.is_approved) {
    return { label: 'Не одобрено', cls: 'bg-yellow-100 text-yellow-700' }
  }
  return { label: 'Можно решить', cls: 'bg-green-100 text-green-700' }
}

function fmtDate(v) {
  if (!v) return 'нет'
  const d = new Date(v)
  return isNaN(d.getTime()) ? v : d.toLocaleString('ru-RU')
}

export default function TasksPage() {
  const [tasks, setTasks] = useState([])
  const [loading, setLoading] = useState(true)
  const [subjects, setSubjects] = useState([])
  const [directions, setDirections] = useState([])
  const [seasons, setSeasons] = useState([])
  const [fSubject, setFSubject] = useState('')
  const [fDirection, setFDirection] = useState('')
  const [fVolume, setFVolume] = useState('')
  const [fHard, setFHard] = useState('')
  const [fSeason, setFSeason] = useState('all')
  const navigate = useNavigate()

  useEffect(() => {
    loadTasks()
  }, [])

  async function loadTasks() {
    try {
      const [tasksRes, subjectsRes, directionsRes, seasonsRes] = await Promise.all([
        API.get('/tasks/'),
        API.get('/subjects/').catch(() => ({ data: [] })),
        API.get('/subjects/directions').catch(() => ({ data: [] })),
        API.get('/seasons/').catch(() => ({ data: [] })),
      ])
      setTasks(tasksRes.data)
      setSubjects(subjectsRes.data || [])
      setDirections(directionsRes.data || [])
      setSeasons(seasonsRes.data || [])
    } catch (e) {
      console.error(e)
    } finally {
      setLoading(false)
    }
  }

  const activeSeason = seasons.find((s) => s.is_active) || null

  const filteredTasks = tasks.filter((task) => {
    if (fSubject && String(task.subject_id) !== fSubject) return false
    if (fDirection && String(task.direction_id) !== fDirection) return false
    if (fVolume) {
      const [lo, hi] = fVolume.split('-').map(Number)
      if (task.d === null || task.d === undefined || task.d < lo || task.d > hi) return false
    }
    if (fHard) {
      const [lo, hi] = fHard.split('-').map(Number)
      const k = task.k_hard
      if (k === null || k === undefined || k < lo || k > hi) return false
    }
    if (fSeason !== 'all') {
      const season = fSeason === 'current' ? activeSeason : seasons.find((s) => String(s.id) === fSeason)
      if (season) {
        const ids = season.subject_ids || (season.subjects || []).map((x) => x.id)
        if (!ids.includes(task.subject_id)) return false
      }
    }
    return true
  })

  if (loading) return (
    <div className="flex items-center justify-center min-h-[400px]">
      <Loader2 className="w-8 h-8 animate-spin text-blue-600" />
    </div>
  )

  return (
    <div>
      <div className="flex justify-between items-center mb-6">
        <h1 className="text-2xl font-bold text-gray-800">Доступные задачи</h1>
        <Link to="/tasks/create" className="bg-blue-600 text-white px-4 py-2 rounded-md hover:bg-blue-700 transition">
          + Создать задачу
        </Link>
      </div>

      <div className="bg-white border border-gray-200 rounded-lg p-4 mb-6">
        <div className="flex flex-wrap gap-2">
          <select data-testid="filter-subject" className="px-3 py-2 border border-gray-300 rounded-md text-sm" value={fSubject} onChange={(e) => setFSubject(e.target.value)}>
            <option value="">Предмет: любой</option>
            {subjects.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
          <select data-testid="filter-direction" className="px-3 py-2 border border-gray-300 rounded-md text-sm" value={fDirection} onChange={(e) => setFDirection(e.target.value)}>
            <option value="">Направление: любое</option>
            {directions.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </select>
          <select data-testid="filter-volume" className="px-3 py-2 border border-gray-300 rounded-md text-sm" value={fVolume} onChange={(e) => setFVolume(e.target.value)}>
            <option value="">Объём (D): любой</option>
            <option value="1-3">Объём 1–3</option>
            <option value="4-6">Объём 4–6</option>
            <option value="7-10">Объём 7–10</option>
          </select>
          <select data-testid="filter-hard" className="px-3 py-2 border border-gray-300 rounded-md text-sm" value={fHard} onChange={(e) => setFHard(e.target.value)}>
            <option value="">Сложность (K_hard): любая</option>
            <option value="0.5-1">Сложность до 1.0</option>
            <option value="1-2">Сложность 1.0–2.0</option>
            <option value="2-3">Сложность выше 2.0</option>
          </select>
          <select data-testid="filter-season" className="px-3 py-2 border border-gray-300 rounded-md text-sm" value={fSeason} onChange={(e) => setFSeason(e.target.value)}>
            <option value="all">Сезон (курс): все задачи</option>
            {activeSeason && <option value="current">Текущий сезон: {activeSeason.name}</option>}
            {seasons.filter((s) => !s.is_active).map((s) => <option key={s.id} value={String(s.id)}>{s.name}</option>)}
          </select>
        </div>
      </div>

      {filteredTasks.length === 0 ? (
        <p className="text-gray-500">Нет задач по выбранным фильтрам.</p>
      ) : (
        <div className="grid gap-4">
          {filteredTasks.map((task) => {
            const st = statusOf(task)
            return (
              <div
                key={task.id}
                data-testid="task-card"
                className="bg-white border border-gray-200 rounded-lg p-5 hover:shadow-md transition cursor-pointer"
                onClick={() => navigate('/tasks/' + task.id)}
              >
                <div className="flex justify-between items-start mb-2 gap-4">
                  <div className="min-w-0">
                    <h3 className="text-lg font-bold text-gray-800">{task.title}</h3>
                    <p className="text-gray-600 text-sm truncate">{task.description || 'Без описания'}</p>
                  </div>
                  <span className={'text-xs font-medium px-2 py-1 rounded whitespace-nowrap ' + st.cls}>{st.label}</span>
                </div>

                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-gray-600">
                  <span className="flex items-center gap-1">
                    <BookOpen className="w-3 h-3" /> Предмет: {task.subject_name || '—'}
                  </span>
                  <span className="flex items-center gap-1">
                    <Compass className="w-3 h-3" /> Направление: {task.direction_name || '—'}
                  </span>
                  <span className="flex items-center gap-1">
                    <Gauge className="w-3 h-3" /> Объём (D): {task.d ?? '—'}
                  </span>
                  <span className="flex items-center gap-1">
                    <BarChart3 className="w-3 h-3" /> Сложность (K_hard): {task.k_hard ?? '—'}
                  </span>
                  <span className="flex items-center gap-1">
                    <Clock className="w-3 h-3" /> Дедлайн: {fmtDate(task.deadline)}
                  </span>
                  <span className="flex items-center gap-1">
                    <FileText className="w-3 h-3" /> {task.visibility === 'group' ? 'Группа: ' + (task.group_name || '—') : task.visibility === 'personal' ? 'Личная' : 'Общая'} · одобрено {task.approvals_count}/{task.approvals_needed}
                    {task.task_type === 'live_check' && <span className="ml-1 bg-purple-100 text-purple-700 border border-purple-200 rounded-full px-2 py-0.5 font-medium">🧐 живая проверка</span>}
                    {task.task_type === 'defense' && <span className="ml-1 bg-indigo-100 text-indigo-700 border border-indigo-200 rounded-full px-2 py-0.5 font-medium">🛡️ с защитой</span>}
                    {task.is_team && <span className="ml-1 bg-purple-100 text-purple-700 border border-purple-200 rounded-full px-2 py-0.5 font-medium">👥 командная ({task.subtasks_done}/{task.subtasks_count})</span>}
                    {task.parent_task_id && <span className="ml-1 bg-gray-100 text-gray-600 border border-gray-200 rounded-full px-2 py-0.5 font-medium">подзадача</span>}
                  </span>
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
