import { test, expect } from '@playwright/test'

const BASE_URL = process.env.LMS_TEST_URL || 'http://localhost:3000'

test.describe.configure({ mode: 'serial' })

async function login(page, username, password) {
  await page.goto(BASE_URL + '/login')
  await page.fill('input[type="text"]', username)
  await page.fill('input[type="password"]', password)
  await page.click('button[type="submit"]')
  await page.waitForURL(BASE_URL + '/')
  await expect(page.locator('h1:has-text("Semester League")')).toBeVisible()
}

test.describe('Список задач: ограниченная область, внутренний скролл и пагинация', () => {

  test('01. Правая область ограничена: шапка и фильтры всегда видны, список листается внутри и режется страницами', async ({ page }) => {
    test.setTimeout(120000)
    await page.setViewportSize({ width: 1400, height: 800 })
    await login(page, 'testuser', 'testpass123')
    await page.waitForLoadState('networkidle')

    await expect(page.locator('h1:has-text("Доступные задачи")')).toBeVisible()
    const cards = page.locator('[data-testid="task-card"]')
    const count = await cards.count()
    expect(count).toBeLessThanOrEqual(12)
    expect(count).toBeGreaterThan(0)

    let rangeText = await page.locator('[data-testid="tasks-range"]').textContent()
    expect(rangeText).toMatch(/Показано 1–\d+ из \d+/)
    const total = Number(rangeText.match(/из (\d+)/)[1])
    if (total <= 12 && process.env.LMS_TEST_URL) {
      const created = await page.evaluate(async (amount) => {
        const headers = { Authorization: 'Bearer ' + sessionStorage.getItem('token') }
        for (let i = 0; i < amount; i++) {
          const body = new FormData()
          body.set('title', `Изолированная проверка пагинации ${Date.now()} #${i}`)
          body.set('description', 'Тестовая карточка без LLM')
          body.set('deadline', '2028-01-12T14:30')
          body.set('task_type', 'simple')
          if (!(await fetch('/api/tasks/', { method: 'POST', headers, body })).ok) return false
        }
        return true
      }, 14 - total)
      expect(created).toBeTruthy()
      await page.reload()
      rangeText = await page.locator('[data-testid="tasks-range"]').textContent()
      expect(rangeText).toContain('из 14')
    } else {
      test.skip(total <= 12, 'В базе мало видимых задач — пагинация не нужна')
    }

    // Внутренняя область ограничена высотой окна и сама прокручивается
    const metrics = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="task-list-scroll"]')
      const main = document.querySelector('main')
      return {
        listClient: el.clientHeight, listScroll: el.scrollHeight,
        mainScrollCan: main.scrollHeight > main.clientHeight + 4,
        bodyScroll: document.documentElement.scrollHeight,
        viewport: window.innerHeight,
      }
    })
    expect(metrics.listClient).toBeLessThanOrEqual(metrics.viewport)
    expect(metrics.listScroll).toBeGreaterThan(metrics.listClient)
    // Горизонтального переполнения нет: карточки не шире области (раньше сетка тянулась до 2126px)
    const overflow = await page.evaluate(() => {
      const el = document.querySelector('[data-testid="task-list-scroll"]')
      return { scrollW: el.scrollWidth, clientW: el.clientWidth }
    })
    expect(overflow.scrollW).toBeLessThanOrEqual(overflow.clientW + 2)

    // Прокрутка списка до конца не уводит заголовок и фильтры
    await page.evaluate(() => {
      const el = document.querySelector('[data-testid="task-list-scroll"]')
      el.scrollTop = el.scrollHeight
    })
    await page.waitForTimeout(400)
    await expect(page.locator('h1:has-text("Доступные задачи")')).toBeVisible()
    await expect(page.locator('[data-testid="filter-subject"]')).toBeVisible()

    // Вторая страница: другие карточки и счётчик диапазона
    const firstTitle = await cards.first().locator('h3').textContent()
    await page.click('[data-testid="tasks-next-page"]')
    await page.waitForTimeout(600)
    await expect(page.locator('[data-testid="tasks-range"]')).toContainText('Показано 13–')
    const secondFirstTitle = await cards.first().locator('h3').textContent()
    expect(secondFirstTitle).not.toBe(firstTitle)
  })

  test('02. Смена фильтра сбрасывает на первую страницу', async ({ page }) => {
    test.setTimeout(120000)
    await login(page, 'testuser', 'testpass123')
    await page.waitForLoadState('networkidle')
    const next = page.locator('[data-testid="tasks-next-page"]')
    await expect(next).toBeVisible()
    if (await next.isEnabled()) {
      await next.click()
      await page.waitForTimeout(500)
      await expect(page.locator('text=Страница 2 /')).toBeVisible()
    }
    const values = await page.$$eval('[data-testid="filter-subject"] option', (opts) => opts.map((o) => o.value).filter((v) => v !== ''))
    expect(values.length).toBeGreaterThan(0)
    await page.selectOption('[data-testid="filter-subject"]', values[0])
    await page.waitForTimeout(800)
    await expect(page.locator('text=Страница 1 /')).toBeVisible()
    expect(await page.locator('[data-testid="task-card"]').count()).toBeLessThanOrEqual(12)
  })

  test('03. Задача с подзадачами — единый блок: подзадачи внутри родителя, не отдельными карточками', async ({ page }) => {
    test.setTimeout(600000)
    await login(page, 'testuser', 'testpass123')
    const suffix = String(Date.now()).slice(-6)

    const data = await page.evaluate(async (sfx) => {
      const t = (sessionStorage.getItem('token') || localStorage.getItem('token'))
      const headers = { Authorization: 'Bearer ' + t }
      const groups = await (await fetch('/api/groups/', { headers })).json()
      if (!groups || !groups.length) return { skip: true }
      const gid = groups[0].id
      const subjects = await (await fetch('/api/subjects/', { headers })).json()
      const directions = await (await fetch('/api/subjects/directions', { headers })).json()
      const fd = new FormData()
      fd.append('title', 'Блок-родитель-' + sfx)
      fd.append('description', 'Командная задача для единого блока в списке')
      fd.append('criteria', 'Критерии блока')
      fd.append('deadline', '2026-12-31T23:30')
      fd.append('visibility', 'group')
      fd.append('subject_id', String(subjects[0].id))
      fd.append('direction_id', String(directions[0].id))
      fd.append('task_type', 'normal')
      fd.append('group_id', String(gid))
      fd.append('is_team', 'true')
      const parent = await (await fetch('/api/tasks/', { method: 'POST', headers, body: fd })).json()
      const subRes = await fetch('/api/tasks/' + parent.id + '/subtasks', {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ subtasks: [
          { title: 'Блок-подзадача-1-' + sfx, description: 'Первая часть блока', criteria: 'Готово' },
          { title: 'Блок-подзадача-2-' + sfx, description: 'Вторая часть блока', criteria: 'Готово' },
        ] }),
      })
      const subData = await subRes.json()
      return { parentId: parent.id, subStatus: subRes.status, count: (subData.subtasks || []).length }
    }, suffix)
    test.skip(data.skip || !data.parentId, 'нет группы у testuser для командной задачи')
    expect(data.count).toBe(2)

    await page.goto(BASE_URL + '/')
    await page.waitForLoadState('networkidle')

    const block = page.locator('[data-testid="task-card"]', { hasText: 'Блок-родитель-' + suffix })
    await expect(block).toBeVisible({ timeout: 30000 })
    await expect(block.locator('[data-testid="subtask-block"]')).toBeVisible()
    await expect(block.locator('[data-testid="subtask-row"]')).toHaveCount(2)
    await expect(block).toContainText('Блок-подзадача-1-' + suffix)
    await expect(block).toContainText('Блок-подзадача-2-' + suffix)
    // Подзадачи не являются отдельными карточками: единственная карточка с их заголовком — родительский блок
    const withSub = page.locator('[data-testid="task-card"]', { hasText: 'Блок-подзадача-1-' + suffix })
    expect(await withSub.count()).toBe(1)
    await expect(withSub).toContainText('Блок-родитель-' + suffix)
  })
})
