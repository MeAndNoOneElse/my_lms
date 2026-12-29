import { useEffect, useState } from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom'
import API from '../services/api'
import { formError } from '../services/formErrors'
import { useAuth } from '../context/AuthContext'
import { forgetKnowledgeDraft, peekKnowledgeDraft } from '../services/knowledgeDraft'
import { CardEditor, KnowledgeCards } from './KnowledgeCards'

const types = { lecture: 'Лекция', notes: 'Конспект', lab: 'Лабораторная' }
const states = { draft: 'Черновик', published: 'Опубликован', archived: 'Архив' }
const scopes = { private: 'Только мне', group: 'Участникам группы', public: 'Всем в LMS' }
const box = 'min-w-0 rounded-xl border border-slate-200 bg-white p-4 sm:p-5'
const input = 'mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm'
const action = 'inline-flex rounded-md px-3 py-2 text-sm font-semibold bg-teal-700 text-white hover:bg-teal-800 disabled:opacity-60'
const neutral = 'inline-flex rounded-md border border-slate-300 px-3 py-2 text-sm hover:bg-slate-50'

function Badges({ item }) {
  return <div className="flex flex-wrap gap-1.5">
    <span className="rounded bg-teal-100 px-2 py-0.5 text-xs font-medium text-teal-900">{types[item.kind]}</span>
    <span className="rounded bg-slate-100 px-2 py-0.5 text-xs text-slate-700">{states[item.status]}</span>
    <span className="rounded bg-slate-100 px-2 py-0.5 text-xs text-slate-700">{item.status === 'published' ? scopes[item.scope] : 'Видит только автор'}</span>
  </div>
}

function Selector({ value, onChange, options, first, ...props }) {
  return <select className={input} value={value} onChange={(ev) => onChange(ev.target.value)} {...props}>
    {first && <option value="">{first}</option>}
    {Object.entries(options).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
  </select>
}

export function KnowledgeIndex() {
  const { search } = useLocation()
  return new URLSearchParams(search).get('view') === 'cards' ? <KnowledgeCards /> : <MaterialIndex />
}

function MaterialIndex() {
  const [data, setData] = useState(null)
  const [subjects, setSubjects] = useState([])
  const [q, setQ] = useState('')
  const [subject, setSubject] = useState('')
  const [kind, setKind] = useState('')
  const [status, setStatus] = useState('')
  const [mine, setMine] = useState(false)
  const [offset, setOffset] = useState(0)
  const [error, setError] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    API.get('/subjects/', { signal: controller.signal }).then(({ data }) => setSubjects(data)).catch(() => {})
    return () => controller.abort()
  }, [])
  useEffect(() => {
    const controller = new AbortController()
    const timer = setTimeout(async () => {
      try {
        const { data } = await API.get('/knowledge/', {
          signal: controller.signal, params: { q, subject_id: subject || undefined, kind: kind || undefined,
            status: status || undefined, mine, offset },
        })
        if (!controller.signal.aborted) { setData(data); setError('') }
      } catch (err) {
        if (!controller.signal.aborted) setError(formError(err, 'Не удалось загрузить материалы'))
      }
    }, q ? 180 : 0)
    return () => { clearTimeout(timer); controller.abort() }
  }, [q, subject, kind, status, mine, offset])
  function filter(setter) { return (value) => { setOffset(0); setter(value) } }

  return <div className="mx-auto max-w-5xl space-y-4">
    <header className="flex flex-wrap items-end justify-between gap-3">
      <div><p className="text-xs font-bold uppercase tracking-widest text-teal-700">Учебные материалы</p>
      <h1 className="text-2xl font-bold text-slate-900">База знаний</h1>
      <p className="text-sm text-slate-600">Лекции, конспекты и лабораторные по предметам.</p></div>
      <div className="flex flex-wrap gap-2">
        <Link className={neutral} to="/knowledge?view=cards">Карточки для повторения</Link>
        <Link className={action} to="/knowledge/new">Новый материал</Link>
      </div>
    </header>
    <section className={box + ' grid gap-3 sm:grid-cols-2 lg:grid-cols-4'}>
      <label className="text-sm">Поиск<input className={input} value={q} maxLength={100} onChange={(e) => filter(setQ)(e.target.value)} /></label>
      <label className="text-sm">Предмет<Selector first="Все предметы" value={subject} onChange={filter(setSubject)} options={Object.fromEntries(subjects.map(s => [s.id, s.name]))} /></label>
      <label className="text-sm">Тип<Selector first="Все типы" options={types} value={kind} onChange={filter(setKind)} /></label>
      <label className="text-sm">Статус<Selector first="Все статусы" options={states} value={status} onChange={filter(setStatus)} /></label>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={mine} onChange={(e) => filter(setMine)(e.target.checked)} /> Только мои</label>
    </section>
    {error && <p role="alert" className="rounded bg-red-50 p-3 text-red-800">{error}</p>}
    {!data && !error && <p role="status">Загрузка материалов…</p>}
    {data && !data.items.length && <p className={box}>Нет доступных материалов с такими фильтрами.</p>}
    <div className="grid gap-3 sm:grid-cols-2">
      {data?.items.map((item) => <Link className={box + ' block space-y-2 hover:border-teal-400'} key={item.id} to={`/knowledge/${item.id}`}>
        <p className="break-words text-xs font-medium uppercase tracking-wide text-slate-600">{item.subject}</p>
        <h2 className="break-words font-bold">{item.title}</h2><Badges item={item} />
        {item.excerpt && <p className="break-words text-sm text-slate-600">{item.excerpt}</p>}
      </Link>)}
    </div>
    {(offset > 0 || data?.next_offset != null) && <div className="flex gap-2">
      <button className={neutral} disabled={!offset} onClick={() => setOffset(Math.max(0, offset - 30))}>Назад</button>
      <button className={neutral} disabled={data?.next_offset == null} onClick={() => setOffset(data.next_offset)}>Ещё материалы</button>
    </div>}
  </div>
}

function Editor({ record, initial, onSaved, onCancel }) {
  const [form, setForm] = useState({
    title: record?.title || initial?.title?.slice(0, 160) || '', body: record?.body || initial?.body?.slice(0, 40000) || '', subject: record?.subject_id || '',
    group: record?.group_id || '', kind: record?.kind || 'notes', scope: record?.scope || 'private',
    status: record?.status || 'draft', links: record?.links?.join('\n') || '',
  })
  const [subjects, setSubjects] = useState(null)
  const [groups, setGroups] = useState(null)
  const [file, setFile] = useState(null)
  const [remove, setRemove] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const set = (field) => (value) => setForm((old) => ({ ...old, [field]: value }))
  const groupOptions = Object.fromEntries((groups || []).map(g => [g.id, g.name]))
  if (record?.group_id && !groupOptions[record.group_id]) groupOptions[record.group_id] = 'Предыдущая группа (доступ отозван)'
  useEffect(() => {
    const controller = new AbortController()
    Promise.all(['/subjects/', '/groups/'].map(path => API.get(path, { signal: controller.signal })))
      .then(([subjects, groups]) => { setSubjects(subjects.data); setGroups(groups.data) })
      .catch(err => { if (!controller.signal.aborted) setError(formError(err, 'Не загрузились предметы и группы')) })
    return () => controller.abort()
  }, [])
  async function save(event) {
    event.preventDefault()
    if (busy) return
    if (!form.title.trim() || (file?.size > 8 * 1024 * 1024)) {
      setError('Укажите название; размер файла — максимум 8 МБ.'); return
    }
    setBusy(true); setError('')
    try {
      const body = new FormData()
      body.set('material', JSON.stringify({
        title: form.title, body: form.body,
        subject_id: form.subject ? Number(form.subject) : null,
        group_id: form.scope === 'group' && form.group ? Number(form.group) : null,
        kind: form.kind, scope: form.scope, status: form.status,
        links: form.links.split('\n').map(text => text.trim()).filter(Boolean),
        version: record?.version, remove_attachment: remove,
      }))
      if (file) body.set('attachment', file)
      const { data } = record ? await API.put(`/knowledge/${record.id}`, body) : await API.post('/knowledge/', body)
      onSaved(data)
    } catch (err) { setError(formError(err)) } finally { setBusy(false) }
  }
  return <section className={box + ' space-y-3'}>
    <h2 className="text-lg font-semibold">{record ? 'Редактирование материала' : 'Новый материал'}</h2>
    {error && <p role="alert" className="rounded bg-red-50 p-3 text-red-800">{error}</p>}
    <form onSubmit={save} className="space-y-3">
      <label className="block text-sm">Название<input className={input} value={form.title} required maxLength={160} onChange={(e) => set('title')(e.target.value)} /></label>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="text-sm">Предмет<Selector value={form.subject} onChange={set('subject')} first={record && record.subject_id === null ? `Архивный предмет: ${record.subject}` : 'Выберите предмет'} required={!record || record.subject_id !== null}
          options={Object.fromEntries((subjects || []).map(s => [s.id, s.name]))} /></label>
        <label className="text-sm">Тип<Selector options={types} value={form.kind} onChange={set('kind')} /></label>
        <label className="text-sm">Статус<Selector options={states} value={form.status} onChange={set('status')} /></label>
        <label className="text-sm">Доступ<Selector options={scopes} value={form.scope} onChange={set('scope')} /></label>
      </div>
      {form.scope === 'group' && <label className="block text-sm">Группа<Selector value={form.group} onChange={set('group')} first="Выберите свою группу" required options={groupOptions} /></label>}
      {form.status !== 'published' && <p className="text-xs text-slate-600">Черновики и архив всегда видит только автор, независимо от выбранного доступа.</p>}
      <label className="block text-sm">Текст<textarea className={input} rows={8} maxLength={40000} value={form.body} onChange={(e) => set('body')(e.target.value)} /></label>
      <label className="block text-sm">Ссылки (по одной на строку)<textarea className={input} rows={2} value={form.links} onChange={(e) => set('links')(e.target.value)} /></label>
      <label className="block text-sm">Вложение (PDF, TXT или MD, до 8 МБ)<input className={input} type="file" accept=".pdf,.txt,.md" onChange={(e) => { setFile(e.target.files[0] || null); setRemove(false) }} /></label>
      {record?.attachment && !file && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={remove} onChange={(e) => setRemove(e.target.checked)} /> Убрать вложение при сохранении</label>}
      <div className="flex gap-2"><button className={action} disabled={busy || !subjects || !groups}>{busy ? 'Сохраняем…' : 'Сохранить материал'}</button>
        {onCancel && <button type="button" className={neutral} onClick={onCancel}>Отмена</button>}</div>
    </form>
  </section>
}

export function KnowledgeDetail({ create = false }) {
  const { id } = useParams()
  const navigate = useNavigate()
  const { state } = useLocation()
  const { user } = useAuth()
  const [initial] = useState(() => create ? peekKnowledgeDraft(user?.username, state?.draftTicket) : null)
  useEffect(() => { if (initial) forgetKnowledgeDraft(state?.draftTicket) }, [initial, state?.draftTicket])
  const [record, setRecord] = useState(null)
  const [editing, setEditing] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    setRecord(null); setError(''); setEditing(false)
    if (!create) API.get(`/knowledge/${id}`, { signal: controller.signal }).then(({ data }) => setRecord(data))
      .catch((err) => { if (!controller.signal.aborted) setError(formError(err, 'Не удалось открыть материал')) })
    return () => controller.abort()
  }, [id, create])

  async function download() {
    try {
      const res = await API.get(`/knowledge/${record.id}/attachment`, { responseType: 'blob' })
      const url = URL.createObjectURL(res.data)
      const link = document.createElement('a')
      link.href = url; link.download = record.attachment; link.click()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch { setError('Не удалось скачать вложение. Убедитесь, что у вас есть доступ.') }
  }
  return <div className="mx-auto max-w-4xl space-y-4">
    <Link className="text-sm text-teal-700 hover:underline" to="/knowledge">← База знаний</Link>
    {error && <p role="alert" className="rounded bg-red-50 p-3 text-red-800">{error}</p>}
    {!record && !create && !error && <p role="status">Загрузка материала…</p>}
    {(create && !record || editing) && <Editor record={record} initial={initial} onSaved={(data) => {
      setRecord(data); setEditing(false)
      if (create) navigate(`/knowledge/${data.id}`, { replace: true })
    }} onCancel={editing ? () => setEditing(false) : null} />}
    {record && !editing && <article className={box + ' space-y-4'}>
      <p className="break-words text-sm text-slate-600">{record.subject}</p>
      <h1 className="break-words text-2xl font-bold">{record.title}</h1><Badges item={record} />
      {record.body && <p className="whitespace-pre-wrap break-words text-slate-800">{record.body}</p>}
      {!!record.links.length && <ul className="space-y-1">{record.links.map((url, n) =>
        <li key={`${n}:${url}`}><a className="break-all text-teal-700 underline" href={url} target="_blank" rel="noopener noreferrer">{url}</a></li>)}</ul>}
      <div className="flex flex-wrap gap-2">
        {record.attachment && <button className={neutral + ' break-all'} onClick={download}>Скачать: {record.attachment}</button>}
        {record.can_edit && <button className={action} onClick={() => setEditing(true)}>Редактировать материал</button>}
      </div>
    </article>}
    {record?.can_edit && record.kind === 'notes' && !editing && <CardEditor key={`${record.id}:${record.version}`} material={record} />}
  </div>
}
