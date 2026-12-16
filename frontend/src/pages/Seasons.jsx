import { useState, useEffect } from 'react'
import { Link } from 'react-router-dom'
import API from '../services/api'
import { GraduationCap, Play, Plus, X, AlertCircle, CheckCircle, Loader2 } from 'lucide-react'

function fmtDate(v) {
  if (!v) return '—'
  const d = new Date(v)
  return isNaN(d.getTime()) ? v : d.toLocaleDateString('ru-RU')
}

export default function Seasons() {
  const [seasons, setSeasons] = useState([])
  const [subjects, setSubjects] = useState([])
  const [tasks, setTasks] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const [newName, setNewName] = useState('')
  const [subjectToAdd, setSubjectToAdd] = useState('')
  const [hall, setHall] = useState([])

  useEffect(() => {
    loadAll()
  }, [])

  async function loadAll() {
    setLoading(true)
    try {
      const [seasonsRes, subjectsRes, tasksRes] = await Promise.all([
        API.get('/seasons/'),
        API.get('/subjects/'),
        API.get('/tasks/'),
      ])
      setSeasons(seasonsRes.data)
      setSubjects(subjectsRes.data)
      setTasks(tasksRes.data)
      try {
        const hallRes = await API.get('/seasons/hall-of-fame')
        setHall(hallRes.data || [])
      } catch (e) { setHall([]) }
    } catch (e) {
      console.error(e)
      setError('Не удалось загрузить сезоны')
    } finally {
      setLoading(false)
    }
  }

  const active = seasons.find((s) => s.is_active) || null

  async function startSeason(e) {
    e.preventDefault()
    setError('')
    setSuccess('')
    try {
      const res = await API.post('/seasons/', { name: newName.trim() || null })
      setNewName('')
      if (res.data.status === 'active') {
        setSuccess('Начат новый сезон: ' + res.data.name + '. Рейтинг всех участников сброшен в 0 (семестр начался заново). Добавьте предметы сезона ниже.')
      } else {
        setSuccess('Предложен новый сезон: ' + res.data.name + '. Он начнётся, когда проголосуют «за» все участники (' + res.data.votes_yes + '/' + res.data.votes_total + '). Вы уже проголосовали «за» как автор.')
      }
      loadAll()
    } catch (err) {
      setError(err.response?.data?.detail || 'Не удалось предложить сезон')
    }
  }

  async function voteSeason(seasonId, choice) {
    setError('')
    setSuccess('')
    try {
      const res = await API.post('/seasons/' + seasonId + '/vote', { choice })
      if (res.data.status === 'active') {
        setSuccess('Новый сезон активирован: ' + res.data.name + '. Рейтинг всех участников сброшен в 0.')
      } else {
        setSuccess('Голос учтён: за сезон «' + res.data.name + '» — ' + res.data.votes_yes + '/' + res.data.votes_total + '.')
      }
      loadAll()
    } catch (err) {
      setError(err.response?.data?.detail || 'Не удалось проголосовать')
    }
  }

  async function cancelSeason(seasonId) {
    if (!window.confirm('Отменить предложение сезона?')) return
    setError('')
    try {
      await API.delete('/seasons/' + seasonId)
      setSuccess('Предложение сезона отменено')
      loadAll()
    } catch (err) {
      setError(err.response?.data?.detail || 'Не удалось отменить предложение')
    }
  }

  async function addSubject(e) {
    e.preventDefault()
    if (!active || !subjectToAdd) return
    setError('')
    try {
      await API.post('/seasons/' + active.id + '/subjects', { subject_id: parseInt(subjectToAdd, 10) })
      setSubjectToAdd('')
      setSuccess('Предмет добавлен в сезон — все задачи этого предмета автоматически попали в сезон.')
      loadAll()
    } catch (err) {
      setError(err.response?.data?.detail || 'Не удалось добавить предмет в сезон')
    }
  }

  async function removeSubject(subjectId) {
    if (!active) return
    setError('')
    try {
      await API.delete('/seasons/' + active.id + '/subjects/' + subjectId)
      setSuccess('Предмет убран из сезона')
      loadAll()
    } catch (err) {
      setError(err.response?.data?.detail || 'Не удалось убрать предмет из сезона')
    }
  }

  if (loading) return (
    <div className="flex items-center justify-center min-h-[400px]">
      <Loader2 className="w-8 h-8 animate-spin text-blue-600" />
    </div>
  )

  const activeSubjectIds = active ? (active.subject_ids || []) : []
  const seasonTasks = active ? tasks.filter((t) => activeSubjectIds.includes(t.subject_id)) : []
  const availableSubjects = subjects.filter((s) => !activeSubjectIds.includes(s.id))

  return (
    <div className="max-w-4xl mx-auto">
      <div className="mb-6">
        <h1 className="text-2xl font-bold text-gray-800 flex items-center gap-2">
          <GraduationCap className="w-6 h-6 text-blue-600" /> Сезоны (семестры)
        </h1>
        <p className="text-sm text-gray-500 mt-1">
          Начните новый сезон и добавьте в него предметы: все задачи этих предметов автоматически попадают в сезон.
          При старте сезона рейтинг всех участников сбрасывается в 0.
        </p>
      </div>

      {error && <div className="mb-4 p-3 bg-red-50 border border-red-200 rounded text-red-700 text-sm flex items-center gap-2"><AlertCircle className="w-4 h-4 shrink-0" />{error}</div>}
      {success && <div className="mb-4 p-3 bg-green-50 border border-green-200 rounded text-green-700 text-sm flex items-center gap-2"><CheckCircle className="w-4 h-4 shrink-0" />{success}</div>}

      <div className="bg-white border border-gray-200 rounded-lg p-5 mb-6">
        <h2 className="font-bold text-gray-800 mb-2 flex items-center gap-2"><Play className="w-4 h-4 text-green-600" /> Предложить новый сезон</h2>
        <form onSubmit={startSeason} className="flex flex-wrap gap-2">
          <input
            placeholder="Название сезона (необязательно)"
            className="flex-1 min-w-52 px-3 py-2 border border-gray-300 rounded-md text-sm"
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
          />
          <button type="submit" className="bg-green-600 text-white px-4 py-2 rounded-md hover:bg-green-700 text-sm font-medium">
            Предложить новый сезон
          </button>
        </form>
      </div>

      {seasons.filter((s) => s.status === 'pending').map((s) => (
        <div key={s.id} className="bg-yellow-50 border border-yellow-200 rounded-lg p-5 mb-6">
          <div className="flex justify-between items-start flex-wrap gap-2 mb-2">
            <div>
              <h2 className="font-bold text-yellow-800">Предложение сезона: {s.name}</h2>
              <p className="text-xs text-yellow-700">
                Голосов «за»: {s.votes_yes}/{s.votes_total} — сезон начнётся, когда проголосуют все участники.
                {s.my_choice ? ' Ваш голос: ' + (s.my_choice === 'yes' ? 'за' : 'против') + '.' : ''}
              </p>
            </div>
            <span className="text-xs font-bold bg-yellow-100 text-yellow-700 px-2 py-1 rounded">ГОЛОСОВАНИЕ</span>
          </div>
          <div className="w-full h-2 bg-white rounded-full overflow-hidden mb-3 border border-yellow-200">
            <div className="h-full bg-yellow-500" style={{ width: (s.votes_total ? Math.round((s.votes_yes / s.votes_total) * 100) : 0) + '%' }} />
          </div>
          <div className="flex flex-wrap gap-2">
            <button onClick={() => voteSeason(s.id, 'yes')} className="bg-green-600 text-white px-4 py-2 rounded-md hover:bg-green-700 text-sm font-medium">Голосовать за</button>
            <button onClick={() => voteSeason(s.id, 'no')} className="bg-white text-red-600 px-4 py-2 rounded-md hover:bg-red-50 text-sm font-medium border border-red-200">Голосовать против</button>
            {s.created_by_id && (
              <button onClick={() => cancelSeason(s.id)} className="text-red-500 hover:underline text-sm px-2">Отменить предложение</button>
            )}
          </div>
        </div>
      ))}

      {active ? (
        <div className="bg-white border-2 border-blue-200 rounded-lg p-5 mb-6">
          <div className="flex justify-between items-start flex-wrap gap-2 mb-3">
            <div>
              <h2 className="text-lg font-bold text-gray-800">{active.name}</h2>
              <p className="text-xs text-gray-500">{fmtDate(active.start_date)} — {fmtDate(active.end_date)} · задач в сезоне: {seasonTasks.length}</p>
            </div>
            <span className="text-xs font-bold bg-green-100 text-green-700 px-2 py-1 rounded">АКТИВЕН</span>
          </div>

          <h3 className="text-sm font-semibold text-gray-700 mb-2">Предметы сезона</h3>
          <div className="flex flex-wrap gap-2 mb-4">
            {active.subjects.length === 0 ? (
              <span className="text-sm text-gray-500">Предметы ещё не добавлены — задачи предметов в сезон пока не попадают.</span>
            ) : active.subjects.map((s) => (
              <span key={s.id} className="inline-flex items-center gap-1 text-xs bg-blue-50 text-blue-700 border border-blue-200 rounded-full px-3 py-1">
                {s.name}
                <button onClick={() => removeSubject(s.id)} title="Убрать из сезона" className="text-red-500 hover:text-red-700">
                  <X className="w-3 h-3" />
                </button>
              </span>
            ))}
          </div>

          <form onSubmit={addSubject} className="flex flex-wrap gap-2 mb-4">
            <select
              required
              className="px-3 py-2 border border-gray-300 rounded-md text-sm flex-1 min-w-52"
              value={subjectToAdd}
              onChange={(e) => setSubjectToAdd(e.target.value)}
            >
              <option value="">Выберите предмет для добавления</option>
              {availableSubjects.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
            <button type="submit" className="bg-blue-600 text-white px-4 py-2 rounded-md hover:bg-blue-700 text-sm flex items-center gap-1">
              <Plus className="w-4 h-4" /> Добавить предмет в сезон
            </button>
          </form>

          <h3 className="text-sm font-semibold text-gray-700 mb-2">Задачи сезона (подбираются автоматически по предметам)</h3>
          {seasonTasks.length === 0 ? (
            <p className="text-sm text-gray-500">Задач предметов этого сезона пока нет. Создайте задачу с одним из предметов сезона — она автоматически попадёт сюда.</p>
          ) : (
            <ul className="space-y-1">
              {seasonTasks.map((t) => (
                <li key={t.id} className="text-sm">
                  <Link to={'/tasks/' + t.id} className="text-blue-600 hover:underline font-medium">{t.title}</Link>
                  <span className="text-gray-500"> · {t.subject_name || '—'} · D={t.d ?? '—'} · дедлайн {fmtDate(t.deadline)}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : (
        <div className="bg-yellow-50 border border-yellow-200 rounded-lg p-5 mb-6 text-sm text-yellow-800">
          Активного сезона нет. Начните новый сезон выше, чтобы ограничить семестр предметами и задачами.
        </div>
      )}

      <h2 className="text-lg font-bold text-gray-800 mb-3">Все сезоны</h2>
      <div className="space-y-3">
        {seasons.map((s) => (
          <div key={s.id} className="bg-white border border-gray-200 rounded-lg p-4 flex justify-between items-start flex-wrap gap-2">
            <div>
              <div className="font-semibold text-gray-800">{s.name} {s.is_active && <span className="text-xs bg-green-100 text-green-700 px-2 py-0.5 rounded ml-1">активен</span>}</div>
              <div className="text-xs text-gray-500">
                {fmtDate(s.start_date)} — {fmtDate(s.end_date)} · предметов: {(s.subjects || []).map((x) => x.name).join(', ') || '—'} · задач: {s.tasks_count}
              </div>
            </div>
          </div>
        ))}
        {seasons.length === 0 && <p className="text-sm text-gray-500">Сезонов ещё не создано.</p>}
      </div>
      <h2 className="text-lg font-bold text-gray-800 mt-8 mb-3">🏆 Зал славы сезонов</h2>
      {hall.length === 0 ? (
        <p className="text-sm text-gray-500 bg-white border border-gray-200 rounded-lg p-4">Завершённых сезонов пока нет — первый попадание в зал славы появится, когда завершится текущий сезон.</p>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {hall.map((h) => (
            <div key={h.id} className="bg-gradient-to-br from-yellow-50 to-white border border-yellow-200 rounded-lg p-5">
              <div className="font-bold text-gray-800">{h.name}</div>
              <div className="text-xs text-gray-500 mb-3">{fmtDate(h.start_date)} — {fmtDate(h.end_date)}</div>
              <div className="space-y-1 mb-2">
                {h.podium.map((p) => (
                  <div key={p.place} className="flex justify-between text-sm">
                    <span>{['🥇','🥈','🥉'][p.place - 1] || (p.place + '.')} {p.username}</span>
                    <span className="font-medium text-gray-700">{p.rating} рейтинга</span>
                  </div>
                ))}
                {h.podium.length === 0 && <p className="text-sm text-gray-500">В этом сезоне не было зачтённых сдач.</p>}
              </div>
              {h.best_submission && (
                <div className="text-xs text-gray-600 border-t border-yellow-200 pt-2">
                  Лучшая сдача: <Link to={'/submission/' + h.best_submission.submission_id} className="text-blue-600 hover:underline font-medium">{h.best_submission.task_title}</Link> — {h.best_submission.username} · {h.best_submission.final_score} рейтинга
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
