import { useEffect, useState } from 'react'
import API from '../services/api'

const endpoint = '/auth/telegram/digest'
const buttonClass = 'rounded-md border border-blue-200 px-3 py-2 text-sm text-blue-700 hover:bg-blue-50 disabled:opacity-50'
const inputClass = 'rounded-md border border-gray-300 px-2 py-1'
const timezones = Intl.supportedValuesOf?.('timeZone') ?? ['Europe/Moscow', 'UTC']

export default function TelegramDigest({ refreshKey }) {
  const [settings, setSettings] = useState(null)
  const [reload, setReload] = useState(0)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')

  useEffect(() => {
    const controller = new AbortController()
    setSettings(null)
    setStatus('')
    setError('')
    API.get(endpoint, { signal: controller.signal })
      .then(({ data }) => setSettings(data))
      .catch(() => {
        if (!controller.signal.aborted) setError('Не удалось загрузить настройки дайджеста.')
      })
    return () => controller.abort()
  }, [reload, refreshKey])

  function change(values) {
    setSettings((current) => ({ ...current, ...values }))
    setStatus('')
    setError('')
  }

  async function save(event) {
    event.preventDefault()
    setBusy(true)
    setStatus('')
    setError('')
    const { enabled, timezone, send_at, quiet_start, quiet_end } = settings
    try {
      const { data } = await API.put(endpoint, { enabled, timezone, send_at, quiet_start, quiet_end })
      setSettings(data)
      setStatus('Настройки сохранены.')
    } catch (err) {
      const detail = err.response?.data?.detail
      const validation = Array.isArray(detail) ? detail[0]?.msg?.replace(/^Value error, /, '') : detail
      setError(typeof validation === 'string' ? validation : 'Не удалось сохранить настройки.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section aria-label="Дайджест в Telegram" className="mt-4 space-y-3 rounded-md border border-gray-200 p-3">
      <h3 className="font-medium">Дайджест в Telegram</h3>
      <p className="text-sm text-gray-700">
        Не чаще одного раза в день бот отправит в ваш личный чат дедлайны ваших задач,
        пары из вашего импорта ИТМО и число доступных вам живых отзывов.
        Если на день ничего нет, сообщения не будет.
      </p>
      {!settings?.linked && (
        <div className="space-y-2 text-sm text-gray-600">
          {settings && <p>Для дайджеста привяжите Telegram по QR-коду в настройках выше.</p>}
          {(settings || error) && (
            <button type="button" className={buttonClass} onClick={() => setReload((value) => value + 1)}>
              Проверить привязку
            </button>
          )}
        </div>
      )}
      {settings && !settings.available && <p className="text-sm text-gray-600">Telegram-бот недоступен.</p>}
      {settings?.linked && (
        <form onSubmit={save} className="space-y-3 text-sm">
          <fieldset disabled={busy} className="space-y-3">
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={settings.enabled}
                disabled={!settings.available && !settings.enabled}
                onChange={(event) => change({ enabled: event.target.checked })}
              />
              Присылать ежедневный дайджест
            </label>
            {settings.enabled && (
              <>
                <div className="flex flex-wrap gap-3">
                  <label className="flex flex-col gap-1">
                    Время отправки
                    <input
                      type="time" className={inputClass} required value={settings.send_at}
                      onChange={(event) => change({ send_at: event.target.value })}
                    />
                  </label>
                  <label className="flex flex-col gap-1">
                    Часовой пояс
                    <input
                      className={inputClass} required list="telegram-digest-zones"
                      maxLength={64} value={settings.timezone}
                      placeholder="Europe/Moscow"
                      onChange={(event) => change({ timezone: event.target.value })}
                    />
                    <datalist id="telegram-digest-zones">
                      <option value="UTC" />
                      {timezones.filter((zone) => zone !== 'UTC').map((zone) => <option key={zone} value={zone} />)}
                    </datalist>
                  </label>
                </div>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox" checked={settings.quiet_start !== null}
                    onChange={(event) => change(event.target.checked
                      ? { quiet_start: '22:00', quiet_end: '07:00' }
                      : { quiet_start: null, quiet_end: null })}
                  />
                  Тихие часы
                </label>
                {settings.quiet_start !== null && (
                  <>
                    <div className="flex flex-wrap gap-3">
                      <label className="flex flex-col gap-1">
                        Начало тихих часов
                        <input
                          type="time" className={inputClass} required value={settings.quiet_start}
                          onChange={(event) => change({ quiet_start: event.target.value })}
                        />
                      </label>
                      <label className="flex flex-col gap-1">
                        Конец тихих часов
                        <input
                          type="time" className={inputClass} required value={settings.quiet_end}
                          onChange={(event) => change({ quiet_end: event.target.value })}
                        />
                      </label>
                    </div>
                    <p className="text-gray-600">Если время отправки попадает в тихие часы, бот дождётся их окончания.</p>
                  </>
                )}
              </>
            )}
            <button type="submit" className={buttonClass} disabled={settings.enabled && !settings.available}>
              Сохранить настройки дайджеста
            </button>
          </fieldset>
        </form>
      )}
      {status && <p role="status" className="text-sm text-gray-700">{status}</p>}
      {error && <p role="alert" className="text-sm text-red-600">{error}</p>}
    </section>
  )
}
