import { expect, test } from '@playwright/test'

const baseURL = process.env.LMS_TEST_URL
const timezoneId = 'America/Los_Angeles'
const fixtureTime = new Date('2026-12-29T20:00:00Z')
test.skip(!/^http:\/\/127\.0\.0\.1:\d+$/.test(baseURL || ''), 'Use a loopback instance with a disposable LMS database')
test.use({ timezoneId })

async function login(page, username = 'testuser', password = 'testpass123') {
  await page.goto('/login')
  await page.getByPlaceholder('Введите логин').fill(username)
  await page.getByPlaceholder('Введите пароль').fill(password)
  const response = page.waitForResponse('**/api/auth/token')
  await page.getByRole('button', { name: 'Войти', exact: true }).click()
  await page.waitForURL('**/')
  return (await (await response).json()).access_token
}

async function mockGoogle(page, accessToken) {
  const status = {
    enabled: true, linked: false, calendar_enabled: true, calendar: 'disconnected',
    calendar_id: null, last_synced_at: null, sync_error: null,
  }
  const calendars = [
    { id: 'main-fixture', title: 'Основной календарь', time_zone: 'Europe/Moscow', primary: true },
    { id: 'study-fixture', title: 'Учебный календарь', time_zone: 'Europe/Moscow', primary: false },
  ]
  const events = [
    { id: 'days', title: 'Два полных дня', start: '2026-12-29', end: '2026-12-31', all_day: true },
    { id: 'timed', title: 'Встреча из Google', start: '2026-12-30T06:30:00+03:00', end: '2026-12-30T07:10:00+03:00', all_day: false },
  ]
  const fixture = { flows: [], syncFailure: false, cacheReads: 0 }

  await page.route('https://google-fixture.test/authorize?*', (route) => {
    const state = new URL(route.request().url()).searchParams.get('state')
    return route.fulfill({
      status: 302,
      headers: { location: `${baseURL}/google/oauth/callback#code=fixture-code&state=${state}` },
    })
  })
  await page.route('**/api/google/**', (route) => {
    const request = route.request()
    const { pathname, search } = new URL(request.url())
    const path = pathname.slice('/api/google/'.length)
    const method = request.method()
    if (path === 'config') return route.fulfill({ json: { enabled: true } })
    expect(request.headers().authorization).toBe(path.startsWith('login/') ? undefined : `Bearer ${accessToken}`)
    if (path.endsWith('/start') && method === 'POST') {
      const purpose = path.split('/')[0]
      return route.fulfill({ json: {
        state: `state-${purpose}`, browser_secret: `browser-${purpose}`,
        authorization_url: `https://google-fixture.test/authorize?state=state-${purpose}`,
      } })
    }
    if (path.endsWith('/finish') && method === 'POST') {
      const purpose = path.split('/')[0]
      fixture.flows.push(purpose)
      expect(request.postDataJSON()).toEqual({
        state: `state-${purpose}`, browser_secret: `browser-${purpose}`, code: 'fixture-code', cancelled: false,
      })
      if (purpose === 'login') return route.fulfill({ json: { access_token: accessToken } })
      if (purpose === 'link') status.linked = true
      if (purpose === 'calendar') status.calendar = 'connected'
      return route.fulfill({ json: { ok: true } })
    }
    if (path === 'status' && method === 'GET') return route.fulfill({ json: status })
    if (path === 'calendar/list' && method === 'GET') return route.fulfill({ json: { calendars } })
    if (path === 'calendar/selection' && method === 'PUT') {
      const { calendar_id } = request.postDataJSON()
      expect(calendars.some((calendar) => calendar.id === calendar_id)).toBe(true)
      Object.assign(status, { calendar_id, last_synced_at: null, sync_error: null })
      return route.fulfill({ status: 204 })
    }
    if (path === 'calendar/sync' && method === 'POST') {
      expect(status.calendar_id).not.toBeNull()
      if (fixture.syncFailure) {
        status.sync_error = 'Google Календарь временно не отвечает'
        return route.fulfill({ status: 502, json: { detail: 'fixture technical error: private token' } })
      }
      Object.assign(status, { last_synced_at: fixtureTime.toISOString(), sync_error: null })
      return route.fulfill({ json: { last_synced_at: status.last_synced_at, event_count: events.length } })
    }
    if (path === 'calendar' && method === 'DELETE') {
      Object.assign(status, { calendar: 'disconnected', calendar_id: null, last_synced_at: null, sync_error: null })
      return route.fulfill({ status: 204 })
    }
    if (path === 'events' && method === 'GET') {
      expect(search).toBe('')
      fixture.cacheReads += 1
      return route.fulfill({ json: { events: status.last_synced_at ? events : [], has_more: false } })
    }
    throw new Error(`Unexpected Google fixture request: ${method} ${path}`)
  })
  return fixture
}

test('Google: раздельные согласия, выбор календаря, локальные даты, синхронизация и вход', async ({ page }) => {
  await page.clock.setFixedTime(fixtureTime)
  const fixture = await mockGoogle(page, await login(page))
  await page.goto('/settings')
  await page.getByRole('button', { name: 'Связать аккаунт Google' }).click()
  const allowCalendar = page.getByRole('button', { name: 'Разрешить чтение календаря' })
  await expect(allowCalendar).toBeVisible()
  expect(fixture.flows).toEqual(['link'])
  await allowCalendar.click()
  const sync = page.getByRole('button', { name: 'Синхронизировать', exact: true })
  await expect(sync).toBeDisabled()
  await page.getByRole('button', { name: 'Загрузить список календарей' }).click()
  const choice = page.getByRole('combobox', { name: 'Календарь для синхронизации' })
  const saveChoice = page.getByRole('button', { name: 'Сохранить выбор' })
  await choice.selectOption({ label: 'Учебный календарь' })
  await expect(sync).toBeDisabled()
  await saveChoice.click()
  await sync.click()
  await expect(page.getByText('Синхронизация завершена. Событий: 2.')).toBeVisible()

  fixture.syncFailure = true
  await sync.click()
  await expect(page.getByText('Google Календарь временно не отвечает', { exact: true })).toBeVisible()
  await expect(page.getByText('fixture technical error', { exact: false })).toHaveCount(0)
  await page.getByRole('link', { name: 'Открыть календарь LMS' }).click()

  const day = (date) => page.getByRole('group', { name: date, exact: true })
  await expect(day('29.12.2026')).toContainText('Два полных дня')
  await expect(day('30.12.2026')).toContainText('Два полных дня')
  await expect(day('31.12.2026')).not.toContainText('Два полных дня')
  await expect(day('29.12.2026')).toContainText('Встреча из Google')
  await expect(day('29.12.2026')).toContainText('19:30')
  await expect(day('30.12.2026')).not.toContainText('Встреча из Google')
  expect(fixture.cacheReads).toBeGreaterThan(0)
  await page.getByRole('checkbox', { name: 'Google Календарь' }).uncheck()
  await expect(page.getByText('Встреча из Google')).toHaveCount(0)
  await page.goto('/week')
  const week = page.getByRole('region', { name: 'События недели' })
  await expect(week.getByText('Два полных дня', { exact: true })).toHaveCount(2)
  await expect(week.getByRole('listitem').filter({ hasText: 'Встреча из Google' })).toContainText('19:30')

  await page.goto('/settings')
  await page.getByRole('button', { name: 'Загрузить список календарей' }).click()
  await expect(choice).toHaveValue('study-fixture')
  await choice.selectOption('main-fixture')
  await saveChoice.click()
  await expect(page.getByText('Календарь выбран. События ещё не загружены.')).toBeVisible()
  await page.goto('/calendar')
  await expect(day('29.12.2026')).not.toContainText('Встреча из Google')

  fixture.syncFailure = false
  await page.goto('/settings')
  await sync.click()
  await expect(page.getByText('Синхронизация завершена. Событий: 2.')).toBeVisible()
  await page.getByRole('button', { name: 'Отключить календарь', exact: true }).click()
  await expect(allowCalendar).toBeVisible()
  await page.goto('/calendar')
  await expect(day('29.12.2026')).not.toContainText('Встреча из Google')
  await page.getByRole('button', { name: 'Меню аккаунта' }).click()
  await page.getByRole('button', { name: 'Выйти' }).click()
  await page.getByRole('button', { name: 'Войти через Google' }).click()
  await page.waitForURL('**/')
  expect(fixture.flows).toEqual(['link', 'calendar', 'login'])
  expect(await page.evaluate(() => location.hash)).toBe('')
  expect(await page.evaluate(() => sessionStorage.getItem('lms.google.oauth'))).toBeNull()
})

test('календарь LMS добавляет только своё расписание ИТМО, без зачётной книжки', async ({ page, browser }) => {
  await page.clock.setFixedTime(fixtureTime)
  await login(page)
  await page.goto('/settings')
  const itmo = page.getByRole('region', { name: 'Кабинет ИТМО' })
  await expect(itmo.getByText('Режим: ручной импорт.')).toBeVisible()
  await itmo.getByRole('link', { name: 'Открыть расписание, зачётную книжку и ручной импорт' }).click()
  const lesson = 'Изолированная пара из ИТМО'
  const grade = 'Изолированная оценка из ИТМО'
  await page.getByRole('textbox', { name: 'Данные для импорта' }).fill(JSON.stringify({
    schedule: [{ subject: lesson, starts_at: '2026-12-30T10:00:00+03:00' }],
    grades: [{ subject: grade, grade: 'Зачтено' }],
  }))
  await page.getByRole('button', { name: 'Импортировать', exact: true }).click()
  await expect(page.getByText('Данные импортированы.')).toBeVisible()
  await page.getByRole('tab', { name: 'Зачётная книжка' }).click()
  await expect(page.getByText(`${grade} — Зачтено`)).toBeVisible()

  await page.route('**/api/tasks/', (route) => route.fulfill({ json: [{
    id: 123456, title: 'Дедлайн LMS', deadline: '2026-12-29T17:00:00-08:00', d: 4,
  }] }))
  await page.goto('/calendar')
  await expect(page.getByRole('button', { name: /Дедлайн LMS/ }).first()).toBeVisible()
  await expect(page.getByRole('group', { name: '29.12.2026' })).toContainText(lesson)
  await expect(page.getByText(grade, { exact: false })).toHaveCount(0)
  await page.goto('/week')
  await expect(page.getByRole('region', { name: 'События недели' })).toContainText(lesson)
  await expect(page.getByText(grade, { exact: false })).toHaveCount(0)

  const reader = await browser.newPage({ baseURL, timezoneId })
  try {
    await reader.clock.setFixedTime(fixtureTime)
    await login(reader, 'alice', 'alicepass')
    const data = reader.waitForResponse('**/api/itmo/schedule')
    await reader.goto('/calendar')
    expect(await (await data).json()).toEqual({ schedule: null })
    await expect(reader.getByText(lesson)).toHaveCount(0)
  } finally {
    await reader.close()
  }
})
