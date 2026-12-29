import { useState, useEffect } from 'react'
import { useNavigate, useParams, Link } from 'react-router-dom'
import API from '../services/api'
import { checkDeadline, deadlineHint, formError, taskStatuses } from '../services/formErrors'
import { useAuth } from '../context/AuthContext'
import {
  FileText, Clock, Users, ArrowLeft, Edit2, CheckCircle, Download,
  Loader2, AlertTriangle, Lock, XCircle, BookOpen, Compass,
  Gauge, BarChart3, History, Eye
} from 'lucide-react'

function fmtDate(v) {
  if (!v) return 'не установлен'
  const d = new Date(v)
  return isNaN(d.getTime()) ? v : d.toLocaleString('ru-RU')
}

const REVISION_FIELD_LABELS = {
  title: 'Название',
  description: 'Описание',
  criteria: 'Критерии',
  deadline: 'Дедлайн',
  visibility: 'Видимость',
  subject_id: 'Предмет',
  direction_id: 'Направление',
  links: 'Ссылки',
  task_type: 'Тип задачи',
  group_id: 'Группа',
  is_team: 'Командная',
  parent_task_id: 'Родительская задача',
  d: 'Объём D',
  k_hard: 'Сложность K_hard',
  prompt_version_ids: 'Версии промптов',
  subtasks_count: 'Подзадачи',
  task_file_path: 'Файл задания',
  criteria_file_path: 'Файл критериев',
  description_file_path: 'Файл описания',
}

function revisionFieldLabel(field) {
  return REVISION_FIELD_LABELS[field] || field
}

function revisionShortValue(field, snap) {
  if (!snap) return '—'
  const trunc = (v) => {
    const text = String(v ?? '—')
    return text.length > 48 ? text.slice(0, 48) + '…' : text
  }
  switch (field) {
    case 'title': return trunc(snap.title)
    case 'deadline': return snap.deadline ? new Date(snap.deadline).toLocaleString('ru-RU') : '—'
    case 'visibility': return snap.group_id ? 'Группа: ' + (snap.group_name || snap.group_id) : snap.visibility === 'public' ? 'Общая' : 'Личная'
    case 'subject_id': return snap.subject_name || (snap.subject_id ? '#' + snap.subject_id : '—')
    case 'direction_id': return snap.direction_name || (snap.direction_id ? '#' + snap.direction_id : '—')
    case 'd': return String(snap.d ?? '—')
    case 'k_hard': return String(snap.k_hard ?? '—')
    case 'task_type': return snap.task_type || 'normal'
    case 'group_id': return snap.group_name || (snap.group_id ? '#' + snap.group_id : '—')
    case 'is_team': return snap.is_team ? 'да' : 'нет'
    case 'subtasks_count': return String(snap.subtasks_count ?? 0)
    default: return null
  }
}

function RevisionSnapshot({ snapshot }) {
  const snap = snapshot || {}
  const rows = [
    ['Название', snap.title],
    ['Описание', snap.description],
    ['Критерии', snap.criteria || '—'],
    ['Дедлайн', snap.deadline ? new Date(snap.deadline).toLocaleString('ru-RU') : '—'],
    ['Видимость', snap.group_id ? 'Группа: ' + (snap.group_name || snap.group_id) : snap.visibility === 'public' ? 'Общая' : 'Личная'],
    ['Предмет', snap.subject_name || (snap.subject_id ? '#' + snap.subject_id : '—')],
    ['Направление', snap.direction_name || (snap.direction_id ? '#' + snap.direction_id : '—')],
    ['Тип задачи', snap.task_type || 'normal'],
    ['Объём D', snap.d ?? '—'],
    ['Сложность K_hard', snap.k_hard ?? '—'],
    ['Командная', snap.is_team ? 'да' : 'нет'],
    ['Подзадач', snap.subtasks_count ?? 0],
    ['Файл задания', snap.task_file_name || '—'],
    ['Файл критериев', snap.criteria_file_name || '—'],
    ['Файл описания', snap.description_file_name || '—'],
  ]
  return (
    <div className="mt-3 bg-gray-50 border border-gray-200 rounded-lg p-4 text-sm space-y-1.5">
      {rows.map(([label, value]) => (
        <div key={label} className="flex gap-2">
          <span className="text-gray-500 shrink-0 w-36">{label}:</span>
          <span className="text-gray-800 whitespace-pre-wrap break-words">{String(value ?? '—')}</span>
        </div>
      ))}
      {(snap.links || []).length > 0 && (
        <div className="flex gap-2">
          <span className="text-gray-500 shrink-0 w-36">Ссылки:</span>
          <span className="text-gray-800">{(snap.links || []).map((l) => l.title || l.url).join(' · ')}</span>
        </div>
      )}
      {snap.prompt_version_ids && Object.keys(snap.prompt_version_ids).length > 0 && (
        <div className="flex gap-2">
          <span className="text-gray-500 shrink-0 w-36">Версии промптов:</span>
          <span className="text-gray-800">{Object.entries(snap.prompt_version_ids).map(([k, v]) => `${k}: v${v}`).join(' · ')}</span>
        </div>
      )}
    </div>
  )
}

export default function TaskDetail() {
  const { id } = useParams()
  const navigate = useNavigate()
  const { user } = useAuth()
  const [task, setTask] = useState(null)
  const [submissions, setSubmissions] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [approving, setApproving] = useState(false)
  const [tab, setTab] = useState('task')
  const [editing, setEditing] = useState(false)
  const [subjects, setSubjects] = useState([])
  const [directions, setDirections] = useState([])
  const [editGroups, setEditGroups] = useState([])
  const [editForm, setEditForm] = useState(null)
  const [editInitial, setEditInitial] = useState(null)
  const [editFiles, setEditFiles] = useState({ task_file: null, criteria_file: null, description_file: null })
  const [saving, setSaving] = useState(false)
  const [subtasks, setSubtasks] = useState([])
  const [siblings, setSiblings] = useState([])
  const [addingSubtasks, setAddingSubtasks] = useState(false)
  const [revisions, setRevisions] = useState([])
  const [openRevisionId, setOpenRevisionId] = useState(null)
  const [decomposeDraft, setDecomposeDraft] = useState(null)
  const [decomposeError, setDecomposeError] = useState('')
  const [decomposing, setDecomposing] = useState(false)

  useEffect(() => {
    setLoading(true); setTask(null); setError(''); setEditing(false); setTab('task')
    setSubtasks([]); setSiblings([]); setDecomposeDraft(null); setDecomposeError('')
    loadTask()
  }, [id])

  async function loadTask() {
    try {
      const res = await API.get('/tasks/' + id)
      setTask(res.data)
      try {
        const subs = await API.get('/tasks/' + id + '/submissions')
        setSubmissions(subs.data)
      } catch (e) {
        setSubmissions([])
      }
      try {
        const { data } = await API.get(`/tasks/${res.data.parent_task_id || id}/subtasks`)
        setSubtasks(res.data.parent_task_id ? [] : data)
        setSiblings(res.data.parent_task_id ? data : [])
      } catch (e) { setSubtasks([]); setSiblings([]); setDecomposeError(formError(e, 'Не удалось загрузить подзадачи')) }
      try {
        const revs = await API.get('/tasks/' + id + '/revisions')
        setRevisions(revs.data || [])
      } catch (e) { setRevisions([]) }
    } catch (err) {
      setError(err.response?.data?.detail || 'Не удалось загрузить задачу')
    } finally {
      setLoading(false)
    }
  }

  async function approveCriteria() {
    setApproving(true)
    setError('')
    try {
      await API.post('/tasks/' + id + '/approve', { task_id: parseInt(id), agreed: true })
      await loadTask()
    } catch (err) {
      setError(err.response?.data?.detail || 'Не удалось одобрить задачу')
    } finally {
      setApproving(false)
    }
  }

  async function proposeDecompose() {
    setDecomposeError(''); setDecomposing(true)
    try {
      const res = await API.post('/tasks/' + id + '/decompose')
      setDecomposeDraft(res.data.subtasks || [])
    } catch (err) {
      setDecomposeError(err.response?.data?.detail || 'LLM не смогла предложить подзадачи')
    } finally { setDecomposing(false) }
  }

  async function createSubtasksFromDraft() {
    if (addingSubtasks) return
    setDecomposeError('')
    if (!decomposeDraft.length || decomposeDraft.some((st) => !st.title.trim() || !st.description.trim())) {
      setDecomposeError('Введите название и описание каждой подзадачи.')
      return
    }
    setAddingSubtasks(true)
    try {
      await API.post('/tasks/' + id + '/subtasks', { subtasks: decomposeDraft })
      setDecomposeDraft(null)
      await loadTask()
    } catch (err) {
      setDecomposeError(formError(err, 'Не удалось создать подзадачи'))
    } finally {
      setAddingSubtasks(false)
    }
  }

  async function downloadFile(kind) {
    try {
      const res = await API.get('/tasks/' + id + '/files/' + kind, { responseType: 'blob' })
      const url = window.URL.createObjectURL(new Blob([res.data]))
      const a = document.createElement('a')
      a.href = url
      const cd = res.headers['content-disposition'] || ''
      const match = cd.match(/filename="?([^"]+)"?/)
      a.download = match ? match[1] : kind
      document.body.appendChild(a)
      a.click()
      a.remove()
      window.URL.revokeObjectURL(url)
    } catch (err) {
      setError(err.response?.data?.detail || 'Не удалось скачать файл')
    }
  }

  async function startEdit() {
    try {
      const [subjRes, dirRes, grpRes] = await Promise.all([
        API.get('/subjects/'),
        API.get('/subjects/directions'),
        API.get('/groups/').catch(() => ({ data: [] })),
      ])
      setSubjects(subjRes.data)
      setDirections(dirRes.data)
      setEditGroups(grpRes.data || [])
    } catch (e) {
      console.error('Не удалось загрузить справочники:', e)
    }
    const initial = {
      title: task.title || '',
      description: task.description || '',
      criteria: task.criteria || '',
      dependency_ids: task.dependency_ids || [],
      deadline: task.deadline ? task.deadline.slice(0, 16) : '',
      visibility: task.group_id ? 'group' : (task.visibility || 'personal'),
      group_id: task.group_id ? String(task.group_id) : '',
      subject_id: task.subject_id ? String(task.subject_id) : '',
      direction_id: task.direction_id ? String(task.direction_id) : '',
      task_type: task.task_type || 'normal',
      d: task.d !== null && task.d !== undefined ? String(task.d) : '',
      k_hard: task.k_hard !== null && task.k_hard !== undefined ? String(task.k_hard) : '',
      links: (task.links && task.links.length > 0 ? task.links : [{ title: '', url: '' }]).map((l) => ({ title: l.title || '', url: l.url || '' })),
    }
    setEditForm(initial)
    setEditInitial(initial)
    setEditing(true)
  }

  async function saveEdit(e) {
    e.preventDefault()
    if (saving) return
    if (!checkDeadline(e.currentTarget.elements.namedItem('deadline'))) {
      setError(deadlineHint)
      return
    }
    if (!editForm.title.trim() || !editForm.description.trim() && !editFiles.description_file && !task.description_file_name) {
      setError('Укажите название и описание (или загрузите файл с описанием).')
      return
    }
    setSaving(true)
    setError('')
    try {
      const formData = new FormData()
      formData.append('title', editForm.title)
      formData.append('description', editForm.description)
      formData.append('criteria', editForm.criteria)
      formData.append('deadline', editForm.deadline || '')
      formData.append('visibility', editForm.visibility)
      formData.append('group_id', editForm.group_id || '')
      formData.append('subject_id', editForm.subject_id || '')
      formData.append('direction_id', editForm.direction_id || '')
      formData.append('task_type', editForm.task_type || 'normal')
      if (task.parent_task_id) formData.append('dependency_ids_json', JSON.stringify(editForm.dependency_ids))
      formData.append('links_json', JSON.stringify((editForm.links || []).filter((l) => l.url.trim())))
      // Оценки объёма/сложности отправляем, только если пользователь их изменил вручную;
      // иначе бэкенд пересчитает их через LLM по обновлённым данным
      if (editInitial && editForm.d !== editInitial.d && editForm.d !== '') formData.append('d', editForm.d)
      if (editInitial && editForm.k_hard !== editInitial.k_hard && editForm.k_hard !== '') formData.append('k_hard', editForm.k_hard)
      if (editFiles.task_file) formData.append('task_file', editFiles.task_file)
      if (editFiles.criteria_file) formData.append('criteria_file', editFiles.criteria_file)
      if (editFiles.description_file) formData.append('description_file', editFiles.description_file)

      await API.put('/tasks/' + id, formData, {
        headers: { 'Content-Type': 'multipart/form-data' },
      })
      setEditing(false)
      await loadTask()
    } catch (err) {
      setError(formError(err, 'Ошибка сохранения задачи'))
    } finally {
      setSaving(false)
    }
  }

  if (loading) return (
    <div className="flex items-center justify-center min-h-[400px]">
      <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600" />
    </div>
  )

  if (error && !task) return (
    <div className="max-w-2xl mx-auto text-center py-10">
      <h2 className="text-red-600 font-semibold mb-2">Ошибка</h2>
      <p className="text-gray-600">{error}</p>
      <button onClick={() => navigate(-1)} className="mt-4 bg-blue-600 text-white px-4 py-2 rounded hover:bg-blue-700">
        Назад
      </button>
    </div>
  )

  const isAuthor = user && task.author_username === user.username
  const solvedByMe = task.has_submitted_by_me === true
  const isApproved = task.is_approved === true
  const isLocked = task.is_locked === true

  const [statusLabel, statusCls] = taskStatuses[task.work_status] || taskStatuses.approval
  const scopeLocked = !!(task.parent_task_id || task.subtasks_count)

  const files = [
    { kind: 'task', label: 'Файл с заданием', name: task.task_file_name },
    { kind: 'criteria', label: 'Файл с критериями', name: task.criteria_file_name },
    { kind: 'description', label: 'Файл с описанием', name: task.description_file_name },
  ].filter((f) => f.name)

  const inputClass = 'w-full px-3 py-2 border border-gray-300 rounded-md focus:ring-2 focus:ring-blue-500 outline-none'
  const fileClass = 'block w-full text-sm text-gray-500 file:mr-4 file:py-2 file:px-4 file:rounded-md file:border-0 file:text-sm file:font-semibold file:bg-blue-50 file:text-blue-700 hover:file:bg-blue-100'

  return (
    <div className="max-w-3xl mx-auto">
      <div className="mb-6 flex justify-between items-center flex-wrap gap-2">
        <Link to="/" className="flex items-center gap-2 text-blue-600 hover:text-blue-700">
          <ArrowLeft className="w-4 h-4" /> Назад к задачам
        </Link>
        <div className="flex gap-2 flex-wrap">
          {isAuthor && !isLocked && (
            <button
              onClick={editing ? () => setEditing(false) : startEdit}
              className="bg-gray-100 text-gray-700 px-4 py-2 rounded-md hover:bg-gray-200 transition flex items-center gap-2 font-medium text-sm border border-gray-200"
            >
              <Edit2 className="w-4 h-4" /> {editing ? 'Отменить редактирование' : 'Редактировать'}
            </button>
          )}
          <Link to="/tasks/create" className="bg-blue-600 text-white px-4 py-2 rounded-md hover:bg-blue-700 transition flex items-center gap-2 font-medium text-sm">
            <Edit2 className="w-4 h-4" /> Создать ещё
          </Link>
        </div>
      </div>

      {error && <div role="alert" className="mb-4 p-3 bg-red-50 border border-red-200 rounded text-red-700 text-sm">{error}</div>}

      <div className="bg-white border border-gray-200 rounded-xl p-4 sm:p-5">
        <div className="flex flex-wrap justify-between items-start gap-3 mb-4">
          <div className="min-w-0">
            <h1 className="break-words text-2xl font-bold text-gray-800">{task.title}</h1>
            <p className="break-words whitespace-pre-wrap text-gray-600 text-sm mt-1">{task.description || 'Без описания'}</p>
          </div>
          <span className={'text-xs font-medium px-2 py-1 rounded whitespace-nowrap ' + statusCls}>{statusLabel}</span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-2 mb-5 text-sm">
          <div className="bg-gray-50 p-3 rounded-lg flex items-center gap-2">
            <BookOpen className="w-4 h-4 text-gray-500" />
            <span className="text-gray-500">Предмет:</span><span className="font-medium text-gray-800">{task.subject_name || '—'}</span>
          </div>
          <div className="bg-gray-50 p-3 rounded-lg flex items-center gap-2">
            <Compass className="w-4 h-4 text-gray-500" />
            <span className="text-gray-500">Направление:</span><span className="font-medium text-gray-800">{task.direction_name || '—'}</span>
          </div>
          <div className="bg-gray-50 p-3 rounded-lg flex items-center gap-2">
            <FileText className="w-4 h-4 text-gray-500" />
            <span className="text-gray-500">Тип задачи:</span><span className="font-medium text-gray-800">{task.task_type === 'simple' ? 'Простая (без LLM)' : task.task_type === 'defense' ? 'С защитой' : task.task_type === 'live_check' ? 'Живая проверка' : 'Обычная (проверка LLM)'}{task.is_team ? ' · командная' : ''}{task.parent_task_id ? ' · подзадача' : ''}</span>
          </div>
          <div className="bg-blue-50 p-3 rounded-lg flex items-center gap-2">
            <Gauge className="w-4 h-4 text-blue-500" />
            <span className="text-gray-500">Объём (D) от LLM:</span><span className="font-bold text-blue-600">{task.d ?? '—'}</span>
          </div>
          <div className="bg-purple-50 p-3 rounded-lg flex items-center gap-2">
            <BarChart3 className="w-4 h-4 text-purple-500" />
            <span className="text-gray-500">Сложность (K_hard) от LLM:</span><span className="font-bold text-purple-600">{task.k_hard ?? '—'}</span>
          </div>
          <div className="bg-gray-50 p-3 rounded-lg flex items-center gap-2">
            <Clock className="w-4 h-4 text-gray-500" />
            <span className="text-gray-500">Дедлайн (DDL):</span><span className="font-medium text-gray-800">{fmtDate(task.deadline)}</span>
          </div>
          <div className="bg-gray-50 p-3 rounded-lg flex items-center gap-2">
            <Users className="w-4 h-4 text-gray-500" />
            <span className="text-gray-500">Автор:</span><span className="font-medium text-gray-800">{task.author_username}</span>
          </div>
          <div className="bg-gray-50 p-3 rounded-lg flex items-center gap-2">
            <Eye className="w-4 h-4 text-gray-500" />
            <span className="text-gray-500">Видимость:</span><span className="font-medium text-gray-800">{task.visibility === 'group' ? 'Группа: ' + (task.group_name || '—') : task.visibility === 'personal' ? 'Личная' : 'Общая'}</span>
          </div>
          <div className="bg-gray-50 p-3 rounded-lg flex items-center gap-2">
            <CheckCircle className="w-4 h-4 text-gray-500" />
            <span className="text-gray-500">Одобрение:</span>
            <span className="font-medium text-gray-800">{task.approvals_count}/{task.approvals_needed}{task.approvers && task.approvers.length > 0 ? ' · ' + task.approvers.join(', ') : ''}</span>
          </div>
        </div>

        {(task.d === null || task.d === undefined) && (
          <p className="text-xs text-blue-700 bg-blue-50 border border-blue-100 rounded p-3 -mt-3 mb-4">
            Прочерк в объёме означает: LLM не смогла определить параметры для этой задачи
            (не было ответа модели либо задача создана до включения расчёта). Отредактируйте задачу —
            параметры пересчитаются, либо задайте объём и сложность вручную в форме редактирования.
          </p>
        )}

        {/* Одна кнопка: Одобрить / Сдать отчёт / Уже решено */}
        <div className="mb-6">
          {task.subtasks_count ? (
            <p className="text-sm text-gray-600">Результат складывается из подзадач. Отдельный отчёт по родителю не нужен.</p>
          ) : task.blocked_by_ids?.length ? (
            <p className="text-sm text-orange-800">Сдача откроется после завершения зависимостей.</p>
          ) : solvedByMe ? (
            <button disabled className="w-full bg-gray-400 text-white py-3 rounded-md flex items-center justify-center gap-2 font-medium cursor-not-allowed">
              <XCircle className="w-4 h-4" /> Уже решено вами
            </button>
          ) : !isApproved ? (
            <>
              <button
                onClick={approveCriteria}
                disabled={approving || (task.visibility !== 'public' && !isAuthor)}
                className="w-full bg-yellow-600 text-white py-3 rounded-md hover:bg-yellow-700 transition disabled:opacity-60 flex items-center justify-center gap-2 font-medium"
              >
                {approving ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle className="w-4 h-4" />}
                Одобрить задачу ({task.approvals_count}/{task.approvals_needed})
              </button>
              <p className="text-xs text-gray-500 mt-2 flex items-center gap-1">
                <AlertTriangle className="w-3 h-3" />
                {task.visibility === 'group'
                  ? 'Групповую задачу одобряет автор. После одобрения кнопка сменится на «Сдать отчёт».'
                  : task.visibility === 'personal'
                  ? 'Личную задачу одобряет только автор. После одобрения кнопка сменится на «Сдать отчёт».'
                  : 'Публичную задачу должны одобрить 3 пользователя (включая автора). После этого кнопка сменится на «Сдать отчёт».'}
                {task.approved_by_me ? ' Вы уже одобрили эту задачу.' : ''}
              </p>
            </>
          ) : task.can_submit ? (
            <Link
              to={'/submission/new?task=' + task.id}
              className="w-full bg-green-600 text-white py-3 rounded-md hover:bg-green-700 transition flex items-center justify-center gap-2 font-medium"
            >
              <FileText className="w-4 h-4" /> Сдать отчёт
            </Link>
          ) : <p className="text-sm text-gray-600">Для вас доступен только просмотр.</p>}
          {isLocked && !solvedByMe && (
            <p className="text-xs text-gray-500 mt-2 flex items-center gap-1">
              <Lock className="w-3 h-3" /> Задача зафиксирована после первой сдачи (редактирование недоступно), но отчёт по ней ещё можно сдать.
            </p>
          )}
        </div>

        {(isAuthor || task.is_team || task.subtasks_count > 0 || task.parent_task_id) && (
          <div className="bg-white border border-purple-200 rounded-lg p-5 mb-6">
            <h3 className="font-bold text-gray-800 mb-1">{task.parent_task_id ? 'Место в плане' : 'Подзадачи'}</h3>
            {task.parent_task_id ? (
              <div className="space-y-2 text-sm text-gray-600">
                <Link to={'/tasks/' + task.parent_task_id} className="text-blue-700 hover:underline">← Родительская задача</Link>
                {!!task.dependency_ids?.length && <ul>{task.dependency_ids.map((dep) => <li key={dep}>
                  Зависимость: <Link className="text-blue-700 hover:underline" to={'/tasks/' + dep}>{siblings.find((s) => s.id === dep)?.title || `Задача №${dep}`}</Link>
                  {' · '}{task.blocked_by_ids.includes(dep) ? 'не завершена' : 'готова'}
                </li>)}</ul>}
              </div>
            ) : (
              <>
                <p className="text-sm text-gray-600 mb-2">Готово подзадач: {task.subtasks_done}/{task.subtasks_count}.{task.is_team ? ' Если все зачтены, начисляется командный бонус.' : ''}</p>
                {!!task.subtasks_count && <progress aria-label="Прогресс подзадач" className="w-full h-2 mb-2 accent-purple-700" max="100" value={task.progress} />}
                {task.d !== null && task.d !== undefined && task.d >= 7 && subtasks.length === 0 && (
                  <p className="text-xs text-purple-700 bg-purple-50 border border-purple-200 rounded p-2 mb-2">Задача большая (D={task.d}) — LLM может предложить разбить её на подзадачи для команды.</p>
                )}
                {subtasks.length > 0 ? (
                  <div className="space-y-1.5 mb-3">
                    {subtasks.map((st) => (
                      <div key={st.id} className="flex items-center justify-between bg-gray-50 border border-gray-200 rounded px-3 py-2">
                        <Link to={'/tasks/' + st.id} className="text-blue-600 hover:underline text-sm font-medium">{st.title}</Link>
                        <span className="text-xs text-gray-600">{taskStatuses[st.work_status]?.[0]}</span>
                      </div>
                    ))}
                  </div>
                ) : <p className="text-sm text-gray-500 mb-3">Подзадач пока нет.</p>}
                {isAuthor && !task.is_locked && !decomposeDraft && (
                  <div className="flex flex-wrap gap-2">
                    <button onClick={() => setDecomposeDraft([{ title: '', description: '', criteria: '', dependency_ids: [] }])} className="text-sm bg-blue-600 text-white px-4 py-2 rounded hover:bg-blue-700">Добавить подзадачу</button>
                    {subtasks.length === 0 && task.is_team && (
                  <button onClick={proposeDecompose} disabled={decomposing} className="text-sm bg-purple-600 text-white px-4 py-2 rounded hover:bg-purple-700 disabled:opacity-60">
                    {decomposing ? 'LLM предлагает подзадачи…' : '🤖 Разбить на подзадачи (LLM предложит, поля заполнятся сами)'}
                  </button>
                    )}
                  </div>
                )}
                {decomposeDraft && (
                  <div className="space-y-3 mt-3">
                    <p className="text-sm text-gray-600">Дедлайн и область видимости наследуются от родительской задачи.</p>
                    {decomposeDraft.map((st, idx) => (
                      <div key={idx} className="border border-gray-200 rounded p-3 space-y-2 bg-gray-50">
                        <input value={st.title} onChange={(e) => setDecomposeDraft(decomposeDraft.map((x, i) => i === idx ? { ...x, title: e.target.value } : x))} className="w-full px-2 py-1.5 border border-gray-300 rounded text-sm" placeholder="Название подзадачи" />
                        <textarea rows={2} value={st.description} onChange={(e) => setDecomposeDraft(decomposeDraft.map((x, i) => i === idx ? { ...x, description: e.target.value } : x))} className="w-full px-2 py-1.5 border border-gray-300 rounded text-sm" placeholder="Описание подзадачи" />
                        <textarea rows={2} value={st.criteria} onChange={(e) => setDecomposeDraft(decomposeDraft.map((x, i) => i === idx ? { ...x, criteria: e.target.value } : x))} className="w-full px-2 py-1.5 border border-gray-300 rounded text-sm" placeholder="Критерии подзадачи" />
                        {!!subtasks.length && <fieldset className="space-y-1">
                          <legend className="text-sm font-medium">Зависимости</legend>
                          {subtasks.map((child) => <label key={child.id} className="flex items-center gap-2 text-sm">
                            <input type="checkbox" checked={(st.dependency_ids || []).includes(child.id)} onChange={(e) => setDecomposeDraft(decomposeDraft.map((x, i) => i !== idx ? x : {
                              ...x, dependency_ids: e.target.checked ? [...(x.dependency_ids || []), child.id] : (x.dependency_ids || []).filter((v) => v !== child.id),
                            }))} />{child.title}
                          </label>)}
                        </fieldset>}
                        <button onClick={() => setDecomposeDraft(decomposeDraft.filter((_, i) => i !== idx))} className="text-xs text-red-500 hover:underline">Удалить подзадачу</button>
                      </div>
                    ))}
                    <div className="flex gap-2">
                      <button onClick={createSubtasksFromDraft} disabled={addingSubtasks} className="text-sm bg-purple-600 text-white px-4 py-2 rounded hover:bg-purple-700 disabled:opacity-50">Создать подзадачи</button>
                      <button onClick={() => setDecomposeDraft(null)} className="text-sm bg-gray-100 border border-gray-200 px-4 py-2 rounded hover:bg-gray-200">Отмена</button>
                    </div>
                  </div>
                )}
                {decomposeError && <div role="alert" className="mt-3 p-3 bg-red-50 border border-red-200 rounded text-red-700 text-sm">{decomposeError}</div>}
              </>
            )}
          </div>
        )}

        <div className="flex gap-2 border-b border-gray-200 mb-4">
          <button
            onClick={() => setTab('task')}
            className={'px-4 py-2 text-sm font-medium border-b-2 -mb-px ' + (tab === 'task' ? 'border-blue-600 text-blue-600' : 'border-transparent text-gray-500 hover:text-gray-700')}
          >
            Задача
          </button>
          <button
            onClick={() => setTab('history')}
            className={'px-4 py-2 text-sm font-medium border-b-2 -mb-px flex items-center gap-1 ' + (tab === 'history' ? 'border-blue-600 text-blue-600' : 'border-transparent text-gray-500 hover:text-gray-700')}
          >
            <History className="w-3 h-3" /> История сдач ({submissions.length})
          </button>
          <button
            onClick={() => setTab('revisions')}
            className={'px-4 py-2 text-sm font-medium border-b-2 -mb-px flex items-center gap-1 ' + (tab === 'revisions' ? 'border-blue-600 text-blue-600' : 'border-transparent text-gray-500 hover:text-gray-700')}
          >
            <History className="w-3 h-3" /> История изменений ({revisions.length})
          </button>
        </div>

        {tab === 'task' && (
          <div>
            {editing && editForm ? (
              <form onSubmit={saveEdit} className="space-y-4 mb-6 bg-yellow-50 border border-yellow-200 rounded-lg p-4">
                <h3 className="font-semibold text-gray-800 text-sm flex items-center gap-2">
                  <Edit2 className="w-4 h-4 text-yellow-600" /> Редактирование задачи
                </h3>
                <p className="text-xs text-yellow-700 flex items-center gap-1">
                  <AlertTriangle className="w-3 h-3" /> Сохранение сбросит одобрение — задачу снова нужно будет одобрить. Параметры D и K_hard пересчитает LLM.
                </p>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Название</label>
                  <input required maxLength={200} className={inputClass} value={editForm.title} onChange={(e) => setEditForm({ ...editForm, title: e.target.value })} />
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Предмет</label>
                    <select className={inputClass} value={editForm.subject_id} onChange={(e) => setEditForm({ ...editForm, subject_id: e.target.value })}>
                      <option value="">Выберите предмет</option>
                      {subjects.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                    </select>
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Направление</label>
                    <select className={inputClass} value={editForm.direction_id} onChange={(e) => setEditForm({ ...editForm, direction_id: e.target.value })}>
                      <option value="">Выберите направление</option>
                      {directions.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                    </select>
                  </div>
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Описание</label>
                  <textarea rows={4} className={inputClass} value={editForm.description} onChange={(e) => setEditForm({ ...editForm, description: e.target.value })} />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Критерии оценивания</label>
                  <textarea rows={3} className={inputClass} value={editForm.criteria} onChange={(e) => setEditForm({ ...editForm, criteria: e.target.value })} />
                </div>
                {!!task.parent_task_id && siblings.some((s) => s.id < task.id) && (
                  <fieldset className="space-y-1">
                    <legend className="text-sm font-medium">Зависимости от более ранних подзадач</legend>
                    {siblings.filter((s) => s.id < task.id).map((s) => (
                      <label key={s.id} className="flex items-center gap-2 text-sm">
                        <input type="checkbox" checked={editForm.dependency_ids.includes(s.id)} onChange={(e) => setEditForm({
                          ...editForm, dependency_ids: e.target.checked ? [...editForm.dependency_ids, s.id] : editForm.dependency_ids.filter((v) => v !== s.id),
                        })} />{s.title}
                      </label>
                    ))}
                  </fieldset>
                )}
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Тип задачи</label>
                  <select className={inputClass} value={editForm.task_type || 'normal'} onChange={(e) => setEditForm({ ...editForm, task_type: e.target.value })}>
                    <option value="normal">Обычная — проверка LLM по критериям</option>
                    <option value="simple">Простая — без LLM: отметил «написал» (+10), реальный результат вводит пользователь</option>
                    <option value="defense">С защитой — после LLM ещё 5 проверочных вопросов</option>
                    <option value="live_check">Живая проверка — после LLM отзыв участников группы</option>
                  </select>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Область видимости</label>
                    <select disabled={scopeLocked} className={inputClass} value={editForm.visibility} onChange={(e) => setEditForm({ ...editForm, visibility: e.target.value, group_id: e.target.value === 'group' ? editForm.group_id : '' })}>
                      <option value="personal">Личная (только для автора)</option>
                      <option value="public">Общая (для всех участников)</option>
                      <option value="group">Группа (только участники группы)</option>
                    </select>
                    {editForm.visibility === 'group' && (
                      <select disabled={scopeLocked} className={inputClass + ' mt-2'} value={editForm.group_id || ''} onChange={(e) => setEditForm({ ...editForm, group_id: e.target.value })} data-testid="edit-group-select">
                        <option value="">Выберите группу…</option>
                        {editGroups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
                      </select>
                    )}
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Дедлайн (обязательно, с точностью до получаса)</label>
                    <input name="deadline" type="datetime-local" required step="1800" className={inputClass} value={editForm.deadline} onChange={(e) => { checkDeadline(e.target); setEditForm({ ...editForm, deadline: e.target.value }); if (e.target.validationMessage) setError(deadlineHint) }} />
                  </div>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Объём (D) от LLM — можно поправить вручную</label>
                    <input
                      type="number" min="1" max="10" step="1"
                      className={inputClass}
                      value={editForm.d}
                      onChange={(e) => setEditForm({ ...editForm, d: e.target.value })}
                      placeholder="1–10, сейчас не определён"
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium text-gray-700 mb-1">Сложность (K_hard) от LLM — можно поправить вручную</label>
                    <input
                      type="number" min="0.5" max="3" step="0.1"
                      className={inputClass}
                      value={editForm.k_hard}
                      onChange={(e) => setEditForm({ ...editForm, k_hard: e.target.value })}
                      placeholder="0.5–3.0"
                    />
                  </div>
                </div>
                <p className="text-xs text-gray-500">
                  Если оценки не менять, после сохранения их пересчитает LLM по обновлённому описанию и файлам.
                  Изменённые вручную значения будут сохранены как есть.
                </p>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Новый файл с заданием (опц.)</label>
                  <input type="file" className={fileClass} onChange={(e) => setEditFiles({ ...editFiles, task_file: e.target.files[0] || null })} />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Новый файл с критериями (опц.)</label>
                  <input type="file" className={fileClass} onChange={(e) => setEditFiles({ ...editFiles, criteria_file: e.target.files[0] || null })} />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Новый файл с описанием (опц.)</label>
                  <input type="file" className={fileClass} onChange={(e) => setEditFiles({ ...editFiles, description_file: e.target.files[0] || null })} />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Ссылки (описание + ссылка)</label>
                  <div className="space-y-2">
                    {(editForm.links || []).map((link, idx) => (
                      <div key={idx} className="flex gap-2">
                        <input
                          type="text"
                          className="w-2/5 px-3 py-2 border border-gray-300 rounded-md text-sm"
                          value={link.title}
                          onChange={(e) => setEditForm({ ...editForm, links: editForm.links.map((l, i) => (i === idx ? { ...l, title: e.target.value } : l)) })}
                          placeholder="Описание ссылки"
                        />
                        <input
                          type="url"
                          className="flex-1 px-3 py-2 border border-gray-300 rounded-md text-sm"
                          value={link.url}
                          onChange={(e) => setEditForm({ ...editForm, links: editForm.links.map((l, i) => (i === idx ? { ...l, url: e.target.value } : l)) })}
                          placeholder="https://example.com/material"
                        />
                        {editForm.links.length > 1 && (
                          <button
                            type="button"
                            onClick={() => setEditForm({ ...editForm, links: editForm.links.filter((_, i) => i !== idx) })}
                            className="text-xs text-red-500 hover:underline px-1"
                          >
                            Удалить
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                  <button
                    type="button"
                    onClick={() => setEditForm({ ...editForm, links: [...(editForm.links || []), { title: '', url: '' }] })}
                    className="mt-2 text-xs bg-gray-100 text-gray-700 px-3 py-1.5 rounded hover:bg-gray-200 border border-gray-200"
                  >
                    + Добавить ссылку
                  </button>
                </div>
                <button
                  type="submit"
                  disabled={saving}
                  className="bg-blue-600 text-white px-4 py-2 rounded-md hover:bg-blue-700 transition disabled:opacity-60 flex items-center gap-2 font-medium text-sm"
                >
                  {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle className="w-4 h-4" />}
                  Сохранить (одобрение сбросится)
                </button>
              </form>
            ) : null}

            <div className="mb-6">
              <h3 className="text-sm font-semibold text-gray-700 mb-2">Описание</h3>
              <p className="text-gray-700 whitespace-pre-wrap bg-gray-50 border border-gray-100 rounded-lg p-4">{task.description || '—'}</p>
            </div>

            <div className="mb-6">
              <h3 className="text-sm font-semibold text-gray-700 mb-2">Критерии оценивания</h3>
              <p className="text-gray-700 whitespace-pre-wrap bg-gray-50 border border-gray-100 rounded-lg p-4">{task.criteria || '—'}</p>
            </div>

            {task.links && task.links.length > 0 && (
              <div className="mb-6">
                <h3 className="text-sm font-semibold text-gray-700 mb-3">Ссылки</h3>
                <div className="space-y-2">
                  {task.links.map((link, idx) => {
                    const chatPrefix = `${window.location.origin}/study-chat?`
                    const internal = link.url.startsWith(chatPrefix)
                    const title = <span className="block text-sm font-medium text-blue-600 hover:underline truncate">{link.title || link.url}</span>
                    return <div key={idx} className="flex items-center justify-between bg-gray-50 border border-gray-200 rounded-lg px-4 py-3">
                      {internal ? <Link to={link.url.slice(window.location.origin.length)} className="min-w-0">{title}</Link> : (
                        <a href={link.url} target="_blank" rel="noopener noreferrer" className="min-w-0">
                          {title}
                          <span className="block text-xs text-gray-500 truncate">{link.url}</span>
                        </a>
                      )}
                    </div>
                  })}
                </div>
              </div>
            )}

            <div>
              <h3 className="text-sm font-semibold text-gray-700 mb-3">Прикреплённые файлы</h3>
              {files.length === 0 ? (
                <p className="text-sm text-gray-500 bg-gray-50 border border-gray-200 rounded-lg p-4">Файлы не прикреплены.</p>
              ) : (
                <div className="space-y-2">
                  {files.map((f) => (
                    <div key={f.kind} className="flex items-center justify-between bg-gray-50 border border-gray-200 rounded-lg px-4 py-3">
                      <div className="min-w-0">
                        <div className="text-xs text-gray-500 uppercase">{f.label}</div>
                        <div className="text-sm font-medium text-gray-800 truncate">{f.name || f.kind}</div>
                      </div>
                      <button
                        onClick={() => downloadFile(f.kind)}
                        className="ml-4 shrink-0 bg-blue-50 text-blue-600 px-3 py-1.5 rounded hover:bg-blue-100 border border-blue-200 text-xs flex items-center gap-1"
                      >
                        <Download className="w-3 h-3" /> Скачать
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {tab === 'history' && (
          <div>
            {submissions.length === 0 ? (
              <p className="text-sm text-gray-500 bg-gray-50 border border-gray-200 rounded-lg p-4">Сдач по этой задаче пока нет.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left text-xs text-gray-500 border-b border-gray-200">
                      <th className="py-2 pr-3">Пользователь</th>
                      <th className="py-2 pr-3">Статус</th>
                      <th className="py-2 pr-3">Балл S</th>
                      <th className="py-2 pr-3">Дата</th>
                      <th className="py-2">Обоснование</th>
                    </tr>
                  </thead>
                  <tbody>
                    {submissions.map((s) => (
                      <tr key={s.id} className="border-b border-gray-100 align-top">
                        <td className="py-2 pr-3 font-medium text-gray-800 whitespace-nowrap">{s.username || s.user_id}</td>
                        <td className="py-2 pr-3 whitespace-nowrap">{s.status}</td>
                        <td className="py-2 pr-3 whitespace-nowrap">{s.final_score ?? '—'}</td>
                        <td className="py-2 pr-3 whitespace-nowrap">{fmtDate(s.created_at)}</td>
                        <td className="py-2 text-gray-600">{s.justification || '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {tab === 'revisions' && (
          <div data-testid="task-revisions">
            <p className="text-sm text-gray-500 mb-3">Каждая версия задачи после создания и содержательного редактирования: кто изменил, когда и какие поля. Текущая версия — сверху.</p>
            {revisions.length === 0 ? (
              <p className="text-sm text-gray-500 bg-gray-50 border border-gray-200 rounded-lg p-4">История изменений пока пуста.</p>
            ) : (
              <div className="space-y-3">
                {revisions.map((rev, idx) => (
                  <div key={rev.id} className="bg-white border border-gray-200 rounded-lg p-4">
                    <div className="flex flex-wrap justify-between gap-2">
                      <span className="font-medium text-gray-800">Версия {rev.version_number}</span>
                      <span className="text-xs text-gray-500">{fmtDate(rev.created_at)} · {rev.editor_username || '—'}</span>
                    </div>
                    {rev.summary && <div className="text-sm text-gray-600 mt-1">{rev.summary}</div>}
                    {(rev.changed_fields || []).length > 0 && (
                      <div className="flex flex-wrap gap-1.5 mt-2">
                        {rev.changed_fields.map((f) => {
                          const prevSnap = revisions[idx + 1]?.snapshot
                          const before = revisionShortValue(f, prevSnap)
                          const after = revisionShortValue(f, rev.snapshot)
                          const label = before !== null && after !== null && prevSnap
                            ? `${revisionFieldLabel(f)}: ${before} → ${after}`
                            : revisionFieldLabel(f)
                          return (
                            <span key={f} className="text-xs bg-yellow-50 border border-yellow-200 text-yellow-800 rounded-full px-2 py-0.5">{label}</span>
                          )
                        })}
                      </div>
                    )}
                    <button onClick={() => setOpenRevisionId(openRevisionId === rev.id ? null : rev.id)} className="text-xs text-blue-600 hover:underline mt-2">
                      {openRevisionId === rev.id ? 'Скрыть содержимое версии' : 'Показать содержимое версии'}
                    </button>
                    {openRevisionId === rev.id && <RevisionSnapshot snapshot={rev.snapshot} />}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
