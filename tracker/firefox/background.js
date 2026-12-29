/* global browser, TrackerRules */
const {defaultGroups, hostOf, blockedHost, videoKey, mayNavigate} = TrackerRules
let groups = defaultGroups
let settings = {port: 18085, token: ''}
let pulseBusy = false, connected = false
const grants = new Map()
const activeTimers = new Map()
const filters = {urls: ['http://*/*', 'https://*/*']}
const publicDomain = value => /^(?:[a-z0-9-]+\.)+[a-z][a-z0-9-]*$/.test(value || '') && !value.endsWith('.localhost')
const blockedPage = (url) => browser.runtime.getURL('popup.html?blocked=' + encodeURIComponent(hostOf(url) || ''))

async function tracker(path, data, timeout = 4500) {
  if (!settings.token) throw Error('Сначала подключите трекер с помощью локального ключа.')
  const response = await fetch(`http://127.0.0.1:${settings.port}/api/firefox/${path}`, {
    method: data === undefined ? 'GET' : 'POST', signal: AbortSignal.timeout(timeout),
    headers: {Authorization: `Bearer ${settings.token}`, ...(data === undefined ? {} : {'Content-Type': 'application/json'})},
    ...(data === undefined ? {} : {body: JSON.stringify(data)}),
  })
  const raw = await response.json()
  if (!response.ok) throw Error(raw.error || 'Трекер не ответил.')
  return raw
}

function dropGrant(id) {
  grants.delete(id)
  clearTimeout(activeTimers.get(id))
  activeTimers.delete(id)
  browser.alarms.clear(`grant-${id}`).catch(() => {})
}
function enforce(tabId, url) {
  if (mayNavigate(url, grants.get(tabId), groups)) return
  return browser.tabs.update(tabId, {url: blockedPage(url)}).catch(() => {})
}
async function enforceExisting() {
  const tabs = await browser.tabs.query({})
  await Promise.all(tabs.filter(tab => !tab.incognito).map(tab => enforce(tab.id, tab.url)))
}
async function expire(id) {
  const grant = grants.get(id)
  if (!grant || grant.until > Date.now()) return
  dropGrant(id)
  const tab = await browser.tabs.get(id).catch(() => null)
  if (tab) await enforce(id, tab.url)
}

browser.webRequest.onBeforeRequest.addListener(info => {
  if (info.incognito) return {}
  if (info.type === 'sub_frame' && blockedHost(hostOf(info.url), groups)) return {cancel: true}
  if (info.type === 'main_frame' && !mayNavigate(info.url, grants.get(info.tabId), groups)) {
    return {redirectUrl: blockedPage(info.url)}
  }
  return {}
}, {...filters, types: ['main_frame', 'sub_frame']}, ['blocking'])
browser.webNavigation.onHistoryStateUpdated.addListener(evt => {
  if (evt.frameId === 0) enforce(evt.tabId, evt.url)
})
browser.tabs.onUpdated.addListener((id, change, tab) => {
  if (change.url && !tab.incognito) enforce(id, change.url)
})
browser.tabs.onRemoved.addListener(dropGrant)
browser.alarms.onAlarm.addListener(alarm => {
  if (alarm.name.startsWith('grant-')) expire(Number(alarm.name.slice(6))).catch(() => {})
})

async function pulse(focusLost = false) {
  if (pulseBusy || !settings.token) return
  pulseBusy = true
  try {
    let host = null
    const window = focusLost || await browser.idle.queryState(60) !== 'active' ? null : await browser.windows.getLastFocused()
    if (window?.focused && !window.incognito) {
      const [tab] = await browser.tabs.query({active: true, windowId: window.id})
      if (tab && !tab.incognito && mayNavigate(tab.url, grants.get(tab.id), groups)) {
        const domain = hostOf(tab.url)
        if (publicDomain(domain)) host = domain
      }
    }
    const data = await tracker('pulse', {host})
    connected = true
    if (data.groups && JSON.stringify(data.groups) !== JSON.stringify(groups)) {
      groups = data.groups
      await browser.storage.local.set({groups})
      await enforceExisting()
    }
  } catch {
    connected = false // Last local rules still apply; the server cannot grant a new exception.
  } finally {
    pulseBusy = false
  }
}
browser.tabs.onActivated.addListener(() => pulse())
browser.tabs.onUpdated.addListener((id, change, tab) => { if (tab.active && change.url) pulse() })
browser.windows.onFocusChanged.addListener(id => pulse(id === browser.windows.WINDOW_ID_NONE))
browser.idle.setDetectionInterval(60)
browser.idle.onStateChanged.addListener(state => pulse(state !== 'active'))
setInterval(pulse, 5000)
browser.storage.local.get(['settings', 'groups']).then(async data => {
  if (data.settings) settings = data.settings
  if (data.groups) groups = data.groups
  await enforceExisting()
  await pulse()
})

async function grantVideo(message) {
  if (!videoKey(message.url, true)) throw Error('Укажите прямую HTTPS-ссылку на отдельное видео YouTube, VK или TikTok.')
  const data = await tracker('resolve', {url: message.url, minutes: message.minutes}, 24000)
  const video = videoKey(data.url)
  if (video !== videoKey(message.url, true) || !Number.isInteger(data.seconds) || data.seconds < 1 || data.seconds > 14400) {
    throw Error('Ответ трекера не относится к этому видео.')
  }
  const tab = await browser.tabs.create({url: 'about:blank'})
  const until = Date.now() + data.seconds * 1000
  grants.set(tab.id, {video, until})
  activeTimers.set(tab.id, setTimeout(() => expire(tab.id).catch(() => {}), data.seconds * 1000))
  browser.alarms.create(`grant-${tab.id}`, {when: until})
  await browser.tabs.update(tab.id, {url: data.url})
  return {seconds: data.seconds}
}

browser.runtime.onMessage.addListener((message, sender) => {
  if (sender.id !== browser.runtime.id || !sender.url?.startsWith(browser.runtime.getURL('popup.html'))) return
  return (async () => {
    if (message.action === 'status') return {port: settings.port, connected, configured: !!settings.token}
    if (message.action === 'connect') {
      if (!Number.isInteger(message.port) || message.port < 1024 || message.port > 65535 ||
          typeof message.token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(message.token)) throw Error('Неверные порт или локальный ключ.')
      const previous = settings
      settings = {port: message.port, token: message.token}
      try {
        ({groups} = await tracker('policy'))
        connected = true
        await browser.storage.local.set({settings, groups})
        await enforceExisting()
      } catch (err) { settings = previous; throw err }
      return {ok: true}
    }
    if (message.action === 'grant') return grantVideo(message)
    throw Error('Неизвестное действие')
  })().catch(err => ({error: err.message === 'Failed to fetch' ? 'Трекер недоступен.' : err.message}))
})
