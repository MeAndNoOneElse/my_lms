const el = (id) => document.getElementById(id)
let state, busy = false
let panelKey = sessionStorage.getItem('tracker-panel') || ''
function fmt(s) {
  return s >= 3600 ? `${Math.floor(s / 3600)} ч ${Math.floor(s % 3600 / 60)} мин`
    : s >= 60 ? `${Math.floor(s / 60)} мин ${s % 60} с` : `${s} с`
}
async function call(path, data) {
  const headers = {Authorization: `Bearer ${panelKey}`}
  const res = await fetch(path, data === undefined ? {headers} : {
    method: 'POST', headers: {...headers, 'Content-Type': 'application/json'}, body: JSON.stringify(data),
  })
  const value = await res.json()
  if (!res.ok) {
    if (res.status === 401) {
      panelKey = ''; sessionStorage.removeItem('tracker-panel')
      el('locked').hidden = false; el('unlocked').hidden = true; el('pause').disabled = true
    }
    throw Error(value.error || 'Ошибка трекера')
  }
  return value
}
function announce(text) {
  el('message').textContent = text
  el('message').hidden = !text
}
function list(id, items) {
  const total = items.reduce((sum, item) => sum + item.seconds, 0)
  const container = el(id)
  container.replaceChildren()
  if (!items.length) {
    const row = document.createElement('li')
    row.textContent = 'Нет наблюдений за период'
    container.append(row)
  }
  for (const {name, seconds} of items.slice(0, 25)) {
    const row = document.createElement('li')
    const label = document.createElement('span')
    const time = document.createElement('strong')
    label.textContent = name; time.textContent = fmt(seconds)
    row.append(label, time); container.append(row)
  }
  return total
}
async function refresh() {
  if (busy || !panelKey) return
  try {
    state = await call(`/api/dashboard?days=${el('days').value}`)
    el('locked').hidden = true; el('unlocked').hidden = false; el('pause').disabled = false
    sessionStorage.setItem('tracker-panel', panelKey)
    el('desktop').textContent = `Приложения: ${state.desktop}`
    el('firefox').textContent = `Firefox: ${state.firefox ? 'подключён' : 'не подключён'}`
    el('sync-status').textContent = `LMS: ${state.sync}`
    el('pause').textContent = state.paused ? 'Возобновить учёт' : 'Приостановить учёт'
    if (!el('groups').dataset.edited) el('groups').value = Object.entries(state.groups).map(([name, hosts]) => `${name}: ${hosts.join(', ')}`).join('\n')
    if (!el('origin').dataset.edited) el('origin').value = state.sync_origin || ''
    if (!el('key').hidden) el('key').textContent = state.key
    el('app-total').textContent = fmt(list('apps', state.apps))
    el('site-total').textContent = fmt(list('sites', state.sites))
    el('daily').replaceChildren(...state.daily.map((row) => {
      const tr = document.createElement('tr')
      for (const value of [row.day, fmt(row.app), fmt(row.site)]) {
        const cell = document.createElement('td'); cell.textContent = value; tr.append(cell)
      }
      return tr
    }))
  } catch (err) {
    announce(err.message)
  }
}
async function update(action) {
  if (busy) return
  busy = true
  try { announce(await action()) } catch (err) { announce(err.message) } finally { busy = false }
  await refresh()
}
el('days').addEventListener('change', refresh)
el('pause').disabled = true
el('panel-form').onsubmit = async event => {
  event.preventDefault()
  panelKey = el('panel-key').value.trim()
  el('panel-key').value = ''
  announce('')
  await refresh()
}
el('pause').onclick = () => update(async () => {
  await call('/api/pause', {paused: !state.paused})
  return state.paused ? 'Учёт возобновлён' : 'Учёт приостановлен. Блокировка сайтов остаётся.'
})
el('show-key').onclick = () => {
  if (!state) return
  el('key').hidden = !el('key').hidden
  el('key').textContent = el('key').hidden ? '' : state.key
  el('show-key').textContent = el('key').hidden ? 'Показать ключ Firefox' : 'Скрыть ключ Firefox'
}
for (const id of ['groups', 'origin']) el(id).oninput = () => { el(id).dataset.edited = '1' }
el('groups-form').onsubmit = (event) => {
  event.preventDefault()
  update(async () => {
    const groups = Object.create(null)
    for (const line of el('groups').value.split('\n').filter(x => x.trim())) {
      const col = line.indexOf(':')
      if (col < 1 || Object.hasOwn(groups, line.slice(0, col).trim())) throw Error('Укажите уникальные названия групп и домены через двоеточие.')
      groups[line.slice(0, col).trim()] = line.slice(col + 1).split(',').map(v => v.trim()).filter(Boolean)
    }
    await call('/api/groups', {groups})
    delete el('groups').dataset.edited
    return 'Группы сохранены. Firefox применит их при следующей связи.'
  })
}
el('sync-form').onsubmit = (event) => {
  event.preventDefault()
  update(async () => {
    await call('/api/sync', {origin: el('origin').value.trim(), key: el('sync-key').value.trim()})
    el('sync-key').value = ''
    delete el('origin').dataset.edited
    return (await call('/api/sync-now', {})).status
  })
}
el('sync-now').onclick = () => update(async () => (await call('/api/sync-now', {})).status)
el('sync-off').onclick = () => update(async () => {
  await call('/api/sync', {origin: '', key: ''})
  delete el('origin').dataset.edited
  return 'Автоотправка отключена'
})
refresh()
setInterval(refresh, 5000)
