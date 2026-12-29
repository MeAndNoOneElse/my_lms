import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import { googleRequest } from '../services/google'

const FLOW_KEY = 'lms.google.oauth'
const PURPOSES = ['login', 'link', 'calendar']
const button = 'rounded-md border px-3 py-2 text-sm font-medium hover:bg-gray-50 disabled:opacity-50'

async function startGoogle(purpose) {
  const data = await googleRequest(`${purpose}/start`, { method: 'POST', authenticated: purpose !== 'login' })
  sessionStorage.setItem(FLOW_KEY, JSON.stringify({
    purpose, state: data.state, browserSecret: data.browser_secret,
  }))
  window.location.assign(data.authorization_url)
}

export function GoogleSignIn() {
  const [enabled, setEnabled] = useState(false)
  const [starting, setStarting] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    const controller = new AbortController()
    googleRequest('config', { authenticated: false, signal: controller.signal })
      .then((data) => setEnabled(data.enabled))
      .catch(() => {})
    return () => controller.abort()
  }, [])

  async function signIn() {
    setError('')
    setStarting(true)
    try {
      await startGoogle('login')
    } catch (err) {
      setError(err.message)
      setStarting(false)
    }
  }

  if (!enabled) return null
  return (
    <div className="mt-4 space-y-2">
      <button type="button" className={`${button} w-full`} disabled={starting} onClick={signIn}>
        Войти через Google
      </button>
      <p className="text-sm text-gray-600">Сначала свяжите аккаунт Google в настройках LMS.</p>
      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
    </div>
  )
}

function readGoogleCallback() {
  const params = new URLSearchParams(window.location.hash.slice(1))
  window.history.replaceState(window.history.state, '', window.location.pathname)
  let flow
  try {
    flow = JSON.parse(sessionStorage.getItem(FLOW_KEY))
  } catch {
    flow = null
  }
  if (!PURPOSES.includes(flow?.purpose) || !flow.state || flow.state !== params.get('state')) {
    throw new Error('Запрос Google не был начат в этой вкладке или уже завершён')
  }
  sessionStorage.removeItem(FLOW_KEY)
  return {
    purpose: flow.purpose,
    request: {
      state: flow.state, browser_secret: flow.browserSecret,
      code: params.get('code'), cancelled: params.get('cancelled') === 'true',
    },
  }
}

export function GoogleOAuthCallback() {
  const { login } = useAuth()
  const navigate = useNavigate()
  const pending = useRef(null)
  const [error, setError] = useState('')
  const [returnPath, setReturnPath] = useState('/login')

  useEffect(() => {
    let current = true
    if (!pending.current) {
      try {
        const { purpose, request } = readGoogleCallback()
        const authenticated = purpose !== 'login'
        setReturnPath(authenticated ? '/settings' : '/login')
        pending.current = { purpose, result: googleRequest(`${purpose}/finish`, {
          method: 'POST', authenticated, body: request,
        }) }
      } catch (err) {
        setError(err.message)
        return
      }
    }
    const { purpose, result } = pending.current
    result.then((data) => {
      if (!current) return
      if (purpose === 'login') {
        login(data.access_token)
        navigate('/', { replace: true })
      } else {
        navigate('/settings', { replace: true })
      }
    }).catch((err) => {
      if (current) setError(err.message)
    })
    return () => { current = false }
  }, [login, navigate])

  return (
    <main className="mx-auto max-w-md space-y-4 p-6">
      <h1 className="text-xl font-semibold">Подключение Google</h1>
      {error ? (
        <>
          <p role="alert" className="text-red-600">{error}</p>
          <Link to={returnPath} replace className="text-blue-600 hover:underline">
            {returnPath === '/settings' ? 'Вернуться в настройки' : 'Вернуться ко входу'}
          </Link>
        </>
      ) : <p role="status">Проверяем ответ Google…</p>}
    </main>
  )
}

export function GoogleConnect() {
  const [status, setStatus] = useState(null)
  const [calendars, setCalendars] = useState([])
  const [calendarChoice, setCalendarChoice] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  useEffect(() => {
    const controller = new AbortController()
    googleRequest('status', { signal: controller.signal })
      .then((data) => {
        setStatus(data)
        setCalendarChoice(data.calendar_id ?? '')
      })
      .catch((err) => {
        if (err.name !== 'AbortError') setError(err.message)
      })
    return () => controller.abort()
  }, [])

  async function run(action) {
    setError('')
    setNotice('')
    setBusy(true)
    try {
      await action()
    } catch (err) {
      setError(err.message)
      const data = await googleRequest('status').catch(() => null)
      if (data) {
        setStatus(data)
        if (data.calendar_id !== status?.calendar_id) setCalendarChoice(data.calendar_id ?? '')
      }
    } finally {
      setBusy(false)
    }
  }

  async function connect(purpose) {
    setError('')
    setNotice('')
    setBusy(true)
    try {
      await startGoogle(purpose)
    } catch (err) {
      setError(err.message)
      setBusy(false)
    }
  }

  function disconnect(path) {
    return run(async () => {
      await googleRequest(path, { method: 'DELETE' })
      setCalendars([])
      setCalendarChoice('')
      setStatus((previous) => ({
        ...previous,
        linked: path === 'calendar' && previous.linked,
        calendar: 'disconnected',
        calendar_id: null,
        last_synced_at: null,
        sync_error: null,
      }))
    })
  }

  function loadCalendars() {
    return run(async () => {
      const { calendars } = await googleRequest('calendar/list')
      setCalendars(calendars)
      if (!calendars.some(({ id }) => id === calendarChoice)) setCalendarChoice(status.calendar_id ?? '')
      if (!calendars.length) setNotice('Google не вернул доступных календарей.')
    })
  }

  function saveCalendar(event) {
    event.preventDefault()
    return run(async () => {
      await googleRequest('calendar/selection', {
        method: 'PUT', body: { calendar_id: calendarChoice },
      })
      setStatus((previous) => ({
        ...previous, calendar_id: calendarChoice, last_synced_at: null, sync_error: null,
      }))
      setNotice('Календарь выбран. Теперь можно загрузить события.')
    })
  }

  function syncCalendar() {
    return run(async () => {
      const data = await googleRequest('calendar/sync', { method: 'POST' })
      setStatus((previous) => ({
        ...previous, last_synced_at: data.last_synced_at, sync_error: null,
      }))
      setNotice(`Синхронизация завершена. Событий: ${data.event_count}.`)
    })
  }

  const selected = status?.calendar_id
  const connected = status?.calendar_enabled && status.calendar === 'connected'
  const calendarChanged = calendarChoice !== (selected ?? '')
  const hasSelectedOption = calendars.some((calendar) => calendar.id === selected)

  return (
    <section className="space-y-3 rounded-lg border bg-white p-4" aria-label="Подключение Google">
      <h2 className="text-lg font-semibold">Google</h2>
      {!status && !error && <p role="status" className="text-sm text-gray-600">Проверяем статус Google…</p>}
      {status && !status.enabled && !status.linked && (
        <p className="text-sm text-gray-600">Вход и календарь Google пока не настроены на сервере.</p>
      )}
      {status?.enabled && !status.linked && (
        <>
          <p className="text-sm text-gray-600">Свяжите аккаунт, чтобы входить в LMS через Google.</p>
          <button type="button" className={button} disabled={busy} onClick={() => connect('link')}>
            Связать аккаунт Google
          </button>
        </>
      )}
      {status?.linked && (
        <>
          <p className="text-sm text-gray-600">Аккаунт Google связан. {!status.enabled && 'Вход через Google отключён.'}</p>
          <button type="button" className={button} disabled={busy} onClick={() => disconnect('link')}>
            Отвязать Google и отключить календарь
          </button>
          <div className="space-y-3 border-t pt-3">
            <h3 className="font-medium">Google Календарь</h3>
            {status.calendar_enabled ? (
              <p className="text-sm text-gray-600">
                Выберите один календарь для чтения и загрузите его события в LMS. Google Календарь при этом не изменится.
              </p>
            ) : <p className="text-sm text-gray-600">Интеграция с Google Календарём отключена.</p>}
            {status.calendar_enabled && status.calendar === 'reauth_required' && (
              <p className="text-sm text-gray-600">Срок доступа истёк или Google его отозвал. Подключите календарь повторно.</p>
            )}
            {connected && (
              <>
                <button type="button" className={button} disabled={busy} onClick={loadCalendars}>
                  {calendars.length ? 'Обновить список календарей' : 'Загрузить список календарей'}
                </button>
                {calendars.length > 0 && (
                  <form onSubmit={saveCalendar} className="flex flex-wrap items-end gap-2">
                    <label className="block text-sm font-medium">
                      Календарь для синхронизации
                      <select className="mt-1 block max-w-full rounded-md border px-3 py-2" disabled={busy}
                        value={calendarChoice} onChange={(event) => setCalendarChoice(event.target.value)}>
                        <option value="" disabled>Выберите календарь</option>
                        {selected && !hasSelectedOption && <option value={selected}>Ранее выбранный календарь</option>}
                        {calendars.map((calendar) => (
                          <option key={calendar.id} value={calendar.id}>
                            {calendar.title}{calendar.primary ? ' (основной)' : ''}
                          </option>
                        ))}
                      </select>
                    </label>
                    <button type="submit" className={button} disabled={busy || !calendarChoice || !calendarChanged}>
                      Сохранить выбор
                    </button>
                  </form>
                )}
                <p className="text-sm text-gray-600">
                  {selected ? (
                    status.last_synced_at
                      ? <>Последняя синхронизация: <time dateTime={status.last_synced_at}>
                          {new Date(status.last_synced_at).toLocaleString('ru-RU', { dateStyle: 'medium', timeStyle: 'short' })}
                        </time>. <Link className="text-blue-700 hover:underline" to="/calendar">Открыть календарь LMS</Link></>
                      : 'Календарь выбран. События ещё не загружены.'
                  ) : 'Календарь ещё не выбран.'}
                </p>
              </>
            )}
            <div className="flex flex-wrap gap-2">
              {connected && (
                <button type="button" className={button} disabled={busy || !selected || calendarChanged} onClick={syncCalendar}>
                  Синхронизировать
                </button>
              )}
              {status.calendar_enabled && !connected && (
                <button type="button" className={button} disabled={busy} onClick={() => connect('calendar')}>
                  {status.calendar === 'reauth_required' ? 'Подключить календарь повторно' : 'Разрешить чтение календаря'}
                </button>
              )}
              {status.calendar !== 'disconnected' && (
                <button type="button" className={button} disabled={busy} onClick={() => disconnect('calendar')}>
                  Отключить календарь
                </button>
              )}
            </div>
            {status.sync_error && <p role="alert" className="text-sm text-red-600">{status.sync_error}</p>}
          </div>
        </>
      )}
      {notice && <p role="status" className="text-sm text-green-700">{notice}</p>}
      {error && error !== status?.sync_error && <p role="alert" className="text-sm text-red-600">{error}</p>}
    </section>
  )
}

export default GoogleConnect
