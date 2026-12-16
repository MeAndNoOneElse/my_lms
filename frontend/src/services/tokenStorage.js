// Токен хранится в sessionStorage — он привязан к вкладке браузера.
// Поэтому в разных вкладках можно быть авторизованным под разными аккаунтами,
// а выход/вход в одной вкладке не трогает остальные.
// Миграция со старого общего localStorage: первый читатель копирует токен в свою
// вкладку и ставит флаг token_migrated (сам токен в localStorage не удаляем,
// чтобы ещё не перезагруженные legacy-вкладки со старым кодом не потеряли сессию).
// Новые вкладки флаг видят и чужой токен не наследуют; явный логин/логаут
// (setToken/clearToken) общий токен удаляют.
const TOKEN_KEY = 'token'
const MIGRATED_KEY = 'token_migrated'

export function getToken() {
  const sessionToken = sessionStorage.getItem(TOKEN_KEY)
  if (sessionToken) return sessionToken
  const legacy = localStorage.getItem(TOKEN_KEY)
  if (legacy && !localStorage.getItem(MIGRATED_KEY)) {
    sessionStorage.setItem(TOKEN_KEY, legacy)
    localStorage.setItem(MIGRATED_KEY, '1')
    return legacy
  }
  return null
}

export function setToken(token) {
  sessionStorage.setItem(TOKEN_KEY, token)
  localStorage.removeItem(TOKEN_KEY)
  localStorage.setItem(MIGRATED_KEY, '1')
}

export function clearToken() {
  sessionStorage.removeItem(TOKEN_KEY)
  localStorage.removeItem(TOKEN_KEY)
  localStorage.removeItem(MIGRATED_KEY)
}
