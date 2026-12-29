import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import API from '../services/api'
import { formError } from '../services/formErrors'
import { stageKnowledgeDraft, stageTelegramTaskDraft } from '../services/knowledgeDraft'

const panel = 'min-w-0 space-y-3 rounded-xl border border-slate-200 bg-white p-4 sm:p-5'
const button = 'rounded-md border border-slate-300 px-3 py-2 text-sm font-medium hover:bg-slate-50 disabled:opacity-50'
const input = 'min-w-0 rounded border border-slate-300 bg-white px-2 py-1'
const streamStatuses = { active: 'Подключён', pending: 'Ожидает команды', off: 'Выключен' }

export default function StudyChat() {
  const { user } = useAuth()
  const navigate = useNavigate()
  const [params] = useSearchParams()
  const [data, setData] = useState(null)
  const [selectedId, setSelectedId] = useState(() => Number(params.get('chat')) || null)
  const [source, setSource] = useState(() => params.get('source') === 'bot' ? 'bot' : 'import')
  const [revision, setRevision] = useState(0)
  const [messages, setMessages] = useState(null)
  const [messageError, setMessageError] = useState('')
  const [summary, setSummary] = useState(null)
  const [command, setCommand] = useState(null)
  const [chatId, setChatId] = useState('')
  const [file, setFile] = useState(null)
  const [importConsent, setImportConsent] = useState(false)
  const [streamConsent, setStreamConsent] = useState(false)
  const [busy, setBusy] = useState('')
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const fileInput = useRef(null)
  const selected = data?.chats.find((chat) => chat.id === selectedId)
  const requestedMessage = params.get('message')
  const focusedMessage = Number(params.get('chat')) === selectedId && source === (params.get('source') || 'import') &&
    /^[1-9]\d{0,15}$/.test(requestedMessage || '') && Number(requestedMessage) < 2 ** 52 ? requestedMessage : null

  async function loadChats(preferredId) {
    const { data: next } = await API.get('/study-chat/')
    setData(next)
    setSelectedId((current) => {
      const preferred = preferredId ?? current
      return next.chats.find((chat) => chat.id === preferred)?.id ?? next.chats[0]?.id ?? null
    })
    setCommand((current) => next.chats.some((chat) => chat.id === current?.id && chat.stream_state === 'pending')
      ? current : null)
  }

  useEffect(() => {
    loadChats().catch((err) => setError(formError(err, 'Не удалось загрузить чаты')))
  }, [])

  useEffect(() => {
    if (!selectedId) return
    const controller = new AbortController()
    API.get(`/study-chat/${selectedId}/messages`, { params: { source, message_id: focusedMessage }, signal: controller.signal })
      .then(({ data: result }) => setMessages({ selectedId, source, revision, rows: result.messages }))
      .catch((err) => {
        if (!controller.signal.aborted) setMessageError(formError(err, 'Не удалось загрузить сообщения'))
      })
    return () => controller.abort()
  }, [selectedId, source, revision, focusedMessage])

  async function run(action, callback) {
    setBusy(action)
    setNotice('')
    setError('')
    try {
      await callback()
    } catch (err) {
      setError(formError(err, 'Не удалось выполнить действие'))
    } finally {
      setBusy('')
    }
  }

  async function refresh(preferredId) {
    await loadChats(preferredId)
    setMessageError('')
    setRevision((value) => value + 1)
  }

  function importHistory(event) {
    event.preventDefault()
    if (!file || !importConsent) return
    if (file.size > 8 * 1024 * 1024) {
      setError('Экспорт больше 8 МиБ. Ограничьте период в Telegram Desktop.')
      return
    }
    run('import', async () => {
      const { data: result } = await API.post('/study-chat/import', file, {
        headers: { 'Content-Type': 'application/json', 'X-Study-Chat-Consent': 'yes' },
      })
      setSource('import')
      setSummary(null)
      setFile(null)
      setImportConsent(false)
      fileInput.current.value = ''
      await refresh(result.id)
      setNotice(`Добавлено сообщений: ${result.added}. Сохранено в импорте: ${result.retained}.`)
    })
  }

  function connectStream(event) {
    event.preventDefault()
    if (!streamConsent) return
    run('connect', async () => {
      const { data: result } = await API.post('/study-chat/stream', { chat_id: chatId.trim(), consent: true })
      setSource('bot')
      setSummary(null)
      setStreamConsent(false)
      await refresh(result.id)
      setCommand(result)
    })
  }

  function summarize() {
    setSummary(null)
    run('summary', async () => {
      const { data: result } = await API.post(`/study-chat/${selectedId}/summary`, null, { params: { source } })
      setSummary({ ...result, selectedId, source })
    })
  }

  const rows = messages?.selectedId === selectedId && messages.source === source && messages.revision === revision
    ? messages.rows : null
  const focusRow = useRef(null)
  useEffect(() => { focusRow.current?.scrollIntoView({ block: 'center' }) }, [rows, focusedMessage])

  function openTaskDraft(body, messageId) {
    const telegramDraftTicket = stageTelegramTaskDraft(user?.username, selected, { body, source, messageId })
    if (telegramDraftTicket) navigate('/tasks/create', { state: { telegramDraftTicket } })
  }

  return <main className="mx-auto max-w-4xl space-y-4">
    <header>
      <h1 className="text-2xl font-bold">Учебные чаты Telegram</h1>
      <p className="text-sm text-slate-600">Сообщения и сводки доступны только в вашем аккаунте LMS.</p>
    </header>
    {error && <p role="alert" className="rounded bg-red-50 p-3 text-red-800">{error}</p>}
    {notice && <p role="status" className="rounded bg-teal-50 p-3 text-teal-800">{notice}</p>}

    <section className={panel}>
      <h2 className="font-semibold">Импорт истории</h2>
      <p className="text-sm text-slate-600">В Telegram Desktop экспортируйте историю одной группы в формате JSON.
        LMS сохранит до 5 000 последних текстовых сообщений. Файлы и медиа не загружаются.</p>
      <form className="space-y-3" onSubmit={importHistory}>
        <label className="block text-sm">Файл экспорта <input ref={fileInput} type="file" accept=".json,application/json" required
          className="block max-w-full text-sm" disabled={!!busy} onChange={(event) => {
            setFile(event.target.files?.[0] ?? null)
            setImportConsent(false)
          }} /></label>
        <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={importConsent}
          disabled={!!busy} onChange={(event) => setImportConsent(event.target.checked)} />
          Я имею право загрузить эту переписку и согласен сохранить её в моём аккаунте LMS.</label>
        <button className={button} disabled={!!busy || !file || !importConsent}>
          {busy === 'import' ? 'Импортируем…' : 'Импортировать'}
        </button>
      </form>
    </section>

    {data?.stream_enabled && <section className={panel}>
      <h2 className="font-semibold">Новые сообщения через бота</h2>
      {!data.telegram_linked ? <p className="text-sm text-slate-600">
        Сначала <Link className="text-teal-700 underline" to="/settings">привяжите свой Telegram</Link>.
      </p> : <>
        <p className="text-sm text-slate-600">Добавьте бота LMS администратором вашей группы. Укажите её
          числовой Bot API ID (например, −1001234567890). Команду подтверждения отправьте в группе от имени своего
          привязанного аккаунта без анонимного режима. Бот начнёт сохранять новые сообщения после подтверждения.</p>
        <form className="space-y-3" onSubmit={connectStream}>
          <label className="block text-sm">ID группы <input className={input} value={chatId} required
            pattern="-[1-9][0-9]{0,15}" maxLength={17} disabled={!!busy}
            onChange={(event) => setChatId(event.target.value)} /></label>
          <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={streamConsent}
            disabled={!!busy} onChange={(event) => setStreamConsent(event.target.checked)} />
            Участники согласны на сохранение новых текстовых сообщений в моём аккаунте LMS.</label>
          <button className={button} disabled={!!busy || !chatId || !streamConsent}>Получить команду</button>
        </form>
        {command && <div className="space-y-1 rounded bg-slate-50 p-3">
          <p className="text-sm">Отправьте команду в выбранной группе до {new Date(command.expires_at * 1000).toLocaleTimeString('ru-RU')}.</p>
          <code className="block select-all break-all text-sm">{command.command}</code>
        </div>}
      </>}
    </section>}

    <section className={panel}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">Сохранённые сообщения</h2>
        <button className={button} disabled={!!busy} onClick={() => run('refresh', () => refresh())}>Обновить</button>
      </div>
      {data && !selected && <p className="text-sm text-slate-600">Нет сохранённых групп.</p>}
      {selected && <>
        <div className="flex flex-wrap gap-3">
          <label className="text-sm">Группа <select className={`${input} max-w-full`} value={selectedId} disabled={!!busy}
            onChange={(event) => {
              setSelectedId(Number(event.target.value))
              setSummary(null)
              setMessageError('')
            }}>
            {data.chats.map((chat) => <option key={chat.id} value={chat.id}>{chat.title} ({chat.chat_id})</option>)}
          </select></label>
          <label className="text-sm">Источник <select className={input} value={source} disabled={!!busy} onChange={(event) => {
            setSource(event.target.value)
            setSummary(null)
            setMessageError('')
          }}>
            <option value="import">Импорт</option>
            <option value="bot">Бот</option>
          </select></label>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {data.stream_enabled && <span className="text-sm text-slate-600">Бот: {streamStatuses[selected.stream_state]}</span>}
          {selected.stream_state !== 'off' && <button className={button} disabled={!!busy} onClick={() => run('stop', async () => {
            await API.delete(`/study-chat/${selectedId}/stream`)
            await refresh()
          })}>Отключить бота</button>}
          <button className={`${button} text-red-800`} disabled={!!busy} onClick={() => {
            if (!window.confirm('Удалить эту группу и все её сохранённые сообщения из LMS?')) return
            run('delete', async () => {
              await API.delete(`/study-chat/${selectedId}`)
              setSummary(null)
              await refresh()
              setNotice('Группа и её сообщения удалены.')
            })
          }}>Удалить группу из LMS</button>
        </div>
        {messageError ? <p role="alert" className="text-sm text-red-800">{messageError}</p>
          : !rows ? <p role="status" className="text-sm text-slate-600">Загрузка сообщений…</p>
          : !rows.length ? <p className="text-sm text-slate-600">В этом источнике пока нет сообщений.</p>
          : <>
            <div className="space-y-2">
              <button className={button} disabled={!!busy || !data.ollama_enabled} onClick={summarize}>
                {busy === 'summary' ? 'Готовим сводку…' : 'Сделать локальную сводку'}
              </button>
              <p className="text-sm text-slate-600">{data.ollama_enabled
                ? 'По нажатию недавние сообщения выбранного источника обработает локальная модель Ollama.'
                : 'Локальная модель Ollama отключена.'}</p>
              {summary?.selectedId === selectedId && summary?.source === source && <div className="space-y-2 rounded bg-teal-50 p-3">
                <h3 className="font-semibold">Сводка по сообщениям: {summary.message_count}</h3>
                <p className="whitespace-pre-wrap break-words text-sm">{summary.summary}</p>
                <button className={button} type="button" onClick={() => {
                  const draftTicket = stageKnowledgeDraft(user?.username, `Сводка: ${selected.title}`, summary.summary)
                  if (draftTicket) navigate('/knowledge/new', { state: { draftTicket } })
                }}>В личный черновик базы знаний</button>
                <button className={`${button} ml-2`} type="button" onClick={() => openTaskDraft(summary.summary)}>В черновик личной задачи</button>
              </div>}
            </div>
            <ol className="divide-y divide-slate-100">
              {rows.map((message) => <li key={message.id} ref={message.id === focusedMessage ? focusRow : null}
                className={`space-y-1 py-2 ${message.id === focusedMessage ? 'rounded bg-blue-50 px-2' : ''}`}>
                <p className="text-xs text-slate-600">
                  #{message.id} {message.author} {message.sent_at && new Date(message.sent_at).toLocaleString('ru-RU')}
                </p>
                <p className="whitespace-pre-wrap break-words text-sm">{message.text}</p>
                <button className={button} type="button" onClick={() => openTaskDraft(message.text, message.id)}>Задача из сообщения</button>
              </li>)}
            </ol>
          </>}
      </>}
    </section>
  </main>
}
