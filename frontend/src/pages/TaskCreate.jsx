import { useState, useEffect } from 'react'
import { useLocation, useNavigate, Link } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import API from '../services/api'
import { FileText, Loader2 } from 'lucide-react'
import { checkDeadline, deadlineHint, formError } from '../services/formErrors'
import { forgetKnowledgeDraft, peekTelegramTaskDraft } from '../services/knowledgeDraft'

export default function TaskCreate() {
  const { state } = useLocation()
  const { user } = useAuth()
  const ticket = state?.telegramDraftTicket
  return <TaskCreateForm key={`${user?.username}:${ticket || ''}`} owner={user?.username} ticket={ticket} />
}

function TaskCreateForm({ owner, ticket }) {
  const [draft] = useState(() => peekTelegramTaskDraft(owner, ticket))
  const draftSourcePath = draft && `/study-chat?${new URLSearchParams({
    chat: draft.chatId, source: draft.source, ...(draft.messageId ? { message: draft.messageId } : {}),
  })}`
  const [form, setForm] = useState({
    title: draft?.title || '',
    description: draft?.body || '',
    criteria: '',
    deadline: '',
    visibility: 'personal',
    task_type: draft ? 'simple' : 'normal',
    subject_id: '',
    direction_id: '',
    group_id: '',
    is_team: false,
    prompt_creation_id: '',
    prompt_check_id: '',
    prompt_defense_gen_id: '',
    prompt_defense_eval_id: '',
  })
  const [subjects, setSubjects] = useState([])
  const [directions, setDirections] = useState([])
  const [groups, setGroups] = useState([])
  const [promptOptions, setPromptOptions] = useState({ task_creation: [], submission_check: [], defense_generate: [], defense_evaluate: [] })
  const [taskFile, setTaskFile] = useState(null)
  const [criteriaFile, setCriteriaFile] = useState(null)
  const [descriptionFile, setDescriptionFile] = useState(null)
  const [links, setLinks] = useState([{ title: '', url: '' }])
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [confirmed, setConfirmed] = useState(false)
  const navigate = useNavigate()

  useEffect(() => {
    loadRefs()
  }, [])

  useEffect(() => {
    if (draft) forgetKnowledgeDraft(ticket)
  }, [draft, ticket])

  async function loadRefs() {
    try {
      const [subjectsRes, directionsRes, groupsRes] = await Promise.all([
        API.get('/subjects/'),
        API.get('/subjects/directions'),
        API.get('/groups/').catch(() => ({ data: [] })),
      ])
      setSubjects(subjectsRes.data)
      setDirections(directionsRes.data)
      setGroups(groupsRes.data || [])
      loadPromptOptions('')
    } catch (e) {
      setError(formError(e, 'Не удалось загрузить справочники. Обновите страницу.'))
    }
  }

  async function loadPromptOptions(groupId) {
    try {
      const params = groupId ? `?group_id=${groupId}` : ''
      const [cRes, sRes, dgRes, deRes] = await Promise.all([
        API.get('/prompts/available' + params + (params ? '&' : '?') + 'prompt_type=task_creation'),
        API.get('/prompts/available' + params + (params ? '&' : '?') + 'prompt_type=submission_check'),
        API.get('/prompts/available' + params + (params ? '&' : '?') + 'prompt_type=defense_generate'),
        API.get('/prompts/available' + params + (params ? '&' : '?') + 'prompt_type=defense_evaluate'),
      ])
      setPromptOptions({ task_creation: cRes.data || [], submission_check: sRes.data || [], defense_generate: dgRes.data || [], defense_evaluate: deRes.data || [] })
    } catch (e) { /* промпты необязательны: бэкенд подставит последние одобренные */ }
  }

  const handleSubmit = async (e) => {
    e.preventDefault()
    if (loading || (draft && !confirmed)) return
    setError('')
    if (!checkDeadline(e.currentTarget.elements.namedItem('deadline'))) {
      setError(deadlineHint)
      return
    }
    if (!form.title.trim() || !form.description.trim() && !descriptionFile) {
      const key = form.title.trim() ? 'description' : 'title'
      setError(key === 'title' ? 'Введите название задачи, не только пробелы.' : 'Введите описание или приложите файл с описанием.')
      e.currentTarget.elements.namedItem(key)?.focus()
      return
    }
    if ([taskFile, criteriaFile, descriptionFile].reduce((size, file) => size + (file?.size || 0), 0) > 50 * 1024 * 1024) {
      setError('Суммарный размер файлов задачи не должен превышать 50 МБ.')
      return
    }
    setLoading(true)
    try {
      const formData = new FormData()
      formData.append('title', form.title)
      formData.append('description', form.description)
      formData.append('criteria', form.criteria)
      formData.append('deadline', form.deadline || '')
      formData.append('visibility', form.visibility)
      formData.append('task_type', form.task_type)
      if (form.subject_id) formData.append('subject_id', form.subject_id)
      if (form.visibility === 'group' && form.group_id) formData.append('group_id', form.group_id)
      if (form.is_team) formData.append('is_team', 'true')
      {
        const pv = {}
        if (form.prompt_creation_id) pv.task_creation = Number(form.prompt_creation_id)
        if (form.prompt_check_id) pv.submission_check = Number(form.prompt_check_id)
        if (form.prompt_defense_gen_id) pv.defense_generate = Number(form.prompt_defense_gen_id)
        if (form.prompt_defense_eval_id) pv.defense_evaluate = Number(form.prompt_defense_eval_id)
        if (Object.keys(pv).length) formData.append('prompt_version_ids_json', JSON.stringify(pv))
      }
      if (form.direction_id) formData.append('direction_id', form.direction_id)
      if (criteriaFile) formData.append('criteria_file', criteriaFile)
      if (taskFile) formData.append('task_file', taskFile)
      if (descriptionFile) formData.append('description_file', descriptionFile)
      const taskLinks = links.filter((link) => link.url.trim())
      if (draft) {
        formData.append('telegram_chat_id', draft.chatId)
        formData.append('telegram_source', draft.source)
        if (draft.messageId) formData.append('telegram_message_id', draft.messageId)
        formData.append('telegram_confirmed', 'true')
        taskLinks.push({ title: 'Источник: учебный чат Telegram', url: new URL(draftSourcePath, window.location.origin).href })
      }
      formData.append('links_json', JSON.stringify(taskLinks))

      const res = await API.post('/tasks/', formData, {
        headers: { 'Content-Type': 'multipart/form-data' },
      })
      navigate('/tasks/' + res.data.id)
    } catch (err) {
      setError(formError(err, 'Не удалось создать задачу. Проверьте заполненные поля и повторите.'))
      setLoading(false)
    }
  }

  const selectClass = 'w-full px-3 py-2 border border-gray-300 rounded-md focus:ring-2 focus:ring-blue-500 outline-none'
  const inputClass = 'w-full px-3 py-2 border border-gray-300 rounded-md focus:ring-2 focus:ring-blue-500 outline-none'
  const fileClass = 'block w-full text-sm text-gray-500 file:mr-4 file:py-2 file:px-4 file:rounded-md file:border-0 file:text-sm file:font-semibold file:bg-blue-50 file:text-blue-700 hover:file:bg-blue-100'

  if (ticket && !draft) return <div className="max-w-2xl mx-auto space-y-2">
    <h1 className="text-2xl font-bold">Черновик недоступен</h1>
    <p>Откройте новый черновик из сводки в учебных чатах.</p>
    <Link className="text-blue-700 underline" to="/study-chat">К учебным чатам</Link>
  </div>

  return (
    <div className="max-w-2xl mx-auto">
      <div className="mb-6">
        <Link to="/" className="text-sm text-blue-700 hover:underline">← Задачи</Link>
        <h1 className="mt-2 text-2xl font-bold text-gray-800">{draft ? 'Черновик задачи из Telegram' : 'Создать задачу'}</h1>
        {draft ? <>
          <p className="text-gray-600">Источник: {draft.chatTitle} · {draft.messageId ? `сообщение #${draft.messageId}` : 'сводка'}.</p>
          <p className="text-sm text-gray-600">Уточните описание, выберите предмет и дедлайн. Задача будет личной и простой, без обращения к внешней модели при создании.</p>
          <Link className="text-sm text-blue-700 underline" to={draftSourcePath}>Отменить и вернуться к источнику</Link>
        </> : <>
          <p className="text-gray-600">Создайте новую задачу для себя или всей группы</p>
          <Link to="/projects/new" className="mt-2 inline-block text-sm font-medium text-indigo-700 hover:underline">Нужен запуск OpenCode? Создать проект →</Link>
        </>}
      </div>

      <div className="bg-white border border-gray-200 rounded-xl p-4 sm:p-5">
        <form onSubmit={handleSubmit} onChange={(e) => {
          if (draft && e.target.name !== 'confirm-telegram') setConfirmed(false)
        }} onInvalid={(e) => {
          if (e.target.type === 'datetime-local') setError(deadlineHint)
        }} className="space-y-4">
          {error && <div role="alert" className="text-red-800 text-sm p-3 bg-red-50 rounded">{error}</div>}

          <div>
            <label htmlFor="task-title" className="block text-sm font-medium text-gray-700 mb-1">Название</label>
            <input
              id="task-title" name="title" maxLength={200}
              type="text"
              required
              className={inputClass}
              value={form.title}
              onChange={(e) => setForm({ ...form, title: e.target.value })}
              placeholder="Название задачи"
            />
          </div>

          {!draft && <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Тип задачи</label>
            <select
              data-testid="task-type-select"
              className={inputClass}
              value={form.task_type}
              onChange={(e) => setForm({ ...form, task_type: e.target.value })}
            >
              <option value="normal">Обычная — проверка LLM по критериям</option>
              <option value="simple">Простая — без LLM: отметил «написал» (+10), реальный результат вводит пользователь сам</option>
              <option value="defense">С защитой — после проверки LLM ещё 5 проверочных вопросов</option>
              <option value="live_check">Живая проверка — после LLM работу проверяют участники группы (макс. 200: 100 LLM + 100 живых)</option>
            </select>
            {form.task_type === 'simple' && (
              <p className="text-xs text-gray-500 mt-1">Для простой задачи нужны только описание и ссылки: отчёт не проверяется LLM. После сдачи дают +10 рейтинга, реальный результат пользователь вводит позже.</p>
            )}
            {form.task_type === 'live_check' && (
              <p className="text-xs text-gray-500 mt-1">После проверки LLM участники группы оставляют отзывы с оценкой 0–100. Человеческая часть = средняя оценка × доля проверивших в группе; максимум за задачу — 200. Ревьюеру автор решения начисляет 5 или 10 за полезность отзыва.</p>
            )}
            {form.task_type === 'defense' && (
              <p className="text-xs text-gray-500 mt-1">После того как LLM зачтёт отчёт (K_match ≥ 0.6), появятся 5 защитных вопросов: 3 тестовых и 2 открытых. За каждый правильный ответ — +5 рейтинга, нужно минимум 3 правильных.</p>
            )}
          </div>}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Предмет</label>
              <select
                required
                data-testid="subject-select"
                className={selectClass}
                value={form.subject_id}
                onChange={(e) => setForm({ ...form, subject_id: e.target.value })}
              >
                <option value="">Выберите предмет</option>
                {subjects.map((s) => (
                  <option key={s.id} value={s.id}>{s.name}</option>
                ))}
              </select>
              <p className="text-xs text-gray-500 mt-1">
                Нет нужного предмета? <Link to="/settings" className="text-blue-600 hover:underline">Создайте в настройках</Link>
              </p>
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Направление</label>
              <select
                required
                data-testid="direction-select"
                className={selectClass}
                value={form.direction_id}
                onChange={(e) => setForm({ ...form, direction_id: e.target.value })}
              >
                <option value="">Выберите направление</option>
                {directions.map((d) => (
                  <option key={d.id} value={d.id}>{d.name}</option>
                ))}
              </select>
              <p className="text-xs text-gray-500 mt-1">
                Нет нужного направления? <Link to="/settings" className="text-blue-600 hover:underline">Создайте в настройках</Link>
              </p>
            </div>
          </div>

          <div>
            <label htmlFor="task-description" className="block text-sm font-medium text-gray-700 mb-1">Описание</label>
            <textarea
              id="task-description" name="description"
              rows={4}
              className={inputClass}
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
              placeholder="Опишите, что нужно сделать (текстом)"
            />
          </div>

          {form.task_type !== 'simple' && (
          <>
          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Файл с описанием (опц.)</label>
            <input
              type="file"
              accept=".txt,.md,.pdf,.doc,.docx"
              onChange={(e) => setDescriptionFile(e.target.files[0] || null)}
              className={fileClass}
            />
            {descriptionFile && <p className="text-xs text-gray-500 mt-1">Выбрано: {descriptionFile.name}</p>}
            <p className="text-xs text-gray-500 mt-1">Если прикреплён, текст описания будет взят из файла и файл сохранится в хранилище.</p>
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Файл с заданием / материалами (опц.)</label>
            <input
              type="file"
              accept=".txt,.md,.pdf,.doc,.docx,.py,.js,.zip"
              onChange={(e) => setTaskFile(e.target.files[0] || null)}
              className={fileClass}
            />
            {taskFile && <p className="text-xs text-gray-500 mt-1">Выбрано: {taskFile.name}</p>}
            <p className="text-xs text-gray-500 mt-1">Файл сохранится в хранилище и будет отправлен в LLM для определения объёма (D) и сложности (K_hard).</p>
          </div>

          <div>
            <label htmlFor="task-criteria" className="block text-sm font-medium text-gray-700 mb-1">Критерии оценивания</label>
            <textarea
              id="task-criteria" name="criteria"
              rows={3}
              className={inputClass}
              value={form.criteria}
              onChange={(e) => setForm({ ...form, criteria: e.target.value })}
              placeholder="Опишите критерии, по которым LLM будет проверять отчёт"
            />
          </div>

          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Файл с критериями оценивания (опц.)</label>
            <input
              type="file"
              accept=".txt,.md,.pdf,.doc,.docx"
              onChange={(e) => setCriteriaFile(e.target.files[0] || null)}
              className={fileClass}
            />
            {criteriaFile && <p className="text-xs text-gray-500 mt-1">Выбрано: {criteriaFile.name}</p>}
            <p className="text-xs text-gray-500 mt-1">Если прикреплён, критерии будут взяты из файла, файл сохранится в хранилище.</p>
          </div>
          </>
          )}

          <div>
            <label className="block text-sm font-medium text-gray-700 mb-1">Ссылки (описание + ссылка)</label>
            <p className="text-xs text-gray-500 mb-2">Ссылки отобразятся в карточке задачи и будут кликабельны. Можно добавить несколько.</p>
            <div className="space-y-2">
              {links.map((link, idx) => (
                <div key={idx} className="flex gap-2">
                  <input
                    type="text"
                    className="w-2/5 px-3 py-2 border border-gray-300 rounded-md text-sm"
                    value={link.title}
                    onChange={(e) => setLinks(links.map((l, i) => (i === idx ? { ...l, title: e.target.value } : l)))}
                    placeholder="Описание ссылки"
                  />
                  <input
                    type="url"
                    className="flex-1 px-3 py-2 border border-gray-300 rounded-md text-sm"
                    value={link.url}
                    onChange={(e) => setLinks(links.map((l, i) => (i === idx ? { ...l, url: e.target.value } : l)))}
                    placeholder="https://example.com/material"
                  />
                  {links.length > 1 && (
                    <button
                      type="button"
                      onClick={() => setLinks(links.filter((_, i) => i !== idx))}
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
              onClick={() => setLinks([...links, { title: '', url: '' }])}
              className="mt-2 text-xs bg-gray-100 text-gray-700 px-3 py-1.5 rounded hover:bg-gray-200 border border-gray-200"
            >
              + Добавить ссылку
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {!draft && <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Область видимости</label>
              <select
                data-testid="visibility-select"
                className={selectClass}
                value={form.visibility}
                onChange={(e) => setForm({ ...form, visibility: e.target.value })}
              >
                <option value="personal">Личная (только для автора)</option>
                <option value="public">Общая (для всех участников)</option>
                <option value="group">Группа (только участники выбранной группы)</option>
              </select>
              {form.visibility === 'public' && (
                <p className="text-xs text-gray-500 mt-1">
                  Публичную задачу должны одобрить 3 пользователя (включая автора), прежде чем её можно будет решать.
                </p>
              )}
              {form.visibility === 'personal' && (
                <p className="text-xs text-gray-500 mt-1">
                  Личную задачу одобряет только автор (1 одобрение).
                </p>
              )}
            </div>}
            <div>
            <label htmlFor="task-deadline" className="block text-sm font-medium text-gray-700 mb-1">Дедлайн (обязательно, с точностью до получаса)</label>
            <input
                id="task-deadline" name="deadline"
                type="datetime-local"
                required
                step="1800"
                className={inputClass}
                value={form.deadline}
                onChange={(e) => { checkDeadline(e.target); setForm({ ...form, deadline: e.target.value }) }}
              />
            </div>
          </div>

          {form.visibility === 'group' && (
            <div className="space-y-3 bg-purple-50 border border-purple-200 rounded p-4">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">Группа задачи</label>
                <select
                  data-testid="group-select"
                  required
                  className={selectClass}
                  value={form.group_id}
                  onChange={(e) => {
                    const gid = e.target.value
                    setForm({ ...form, group_id: gid })
                    loadPromptOptions(gid)
                  }}
                >
                  <option value="">Выберите группу</option>
                  {groups.map((g) => (
                    <option key={g.id} value={g.id}>{g.name} ({g.members_count} уч.)</option>
                  ))}
                </select>
                <p className="text-xs text-gray-500 mt-1">Задачу видят только участники группы; одобряет автор. Нет группы — <Link to="/groups" className="text-blue-600 hover:underline">создайте на странице групп</Link>.</p>
              </div>
              <label className="flex items-center gap-2 text-sm text-gray-700">
                <input type="checkbox" checked={form.is_team} onChange={(e) => setForm({ ...form, is_team: e.target.checked })} />
                Командная задача (подзадачи для команды; большую задачу можно разбить LLM в карточке задачи)
              </label>
            </div>
          )}

          {!draft && <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Версия промпта создания задачи</label>
              <select data-testid="prompt-creation-select" className={selectClass} value={form.prompt_creation_id} onChange={(e) => setForm({ ...form, prompt_creation_id: e.target.value })}>
                <option value="">Последняя одобренная (по умолчанию)</option>
                {promptOptions.task_creation.map((p) => (
                  <option key={p.id} value={p.id}>v{p.version_number}{p.group_id ? ' (группа)' : ' (глобальная)'} — {p.text}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Версия промпта проверки отчёта</label>
              <select data-testid="prompt-check-select" className={selectClass} value={form.prompt_check_id} onChange={(e) => setForm({ ...form, prompt_check_id: e.target.value })}>
                <option value="">Последняя одобренная (по умолчанию)</option>
                {promptOptions.submission_check.map((p) => (
                  <option key={p.id} value={p.id}>v{p.version_number}{p.group_id ? ' (группа)' : ' (глобальная)'} — {p.text}</option>
                ))}
              </select>
              <p className="text-xs text-gray-500 mt-1">Версии хранятся в задаче и используются при её проверке. Новые версии обсуждаются на вкладке «Промпты LLM».</p>
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Версия промпта генерации защиты</label>
              <select data-testid="prompt-defense-gen-select" className={selectClass} value={form.prompt_defense_gen_id} onChange={(e) => setForm({ ...form, prompt_defense_gen_id: e.target.value })}>
                <option value="">Последняя одобренная (по умолчанию)</option>
                {(promptOptions.defense_generate || []).map((p) => (
                  <option key={p.id} value={p.id}>v{p.version_number}{p.group_id ? ' (группа)' : ' (глобальная)'} — {p.text}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Версия промпта оценки защиты</label>
              <select data-testid="prompt-defense-eval-select" className={selectClass} value={form.prompt_defense_eval_id} onChange={(e) => setForm({ ...form, prompt_defense_eval_id: e.target.value })}>
                <option value="">Последняя одобренная (по умолчанию)</option>
                {(promptOptions.defense_evaluate || []).map((p) => (
                  <option key={p.id} value={p.id}>v{p.version_number}{p.group_id ? ' (группа)' : ' (глобальная)'} — {p.text}</option>
                ))}
              </select>
            </div>
          </div>}

          {!draft && <p className="text-xs text-gray-500 bg-blue-50 border border-blue-100 rounded p-3">
            Сложность (K_hard) и объём (D) определят LLM (Nemotron 3.5 Super VL) при создании задачи — задавать их вручную не нужно.
          </p>}

          {!draft && loading && (
            <div className="text-sm p-3 bg-blue-50 border border-blue-200 rounded text-blue-800 flex items-center gap-2">
              <Loader2 className="w-4 h-4 animate-spin shrink-0" />
              <span>
                <strong>LLM проверяет задачу:</strong> Nemotron определяет объём (D, 1–10) и сложность (K_hard, 0.5–3.0)
                по описанию, критериям и прикреплённому файлу. Это занимает до 30–60 секунд — не закрывайте страницу.
              </span>
            </div>
          )}

          {draft && <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" name="confirm-telegram" checked={confirmed} required disabled={loading}
              onChange={(e) => setConfirmed(e.target.checked)} />
            Я проверил черновик и подтверждаю создание личной задачи
          </label>}
          <button
            type="submit"
            disabled={loading || (!!draft && !confirmed)}
            className="w-full bg-blue-600 text-white py-3 rounded-md hover:bg-blue-700 transition disabled:opacity-60 flex items-center justify-center gap-2"
          >
            {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileText className="w-4 h-4" />}
            {loading ? 'Сохраняем задачу…' : 'Создать задачу'}
          </button>
        </form>
      </div>
    </div>
  )
}
