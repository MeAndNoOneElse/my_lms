import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import API from '../services/api'

const preflightFields = [
  ['client_id', 'Идентификатор клиента LMS в ITMO ID'],
  ['redirect_uri', 'Адрес возврата в LMS'],
  ['schedule_contract', 'Ссылка или номер документации API расписания'],
  ['record_book_contract', 'Ссылка или номер документации API зачётной книжки'],
]

const fieldStatuses = { configured: 'Указано', missing: 'Не указано', invalid: 'Неверный формат' }

const importSections = [
  ['schedule', 'Расписание'],
  ['grades', 'Зачётная книжка'],
]

const dateTime = new Intl.DateTimeFormat('ru-RU', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'Europe/Moscow',
})

export default function ItmoConnection() {
  const [status, setStatus] = useState(null)
  const [error, setError] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    API.get('/itmo/status', { signal: controller.signal })
      .then(({ data }) => {
        if (!controller.signal.aborted) setStatus(data)
      })
      .catch(() => {
        if (!controller.signal.aborted) setError(true)
      })
    return () => controller.abort()
  }, [])

  return (
    <section className="space-y-3 rounded-lg border bg-white p-4" aria-labelledby="itmo-connection-heading">
      <h2 id="itmo-connection-heading" className="text-lg font-semibold">Кабинет ИТМО</h2>
      {!status && !error && <p role="status" className="text-sm text-gray-600">Проверяем статус ИТМО…</p>}
      {error && <p role="alert" className="text-sm text-red-700">Не удалось загрузить статус ИТМО.</p>}
      {status && (
        <>
          <p className="text-sm text-gray-700">
            <strong>Режим: ручной импорт.</strong> Автоматическая синхронизация недоступна:
            нужны зарегистрированный клиент LMS и подтверждённые ИТМО контракты API расписания и зачётной книжки.
          </p>
          <dl className="space-y-1 text-sm text-gray-700">
            {importSections.map(([key, label]) => {
              const importedAt = status.last_import_at[key]
              return (
                <div key={key} className="flex flex-wrap gap-x-2">
                  <dt className="font-medium">{label}:</dt>
                  <dd>
                    {importedAt ? (
                      <>импортировано <time dateTime={importedAt}>{dateTime.format(new Date(importedAt))} (МСК)</time></>
                    ) : 'нет импортированных данных'}
                  </dd>
                </div>
              )
            })}
          </dl>
          <details className="text-sm text-gray-700">
            <summary className="cursor-pointer font-medium">Готовность сервера к интеграции</summary>
            <p className="mt-2">Проверяется только наличие параметров и формат адреса возврата. Доступ к API ИТМО эта проверка не подтверждает.</p>
            <dl className="mt-2 space-y-1">
              {preflightFields.map(([key, label]) => (
                <div key={key} className="flex flex-wrap gap-x-2">
                  <dt>{label}:</dt>
                  <dd className="font-medium">{fieldStatuses[status.official.configuration[key]]}</dd>
                </div>
              ))}
            </dl>
          </details>
        </>
      )}
      <Link to="/itmo" className="inline-block text-sm font-medium text-blue-700 hover:underline">
        Открыть расписание, зачётную книжку и ручной импорт
      </Link>
    </section>
  )
}
