/* global browser */
const el = id => document.getElementById(id)
const host = new URLSearchParams(location.search).get('blocked')
if (host) {
  el('blocked').hidden = false
  el('blocked').textContent = `Доступ к ${host} ограничен. Можно открыть конкретное видео.`
}
async function command(action, payload = {}) {
  const result = await browser.runtime.sendMessage({action, ...payload})
  if (result.error) throw Error(result.error)
  return result
}
async function refresh() {
  const state = await command('status')
  el('port').value = state.port
  el('dashboard').href = `http://127.0.0.1:${state.port}/`
  el('status').textContent = state.connected ? 'Подключён к локальному трекеру'
    : state.configured ? 'Трекер пока недоступен' : 'Ключ трекера ещё не указан'
  if (!state.configured) el('settings').open = true
}
el('connect-form').onsubmit = async e => {
  e.preventDefault()
  try {
    await command('connect', {port: Number(el('port').value), token: el('token').value.trim()})
    el('token').value = ''
    el('message').textContent = 'Firefox подключён'
    await refresh()
  } catch (err) { el('message').textContent = err.message }
}
el('video-form').onsubmit = async e => {
  e.preventDefault()
  el('open').disabled = true
  el('message').textContent = 'Определяем длительность…'
  try {
    const {seconds} = await command('grant', {url: el('video-url').value.trim(), minutes: el('minutes').value ? Number(el('minutes').value) : null})
    el('message').textContent = `Допуск на ${Math.floor(seconds / 60)} мин ${seconds % 60} с. Только в открытой вкладке.`
  } catch (err) { el('message').textContent = err.message } finally { el('open').disabled = false }
}
refresh().catch(err => { el('message').textContent = err.message })
