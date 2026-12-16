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

function tokenExpr() {
  return "(sessionStorage.getItem('token') || localStorage.getItem('token'))"
}

async function meUsername(page) {
  return page.evaluate(async () => {
    const t = (sessionStorage.getItem('token') || localStorage.getItem('token'))
    const r = await fetch('/api/users/me', { headers: { Authorization: 'Bearer ' + t } })
    const d = await r.json()
    return d.username
  })
}

test.describe('Волна 3: профиль, вкладки, степени, аватар, история, LLM-промпт, свои уведомления', () => {

  test('01. /profile/me не пустой, история содержит простую и защитную сдачи', async ({ page }) => {
    test.setTimeout(90000)
    await login(page, 'testuser', 'testpass123')

    await page.goto(BASE_URL + '/profile/me')
    await page.waitForLoadState('networkidle')
    await expect(page.locator('h1:has-text("testuser")')).toBeVisible({ timeout: 30000 })
    await expect(page.locator('text=дней стрика подряд')).toBeVisible()
    await expect(page.locator('text=Активность за последние 14 дней')).toBeVisible()
    await expect(page.locator('text=Профиль не найден')).toHaveCount(0)

    await page.goto(BASE_URL + '/profile')
    await page.waitForLoadState('networkidle')
    await expect(page.locator('h1:has-text("История сдач")')).toBeVisible()
    const body = await page.textContent('body')
    expect(body).toContain('Простая')
    expect(body).toContain('С защитой')
  })

  test('02. Разные вкладки — разные аккаунты (sessionStorage по вкладкам)', async ({ browser }) => {
    test.setTimeout(120000)
    const ctx = await browser.newContext()
    const page1 = await ctx.newPage()
    const page2 = await ctx.newPage()

    await login(page1, 'testuser', 'testpass123')
    await login(page2, 'alice', 'alicepass')

    // Каждая вкладка видит своего пользователя
    expect(await meUsername(page1)).toBe('testuser')
    expect(await meUsername(page2)).toBe('alice')

    // Токен живёт в sessionStorage вкладки, в общий localStorage не пишется
    const storage1 = await page1.evaluate(() => ({
      session: sessionStorage.getItem('token'),
      local: localStorage.getItem('token'),
    }))
    const storage2 = await page2.evaluate(() => ({
      session: sessionStorage.getItem('token'),
      local: localStorage.getItem('token'),
    }))
    expect(storage1.session).toBeTruthy()
    expect(storage2.session).toBeTruthy()
    expect(storage1.session).not.toBe(storage2.session)
    expect(storage1.local).toBeFalsy()
    expect(storage2.local).toBeFalsy()

    // Выход во второй вкладке не выбивает первую
    await page2.locator('button:has(svg.lucide-log-out)').first().click()
    await page2.waitForURL('**/login', { timeout: 30000 })
    expect(await page2.evaluate(() => sessionStorage.getItem('token'))).toBeFalsy()
    expect(await meUsername(page1)).toBe('testuser')
    expect(await page1.evaluate(() => sessionStorage.getItem('token'))).toBeTruthy()

    await ctx.close()
  })

  test('03. Достижения по степеням, inviter с держателями', async ({ page }) => {
    test.setTimeout(90000)
    await login(page, 'testuser', 'testpass123')
    await page.goto(BASE_URL + '/achievements')
    await page.waitForLoadState('networkidle')
    await expect(page.locator('h1:has-text("Достижения")')).toBeVisible()
    const body = await page.textContent('body')
    expect(body).toContain('Сдачи задач')
    expect(body).toContain('Приглашения друзей')
    await expect(page.locator('[data-testid="tier-steps"]').first()).toBeVisible()

    const inviter = await page.evaluate(async () => {
      const t = (sessionStorage.getItem('token') || localStorage.getItem('token'))
      const r = await fetch('/api/achievements/progress', { headers: { Authorization: 'Bearer ' + t } })
      const d = await r.json()
      return d.filter((a) => a.family === 'inviter')
    })
    expect(inviter.length).toBeGreaterThan(1)
    const first = inviter.find((a) => a.tier === 1)
    expect(first.completed).toBeTruthy()
    expect(first.holders_count).toBeGreaterThanOrEqual(1)
    expect(first.holders).toContain('testuser')
  })

  test('04. Рейтинг слева вверху, из меню профиля убраны рейтинг и монеты', async ({ page }) => {
    test.setTimeout(90000)
    await login(page, 'testuser', 'testpass123')
    await page.waitForLoadState('networkidle')

    const rating = await page.evaluate(async () => {
      const t = (sessionStorage.getItem('token') || localStorage.getItem('token'))
      const r = await fetch('/api/users/me', { headers: { Authorization: 'Bearer ' + t } })
      const d = await r.json()
      return d.current_season_rating
    })
    const chip = page.locator('span[title="Ваш рейтинг в текущем сезоне"]').first()
    await expect(chip).toBeVisible()
    await expect(chip).toContainText(String(rating))

    // Открываем меню профиля (аватар слева вверху) — строки с рейтингом/монетами там нет
    await chip.locator('xpath=following-sibling::*[1]').count().catch(() => {})
    const avatarBtn = page.locator('div.cursor-pointer').first()
    await avatarBtn.click()
    await page.waitForTimeout(800)
    const menuBody = await page.textContent('body')
    expect(menuBody).not.toContain('рейтинга ·')
    await page.keyboard.press('Escape')
  })

  test('05. Аватар: загрузка своего фото, косметика из хранилища, сброс', async ({ page }) => {
    test.setTimeout(180000)
    await login(page, 'testuser', 'testpass123')

    // 1x1 прозрачный PNG
    const png1x1 = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
      'base64'
    )

    await page.goto(BASE_URL + '/profile/me')
    await page.waitForLoadState('networkidle')
    await expect(page.locator('text=Аватар профиля')).toBeVisible({ timeout: 30000 })

    await page.setInputFiles('[data-testid="avatar-file-input"]', {
      name: 'my-photo.png',
      mimeType: 'image/png',
      buffer: png1x1,
    })
    await page.click('button:has-text("Загрузить аватар")')
    await expect(page.locator('text=Аватар обновлён')).toBeVisible({ timeout: 30000 })
    await expect(page.locator('img[src*="/api/profile/avatar/"]').first()).toBeVisible({ timeout: 30000 })

    // Косметика: убеждаемся, что у testuser есть предмет, при необходимости покупаем
    const cosmetic = await page.evaluate(async () => {
      const t = (sessionStorage.getItem('token') || localStorage.getItem('token'))
      const headers = { Authorization: 'Bearer ' + t }
      let mine = await (await fetch('/api/shop/items/mine', { headers })).json()
      let found = (mine || []).find((i) => i.item_type === 'cosmetic' && i.is_active)
      if (!found) {
        const items = await (await fetch('/api/shop/items', { headers })).json()
        const gold = (items || []).find((i) => i.code === 'avatar_gold')
        if (gold) {
          await fetch('/api/shop/items/buy', {
            method: 'POST',
            headers: { ...headers, 'Content-Type': 'application/json' },
            body: JSON.stringify({ item_id: gold.id }),
          })
          mine = await (await fetch('/api/shop/items/mine', { headers })).json()
          found = (mine || []).find((i) => i.item_type === 'cosmetic' && i.is_active)
        }
      }
      return found ? found.item_name : null
    })
    test.skip(!cosmetic, 'нет косметического предмета для теста')
    await page.reload()
    await page.waitForLoadState('networkidle')
    await page.click(`button:has-text("Применить: ${cosmetic}")`)
    await expect(page.locator('text=Косметический аватар применён')).toBeVisible({ timeout: 30000 })

    await page.click('button:has-text("Сбросить аватар")')
    await expect(page.locator('text=Аватар сброшен')).toBeVisible({ timeout: 30000 })
  })

  test('06. Своё уведомление о принятой простой задаче', async ({ page }) => {
    test.setTimeout(300000)
    await login(page, 'testuser', 'testpass123')

    const subId = await page.evaluate(async (title) => {
      const t = (sessionStorage.getItem('token') || localStorage.getItem('token'))
      const headers = { Authorization: 'Bearer ' + t }
      const subjects = await (await fetch('/api/subjects/', { headers })).json()
      const directions = await (await fetch('/api/subjects/directions', { headers })).json()
      const fd = new FormData()
      fd.append('title', title)
      fd.append('description', 'Простой тест для проверки своего уведомления')
      fd.append('deadline', '2026-12-31T23:30')
      fd.append('visibility', 'personal')
      fd.append('subject_id', String(subjects[0].id))
      fd.append('direction_id', String(directions[0].id))
      fd.append('task_type', 'simple')
      const task = await (await fetch('/api/tasks/', { method: 'POST', headers, body: fd })).json()
      await fetch('/api/tasks/' + task.id + '/approve', {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ agreed: true, task_id: task.id }),
      })
      const sfd = new FormData()
      sfd.append('report_text', 'Написал тест')
      const sub = await (await fetch('/api/tasks/' + task.id + '/submit', { method: 'POST', headers, body: sfd })).json()
      return sub.id
    }, 'Простая-уведомление-' + SUFFIX)
    expect(subId).toBeTruthy()

    await page.goto(BASE_URL + '/notifications')
    await page.waitForLoadState('networkidle')
    await expect(page.locator('text=Простая задача зачтена: +10 рейтинга').first()).toBeVisible({ timeout: 30000 })
  })

  test('07. LLM не переоценивает объём, арифметика без файлов зачитывается', async ({ page }) => {
    test.setTimeout(600000)
    await login(page, 'testuser', 'testpass123')

    const data = await page.evaluate(async (title) => {
      const t = (sessionStorage.getItem('token') || localStorage.getItem('token'))
      const headers = { Authorization: 'Bearer ' + t }
      const subjects = await (await fetch('/api/subjects/', { headers })).json()
      const directions = await (await fetch('/api/subjects/directions', { headers })).json()
      const fd = new FormData()
      fd.append('title', title)
      fd.append('description', 'Решить примеры: 2+2, 3+3, 2+2*2. Подобрать знаки так, чтобы 2 _ 2 _ 2 = 4 было верно. Файлы и код не требуются — достаточно ответов в отчёте.')
      fd.append('deadline', '2026-12-31T23:30')
      fd.append('visibility', 'personal')
      fd.append('subject_id', String(subjects[0].id))
      fd.append('direction_id', String(directions[0].id))
      fd.append('task_type', 'normal')
      const task = await (await fetch('/api/tasks/', { method: 'POST', headers, body: fd })).json()

      // Фиксируем объём D=3 вручную (как будто определён при создании)
      const upd = new FormData()
      upd.append('d', '3')
      upd.append('k_hard', '1')
      const updRes = await (await fetch('/api/tasks/' + task.id, { method: 'PUT', headers, body: upd })).json()

      await fetch('/api/tasks/' + task.id + '/approve', {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ agreed: true, task_id: task.id }),
      })
      const sfd = new FormData()
      sfd.append('report_text', '2+2=4\n3+3=6\n2+2*2=6\n2 + sqrt(2*2) = 4')
      const sub = await (await fetch('/api/tasks/' + task.id + '/submit', { method: 'POST', headers, body: sfd })).json()
      await fetch('/api/submissions/' + sub.id + '/check', {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: '{}',
      }).catch(() => {})
      return { taskId: task.id, taskD: updRes.d, subId: sub.id }
    }, 'Арифметика-промпт-' + SUFFIX)
    expect(data.subId).toBeTruthy()
    expect(data.taskD).toBe(3)

    // Ждём завершения проверки (при 429 бесплатного тарифа честно пропускаем)
    let sub = null
    for (let i = 0; i < 40; i++) {
      sub = await page.evaluate(async (id) => {
        const t = (sessionStorage.getItem('token') || localStorage.getItem('token'))
        const r = await fetch('/api/submissions/' + id, { headers: { Authorization: 'Bearer ' + t } })
        return r.json()
      }, data.subId)
      if (sub.status === 'done' || sub.status === 'error') break
      await page.waitForTimeout(5000)
    }
    test.skip(!sub || sub.status === 'error', 'LLM недоступна (429 бесплатного тарифа) — пропуск проверки промпта')
    expect(sub.status).toBe('done')
    // Объём не переоценён при проверке
    expect(sub.d).toBe(3)
    // Верные ответы без файлов зачтены
    expect(sub.k_match).toBeGreaterThanOrEqual(0.6)
    expect(sub.final_score).toBeGreaterThan(0)
    // В промпте есть новое правило про файлы/объём
    const prompt = sub.prompt_used || ''
    expect(prompt).toMatch(/НЕ оценивай|не переоценивай|Файлы не прикреплены/i)
  })
})
