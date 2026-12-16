import { test, expect } from '@playwright/test'

const BASE_URL = 'http://localhost:3000'
const SUFFIX = String(Date.now()).slice(-6)

test.describe.configure({ mode: 'serial' })

async function login(page, username, password) {
  await page.goto(BASE_URL + '/login')
  await page.fill('input[type="text"]', username)
  await page.fill('input[type="password"]', password)
  await page.click('button[type="submit"]')
  await page.waitForURL(BASE_URL + '/')
  await expect(page.locator('h1:has-text("Semester League")')).toBeVisible()
}

async function apiFetch(page, url, options = {}) {
  return page.evaluate(async ({ url, options }) => {
    const t = (sessionStorage.getItem('token') || localStorage.getItem('token'))
    const r = await fetch(url, {
      ...options,
      headers: { Authorization: 'Bearer ' + t, ...(options.headers || {}) },
    })
    const text = await r.text()
    try { return JSON.parse(text) } catch { return text }
  }, { url, options })
}

async function createTaskViaApi(page, title, deadline) {
  return page.evaluate(async ({ title, deadline }) => {
    const t = (sessionStorage.getItem('token') || localStorage.getItem('token'))
    const headers = { Authorization: 'Bearer ' + t }
    const subjects = await (await fetch('/api/subjects/', { headers })).json()
    const directions = await (await fetch('/api/subjects/directions', { headers })).json()
    const fd = new FormData()
    fd.append('title', title)
    fd.append('description', 'Описание задачи для проверки ' + title)
    fd.append('criteria', 'Критерии проверки')
    fd.append('deadline', deadline)
    fd.append('visibility', 'personal')
    fd.append('subject_id', String(subjects[0].id))
    fd.append('direction_id', String(directions[0].id))
    const r = await fetch('/api/tasks/', { method: 'POST', headers, body: fd })
    return r.json()
  }, { title, deadline })
}

async function setTaskParamsViaApi(page, taskId, d, kHard) {
  return page.evaluate(async ({ taskId, d, kHard }) => {
    const t = (sessionStorage.getItem('token') || localStorage.getItem('token'))
    const fd = new FormData()
    fd.append('d', String(d))
    fd.append('k_hard', String(kHard))
    const r = await fetch('/api/tasks/' + taskId, {
      method: 'PUT',
      headers: { Authorization: 'Bearer ' + t },
      body: fd,
    })
    return r.json()
  }, { taskId, d, kHard })
}

function deadlineThisMonth(day, hour, minute) {
  const now = new Date()
  const mm = String(now.getMonth() + 1).padStart(2, '0')
  return now.getFullYear() + '-' + mm + '-' + String(day).padStart(2, '0') + 'T' + String(hour).padStart(2, '0') + ':' + String(minute).padStart(2, '0')
}

test.describe('Профиль со стриком, достижения, рейтинг, приглашения, уведомления, календарь объёма', () => {

  test('01. Профиль (/profile/me) показывает стрик, история (/profile) — только таблицу сдач с константами LLM', async ({ page }) => {
    test.setTimeout(60000)
    await login(page, 'testuser', 'testpass123')

    await page.goto(BASE_URL + '/profile/me')
    await page.waitForLoadState('networkidle')
    await expect(page.locator('text=дней стрика подряд')).toBeVisible()
    await expect(page.locator('text=Активность за последние 14 дней')).toBeVisible()
    await expect(page.locator('h1:has-text("История сдач")')).toHaveCount(0)

    await page.goto(BASE_URL + '/profile')
    await page.waitForLoadState('networkidle')
    await expect(page.locator('h1:has-text("История сдач")')).toBeVisible()
    await expect(page.locator('th:has-text("S_comp")')).toBeVisible()
    await expect(page.locator('th:has-text("K_match")')).toBeVisible()
    await expect(page.locator('th:has-text("Рейтинг (S)")')).toBeVisible()
    await expect(page.locator('th:has-text("Тип")')).toBeVisible()
  })

  test('02. Достижения с прогресс-барами и держателями', async ({ page }) => {
    test.setTimeout(60000)
    await login(page, 'testuser', 'testpass123')
    await page.goto(BASE_URL + '/achievements')
    await page.waitForLoadState('networkidle')
    await expect(page.locator('h1:has-text("Достижения")')).toBeVisible()
    await expect(page.locator('text=Получили:').first()).toBeVisible()
    const body = await page.textContent('body')
    expect(body).toMatch(/\d+ \/ \d+ · \d+%/)
    expect(body).toContain('Прогресс')
  })

  test('03. Рейтинг загружается сразу, заголовок «Рейтинг», места выделены медалями', async ({ page }) => {
    test.setTimeout(60000)
    await login(page, 'testuser', 'testpass123')
    await page.goto(BASE_URL + '/rating')
    await page.waitForLoadState('networkidle')
    await expect(page.locator('th:has-text("Рейтинг")')).toBeVisible()
    await expect(page.locator('th:has-text("Баллы")')).toHaveCount(0)
    await expect(page.getByRole('link', { name: 'testuser' })).toBeVisible()
    const body = await page.textContent('body')
    expect(body).toContain('🥇')
    expect(body).toContain('Топ-предмет')
  })

  test('04. Приглашения: созданный ключ можно удалить, виден список друзей', async ({ page }) => {
    test.setTimeout(60000)
    page.on('dialog', (d) => d.accept())
    await login(page, 'testuser', 'testpass123')

    const invite = await page.evaluate(async () => {
      const t = (sessionStorage.getItem('token') || localStorage.getItem('token'))
      const r = await fetch('/api/auth/invite', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + t, 'Content-Type': 'application/json' },
        body: JSON.stringify({ expires_in_days: 30 }),
      })
      return r.json()
    })
    expect(invite.code).toBeTruthy()

    await page.goto(BASE_URL + '/invite')
    await page.waitForLoadState('networkidle')
    await expect(page.locator('text=Друзья, которых я пригласил')).toBeVisible()
    await expect(page.locator('text=' + invite.code)).toBeVisible()

    const row = page.locator('div.px-6.py-4.flex.justify-between', { hasText: invite.code })
    await expect(row).toHaveCount(1)
    await row.locator('button:has-text("Удалить")').click()
    await page.waitForTimeout(1500)
    await expect(page.locator('text=' + invite.code)).toHaveCount(0)
  })

  test('05. Редактирование видимости персональной задачи в общую', async ({ page }) => {
    test.setTimeout(240000)
    await login(page, 'testuser', 'testpass123')

    const task = await createTaskViaApi(page, 'Видимость-' + SUFFIX, deadlineThisMonth(20, 12, 30))
    expect(task.id).toBeTruthy()

    // Личная -> общая через API редактирования (та же форма, что и в UI)
    const upd = await page.evaluate(async ({ id }) => {
      const t = (sessionStorage.getItem('token') || localStorage.getItem('token'))
      const fd = new FormData()
      fd.append('visibility', 'public')
      const r = await fetch('/api/tasks/' + id, { method: 'PUT', headers: { Authorization: 'Bearer ' + t }, body: fd })
      return r.json()
    }, { id: task.id })
    expect(upd.visibility).toBe('public')
    expect(upd.approvals_needed).toBe(3)

    await page.goto(BASE_URL + '/tasks/' + task.id)
    await page.waitForLoadState('networkidle')
    await expect(page.locator('text=Общая')).toBeVisible()
    await expect(page.locator('button:has-text("Одобрить задачу (0/3)")')).toBeVisible()
  })

  test('06. Уведомление о новой задаче приходит другому пользователю и ведёт на задачу', async ({ page }) => {
    test.setTimeout(240000)
    await login(page, 'alice', 'alicepass')

    const task = await page.evaluate(async (title) => {
      const t = (sessionStorage.getItem('token') || localStorage.getItem('token'))
      const headers = { Authorization: 'Bearer ' + t }
      const subjects = await (await fetch('/api/subjects/', { headers })).json()
      const directions = await (await fetch('/api/subjects/directions', { headers })).json()
      const fd = new FormData()
      fd.append('title', title)
      fd.append('description', 'Публичная задача для уведомления')
      fd.append('deadline', '2026-12-31T23:30')
      fd.append('visibility', 'public')
      fd.append('subject_id', String(subjects[0].id))
      fd.append('direction_id', String(directions[0].id))
      const r = await fetch('/api/tasks/', { method: 'POST', headers, body: fd })
      return r.json()
    }, 'Уведомление-задача-' + SUFFIX)
    expect(task.id).toBeTruthy()

    await page.context().clearCookies()
    await page.evaluate(() => { localStorage.clear(); sessionStorage.clear() })
    await login(page, 'testuser', 'testpass123')
    await page.goto(BASE_URL + '/notifications')
    await page.waitForLoadState('networkidle')

    const notif = page.locator('button:has-text("Новая задача: Уведомление-задача-' + SUFFIX + '")')
    await expect(notif).toBeVisible({ timeout: 30000 })
    await notif.click()
    await page.waitForURL('/tasks/' + task.id, { timeout: 30000 })
  })

  test('07. Календарь: карточка D=5 в 5 раз выше карточки D=1', async ({ page }) => {
    test.setTimeout(300000)
    await login(page, 'testuser', 'testpass123')

    const deadline = deadlineThisMonth(15, 12, 30)
    const t1 = await createTaskViaApi(page, 'Календарь D1-' + SUFFIX, deadline)
    const t5 = await createTaskViaApi(page, 'Календарь D5-' + SUFFIX, deadline)
    expect(t1.id).toBeTruthy()
    expect(t5.id).toBeTruthy()
    await setTaskParamsViaApi(page, t1.id, 1, 1)
    await setTaskParamsViaApi(page, t5.id, 5, 1)

    await page.goto(BASE_URL + '/calendar')
    await page.waitForLoadState('networkidle')

    const b1 = page.locator('button:has-text("Календарь D1-' + SUFFIX + '")').first()
    const b5 = page.locator('button:has-text("Календарь D5-' + SUFFIX + '")').first()
    await expect(b1).toBeVisible({ timeout: 30000 })
    await expect(b5).toBeVisible()
    const box1 = await b1.boundingBox()
    const box5 = await b5.boundingBox()
    expect(box1).toBeTruthy()
    expect(box5).toBeTruthy()
    expect(box5.height / box1.height).toBeGreaterThan(4)
    expect(box5.height / box1.height).toBeLessThan(6)
  })

  test('08. Логи: автoфильтр без кнопки, пагинация по 25, колонка статуса', async ({ page }) => {
    test.setTimeout(120000)
    await login(page, 'testuser', 'testpass123')
    await page.goto(BASE_URL + '/logs')
    await page.waitForLoadState('networkidle')

    await expect(page.locator('th:has-text("Статус")')).toBeVisible()
    await expect(page.locator('text=Страница 1')).toBeVisible()

    // Смена фильтра применяет без кнопки «Найти» (кнопки больше нет)
    await expect(page.locator('button:has-text("Найти")')).toHaveCount(0)
    await page.selectOption('[data-testid="log-kind-filter"]', 'task_creation')
    await page.waitForTimeout(2500)
    const body = await page.textContent('body')
    expect(body).toContain('Создание задачи')
    expect(body).toContain('Готово')
  })
})
