import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { ArrowLeft, FlaskConical, FolderKanban, Plus } from 'lucide-react'
import API from '../services/api'
import { formError } from '../services/formErrors'

const card = 'min-w-0 rounded-xl border border-slate-200 bg-white p-4 sm:p-5'
const field = 'mt-1 block w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm'
const primary = 'inline-flex items-center justify-center gap-2 rounded-md bg-indigo-700 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-800 disabled:opacity-50'
const secondary = 'inline-flex items-center justify-center gap-2 rounded-md border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50'
const back = 'inline-flex items-center gap-2 text-sm text-indigo-700 hover:underline'
const statuses = {
  idle: 'Не запущен', queued: 'В очереди', running: 'В работе', paused: 'На паузе',
  interrupted: 'Прерван', cancelled: 'Отменён', failed: 'Ошибка запуска', completed: 'Выполнен',
  orphaned: 'Требует сверки администратором',
}
const events = {
  plan: 'Подготовка плана', execution: 'Выполнение', checks_passed: 'Проверки пройдены',
  checks_failed: 'Проверки не пройдены', demo: 'Демонстрация готова',
}
const active = (job) => ['queued', 'running'].includes(job?.status)
const stamp = (value) => value ? new Date(value).toLocaleString('ru-RU') : '—'

function ErrorBox({ value }) {
  return value && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{value}</p>
}

function ProjectStatus({ job }) {
  const status = job?.status || 'idle'
  const colors = status === 'completed' ? 'bg-green-100 text-green-800'
    : status === 'failed' ? 'bg-red-100 text-red-800' : active(job) ? 'bg-indigo-100 text-indigo-800' : 'bg-slate-100 text-slate-700'
  return <span className={'inline-block rounded-full px-2.5 py-1 text-xs font-semibold ' + colors}>{statuses[status]}</span>
}

function Progress({ value }) {
  return <div className="flex items-center gap-3 text-sm text-slate-600">
    <progress aria-label="Прогресс проекта" value={value} max="100" className="h-2 flex-1 accent-indigo-700" />
    <span>{value}%</span>
  </div>
}

export function ProjectList() {
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  useEffect(() => {
    let live = true
    function refresh() {
      Promise.all([API.get('/projects/'), API.get('/projects/options')])
        .then(([list, options]) => { if (live) { setData({ items: list.data, options: options.data }); setError('') } })
        .catch((err) => { if (live) setError(formError(err, 'Не удалось загрузить проекты')) })
    }
    refresh()
    const timer = setInterval(refresh, 2500)
    return () => { live = false; clearInterval(timer) }
  }, [])
  return <div className="mx-auto max-w-5xl space-y-4">
    <header className="flex flex-wrap items-end justify-between gap-3">
      <div>
        <p className="text-xs font-semibold uppercase tracking-widest text-indigo-700">Исполнение · OpenCode</p>
        <h1 className="text-2xl font-bold text-slate-900">Проекты</h1>
        <p className="mt-1 text-sm text-slate-600">Рабочие области, прогресс и история запусков. Без сдачи отчёта и рейтинга.</p>
      </div>
      {data?.options.can_create && <Link to="/projects/new" className={primary}><Plus size={16} /> Новый проект</Link>}
    </header>
    <ErrorBox value={error} />
    {!data && !error && <p role="status">Загрузка проектов…</p>}
    {data?.options.mode === 'mock' && <p className="rounded-lg bg-indigo-50 p-3 text-sm text-indigo-800"><FlaskConical size={16} className="mr-2 inline" />Тестовый режим: без OpenCode, сети и изменений файлов.</p>}
    {data && !data.items.length && <p className={card}>{data.options.can_create ? 'Пока нет проектов. Создайте первый проект или откройте задачу.' : 'Доступных проектов нет. Создание требует локального разрешения администратора.'}</p>}
    <div className="grid gap-3 lg:grid-cols-2">
      {data?.items.map((p) => <Link key={p.id} to={`/projects/${p.id}`} className={card + ' block space-y-3 transition hover:border-indigo-400'}>
        <div className="flex flex-wrap justify-between gap-2"><FolderKanban size={20} className="text-indigo-700" /><ProjectStatus job={p.job} /></div>
        <h2 className="break-words font-bold text-slate-900">{p.title}</h2>
        <p className="break-words text-sm text-slate-600">{p.workspace_label} · {p.mode === 'mock' ? 'Mock' : 'OpenCode'} · {p.is_owner ? 'Владелец' : 'Чтение'}</p>
        <Progress value={p.job?.progress || 0} />
      </Link>)}
    </div>
  </div>
}

export function ProjectEditor({ project, onSaved }) {
  const navigate = useNavigate()
  const [options, setOptions] = useState(null)
  const [groups, setGroups] = useState([])
  const [form, setForm] = useState(() => ({
    title: project?.title || '', description: project?.description || '', criteria: project?.criteria || '',
    workspace: project?.workspace || '', model: project?.model || '', group_id: project?.group_id || '',
  }))
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  useEffect(() => {
    let live = true
    Promise.all([API.get('/projects/options'), API.get('/groups/')]).then(([opts, res]) => {
      if (live) { setOptions(opts.data); setGroups(res.data) }
    }).catch((err) => { if (live) setError(formError(err, 'Не удалось загрузить настройки проекта')) })
    return () => { live = false }
  }, [])
  const models = options?.workspaces.find((ws) => ws.id === form.workspace)?.models || []
  const set = (key, value) => setForm((old) => ({ ...old, [key]: value }))
  async function submit(e) {
    e.preventDefault()
    if (saving) return
    setError('')
    for (const [key, label] of [['title', 'название'], ['description', 'цель'], ['criteria', 'критерии готовности']]) {
      if (!form[key].trim()) { setError(`Укажите ${label}.`); e.currentTarget.elements.namedItem(key)?.focus(); return }
    }
    setSaving(true)
    const payload = { ...form, group_id: form.group_id ? Number(form.group_id) : null }
    try {
      const { data } = project ? await API.put(`/projects/${project.id}`, payload) : await API.post('/projects/', payload)
      if (project) onSaved(data)
      else navigate(`/projects/${data.id}`)
    } catch (err) {
      setError(formError(err))
    } finally {
      setSaving(false)
    }
  }
  return <section className={card + ' max-w-2xl space-y-3'}>
    <h2 className="text-lg font-semibold text-slate-900">{project ? 'Настройки проекта' : 'Цель и параметры запуска'}</h2>
    <ErrorBox value={error} />
    {!options && !error && <p role="status">Загрузка разрешённых настроек…</p>}
    {options && !options.can_create && <p>Создание проектов не разрешено для этой учётной записи.</p>}
    {options?.can_create && <form onSubmit={submit} className="space-y-4">
      <label className="block text-sm font-medium">Название<input name="title" className={field} maxLength={200} required value={form.title} onChange={(e) => set('title', e.target.value)} /></label>
      <label className="block text-sm font-medium">Цель проекта<textarea name="description" className={field} rows={3} maxLength={8000} required value={form.description} onChange={(e) => set('description', e.target.value)} /></label>
      <label className="block text-sm font-medium">Критерии готовности<textarea name="criteria" className={field} rows={3} maxLength={4000} required value={form.criteria} onChange={(e) => set('criteria', e.target.value)} /></label>
      <p className="text-xs text-slate-500">{options.mode === 'mock' ? 'Тестовые запуски не отправляют текст внешней модели.' : 'Только синтетические данные. При запуске цель и критерии передаются настроенной модели.'}</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block text-sm font-medium">Рабочая область
          <select className={field} required disabled={!!project?.job} value={form.workspace} onChange={(e) => {
            const ws = options.workspaces.find((item) => item.id === e.target.value)
            setForm((old) => ({ ...old, workspace: ws?.id || '', model: ws?.models[0] || '' }))
          }}>
            <option value="">Выберите область…</option>
            {options.workspaces.map((ws) => <option key={ws.id} value={ws.id}>{ws.label}</option>)}
          </select>
        </label>
        <label className="block text-sm font-medium">Модель
          <select className={field} required disabled={!!project?.job || !models.length} value={form.model} onChange={(e) => set('model', e.target.value)}>
            <option value="">Выберите модель…</option>
            {models.map((model) => <option key={model}>{model}</option>)}
          </select>
        </label>
      </div>
      <label className="block text-sm font-medium">Доступ к просмотру
        <select className={field} value={form.group_id} onChange={(e) => set('group_id', e.target.value)}>
          <option value="">Только я</option>
          {groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
        </select>
      </label>
      <p className="text-xs text-slate-500">Только владелец меняет настройки и управляет очередью. Группа видит карточку и журнал.</p>
      <button className={primary} disabled={saving}>{saving ? 'Сохраняем…' : project ? 'Сохранить проект' : 'Создать проект'}</button>
    </form>}
  </section>
}

export function NewProject() {
  return <div className="mx-auto max-w-3xl space-y-4">
    <Link to="/projects" className={back}><ArrowLeft size={16} /> Проекты</Link>
    <h1 className="text-2xl font-bold text-slate-900">Новый проект</h1>
    <ProjectEditor />
  </div>
}

export function ProjectDetail() {
  const { id } = useParams()
  const [project, setProject] = useState(null)
  const [error, setError] = useState('')
  const [pending, setPending] = useState(false)
  const [editing, setEditing] = useState(false)
  const [older, setOlder] = useState(null)
  const [extra, setExtra] = useState([])
  const [showDemo, setShowDemo] = useState(false)

  useEffect(() => {
    let live = true
    let timer
    setProject(null); setError(''); setEditing(false); setExtra([]); setOlder(null); setShowDemo(false)
    async function read() {
      try {
        const { data } = await API.get(`/projects/${id}`)
        if (live) setProject((prev) => {
          if ((prev?.job?.id || 0) > (data.job?.id || 0)) return prev
          return data
        })
      } catch (err) {
        if (live) {
          if ([403, 404].includes(err.response?.status)) setProject(null)
          setError(formError(err, 'Не удалось загрузить проект'))
        }
      } finally {
        if (live) timer = setTimeout(read, 850)
      }
    }
    read()
    return () => { live = false; clearTimeout(timer) }
  }, [id])

  async function action(name) {
    setPending(true); setError('')
    try {
      const { data } = await API.post(`/projects/${id}/actions`, { action: name, expected_job_id: project.job?.id ?? null })
      setProject(data)
    } catch (err) { setError(formError(err, 'Не удалось выполнить действие')) }
    finally { setPending(false) }
  }

  async function more() {
    try {
      const { data } = await API.get(`/projects/${id}`, { params: { before: older ?? project.next_before } })
      setExtra((prev) => [...prev, ...data.history]); setOlder(data.next_before ?? 0)
    } catch (err) { setError(formError(err, 'Не удалось загрузить журнал')) }
  }

  const job = project?.job
  const history = [...(project?.history || []), ...extra].filter((row, idx, rows) => rows.findIndex((item) => item.id === row.id) === idx)
  const check = job?.events.findLast((e) => e === 'checks_passed' || e === 'checks_failed')
  const hasDemo = job?.status === 'completed' && job.events.includes('demo')
  return <div className="mx-auto max-w-5xl space-y-4">
    <Link to="/projects" className={back}><ArrowLeft size={16} /> Проекты</Link>
    <ErrorBox value={error} />
    {!project && !error && <p role="status">Загрузка проекта…</p>}
    {project && <>
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs font-semibold uppercase tracking-widest text-indigo-700">{project.mode === 'mock' ? 'Проект · Mock' : 'Проект · OpenCode'}</p>
          <h1 className="break-words text-2xl font-bold text-slate-900">{project.title}</h1>
          <p className="break-words text-sm text-slate-600">{project.workspace_label} · {project.model} · {project.is_owner ? 'Владелец' : 'Только чтение'}</p>
        </div>
        {project.can_run && <button className={secondary} disabled={active(job)} onClick={() => setEditing(!editing)}>{editing ? 'Свернуть настройки' : 'Редактировать проект'}</button>}
      </header>
      {editing && <ProjectEditor project={project} onSaved={(value) => { setProject(value); setEditing(false) }} />}
      <div className="grid gap-4 md:grid-cols-2">
        <section className={card + ' space-y-3'}>
          <h2 className="font-semibold text-slate-900">Цель</h2><p className="whitespace-pre-wrap break-words text-sm text-slate-700">{project.description}</p>
          <h2 className="font-semibold text-slate-900">Критерии готовности</h2><p className="whitespace-pre-wrap break-words text-sm text-slate-700">{project.criteria}</p>
        </section>
        <section className={card + ' space-y-3'} aria-label="Управление запуском">
          <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="font-semibold">Исполнение</h2><ProjectStatus job={job} /></div>
          <Progress value={job?.progress ?? 0} />
          {job?.requested && <p role="status" className="text-sm text-slate-600">{job.requested === 'pause' ? 'Ожидаем остановку…' : 'Отменяем запуск…'}</p>}
          {job?.status === 'failed' && <p className="text-sm text-red-800">Runner не завершил работу успешно. Проверьте этапы ниже и продолжите сессию либо начните новый запуск.</p>}
          {job?.status === 'orphaned' && <p className="text-sm text-red-800">После сбоя неизвестно, завершился ли изолированный процесс. До локальной сверки новые запуски заблокированы.</p>}
          {project.is_owner && <div className="flex flex-wrap gap-2">
            {project.can_run && (!job || ['cancelled', 'completed', 'failed', 'interrupted'].includes(job.status)) &&
              <button className={primary} disabled={pending} onClick={() => action('start')}>{job ? 'Новый запуск' : 'Запустить'}</button>}
            {project.can_run && ['paused', 'interrupted', 'failed', 'completed'].includes(job?.status) &&
              <button className={primary} disabled={pending} onClick={() => action('resume')}>Продолжить</button>}
            {active(job) && <button className={secondary} disabled={pending || !!job.requested} onClick={() => action('pause')}>Пауза</button>}
            {(active(job) || ['paused', 'interrupted', 'failed'].includes(job?.status)) &&
              <button className={secondary} disabled={pending || job.requested === 'cancel'} onClick={() => action('cancel')}>Отменить запуск</button>}
          </div>}
        </section>
      </div>
      <section className={card + ' space-y-3'}>
        <h2 className="font-semibold">Проверки и демонстрация</h2>
        <p className="text-sm text-slate-700">{check ? events[check] : 'Проверки ещё не подтверждены.'}</p>
        {hasDemo && <button className={secondary} onClick={() => setShowDemo(!showDemo)}>{showDemo ? 'Скрыть демонстрацию' : 'Открыть демонстрацию'}</button>}
        {showDemo && hasDemo && <figure data-testid="project-demo" className="rounded-lg border border-indigo-200 bg-indigo-50 p-4">
          <figcaption className="font-semibold text-indigo-900">{project.mode === 'mock' ? 'Тестовая демонстрация · имитация результата' : 'Демонстрация в локальной рабочей области'}</figcaption>
          <p className="mt-1 text-sm text-indigo-900">{project.mode === 'mock' ? 'Сценарий runner пройден: план, выполнение, проверка и демонстрация. Файлы не менялись.' : 'Runner подтвердил готовность демонстрации. Откройте её в выделенной тестовой среде; публичный адрес не создаётся.'}</p>
        </figure>}
      </section>
      <section className={card + ' space-y-3'}>
        <h2 className="font-semibold">Журнал сессий</h2>
        {!history.length && <p className="text-sm text-slate-600">Запусков пока нет.</p>}
        <ol className="space-y-2">
          {history.map((row) => <li key={row.id} className="rounded-lg border border-slate-200 p-3" data-testid="project-job">
            <div className="flex flex-wrap justify-between gap-2"><strong className="text-sm">Запуск №{row.id}</strong><ProjectStatus job={row} /></div>
            <p className="break-all text-xs text-slate-600">Сессия: <code>{row.session_id}</code>{row.provider_session_id ? <> · Runner: <code>{row.provider_session_id}</code></> : null}</p>
            <p className="mt-1 text-xs text-slate-600">{stamp(row.created_at)} → {stamp(row.finished_at)} · {row.progress}%</p>
            {!!row.events.length && <p className="mt-2 text-sm text-slate-700">{row.events.map((event) => events[event]).filter(Boolean).join(' → ')}</p>}
          </li>)}
        </ol>
        {!!(older ?? project.next_before) && <button className={secondary} onClick={more}>Показать более ранние запуски</button>}
      </section>
    </>}
  </div>
}
