const fields = {
  title: 'Название', description: 'Описание', criteria: 'Критерии', deadline: 'Дедлайн',
  group_id: 'Группа', subject_id: 'Предмет', direction_id: 'Направление',
  workspace: 'Рабочая область', model: 'Модель', subtasks: 'Подзадачи',
}

export function formError(error, fallback = 'Не удалось сохранить изменения') {
  const detail = error.response?.data?.detail
  if (typeof detail === 'string') return detail
  if (Array.isArray(detail)) return detail.map(({ loc = [], type }) => {
    const field = loc.find((part) => fields[part])
    const text = ['missing', 'string_too_short'].includes(type) ? 'заполните поле'
      : type === 'string_too_long' ? 'слишком длинное значение' : 'проверьте значение'
    return `${fields[field] || 'Форма'}: ${text}`
  }).join('; ')
  return error.response ? fallback : 'Нет связи с сервером. Проверьте, что приложение запущено, и повторите.'
}

export const taskStatuses = {
  approval: ['Не одобрено', 'bg-amber-100 text-amber-800'],
  ready: ['Можно решить', 'bg-blue-100 text-blue-800'],
  blocked: ['Ждёт зависимостей', 'bg-orange-100 text-orange-800'],
  in_progress: ['В работе', 'bg-blue-100 text-blue-800'],
  review: ['На проверке', 'bg-indigo-100 text-indigo-800'],
  done: ['Готово', 'bg-green-100 text-green-800'],
  needs_revision: ['Требует доработки', 'bg-red-100 text-red-800'],
}

export const deadlineHint = 'Укажите дату и время дедлайна: минуты 00 или 30.'
export function checkDeadline(input) {
  const valid = /T\d{2}:(?:00|30)(?::00(?:\.0+)?)?$/.test(input.value)
  input.setCustomValidity(!input.value || valid ? '' : deadlineHint)
  return valid
}
