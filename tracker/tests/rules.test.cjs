const test = require('node:test')
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const { resolve } = require('node:path')
const vm = require('node:vm')
const ctx = { URL }
vm.runInNewContext(readFileSync(resolve(__dirname, '../firefox/rules.js'), 'utf8'), ctx)
const { defaultGroups, videoKey, mayNavigate } = ctx.TrackerRules

test('exceptions require the same video and the same tab grant before expiry', () => {
  const one = 'https://www.youtube.com/watch?v=AbcdefGH123'
  const grant = { video: videoKey(one), until: 3000 }
  assert.equal(mayNavigate(one, null, defaultGroups, 1000), false)
  assert.equal(mayNavigate(one, grant, defaultGroups, 1000), true)
  assert.equal(mayNavigate('https://youtu.be/AbcdefGH123', grant, defaultGroups, 2999), true)
  assert.equal(mayNavigate(one, grant, defaultGroups, 3000), false)
  assert.equal(mayNavigate('https://www.youtube.com/', grant, defaultGroups, 1000), false)
  assert.equal(mayNavigate('https://m.youtube.com/shorts/AbcdefGH124', grant, defaultGroups, 1000), false)
  assert.equal(mayNavigate('https://a.vk.com/video-1_2', grant, defaultGroups, 1000), false)
  assert.equal(mayNavigate('https://notyoutube.com/', null, defaultGroups, 1000), true)
  const vkGrant = { video: videoKey('https://vkvideo.ru/video-1_2'), until: 3000 }
  assert.equal(videoKey('https://vk.com/feed?z=video-1_2', true), vkGrant.video)
  assert.equal(mayNavigate('https://vk.com/feed?z=video-1_2', vkGrant, defaultGroups, 1000), false)
})

test('background creates one allowed tab, closes it at expiry and stops idle telemetry', async () => {
  const tab = { id: 4, url: 'https://example.org/', active: true }
  const newTab = { id: 5, url: 'about:blank' }
  const updates = [], sent = []
  let time = 10000, idle = 'active'
  const event = () => ({ addListener(listener) { this.fn = listener } })
  const allTabs = [tab, newTab]
  const sandbox = {
    URL, AbortSignal, Map, JSON, Date: class extends Date { static now() { return time } },
    setInterval() {}, setTimeout() { return 1 }, clearTimeout() {},
    async fetch(url, request) {
      const body = JSON.parse(request.body)
      if (url.endsWith('/resolve')) return { ok: true, json: async () => ({ url: body.url, seconds: 2 }) }
      sent.push(body.host)
      return { ok: true, json: async () => ({ groups: defaultGroups }) }
    },
    browser: {
      storage: { local: { async get() { return {} }, async set() {} } },
      windows: { onFocusChanged: event(), WINDOW_ID_NONE: -1, async getLastFocused() { return { focused: true, id: 1 } } },
      idle: { setDetectionInterval() {}, onStateChanged: event(), async queryState() { return idle } },
      alarms: { onAlarm: event(), create() {}, async clear() {} },
      runtime: { onMessage: event(), getURL: s => 'moz-extension://fixture/' + s },
      webRequest: { onBeforeRequest: event() }, webNavigation: { onHistoryStateUpdated: event() },
      tabs: {
        onRemoved: event(), onUpdated: event(), onActivated: event(),
        async create() { return newTab },
        async get(id) { return allTabs.find(t => t.id === id) },
        async query(opts) { return opts.active ? [tab] : allTabs },
        async update(id, change) { allTabs.find(t => t.id === id).url = change.url; updates.push(change.url) },
      },
    },
  }
  vm.createContext(sandbox)
  for (const source of ['rules.js', 'background.js']) {
    vm.runInContext(readFileSync(resolve(__dirname, '../firefox', source), 'utf8'), sandbox)
  }
  await new Promise(setImmediate)
  vm.runInContext("settings.token = 'offline-fixture'", sandbox)
  const one = 'https://www.youtube.com/watch?v=AbcdefGH123'
  sandbox.video = one
  await vm.runInContext('grantVideo({ url: video })', sandbox)
  const intercept = sandbox.browser.webRequest.onBeforeRequest.fn
  assert.equal(intercept({type:'main_frame', url:one, tabId:5}).redirectUrl, undefined)
  assert.match(intercept({type:'main_frame', url:one, tabId:4}).redirectUrl, /blocked=/)
  time += 2000
  await vm.runInContext('expire(5)', sandbox)
  assert.match(updates.at(-1), /blocked=www.youtube.com/)
  await vm.runInContext('pulse()', sandbox)
  idle = 'idle'
  await vm.runInContext('pulse()', sandbox)
  assert.deepEqual(sent, ['example.org', null])
})

test('KWin signal sends only the application ID, not the caption', () => {
  const observations = []
  let switched
  const desktop = {
    workspace: {
      activeWindow: { desktopFileName: 'org.example.Editor', caption: 'Private caption fixture' },
      windowActivated: { connect(listener) { switched = listener } },
    },
    callDBus(service, path, iface, method, app) { observations.push([service, path, iface, method, app]) },
  }
  vm.runInNewContext(readFileSync(resolve(__dirname, '../kwin-focus.js'), 'utf8'), desktop)
  switched({ resourceClass: 'firefox', caption: 'Private browser title fixture' })
  switched(null)
  assert.deepEqual(observations.map(c => c[4]), ['org.example.Editor', 'firefox', ''])
  assert.equal(observations[0][3], 'Foreground')
})
