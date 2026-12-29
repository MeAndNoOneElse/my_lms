import { getToken } from './tokenStorage'

const requestError = 'Не удалось выполнить запрос к Google. Попробуйте ещё раз.'
const publicErrors = new Set([
  'Вход через Google отключён',
  'Google Календарь отключён',
  'Аккаунт Google уже связан',
  'Сначала свяжите аккаунт Google',
  'Google временно не отвечает',
  'Некорректный ответ Google',
  'Google не подтвердил личность',
  'Код Google недействителен или истёк; начните заново',
  'Запрос Google истёк или не был начат в этой вкладке',
  'Запрос Google отменён или истёк',
  'Не выдано отдельное разрешение на чтение Google Календаря',
  'Google не выдал доступ для обновления. Проверьте разрешения в аккаунте Google и подключите календарь заново',
  'Подтверждение Google отменено',
  'Войдите в LMS обычным способом и свяжите аккаунт Google в настройках',
  'Этот аккаунт Google уже связан с LMS',
  'Выберите тот же аккаунт Google, который связан с LMS',
  'Подключите Google Календарь повторно',
  'Подключите Google Календарь',
  'Google Календарь временно не отвечает',
  'Некорректный ответ Google Календаря',
  'Слишком много записей в Google Календаре; выберите менее загруженный календарь',
  'Некорректное время события Google Календаря',
  'Сначала выберите календарь',
  'Обновление уже выполняется; попробуйте немного позже',
  'Этот календарь недоступен',
  'Календарь больше недоступен. Выберите другой календарь',
  'Подключение изменилось. Повторите запрос',
])

export async function googleRequest(path, { method = 'GET', authenticated = true, body, signal } = {}) {
  const token = authenticated && getToken()
  if (authenticated && !token) throw new Error('Войдите в LMS и начните заново')
  const headers = {}
  if (token) headers.Authorization = `Bearer ${token}`
  if (body) headers['Content-Type'] = 'application/json'
  const response = await fetch(`/api/google/${path}`, {
    method, headers, signal, cache: 'no-store', body: body && JSON.stringify(body),
  }).catch((error) => {
    if (error.name === 'AbortError') throw error
    throw new Error(requestError)
  })
  if (response.status === 204) return null
  const data = await response.json().catch(() => null)
  if (response.status === 401) throw new Error('Войдите в LMS и начните заново')
  if (!response.ok || !data) throw new Error(publicErrors.has(data?.detail) ? data.detail : requestError)
  return data
}
