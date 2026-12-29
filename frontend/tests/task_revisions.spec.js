import { test, expect } from '@playwright/test'

const BASE_URL = process.env.LMS_TEST_URL || 'http://localhost:3000'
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

async function api(page, method, url, body) {
  return page.evaluate(async ({ method, url, body }) => {
    const t = (sessionStorage.getItem('token') || localStorage.getItem('token'))
    const headers = { Authorization: 'Bearer ' + t }
    const opts = { method, headers }
    if (body !== undefined) { headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body) }
    const r = await fetch(url, opts)
    const text = await r.text()
    let data
    try { data = JSON.parse(text) } catch { data = text }
    return { status: r.status, data }
  }, { method, url, body })
}

test.describe('История изменений задачи (ревизии)', () => {
  let taskId = null
  const originalTitle = 'Ревизии-исходная-' + SUFFIX
  const editedTitle = 'Ревизии-изменённая-' + SUFFIX

  test('01. Создание даёт версию 1, редактирование — версию 2 с диффом полей', async ({ page }) => {
    test.setTimeout(300000)
    await login(page, 'testuser', 'testpass123')

    taskId = await page.evaluate(async (title) => {
      const t = (sessionStorage.getItem('token') || localStorage.getItem('token'))
      const headers = { Authorization: 'Bearer ' + t }
      const subjects = await (await fetch('/api/subjects/', { headers })).json()
      const directions = await (await fetch('/api/subjects/directions', { headers })).json()
      const fd = new FormData()
      fd.append('title', title)
      fd.append('description', 'Исходное описание для истории изменений')
      fd.append('criteria', 'Исходные критерии')
      fd.append('deadline', '2026-12-31T23:30')
      fd.append('visibility', 'personal')
      fd.append('subject_id', String(subjects[0].id))
      fd.append('direction_id', String(directions[0].id))
      const r = await fetch('/api/tasks/', { method: 'POST', headers, body: fd })
      const task = await r.json()
      return task.id
    }, originalTitle)
    expect(taskId).toBeTruthy()

    const revs1 = await api(page, 'GET', '/api/tasks/' + taskId + '/revisions')
    expect(revs1.status).toBe(200)
    expect(revs1.data.length).toBe(1)
    expect(revs1.data[0].version_number).toBe(1)
    expect(revs1.data[0].summary).toContain('Создание')
    expect(revs1.data[0].snapshot.title).toBe(originalTitle)
    expect(revs1.data[0].editor_username).toBe('testuser')

    // Редактирование через UI: название, описание и ручные D/K_hard (без пересчёта LLM)
    await page.goto(BASE_URL + '/tasks/' + taskId)
    await page.waitForLoadState('networkidle')
    await page.click('button:has-text("Редактировать")')
    await page.waitForTimeout(1500)
    const titleInput = page.locator('form input').first()
    await expect(titleInput).toHaveValue(originalTitle)
    await titleInput.click()
    await page.keyboard.press('Control+A')
    await page.keyboard.type(editedTitle)
    await expect(titleInput).toHaveValue(editedTitle)
    const descInput = page.locator('form textarea').first()
    await descInput.click()
    await page.keyboard.press('Control+A')
    await page.keyboard.type('Обновлённое описание после правки для ревизий')
    await expect(descInput).toHaveValue('Обновлённое описание после правки для ревизий')
    const nums = page.locator('form input[type="number"]')
    await nums.nth(0).fill('4')
    await nums.nth(1).fill('1.2')
    await page.evaluate(() => {
      const f = document.querySelector('form')
      if (f) f.requestSubmit()
    })
    await expect(page.locator('text=Сохранение сбросит одобрение')).toHaveCount(0, { timeout: 180000 })
    await page.waitForLoadState('networkidle')

    const revs2 = await api(page, 'GET', '/api/tasks/' + taskId + '/revisions')
    expect(revs2.data.length).toBe(2)
    const v2 = revs2.data[0]
    expect(v2.version_number).toBe(2)
    expect(v2.snapshot.title).toBe(editedTitle)
    expect(v2.changed_fields).toContain('title')
    expect(v2.changed_fields).toContain('description')
    expect(v2.changed_fields).toContain('d')
    expect(v2.changed_fields).toContain('k_hard')

    // Вкладка истории в карточке задачи
    await page.click('button:has-text("История изменений")')
    await expect(page.locator('[data-testid="task-revisions"]')).toBeVisible()
    await expect(page.locator('[data-testid="task-revisions"]')).toContainText('Версия 2')
    await expect(page.locator('[data-testid="task-revisions"]')).toContainText('Версия 1')
    await expect(page.locator('[data-testid="task-revisions"]')).toContainText('Название')

    // Разворот версии 2 показывает новое название; версии 1 — исходное
    const revCards = page.locator('[data-testid="task-revisions"] div.bg-white.border')
    await revCards.first().locator('button:has-text("Показать содержимое версии")').click()
    await expect(revCards.first()).toContainText(editedTitle)
    await revCards.nth(1).locator('button:has-text("Показать содержимое версии")').click()
    await expect(revCards.nth(1)).toContainText(originalTitle)
  })

  test('02. Личная задача: чужие ревизии закрыты, старый API без токена — 401', async ({ page }) => {
    test.setTimeout(120000)
    await login(page, 'alice', 'alicepass')
    const foreign = await api(page, 'GET', '/api/tasks/' + taskId + '/revisions')
    expect(foreign.status).toBe(403)
    const noTok = await page.evaluate(async (tid) => {
      const r = await fetch('/api/tasks/' + tid + '/revisions')
      return r.status
    }, taskId)
    expect(noTok).toBe(401)
    const badTok = await page.evaluate(async (tid) => {
      const r = await fetch('/api/tasks/' + tid + '/revisions', { headers: { Authorization: 'Bearer forged' } })
      return r.status
    }, taskId)
    expect(badTok).toBe(401)
  })
})
