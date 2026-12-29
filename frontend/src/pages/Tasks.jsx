import { useState, useEffect, useRef } from 'react'
import { useNavigate, Link } from 'react-router-dom'
import API from '../services/api'
import { formError, taskStatuses } from '../services/formErrors'
import { FileText, Clock, Loader2, BookOpen, Compass, Gauge, BarChart3 } from 'lucide-react'

function statusOf(task) {
  const [label, cls] = taskStatuses[task.work_status] || taskStatuses.approval
  return { label, cls }
}

function fmtDate(v) {
  if (!v) return 'нет'
  const d = new Date(v)
  return isNaN(d.getTime()) ? v : d.toLocaleString('ru-RU')
}

export default function TasksPage() {
  const [tasks, setTasks] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [q, setQ] = useState('')
  const [subjects, setSubjects] = useState([])
  const [directions, setDirections] = useState([])
  const [seasons, setSeasons] = useState([])
  const [fSubject, setFSubject] = useState('')
  const [fDirection, setFDirection] = useState('')
  const [fVolume, setFVolume] = useState('')
  const [fHard, setFHard] = useState('')
  const [fSeason, setFSeason] = useState('all')
  const [page, setPage] = useState(1)
  const listRef = useRef(null)
  const navigate = useNavigate()
  const PAGE_SIZE = 12

  useEffect(() => {
    loadTasks()
  }, [])

  useEffect(() => {
    setPage(1)
  }, [q, fSubject, fDirection, fVolume, fHard, fSeason])

  useEffect(() => {
    if (listRef.current) listRef.current.scrollTop = 0
  }, [page])

  async function loadTasks() {
    setError('')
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
      setError(formError(e, 'Не удалось загрузить задачи'))
    } finally {
      setLoading(false)
    }
  }

  const activeSeason = seasons.find((s) => s.is_active) || null

  const matchesFilters = (task) => {
    if (q.trim() && !task.title.toLocaleLowerCase().includes(q.trim().toLocaleLowerCase())) return false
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
  }

  // Единый блок: родительская задача с подзадачами внутри, а не отдельными карточками.
  // Блок попадает в выборку, если фильтрам соответствует родитель или любая его подзадача.
  const tasksById = new Map(tasks.map((t) => [t.id, t]))
  const childrenByParent = new Map()
  tasks.forEach((t) => {
    if (t.parent_task_id && tasksById.has(t.parent_task_id)) {
      const arr = childrenByParent.get(t.parent_task_id) || []
      arr.push(t)
      childrenByParent.set(t.parent_task_id, arr)
    }
  })
  const topLevelTasks = tasks.filter((t) => !t.parent_task_id || !tasksById.has(t.parent_task_id))
  const filteredTasks = topLevelTasks.filter((task) => {
    if (matchesFilters(task)) return true
    const children = childrenByParent.get(task.id) || []
    return children.some((child) => matchesFilters(child))
  })

  const totalPages = Math.max(1, Math.ceil(filteredTasks.length / PAGE_SIZE))
  const currentPage = Math.min(page, totalPages)
  const pagedTasks = filteredTasks.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE)
  const rangeFrom = filteredTasks.length === 0 ? 0 : (currentPage - 1) * PAGE_SIZE + 1
  const rangeTo = Math.min(filteredTasks.length, currentPage * PAGE_SIZE)

  if (loading) return (
    <div className="flex items-center justify-center min-h-[400px]">
      <Loader2 className="w-8 h-8 animate-spin text-blue-600" />
    </div>
  )

  return (
    <div className="flex flex-col h-full min-h-0">
      <div className="flex flex-wrap justify-between items-end gap-3 mb-4 shrink-0">
        <div><p className="text-xs font-semibold uppercase tracking-widest text-blue-700">Учебная работа</p>
          <h1 className="text-2xl font-bold text-gray-800">Доступные задачи</h1>
          <p className="mt-1 text-sm text-gray-600">Задания, подзадачи и проверяемые отчёты.</p></div>
        <Link to="/tasks/create" className="bg-blue-600 text-white px-3 py-2 text-sm font-semibold rounded-md hover:bg-blue-700 transition">
          + Создать задачу
        </Link>
      </div>

      <div className="bg-white border border-gray-200 rounded-lg p-3 mb-3 shrink-0">
        <div className="flex flex-wrap gap-2">
          <input aria-label="Поиск по названию" placeholder="Поиск по названию" value={q} onChange={(e) => setQ(e.target.value)} className="px-3 py-2 border border-gray-300 rounded-md text-sm min-w-0" />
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

      {error ? <div role="alert" className="rounded-lg bg-red-50 p-3 text-red-800">{error} <button className="underline" onClick={loadTasks}>Повторить</button></div>
        : filteredTasks.length === 0 ? (
        <p className="text-gray-500">Нет задач по выбранным фильтрам.</p>
      ) : (
        <>
        <div ref={listRef} data-testid="task-list-scroll" className="flex-1 overflow-y-auto overflow-x-hidden min-h-0 pr-1 pb-1">
        <div className="grid grid-cols-1 gap-4">
          {pagedTasks.map((task) => {
            const st = statusOf(task)
            return (
              <div
                key={task.id}
                data-testid="task-card"
                className="bg-white border border-gray-200 rounded-lg p-5 hover:shadow-md transition cursor-pointer min-w-0"
                onClick={() => navigate('/tasks/' + task.id)}
              >
                <div className="flex justify-between items-start mb-2 gap-4">
                  <div className="min-w-0">
                    <h3 className="text-lg font-bold text-gray-800 break-words"><Link to={'/tasks/' + task.id} onClick={(e) => e.stopPropagation()} className="hover:underline">{task.title}</Link></h3>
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
                  <span className="flex items-center gap-1 flex-wrap min-w-0 max-w-full">
                    <FileText className="w-3 h-3" /> {task.visibility === 'group' ? 'Группа: ' + (task.group_name || '—') : task.visibility === 'personal' ? 'Личная' : 'Общая'} · одобрено {task.approvals_count}/{task.approvals_needed}
                    {task.task_type === 'live_check' && <span className="ml-1 bg-purple-100 text-purple-700 border border-purple-200 rounded-full px-2 py-0.5 font-medium">🧐 живая проверка</span>}
                    {task.task_type === 'defense' && <span className="ml-1 bg-indigo-100 text-indigo-700 border border-indigo-200 rounded-full px-2 py-0.5 font-medium">🛡️ с защитой</span>}
                    {task.is_team && <span className="ml-1 bg-purple-100 text-purple-700 border border-purple-200 rounded-full px-2 py-0.5 font-medium">👥 командная ({task.subtasks_done}/{task.subtasks_count})</span>}
                    {task.parent_task_id && <span className="ml-1 bg-gray-100 text-gray-600 border border-gray-200 rounded-full px-2 py-0.5 font-medium">подзадача</span>}
                  </span>
                </div>
                {(childrenByParent.get(task.id) || []).length > 0 && (
                  <div className="mt-3 border-t border-gray-100 pt-3" data-testid="subtask-block">
                    <div className="text-xs font-semibold text-purple-700 mb-1.5">
                      Подзадачи: {task.subtasks_done ?? 0}/{task.subtasks_count} готово
                    </div>
                    <progress aria-label="Прогресс подзадач" className="mb-2 h-1.5 w-full accent-purple-700" max="100" value={task.progress} />
                    <div className="space-y-1">
                      {(childrenByParent.get(task.id) || []).map((child) => {
                        const cst = statusOf(child)
                        return (
                          <div
                            key={child.id}
                            data-testid="subtask-row"
                            onClick={(e) => { e.stopPropagation(); navigate('/tasks/' + child.id) }}
                            className="flex flex-wrap items-center gap-x-3 gap-y-1 bg-gray-50 hover:bg-purple-50 border border-gray-100 rounded-lg px-3 py-2 cursor-pointer min-w-0"
                          >
                            <Link to={'/tasks/' + child.id} onClick={(e) => e.stopPropagation()} className="text-sm font-medium text-gray-800 break-words flex-1 min-w-0 hover:underline">{child.title}</Link>
                            <span className="text-xs text-gray-500">D: {child.d ?? '—'} · K_hard: {child.k_hard ?? '—'}</span>
                            <span className={'text-xs font-medium px-2 py-0.5 rounded whitespace-nowrap ' + cst.cls}>{cst.label}</span>
                          </div>
                        )
                      })}
                    </div>
                  </div>
                )}
              </div>
            )
          })}
        </div>
        </div>
        <div className="shrink-0 pt-3 flex flex-wrap items-center justify-between gap-2">
          <span className="text-sm text-gray-600" data-testid="tasks-range">Показано {rangeFrom}–{rangeTo} из {filteredTasks.length}</span>
          <div className="flex items-center gap-2">
            <button type="button" data-testid="tasks-prev-page" disabled={currentPage <= 1} onClick={() => setPage(currentPage - 1)}
              className="text-sm bg-white border border-gray-300 px-3 py-1.5 rounded hover:bg-gray-50 disabled:opacity-40">Назад</button>
            <span className="text-sm text-gray-700">Страница {currentPage} / {totalPages}</span>
            <button type="button" data-testid="tasks-next-page" disabled={currentPage >= totalPages} onClick={() => setPage(currentPage + 1)}
              className="text-sm bg-white border border-gray-300 px-3 py-1.5 rounded hover:bg-gray-50 disabled:opacity-40">Далее</button>
          </div>
        </div>
        </>
      )}
    </div>
  )
}
