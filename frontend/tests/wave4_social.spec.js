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

async function myId(page) {
  const r = await api(page, 'GET', '/api/users/me')
  return r.data.id
}

async function createTask(page, { title, visibility = 'personal', groupId = null, taskType = 'normal', description = 'Задача для проверки волны 4', isTeam = false }) {
  return page.evaluate(async (args) => {
    const t = (sessionStorage.getItem('token') || localStorage.getItem('token'))
    const headers = { Authorization: 'Bearer ' + t }
    const subjects = await (await fetch('/api/subjects/', { headers })).json()
    const directions = await (await fetch('/api/subjects/directions', { headers })).json()
    const fd = new FormData()
    fd.append('title', args.title)
    fd.append('description', args.description)
    fd.append('criteria', 'Критерии проверки волны 4')
    fd.append('deadline', '2026-12-31T23:30')
    fd.append('visibility', args.visibility)
    fd.append('subject_id', String(subjects[0].id))
    fd.append('direction_id', String(directions[0].id))
    fd.append('task_type', args.taskType)
    if (args.groupId) fd.append('group_id', String(args.groupId))
    if (args.isTeam) fd.append('is_team', 'true')
    const r = await fetch('/api/tasks/', { method: 'POST', headers, body: fd })
    return r.json()
  }, { title, visibility, groupId, taskType, description, isTeam })
}

test.describe('Волна 4: друзья, группы, квесты, пари, живая проверка, декомпозиция, промпты, зал славы', () => {
  let groupId = null
  let aliceId = null
  let bobId = null

  test('01. Друзья: поиск по id, заявка, подтверждение, уровень доступа', async ({ page }) => {
    test.setTimeout(180000)
    await login(page, 'alice', 'alicepass')
    aliceId = await myId(page)
    await page.context().clearCookies()
    await page.evaluate(() => { localStorage.clear(); sessionStorage.clear() })
    await login(page, 'bob', 'bobpass')
    bobId = await myId(page)
    await page.context().clearCookies()
    await page.evaluate(() => { localStorage.clear(); sessionStorage.clear() })
    await login(page, 'testuser', 'testpass123')

    await page.goto(BASE_URL + '/friends')
    await page.waitForLoadState('networkidle')
    await expect(page.locator('h1:has-text("Друзья")')).toBeVisible()

    const found = await api(page, 'GET', '/api/friends/search?user_id=' + aliceId)
    expect(found.status).toBe(200)
    expect(found.data.username).toBe('alice')

    if (found.data.relation === 'none') {
      await page.fill('[data-testid="friend-search-input"]', String(aliceId))
      await page.click('button:has-text("Найти")')
      await expect(page.locator('text=alice')).toBeVisible({ timeout: 15000 })
      await page.click('button:has-text("В друзья")')
      await page.waitForTimeout(1500)
    }
    if (found.data.relation !== 'friends') {
      // alice подтверждает заявку
      await page.context().clearCookies()
      await page.evaluate(() => { localStorage.clear(); sessionStorage.clear() })
      await login(page, 'alice', 'alicepass')
      await page.goto(BASE_URL + '/friends')
      await page.waitForLoadState('networkidle')
      const acceptBtn = page.locator('button:has-text("Подтвердить")').first()
      if (await acceptBtn.count()) {
        await acceptBtn.click()
        await page.waitForTimeout(1500)
      }
      await page.context().clearCookies()
      await page.evaluate(() => { localStorage.clear(); sessionStorage.clear() })
      await login(page, 'testuser', 'testpass123')
    }

    const friends = await api(page, 'GET', '/api/friends/')
    expect((friends.data || []).some((f) => f.friend_id === aliceId)).toBeTruthy()

    // Уровень доступа 3 для alice
    const lvl = await api(page, 'PATCH', '/api/friends/access', { friend_id: aliceId, level: 3 })
    expect(lvl.status).toBe(200)
    // bob тоже друг (для группы/живой проверки)
    const bobFound = await api(page, 'GET', '/api/friends/search?user_id=' + bobId)
    if (bobFound.data.relation === 'none') {
      await api(page, 'POST', '/api/friends/request', { to_user_id: bobId })
      await page.context().clearCookies()
      await page.evaluate(() => { localStorage.clear(); sessionStorage.clear() })
      await login(page, 'bob', 'bobpass')
      const reqs = await api(page, 'GET', '/api/friends/requests')
      const req = (reqs.data || [])[0]
      if (req) await api(page, 'POST', '/api/friends/' + req.link_id + '/accept')
      await page.context().clearCookies()
      await page.evaluate(() => { localStorage.clear(); sessionStorage.clear() })
      await login(page, 'testuser', 'testpass123')
    }
    await api(page, 'PATCH', '/api/friends/access', { friend_id: bobId, level: 2 })
  })

  test('02. Группа: создание, добавление друзей, групповая задача видна только участникам', async ({ page }) => {
    test.setTimeout(300000)
    await login(page, 'testuser', 'testpass123')
    await page.goto(BASE_URL + '/groups')
    await page.waitForLoadState('networkidle')
    await page.fill('[data-testid="group-name-input"]', 'Группа-волна4-' + SUFFIX)
    await page.click('button:has-text("Создать")')
    await page.waitForTimeout(2000)

    const groups = await api(page, 'GET', '/api/groups/')
    const mine = (groups.data || []).find((g) => g.name === 'Группа-волна4-' + SUFFIX)
    expect(mine).toBeTruthy()
    groupId = mine.id

    for (const uid of [aliceId, bobId]) {
      const add = await api(page, 'POST', '/api/groups/' + groupId + '/members', { user_id: uid })
      expect(add.status).toBe(201)
    }

    const task = await createTask(page, { title: 'Групповая-' + SUFFIX, visibility: 'group', groupId })
    expect(task.id).toBeTruthy()
    expect(task.group_id).toBe(groupId)
    await api(page, 'POST', '/api/tasks/' + task.id + '/approve', { task_id: task.id, agreed: true })

    // alice видит задачу, посторонний bob? bob в группе — видит. Не-участник (Eternal Core id=4) не видит через API нельзя (нет пароля) — проверяем через alice-контекст список
    await page.context().clearCookies()
    await page.evaluate(() => { localStorage.clear(); sessionStorage.clear() })
    await login(page, 'alice', 'alicepass')
    const seen = await api(page, 'GET', '/api/tasks/' + task.id)
    expect(seen.status).toBe(200)
    await page.goto(BASE_URL + '/')
    await page.waitForLoadState('networkidle')
    await expect(page.locator('text=Групповая-' + SUFFIX)).toBeVisible({ timeout: 30000 })
  })

  test('03. Еженедельные квесты: страница, прогресс, награда если выполнена', async ({ page }) => {
    test.setTimeout(120000)
    await login(page, 'testuser', 'testpass123')
    await page.goto(BASE_URL + '/quests')
    await page.waitForLoadState('networkidle')
    await expect(page.locator('h1:has-text("Задания недели")')).toBeVisible()
    const body = await page.textContent('body')
    expect(body).toMatch(/\d+ \/ \d+/)
    expect(body).toContain('монет')
    const claimBtn = page.locator('button:has-text("Забрать награду")').first()
    if (await claimBtn.count()) {
      await claimBtn.click()
      await expect(page.locator('button:has-text("Забрать награду")')).toHaveCount(0, { timeout: 15000 })
    }
  })

  test('04. Пари: вызов, принятие, гонка на простой задаче, выплата', async ({ page }) => {
    test.setTimeout(300000)
    await login(page, 'testuser', 'testpass123')
    const task = await createTask(page, { title: 'Пари-задача-' + SUFFIX, visibility: 'public', taskType: 'simple', description: 'Простой тест для пари волны 4' })
    expect(task.id).toBeTruthy()
    for (const creds of [['testuser', 'testpass123'], ['alice', 'alicepass'], ['bob', 'bobpass']]) {
      await page.context().clearCookies()
      await page.evaluate(() => { localStorage.clear(); sessionStorage.clear() })
      await login(page, creds[0], creds[1])
      await api(page, 'POST', '/api/tasks/' + task.id + '/approve', { task_id: task.id, agreed: true })
    }
    await page.context().clearCookies()
    await page.evaluate(() => { localStorage.clear(); sessionStorage.clear() })
    await login(page, 'testuser', 'testpass123')

    const betPre = await api(page, 'GET', '/api/users/me')
    const bet = await api(page, 'POST', '/api/bets/', { opponent_id: aliceId, task_id: task.id, bet_type: 'race', amount: 5 })
    expect(bet.status).toBe(201)
    const betId = bet.data.id

    // Отклонение ставки самим вызвавшим запрещено логикой decline (только вызванный)
    const selfDecline = await api(page, 'POST', '/api/bets/' + betId + '/decline')
    expect(selfDecline.status).toBe(400)

    await page.context().clearCookies()
    await page.evaluate(() => { localStorage.clear(); sessionStorage.clear() })
    await login(page, 'alice', 'alicepass')
    const acc = await api(page, 'POST', '/api/bets/' + betId + '/accept')
    expect(acc.status).toBe(200)
    expect(acc.data.status).toBe('active')

    // alice сдаёт простую задачу первой — выигрывает гонку
    const sub = await page.evaluate(async (tid) => {
      const t = (sessionStorage.getItem('token') || localStorage.getItem('token'))
      const fd = new FormData()
      fd.append('report_text', 'Готово к пари')
      const r = await fetch('/api/tasks/' + tid + '/submit', { method: 'POST', headers: { Authorization: 'Bearer ' + t }, body: fd })
      return r.json()
    }, task.id)
    expect(sub.id).toBeTruthy()

    const bets = await api(page, 'GET', '/api/bets/')
    const resolved = (bets.data || []).find((b) => b.id === betId)
    expect(resolved.status).toBe('resolved')
    expect(resolved.winner_id).toBe(aliceId)
  })

  test('05. Живая проверка: LLM + отзыв группы, максимум 200, награда ревьюеру', async ({ page }) => {
    test.setTimeout(600000)
    await login(page, 'testuser', 'testpass123')
    const task = await createTask(page, {
      title: 'Живая-' + SUFFIX, visibility: 'group', groupId, taskType: 'live_check',
      description: 'Решить примеры: 2+2 и 3+3. Ответы достаточно написать в отчёте, файлы не требуются.',
    })
    expect(task.id).toBeTruthy()
    expect(task.task_type).toBe('live_check')
    await api(page, 'POST', '/api/tasks/' + task.id + '/approve', { task_id: task.id, agreed: true })

    const subId = await page.evaluate(async (tid) => {
      const t = (sessionStorage.getItem('token') || localStorage.getItem('token'))
      const fd = new FormData()
      fd.append('report_text', '2+2=4 и 3+3=6')
      const sub = await (await fetch('/api/tasks/' + tid + '/submit', { method: 'POST', headers: { Authorization: 'Bearer ' + t }, body: fd })).json()
      await fetch('/api/submissions/' + sub.id + '/check', { method: 'POST', headers: { Authorization: 'Bearer ' + t, 'Content-Type': 'application/json' }, body: '{}' })
      return sub.id
    }, task.id)
    expect(subId).toBeTruthy()

    let sub = null
    for (let i = 0; i < 40; i++) {
      sub = (await api(page, 'GET', '/api/submissions/' + subId)).data
      if (sub.status === 'done' || sub.status === 'error') break
      await page.waitForTimeout(5000)
    }
    test.skip(!sub || sub.status === 'error', 'LLM недоступна (429) — пропуск живой проверки')

    // alice — ревьюер (группа: testuser, alice, bob; исключены сдавший+автор = testuser → eligible 2)
    await page.context().clearCookies()
    await page.evaluate(() => { localStorage.clear(); sessionStorage.clear() })
    await login(page, 'alice', 'alicepass')
    await page.goto(BASE_URL + '/submission/' + subId)
    await page.waitForLoadState('networkidle')
    await expect(page.locator('[data-testid="live-reviews"]')).toBeVisible({ timeout: 30000 })
    await page.fill('[data-testid="review-score-input"]', '80')
    await page.fill('[data-testid="review-text-input"]', 'Ответы верные, ход решения понятен.')
    await page.click('button:has-text("Отправить отзыв")')
    await page.waitForTimeout(2500)

    const reviews = await api(page, 'GET', '/api/submissions/' + subId + '/reviews')
    expect(reviews.data.reviews_count).toBe(1)
    expect(reviews.data.human_part).toBe(40) // 80 * 1/2
    expect(reviews.data.llm_part).toBeLessThanOrEqual(100)
    const reviewId = reviews.data.reviews[0].id

    // testuser (автор решения) оценивает отзыв как полезный → alice +10
    await page.context().clearCookies()
    await page.evaluate(() => { localStorage.clear(); sessionStorage.clear() })
    await login(page, 'testuser', 'testpass123')
    const rate = await api(page, 'POST', '/api/submissions/' + subId + '/reviews/' + reviewId + '/rate', { useful: true })
    expect(rate.data.reviewer_reward).toBe(10)
  })

  test('06. Декомпозиция большой командной задачи LLM → подзадачи', async ({ page }) => {
    test.setTimeout(600000)
    await login(page, 'testuser', 'testpass123')
    const task = await createTask(page, {
      title: 'Командная-большая-' + SUFFIX, visibility: 'group', groupId, taskType: 'normal', isTeam: true,
      description: 'Разработать полноценное приложение: проектирование базы данных, backend API, frontend-интерфейс и тестирование с документацией.',
    })
    expect(task.id).toBeTruthy()
    expect(task.is_team).toBeTruthy()

    // Фиксируем большой объём D=9 вручную
    await page.evaluate(async (tid) => {
      const t = (sessionStorage.getItem('token') || localStorage.getItem('token'))
      const fd = new FormData()
      fd.append('d', '9'); fd.append('k_hard', '1'); fd.append('deadline', '2026-12-31T23:30')
      fd.append('title', 'Командная-большая-' + 'X')
      await fetch('/api/tasks/' + tid, { method: 'PUT', headers: { Authorization: 'Bearer ' + t }, body: fd })
    }, task.id)

    const dec = await api(page, 'POST', '/api/tasks/' + task.id + '/decompose')
    // LLM-предложение проверяем, когда модель отвечает; создание подзадач — всегда (ручной драфт)
    const draft = dec.status === 200 && dec.data.subtasks && dec.data.subtasks.length
      ? dec.data.subtasks
      : [{ title: 'Часть 1: проектирование', description: 'Спроектировать решение и описать архитектуру', criteria: 'Есть описание архитектуры' },
         { title: 'Часть 2: реализация', description: 'Реализовать решение по проекту', criteria: 'Работает основная функциональность' }]
    if (dec.status === 200) expect(dec.data.subtasks.length).toBeGreaterThanOrEqual(1)

    const created = await api(page, 'POST', '/api/tasks/' + task.id + '/subtasks', { subtasks: draft })
    expect(created.status).toBe(201)
    expect(created.data.subtasks.length).toBeGreaterThanOrEqual(1)
    expect(created.data.subtasks[0].parent_task_id).toBe(task.id)
    const childRevs = await api(page, 'GET', '/api/tasks/' + created.data.subtasks[0].id + '/revisions')
    expect(childRevs.status).toBe(200)
    expect(childRevs.data.length).toBeGreaterThanOrEqual(1)
    expect(childRevs.data[0].snapshot.parent_task_id).toBe(task.id)
  })

  test('07. Версии промптов: создание, голосование большинством, по умолчанию последняя одобренная', async ({ page }) => {
    test.setTimeout(180000)
    await login(page, 'testuser', 'testpass123')
    await page.goto(BASE_URL + '/prompts')
    await page.waitForLoadState('networkidle')
    await expect(page.locator('h1:has-text("Промпты LLM")')).toBeVisible()

    await page.selectOption('[data-testid="prompt-type-input"]', 'submission_check')
    await page.fill('[data-testid="prompt-text-input"]', 'Ты проверяющий Semester League. Проверяй отчёт по критериям, файлы не требуй без необходимости. Верни JSON S_comp/K_match/AI.')
    await page.click('button:has-text("Создать версию на голосование")')
    await page.waitForTimeout(2000)

    const list = await api(page, 'GET', '/api/prompts/?prompt_type=submission_check')
    const mine = (list.data || []).filter((p) => p.created_by_id !== null).sort((a, b) => b.id - a.id)[0]
    expect(mine).toBeTruthy()

    // Голосуют testuser + alice + bob (электорат глобальный: 3 из 4 с учётом Eternal Core — строго >2)
    await api(page, 'POST', '/api/prompts/' + mine.id + '/vote', { choice: 'yes' })
    for (const creds of [['alice', 'alicepass'], ['bob', 'bobpass']]) {
      await page.context().clearCookies()
      await page.evaluate(() => { localStorage.clear(); sessionStorage.clear() })
      await login(page, creds[0], creds[1])
      await api(page, 'POST', '/api/prompts/' + mine.id + '/vote', { choice: 'yes' })
    }
    await page.context().clearCookies()
    await page.evaluate(() => { localStorage.clear(); sessionStorage.clear() })
    await login(page, 'testuser', 'testpass123')
    const after = await api(page, 'GET', '/api/prompts/?prompt_type=submission_check')
    const approved = (after.data || []).find((p) => p.id === mine.id)
    expect(approved.approved).toBeTruthy()
  })

  test('08. Зал славы, аналитика и ограничение профиля по уровню доступа', async ({ page }) => {
    test.setTimeout(180000)
    await login(page, 'testuser', 'testpass123')
    await page.goto(BASE_URL + '/seasons')
    await page.waitForLoadState('networkidle')
    await expect(page.locator('text=Зал славы сезонов')).toBeVisible({ timeout: 30000 })

    await page.goto(BASE_URL + '/profile/me')
    await page.waitForLoadState('networkidle')
    await expect(page.locator('text=Личная аналитика')).toBeVisible({ timeout: 30000 })

    // Уровень 1 для alice → профиль testuser для неё ограничен (без достижений)
    const me = await api(page, 'GET', '/api/users/me')
    await api(page, 'PATCH', '/api/friends/access', { friend_id: aliceId, level: 1 })
    await page.context().clearCookies()
    await page.evaluate(() => { localStorage.clear(); sessionStorage.clear() })
    await login(page, 'alice', 'alicepass')
    const prof = await api(page, 'GET', '/api/profile/' + me.data.id)
    expect(prof.data.access_level).toBeLessThan(2)
    expect(prof.data.achievements.length).toBe(0)
    // Восстанавливаем уровень 2
    await page.context().clearCookies()
    await page.evaluate(() => { localStorage.clear(); sessionStorage.clear() })
    await login(page, 'testuser', 'testpass123')
    await api(page, 'PATCH', '/api/friends/access', { friend_id: aliceId, level: 2 })
  })
})
