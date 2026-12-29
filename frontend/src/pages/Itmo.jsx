import { useEffect, useState } from 'react'
import { CalendarDays, ExternalLink, GraduationCap } from 'lucide-react'
import API from '../services/api'

const DATA_URL = '/itmo/data'
const MAX_BYTES = 256 * 1024
const TABS = [
  { id: 'schedule', label: 'Расписание' },
  { id: 'grades', label: 'Зачётная книжка' },
]
const EXAMPLES = {
  json: `{
  "schedule": [
    {
      "subject": "Математика",
      "starts_at": "2027-02-08T10:00:00+03:00",
      "ends_at": "2027-02-08T11:30:00+03:00",
      "location": "Ауд. 101",
      "kind": "Лекция"
    }
  ],
  "grades": [
    {
      "subject": "Математика",
      "grade": "Зачтено",
      "semester": "1",
      "assessment": "Зачёт"
    }
  ]
}`,
  schedule: `Дисциплина;Дата;Начало;Конец;Аудитория;Вид занятия
Математика;08.02.2027;10:00;11:30;101;Лекция`,
  grades: `Дисциплина;Оценка;Семестр;Вид контроля
Математика;Зачтено;1;Зачёт`,
}

const dateTime = new Intl.DateTimeFormat('ru-RU', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'Europe/Moscow',
})

function errorMessage(error, fallback) {
  const detail = error.response?.data?.detail
  return typeof detail === 'string' ? detail : fallback
}

export default function Itmo() {
  const [snapshot, setSnapshot] = useState(null)
  const [activeTab, setActiveTab] = useState('schedule')
  const [format, setFormat] = useState('json')
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')

  useEffect(() => {
    const controller = new AbortController()
    API.get(DATA_URL, { signal: controller.signal })
      .then(({ data }) => setSnapshot(data))
      .catch((err) => {
        if (!controller.signal.aborted) setError(errorMessage(err, 'Не удалось загрузить данные ИТМО.'))
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false)
      })
    return () => controller.abort()
  }, [])

  async function readFile(event) {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    setMessage('')
    setError('')
    setText('')
    if (file.size > MAX_BYTES) {
      setError('Размер файла должен быть не больше 256 КБ.')
      return
    }
    setBusy(true)
    try {
      const contents = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
      setText(contents)
      if (/\.json$/i.test(file.name)) setFormat('json')
    } catch {
      setError('Не удалось прочитать файл. Проверьте, что он сохранён в UTF-8.')
    } finally {
      setBusy(false)
    }
  }

  async function importData(event) {
    event.preventDefault()
    setMessage('')
    setError('')
    if (new Blob([text]).size > MAX_BYTES) {
      setError('Размер текста должен быть не больше 256 КБ.')
      return
    }
    setBusy(true)
    try {
      const isJson = format === 'json'
      const { data } = await API.put(DATA_URL, text, {
        params: isJson ? { format: 'json' } : { format: 'table', section: format },
        headers: { 'Content-Type': isJson ? 'application/json' : 'text/plain; charset=utf-8' },
      })
      setSnapshot(data)
      if (!isJson) {
        setActiveTab(format)
      } else if (!data[activeTab]) {
        setActiveTab(data.schedule ? 'schedule' : 'grades')
      }
      setText('')
      setMessage('Данные импортированы.')
    } catch (err) {
      setError(errorMessage(err, 'Не удалось импортировать данные.'))
    } finally {
      setBusy(false)
    }
  }

  async function deleteData() {
    if (!window.confirm('Удалить импортированные расписание и оценки из LMS?')) return
    setMessage('')
    setError('')
    setBusy(true)
    try {
      await API.delete(DATA_URL)
      setSnapshot({ schedule: null, grades: null })
      setMessage('Импортированные данные удалены.')
    } catch (err) {
      setError(errorMessage(err, 'Не удалось удалить данные.'))
    } finally {
      setBusy(false)
    }
  }

  const schedule = snapshot?.schedule
  const grades = snapshot?.grades

  function handleTabKeys(event) {
    const index = TABS.findIndex(({ id }) => id === activeTab)
    const next = {
      ArrowLeft: (index + TABS.length - 1) % TABS.length,
      ArrowRight: (index + 1) % TABS.length,
      Home: 0,
      End: TABS.length - 1,
    }[event.key]
    if (next === undefined) return
    event.preventDefault()
    const { id } = TABS[next]
    setActiveTab(id)
    event.currentTarget.children[next].focus()
  }

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      <header className="space-y-2">
        <h1 className="text-2xl font-bold text-gray-800 flex items-center gap-2">
          <GraduationCap className="w-6 h-6 text-blue-600" /> ИТМО
        </h1>
        <p className="text-sm text-gray-700">
          Откройте my.itmo.ru и войдите через ITMO ID. Логин и пароль вводите только на id.itmo.ru.
          В кабинете есть расписание и электронная зачётная книжка.
        </p>
        <a href="https://my.itmo.ru/" target="_blank" rel="noopener noreferrer"
          className="inline-flex items-center gap-2 text-sm font-medium text-blue-700 hover:underline">
          Открыть личный кабинет ИТМО <ExternalLink className="w-4 h-4" />
        </a>
        <p className="text-sm text-gray-600">
          Доступен ручной импорт. Для автоматического получения данных нужны регистрация приложения
          в ITMO ID и подтверждённый доступ к API расписания и оценок.
        </p>
        <a href="#itmo-import" className="inline-block text-sm font-medium text-blue-700 hover:underline">
          К ручному импорту
        </a>
      </header>

      {snapshot && (
        <>
          <div role="tablist" aria-label="Данные ИТМО" onKeyDown={handleTabKeys}
            className="flex flex-wrap gap-2 border-b border-gray-200">
            {TABS.map(({ id, label }) => (
              <button key={id} id={`itmo-tab-${id}`} type="button" role="tab"
                aria-selected={activeTab === id} aria-controls={`itmo-panel-${id}`}
                tabIndex={activeTab === id ? 0 : -1} onClick={() => setActiveTab(id)}
                className={`border-b-2 px-3 py-2 text-sm font-medium ${activeTab === id
                  ? 'border-blue-600 text-blue-700' : 'border-transparent text-gray-600 hover:text-blue-700'}`}>
                {label}
              </button>
            ))}
          </div>
          <section id="itmo-panel-schedule" role="tabpanel" aria-labelledby="itmo-tab-schedule"
            tabIndex={0} hidden={activeTab !== 'schedule'}
            className="bg-white border border-gray-200 rounded-lg p-4 sm:p-6 space-y-3">
            <h2 className="flex items-center gap-2 text-lg font-semibold text-gray-800">
              <CalendarDays className="w-5 h-5 text-blue-600" /> Расписание
            </h2>
            {schedule ? (
              <>
                <p className="text-xs text-gray-600">Импортировано: {dateTime.format(new Date(schedule.imported_at))} (МСК)</p>
                <ul className="divide-y divide-gray-100">
                  {schedule.items.map((lesson, index) => (
                    <li key={index} className="py-2 text-sm">
                      <p className="break-words font-medium text-gray-800">{lesson.subject}</p>
                      <p className="break-words text-gray-600">
                        {dateTime.format(new Date(lesson.starts_at))}
                        {lesson.ends_at && ` — ${dateTime.format(new Date(lesson.ends_at))}`} (МСК)
                        {lesson.location && ` · ${lesson.location}`}
                        {lesson.kind && ` · ${lesson.kind}`}
                      </p>
                    </li>
                  ))}
                </ul>
              </>
            ) : <p className="text-sm text-gray-600">Расписание ещё не импортировано.</p>}
          </section>

          <section id="itmo-panel-grades" role="tabpanel" aria-labelledby="itmo-tab-grades"
            tabIndex={0} hidden={activeTab !== 'grades'}
            className="bg-white border border-gray-200 rounded-lg p-4 sm:p-6 space-y-3">
            <h2 className="flex items-center gap-2 text-lg font-semibold text-gray-800">
              <GraduationCap className="w-5 h-5 text-blue-600" /> Зачётная книжка
            </h2>
            {grades ? (
              <>
                <p className="text-xs text-gray-600">Импортировано: {dateTime.format(new Date(grades.imported_at))} (МСК)</p>
                <ul className="divide-y divide-gray-100">
                  {grades.items.map((item, index) => (
                    <li key={index} className="py-2 text-sm">
                      <p className="break-words font-medium text-gray-800">{item.subject} — {item.grade}</p>
                      {(item.semester || item.assessment) && (
                        <p className="break-words text-gray-600">
                          {[item.semester && `Семестр: ${item.semester}`, item.assessment].filter(Boolean).join(' · ')}
                        </p>
                      )}
                    </li>
                  ))}
                </ul>
              </>
            ) : <p className="text-sm text-gray-600">Оценки ещё не импортированы.</p>}
          </section>
        </>
      )}

      <section id="itmo-import" className="bg-white border border-gray-200 rounded-lg p-4 sm:p-6 space-y-3">
        <h2 className="text-lg font-semibold text-gray-800">Ручной импорт</h2>
        <p className="text-sm text-gray-600">
          Перенесите нужные строки из кабинета в таблицу по образцу или подготовьте JSON.
          Импорт заменяет выбранный раздел целиком. Данные сохраняются в вашем аккаунте LMS
          и доступны только вам в интерфейсе.
        </p>
        <form onSubmit={importData}>
          <fieldset disabled={busy} className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block text-sm font-medium text-gray-700">
                Формат
                <select value={format} onChange={(event) => setFormat(event.target.value)}
                  className="mt-1 block w-full rounded-md border border-gray-300 bg-white px-3 py-2">
                  <option value="json">JSON — расписание и/или оценки</option>
                  <option value="schedule">CSV / TSV — расписание</option>
                  <option value="grades">CSV / TSV — оценки</option>
                </select>
              </label>
              <label className="block text-sm font-medium text-gray-700">
                Файл UTF-8 до 256 КБ
                <input type="file" accept=".json,.csv,.tsv,.txt" onChange={readFile}
                  className="mt-1 block w-full rounded-md border border-gray-300 px-3 py-2" />
              </label>
            </div>
            <label className="block text-sm font-medium text-gray-700">
              Данные для импорта
              <textarea value={text} onChange={(event) => setText(event.target.value)}
                rows={6} maxLength={MAX_BYTES} autoComplete="off" spellCheck={false}
                className="mt-1 block w-full rounded-md border border-gray-300 p-2 font-mono text-sm" />
            </label>
            <details className="text-sm text-gray-700">
              <summary className="cursor-pointer font-medium">Пример формата</summary>
              <pre className="mt-2 overflow-x-auto rounded bg-gray-50 p-3">{EXAMPLES[format]}</pre>
              {format === 'json' ? (
                <p className="mt-2">Можно передать один раздел. Для времени укажите часовой пояс.</p>
              ) : (
                <p className="mt-2">
                  Нужны заголовки; разделитель — точка с запятой, запятая или табуляция.
                  {format === 'schedule' && ' Время в таблице с отдельным столбцом «Дата» считается московским.'}
                </p>
              )}
            </details>
            <button type="submit" disabled={!text.trim()}
              className="rounded-md bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50">
              Импортировать
            </button>
          </fieldset>
        </form>
        {(schedule || grades) && (
          <button type="button" onClick={deleteData} disabled={busy}
            className="rounded-md border border-red-200 px-3 py-2 text-sm text-red-700 hover:bg-red-50 disabled:opacity-50">
            Удалить импортированные данные
          </button>
        )}
        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
        {(busy || message) && <p role="status" className="text-sm text-gray-700">{busy ? 'Загрузка…' : message}</p>}
      </section>
    </div>
  )
}
