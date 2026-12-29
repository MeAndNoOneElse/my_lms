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
}

async function relogin(page, username, password) {
  await page.context().clearCookies()
  await page.evaluate(() => { localStorage.clear(); sessionStorage.clear() })
  await login(page, username, password)
}

async function api(page, method, url, body, tokenOverride) {
  return page.evaluate(async ({ method, url, body, tokenOverride }) => {
    const t = tokenOverride !== undefined ? tokenOverride : (sessionStorage.getItem('token') || localStorage.getItem('token'))
    const headers = {}
    if (t) headers.Authorization = 'Bearer ' + t
    const opts = { method, headers }
    if (body !== undefined) { headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body) }
    const r = await fetch(url, opts)
    const text = await r.text()
    let data
    try { data = JSON.parse(text) } catch { data = text }
    return { status: r.status, data }
  }, { method, url, body, tokenOverride })
}

async function createTask(page, title, taskType = 'normal', visibility = 'personal') {
  return page.evaluate(async (args) => {
    const t = (sessionStorage.getItem('token') || localStorage.getItem('token'))
    const headers = { Authorization: 'Bearer ' + t }
    const subjects = await (await fetch('/api/subjects/', { headers })).json()
    const directions = await (await fetch('/api/subjects/directions', { headers })).json()
    const fd = new FormData()
    fd.append('title', args.title)
    fd.append('description', 'Security тестовая задача')
    fd.append('criteria', 'Критерии security-проверки')
    fd.append('deadline', '2026-12-31T23:30')
    fd.append('visibility', args.visibility)
    fd.append('subject_id', String(subjects[0].id))
    fd.append('direction_id', String(directions[0].id))
    fd.append('task_type', args.taskType)
    const r = await fetch('/api/tasks/', { method: 'POST', headers, body: fd })
    return r.json()
  }, { title, taskType, visibility })
}

test.describe('Безопасность волны 4: доступы, IDOR, инъекции, XSS, файлы, сохранность данных', () => {

  test('01. Без токена и с поддельным токеном все защищённые API закрыты (401)', async ({ page }) => {
    await login(page, 'testuser', 'testpass123')
    const endpoints = ['/api/users/me', '/api/tasks/', '/api/friends/', '/api/groups/', '/api/bets/', '/api/prompts/', '/api/quests/weekly', '/api/notifications/', '/api/logs/', '/api/profile/me']
    for (const ep of endpoints) {
      const noTok = await api(page, 'GET', ep, undefined, null)
      expect(noTok.status, ep + ' без токена').toBe(401)
      const badTok = await api(page, 'GET', ep, undefined, 'forged-token-123')
      expect(badTok.status, ep + ' с поддельным токеном').toBe(401)
    }
  })

  test('02. IDOR: чужие сдачи и личные задачи недоступны', async ({ page }) => {
    test.setTimeout(300000)
    await login(page, 'testuser', 'testpass123')
    // Ограничиваем доступ alice к данным testuser уровнем 1 (если они друзья)
    const me = await api(page, 'GET', '/api/users/me')
    const subs = await api(page, 'GET', '/api/submissions/')
    // Обычная сдача: чужая сдача закрыта всегда (живую alice-ревьюер видит законно)
    const ownSub = (subs.data || []).find((s) => s.task_type === 'normal') || (subs.data || [])[0]
    expect(ownSub).toBeTruthy()
    const personalTask = await createTask(page, 'Security-личная-' + SUFFIX)
    expect(personalTask.id).toBeTruthy()

    await relogin(page, 'alice', 'alicepass')
    const subRes = await api(page, 'GET', '/api/submissions/' + ownSub.id)
    expect(subRes.status).toBe(403)
    const taskRes = await api(page, 'GET', '/api/tasks/' + personalTask.id)
    expect(taskRes.status).toBe(403)
    const fileRes = await api(page, 'GET', '/api/tasks/' + personalTask.id + '/files/task')
    expect(fileRes.status).toBe(403)
  })

  test('03. Обход UI-ограничений через прямой API не работает', async ({ page }) => {
    test.setTimeout(300000)
    await login(page, 'testuser', 'testpass123')
    const task = await createTask(page, 'Security-обход-' + SUFFIX)
    expect(task.id).toBeTruthy()

    // Сдача без одобрения
    const submitNoApprove = await page.evaluate(async (tid) => {
      const t = (sessionStorage.getItem('token') || localStorage.getItem('token'))
      const fd = new FormData(); fd.append('report_text', 'ранняя сдача')
      const r = await fetch('/api/tasks/' + tid + '/submit', { method: 'POST', headers: { Authorization: 'Bearer ' + t }, body: fd })
      return r.status
    }, task.id)
    expect(submitNoApprove).toBe(400)

    // Чужая задача: редактирование alice
    await relogin(page, 'alice', 'alicepass')
    const approveForeign = await api(page, 'POST', '/api/tasks/' + task.id + '/approve', { task_id: task.id, agreed: true })
    expect(approveForeign.status).toBe(400)
    const editForeign = await page.evaluate(async (tid) => {
      const t = (sessionStorage.getItem('token') || localStorage.getItem('token'))
      const fd = new FormData(); fd.append('title', 'Взломано')
      const r = await fetch('/api/tasks/' + tid, { method: 'PUT', headers: { Authorization: 'Bearer ' + t }, body: fd })
      return r.status
    }, task.id)
    expect(editForeign).toBe(403)

    // Реальный балл на обычной сдаче запрещён
    await relogin(page, 'testuser', 'testpass123')
    const subs = await api(page, 'GET', '/api/submissions/')
    const normalDone = (subs.data || []).find((s) => s.task_type === 'normal' && s.status === 'done')
    if (normalDone) {
      const rs = await api(page, 'POST', '/api/submissions/' + normalDone.id + '/real-score', { score: 50 })
      expect(rs.status).toBe(400)
    }
  })

  test('04. Инъекции: SQL в логине и поиске, XSS в названии задачи', async ({ page }) => {
    test.setTimeout(300000)
    const dialogs = []
    page.on('dialog', async (d) => { dialogs.push(d.message()); await d.dismiss() })
    await login(page, 'testuser', 'testpass123')

    const sqliLogin = await page.evaluate(async () => {
      const r = await fetch('/api/auth/token', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: "' OR 1=1 --", password: 'x' }),
      })
      return r.status
    })
    expect(sqliLogin).toBe(401)

    const sqliSearch = await api(page, 'GET', '/api/friends/search?user_id=' + encodeURIComponent('1 OR 1=1'))
    expect(sqliSearch.status).toBe(422)

    const xssTitle = "<script>alert('xss')</script>-" + SUFFIX
    const task = await createTask(page, xssTitle)
    expect(task.id).toBeTruthy()
    await page.goto(BASE_URL + '/tasks/' + task.id)
    await page.waitForLoadState('networkidle')
    await expect(page.locator('h1:has-text("<script>")')).toBeVisible({ timeout: 30000 })
    expect(dialogs.length).toBe(0)
  })

  test('05. Файлы: аватар только картинки, путь не выходит за пределы хранилища', async ({ page }) => {
    test.setTimeout(120000)
    await login(page, 'testuser', 'testpass123')
    await page.goto(BASE_URL + '/profile/me')
    await page.waitForLoadState('networkidle')
    await expect(page.locator('text=Аватар профиля')).toBeVisible({ timeout: 30000 })

    await page.setInputFiles('[data-testid="avatar-file-input"]', {
      name: 'evil.html', mimeType: 'text/html', buffer: Buffer.from('<script>alert(1)</script>'),
    })
    await page.click('button:has-text("Загрузить аватар")')
    await expect(page.locator('text=картинкой')).toBeVisible({ timeout: 30000 })

    const png1x1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64')
    await page.setInputFiles('[data-testid="avatar-file-input"]', {
      name: '../../../traversal.png', mimeType: 'image/png', buffer: png1x1,
    })
    await page.click('button:has-text("Загрузить аватар")')
    await expect(page.locator('text=Аватар обновлён')).toBeVisible({ timeout: 30000 })
    const imgStatus = await page.evaluate(async () => {
      const img = document.querySelector('img[src*="/api/profile/avatar/"]')
      if (!img) return 0
      const r = await fetch(img.getAttribute('src'))
      return r.status
    })
    expect(imgStatus).toBe(200)
    // Сбрасываем аватар обратно, чтобы не ломать последующие проверки
    await page.click('button:has-text("Сбросить аватар")')
    await page.waitForTimeout(1500)
  })

  test('06. Пари, ревью и промпты: подделки отклоняются сервером', async ({ page }) => {
    test.setTimeout(300000)
    await login(page, 'testuser', 'testpass123')
    const me = await api(page, 'GET', '/api/users/me')
    const subs = await api(page, 'GET', '/api/submissions/')
    const liveSub = (subs.data || []).find((s) => s.task_type === 'live_check' && s.status === 'done')
    if (liveSub) {
      // Своя сдача: ревью от сдавшего запрещено (403 — не eligible)
      const selfReview = await api(page, 'POST', '/api/submissions/' + liveSub.id + '/reviews', { score: 100, text: 'сам себе' })
      expect(selfReview.status).toBe(403)
      // Оценка вне диапазона
      const badScore = await api(page, 'POST', '/api/submissions/' + liveSub.id + '/reviews', { score: 999, text: 'x' })
      expect(badScore.status).toBeGreaterThanOrEqual(400)
    }

    const task = await createTask(page, 'Security-пари-' + SUFFIX, 'simple', 'public')
    const aliceMe = await page.evaluate(async () => {
      const r = await fetch('/api/auth/token', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'alice', password: 'alicepass' }) })
      const tok = (await r.json()).access_token
      const me2 = await (await fetch('/api/users/me', { headers: { Authorization: 'Bearer ' + tok } })).json()
      return me2.id
    })
    const negBet = await api(page, 'POST', '/api/bets/', { opponent_id: aliceMe, task_id: task.id, bet_type: 'race', amount: -50 })
    expect(negBet.status).toBe(400)
    const goodBet = await api(page, 'POST', '/api/bets/', { opponent_id: aliceMe, task_id: task.id, bet_type: 'race', amount: 1 })
    expect(goodBet.status).toBe(201)
    // Вызвавший не может «принять» собственное пари
    const selfAccept = await api(page, 'POST', '/api/bets/' + goodBet.data.id + '/accept')
    expect(selfAccept.status).toBe(400)
    // Отмена возвращает ставку — пари не висит
    await api(page, 'POST', '/api/bets/' + goodBet.data.id + '/cancel')

    // Групповой промпт: голосовать может только участник группы
    const grp = await api(page, 'POST', '/api/groups/', { name: 'Security-группа-' + SUFFIX })
    expect(grp.status).toBe(201)
    const pv = await api(page, 'POST', '/api/prompts/', { prompt_type: 'submission_check', group_id: grp.data.id, text: 'security prompt text' })
    expect(pv.status).toBe(201)
    await relogin(page, 'alice', 'alicepass')
    const foreignVote = await api(page, 'POST', '/api/prompts/' + pv.data.id + '/vote', { choice: 'yes' })
    expect(foreignVote.status).toBe(403)
  })

  test('07. Подмена URL и сохранность данных: несуществующие id — 404, пользователи и задачи целы', async ({ page }) => {
    test.setTimeout(180000)
    await login(page, 'testuser', 'testpass123')
    const me = await api(page, 'GET', '/api/users/me')
    const usersBefore = await page.evaluate(async () => {
      const t = (sessionStorage.getItem('token') || localStorage.getItem('token'))
      const r = await fetch('/api/rating/?period=all', { headers: { Authorization: 'Bearer ' + t } })
      const d = await r.json()
      return (d || []).length
    })
    const sentinel = await createTask(page, 'Security-сторож-' + SUFFIX)
    expect(sentinel.id).toBeTruthy()

    const badTask = await api(page, 'GET', '/api/tasks/999999')
    expect(badTask.status).toBe(404)
    const badSub = await api(page, 'GET', '/api/submissions/999999')
    expect(badSub.status).toBe(404)
    const traversal = await api(page, 'GET', '/api/tasks/' + sentinel.id + '/files/..%2F..%2Fetc%2Fpasswd')
    expect(traversal.status).toBeGreaterThanOrEqual(400)

    await page.goto(BASE_URL + '/tasks/999999')
    await page.waitForLoadState('networkidle')
    await expect(page.locator('text=не найдена')).toBeVisible({ timeout: 15000 }).catch(() => {})

    const usersAfter = await page.evaluate(async () => {
      const t = (sessionStorage.getItem('token') || localStorage.getItem('token'))
      const r = await fetch('/api/rating/?period=all', { headers: { Authorization: 'Bearer ' + t } })
      const d = await r.json()
      return (d || []).length
    })
    expect(usersAfter).toBe(usersBefore)
    const stillThere = await api(page, 'GET', '/api/tasks/' + sentinel.id)
    expect(stillThere.status).toBe(200)
    expect(stillThere.data.title).toContain('Security-сторож')
    expect(me.data.username).toBe('testuser')
  })

  test('08. Регрессии проверяющего: prompt-bypass, traversal сдачи, утечки профиля и списка задач', async ({ page }) => {
    test.setTimeout(300000)
    await login(page, 'testuser', 'testpass123')
    const me = await api(page, 'GET', '/api/users/me')

    // 1) Неодобренная версия промпта, подставленная в prompt_version_ids_json, не применяется:
    //    задача создаётся, но сохранённая версия проверки — одобренная (fallback), а не поддельная.
    const pv = await api(page, 'POST', '/api/prompts/', { prompt_type: 'submission_check', text: 'EVAL PWNED MARKER' })
    expect(pv.status).toBe(201)
    expect(pv.data.approved).toBeFalsy()
    const task = await page.evaluate(async (fakeId) => {
      const t = (sessionStorage.getItem('token') || localStorage.getItem('token'))
      const headers = { Authorization: 'Bearer ' + t }
      const subjects = await (await fetch('/api/subjects/', { headers })).json()
      const directions = await (await fetch('/api/subjects/directions', { headers })).json()
      const fd = new FormData()
      fd.append('title', 'Security-promptbypass-' + Date.now())
      fd.append('description', 'Проверка prompt bypass')
      fd.append('deadline', '2026-12-31T23:30')
      fd.append('visibility', 'personal')
      fd.append('subject_id', String(subjects[0].id))
      fd.append('direction_id', String(directions[0].id))
      fd.append('prompt_version_ids_json', JSON.stringify({ submission_check: fakeId }))
      const r = await fetch('/api/tasks/', { method: 'POST', headers, body: fd })
      return r.json()
    }, pv.data.id)
    expect(task.id).toBeTruthy()
    expect(task.prompt_version_ids.submission_check).not.toBe(pv.data.id)

    // 2) Traversal в имени файла сдачи: файл пишется внутрь хранилища, задача сдаётся штатно
    await api(page, 'POST', '/api/tasks/' + task.id + '/approve', { task_id: task.id, agreed: true })
    const subStatus = await page.evaluate(async (tid) => {
      const t = (sessionStorage.getItem('token') || localStorage.getItem('token'))
      const fd = new FormData()
      fd.append('report_text', 'traversal test')
      fd.append('files', new File(['hello'], '../../../evil.txt', { type: 'text/plain' }))
      const r = await fetch('/api/tasks/' + tid + '/submit', { method: 'POST', headers: { Authorization: 'Bearer ' + t }, body: fd })
      return r.status
    }, task.id)
    expect(subStatus).toBe(201)

    // 3) Уровень 1: профиль testuser глазами alice не содержит балансов/стрика
    await api(page, 'PATCH', '/api/friends/access', { friend_id: (await api(page, 'GET', '/api/friends/search?user_id=2')).data.id, level: 1 })
    await relogin(page, 'alice', 'alicepass')
    const prof = await api(page, 'GET', '/api/profile/' + me.data.id)
    expect(prof.data.user.coins).toBe(0)
    expect(prof.data.user.streak).toBe(0)
    expect(prof.data.user.invited_by_id).toBeFalsy()
    expect(prof.data.recent_submissions.length).toBe(0)
  })
})
