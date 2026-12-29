import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { CalendarDays, ChevronLeft, ChevronRight, Download } from 'lucide-react'
import API from '../services/api'
import { calendarEvent, calendarEventTime, compareCalendarEvents, loadGoogleEvents, overlapsCalendarDay } from '../services/calendarEvents'

const fmtDay = new Intl.DateTimeFormat('ru-RU', { weekday: 'long', day: 'numeric', month: 'long' })
const plainLink = 'text-sm font-medium text-blue-700 hover:underline'
const panel = 'rounded-xl border bg-white p-4'

function shift(date, days) {
  const next = new Date(date)
  next.setDate(next.getDate() + days)
  return next
}

function monday() {
  const now = new Date()
  now.setHours(0, 0, 0, 0)
  return shift(now, -((now.getDay() + 6) % 7))
}

export default function StudyWeek() {
  const [start, setStart] = useState(monday)
  const [data, setData] = useState(null)
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  const [exporting, setExporting] = useState(false)
  const [exportError, setExportError] = useState('')
  const [subscription, setSubscription] = useState(null)
  const [feedURL, setFeedURL] = useState('')
  const [feedBusy, setFeedBusy] = useState(false)
  const [feedError, setFeedError] = useState('')
  const [googleEvents, setGoogleEvents] = useState([])
  const [googleError, setGoogleError] = useState('')
  const days = useMemo(() => Array.from({ length: 8 }, (_, i) => shift(start, i)), [start])

  useEffect(() => {
    const controller = new AbortController()
    setError('')
    setData(null)
    API.get('/week', {
      params: { start: start.toISOString(), end: shift(start, 7).toISOString() },
      signal: controller.signal,
    }).then(({ data }) => { if (!controller.signal.aborted) setData(data) })
      .catch(() => { if (!controller.signal.aborted) setError('Не удалось загрузить неделю.') })
    return () => controller.abort()
  }, [start, retry])

  useEffect(() => {
    const controller = new AbortController()
    API.get('/week/subscription', { signal: controller.signal })
      .then(({ data }) => { if (!controller.signal.aborted) setSubscription(data.active) })
      .catch(() => { if (!controller.signal.aborted) setFeedError('Не удалось узнать состояние подписки.') })
    return () => controller.abort()
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    loadGoogleEvents(signal)
      .then(events => { if (!signal.aborted) setGoogleEvents(events) })
      .catch(() => { if (!signal.aborted) setGoogleError('Не удалось загрузить Google Календарь.') })
    return () => controller.abort()
  }, [])

  async function download() {
    setExportError('')
    setExporting(true)
    try {
      const { data } = await API.get('/week/calendar.ics', { responseType: 'blob' })
      const url = URL.createObjectURL(data)
      const link = document.createElement('a')
      link.href = url
      link.download = 'semester-league.ics'
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch {
      setExportError('Не удалось скачать календарь.')
    } finally {
      setExporting(false)
    }
  }

  async function changeSubscription(rotate) {
    setFeedBusy(true)
    setFeedError('')
    try {
      if (rotate) {
        const { data } = await API.post('/week/subscription')
        setFeedURL(window.location.origin + data.path)
      } else {
        await API.delete('/week/subscription')
        setFeedURL('')
      }
      setSubscription(rotate)
    } catch {
      setFeedError('Не удалось изменить подписку.')
    } finally {
      setFeedBusy(false)
    }
  }

  return (
    <div className="mx-auto max-w-6xl space-y-5">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold text-gray-900"><CalendarDays className="text-blue-600" /> Моя неделя</h1>
          <p className="mt-1 text-sm text-gray-600">Пары, встречи из Google, свои и групповые дедлайны, учебные чаты и проверки.</p>
        </div>
        <button type="button" disabled={exporting} onClick={download}
          className="flex items-center gap-2 rounded-lg border bg-white px-3 py-2 text-sm font-medium hover:bg-gray-50 disabled:opacity-50">
          <Download size={16} /> Скачать .ics
        </button>
      </header>
      {exportError && <p role="alert" className="text-red-700">{exportError}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" aria-label="Предыдущая неделя" onClick={() => setStart(shift(start, -7))} className="rounded-md border bg-white p-2"><ChevronLeft size={18} /></button>
        <button type="button" onClick={() => setStart(monday())} className="rounded-md border bg-white px-3 py-2 text-sm">Эта неделя</button>
        <button type="button" aria-label="Следующая неделя" onClick={() => setStart(shift(start, 7))} className="rounded-md border bg-white p-2"><ChevronRight size={18} /></button>
        <span aria-live="polite" className="text-sm font-semibold text-gray-700">{start.toLocaleDateString('ru-RU')} — {days[6].toLocaleDateString('ru-RU')}</span>
      </div>
      {error && <p role="alert" className="text-red-700">{error} <button type="button" onClick={() => setRetry(retry + 1)} className="underline">Повторить</button></p>}
      {!error && !data && <p role="status">Загружаем неделю…</p>}
      {data && <div className="grid gap-4 xl:grid-cols-[2fr_1fr]">
        <section aria-label="События недели" className={panel}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-lg font-semibold">Пары, дедлайны и встречи</h2>
            <Link className={plainLink} to="/calendar">Открыть календарь на месяц</Link>
          </div>
          {googleError && <p role="status" className="mt-3 text-sm text-red-700">{googleError}</p>}
          {!data.events.length && !googleEvents.some(event => overlapsCalendarDay(event, start, days[7])) &&
            <p className="mt-3 text-sm text-gray-600">На этой неделе нет событий.</p>}
          {days.slice(0, 7).map((day, index) => {
            const events = data.events.map(({ starts_at, ends_at, ...details }) =>
              calendarEvent({ ...details, start: starts_at, end: ends_at })
            ).filter(event => event && day <= event.startsAt && event.startsAt < days[index + 1])
            const entries = [...events, ...googleEvents.filter(event => overlapsCalendarDay(event, day, days[index + 1]))]
              .sort(compareCalendarEvents)
            if (!entries.length) return null
            return <div className="mt-4" key={day.toISOString()}>
              <h3 className="text-sm font-semibold capitalize text-gray-700">{fmtDay.format(day)}</h3>
              <ul className="mt-1 divide-y">
                {entries.map(event => {
                  const source = event.source === 'google' ? 'Google Календарь' : event.source === 'itmo' ? 'ИТМО · пара' : 'LMS · дедлайн'
                  return <li key={`${event.source}-${event.id}`} className="flex items-start gap-3 py-2 text-sm">
                    <time className="shrink-0 tabular-nums text-gray-600" dateTime={event.start}>{calendarEventTime(event, day)}</time>
                    <div className="min-w-0 break-words">
                      {event.link ? <Link to={event.link} className={plainLink}>{event.title}</Link> : <span className="font-medium">{event.title}</span>}
                      <p className="text-xs text-gray-500">{source}{event.location && ` · ${event.location}`}</p>
                    </div>
                  </li>
                })}
              </ul>
            </div>
          })}
          <Link className={`${plainLink} mt-3 inline-block`} to="/itmo">Импортировать расписание ИТМО</Link>
        </section>
        <div className="min-w-0 space-y-4">
          <section className={panel}>
            <h2 className="text-lg font-semibold">Учебные чаты</h2>
            {!data.chats.length && <p className="mt-2 text-sm text-gray-600">Нет сообщений за эту неделю.</p>}
            <ul className="mt-2 space-y-1 text-sm">
              {data.chats.map(chat => <li key={chat.id} className="break-words">{chat.title} · {chat.count} сообщ.</li>)}
            </ul>
            <Link className={`${plainLink} mt-3 inline-block`} to="/study-chat">Открыть учебные чаты</Link>
          </section>
          <section className={panel}>
            <h2 className="text-lg font-semibold">Проверки и защиты</h2>
            {!data.reviews.length && <p className="mt-2 text-sm text-gray-600">Нет новых результатов за эту неделю.</p>}
            <ul className="mt-2 space-y-1 text-sm">
              {data.reviews.map(review => <li key={review.id} className="break-words">
                {review.link ? <Link to={review.link} className={plainLink}>{review.title}</Link> : review.title}
              </li>)}
            </ul>
            <Link className={`${plainLink} mt-3 inline-block`} to="/notifications">Все уведомления</Link>
          </section>
        </div>
      </div>}
      <details className={panel}>
        <summary className="cursor-pointer font-semibold">Подписка на календарь LMS</summary>
        <div className="mt-3 space-y-3 text-sm text-gray-700">
          <p>Содержит свои и групповые дедлайны и импортированные пары на ближайшие 90 дней. Оценки, чаты и события Google не экспортируются.</p>
          <p>Любой, у кого есть ссылка, может прочитать эти события. Для Google Calendar добавьте её через «Другие календари» → «Добавить по URL». Google должен иметь доступ к вашему серверу по HTTPS; локальная ссылка не подойдёт.</p>
          {feedError && <p role="alert" className="text-red-700">{feedError}</p>}
          {subscription !== null && <div className="flex flex-wrap gap-2">
            <button type="button" disabled={feedBusy}
              onClick={() => changeSubscription(true)} className="rounded-lg border px-3 py-2 disabled:opacity-50">
              {subscription ? 'Заменить ссылку (старая отключится)' : 'Создать приватную ссылку'}
            </button>
            {subscription && <button type="button" disabled={feedBusy} onClick={() => changeSubscription(false)}
              className="rounded-lg border px-3 py-2 text-red-700 disabled:opacity-50">Отключить подписку</button>}
          </div>}
          {feedURL && <label className="block font-medium">
            Ссылка подписки (показывается один раз)
            <input type="text" readOnly value={feedURL} onFocus={event => event.target.select()}
              className="mt-1 w-full rounded-md border px-3 py-2 font-mono text-xs" />
          </label>}
        </div>
      </details>
    </div>
  )
}
