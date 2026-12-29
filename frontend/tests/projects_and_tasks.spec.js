import { test, expect } from '@playwright/test'

const base = process.env.LMS_TEST_URL
const user = 'testuser'
const suffix = Date.now().toString(36)

test.skip(!base || !/^http:\/\/127\.0\.0\.1:\d+$/.test(base), 'Set LMS_TEST_URL to the isolated loopback mock instance')

async function login(page, username = user, password = 'testpass123') {
  await page.goto('/login', { waitUntil: 'domcontentloaded' })
  await page.getByPlaceholder('Введите логин').fill(username)
  await page.getByPlaceholder('Введите пароль').fill(password)
  await page.locator('button[type=submit]').click()
  await page.waitForURL('**/')
}

async function call(page, target, method = 'GET', data, multipart = false) {
  const token = await page.evaluate(() => sessionStorage.getItem('token'))
  return page.request.fetch(`/api${target}`, {
    method, headers: { Authorization: `Bearer ${token}` },
    ...(data ? multipart ? { multipart: data } : { data } : {}),
  })
}

async function assertMock(page) {
  const res = await call(page, '/projects/options')
  expect(res.ok()).toBeTruthy()
  expect(await res.json()).toMatchObject({ mode: 'mock', can_create: true })
}

async function addSubtask(page, title, dependency) {
  await page.getByRole('button', { name: 'Добавить подзадачу' }).click()
  await page.getByPlaceholder('Название подзадачи').fill(title)
  await page.getByPlaceholder('Описание подзадачи').fill('Выполнить учебный этап')
  await page.getByPlaceholder('Критерии подзадачи').fill('Подтверждение результата')
  if (dependency) await page.getByRole('checkbox', { name: dependency }).check()
  await page.getByRole('button', { name: 'Создать подзадачи' }).click()
  await expect(page.getByRole('link', { name: title, exact: true })).toBeVisible()
}

async function projectForm(page, title, workspace, groupId) {
  await page.goto('/projects/new')
  await page.getByLabel('Название').fill(title)
  await page.getByLabel('Цель проекта').fill('Синтетический стенд без внешних запросов')
  await page.getByLabel('Критерии готовности').fill('Локальные проверки и демонстрация')
  await page.getByLabel('Рабочая область').selectOption(workspace)
  await page.getByLabel('Модель').selectOption('mock/fast')
  if (groupId) await page.getByLabel('Доступ к просмотру').selectOption(String(groupId))
  await page.getByRole('button', { name: 'Создать проект' }).click()
  await expect(page.getByRole('heading', { name: title })).toBeVisible()
  return new URL(page.url()).pathname
}

test('создание и редактирование задачи, подзадачи, зависимости и прогресс', async ({ page, browser }) => {
  await login(page)
  await assertMock(page)
  await page.goto('/tasks/create')
  await page.getByTestId('subject-select').selectOption({ index: 1 })
  await page.getByTestId('direction-select').selectOption({ index: 1 })
  const title = `Учебный план ${suffix}`
  await page.getByLabel('Название', { exact: true }).fill('   ')
  await page.getByLabel('Описание', { exact: true }).fill('Задача с проверяемым отчётом')
  await page.getByLabel('Критерии оценивания', { exact: true }).fill('Соблюсти критерий №1')
  await page.getByLabel('Дедлайн', { exact: false }).fill('2028-01-12T14:17')
  await page.getByRole('button', { name: 'Создать задачу' }).click()
  await expect(page.getByRole('alert')).toContainText('минуты 00 или 30')
  await page.getByLabel('Дедлайн', { exact: false }).fill('2028-01-12T14:30')
  await page.getByRole('button', { name: 'Создать задачу' }).click()
  await expect(page.getByRole('alert')).toContainText('не только пробелы')
  await page.getByLabel('Название', { exact: true }).fill(title)
  await page.getByRole('button', { name: 'Создать задачу' }).click()
  await expect(page.getByRole('heading', { name: title })).toBeVisible()
  const parent = new URL(page.url()).pathname
  let task = await (await call(page, parent)).json()
  expect(task).toMatchObject({ criteria: 'Соблюсти критерий №1', task_type: 'normal', title })
  const form = { title: '  ', description: 'Текст', visibility: 'personal', deadline: '2028-01-12T14:30' }
  expect((await call(page, '/tasks/', 'POST', form, true)).status()).toBe(400)
  expect((await call(page, '/tasks/', 'POST', { ...form, title, description: '' }, true)).status()).toBe(400)
  expect((await call(page, '/tasks/', 'POST', { ...form, title, visibility: 'wrong' }, true)).status()).toBe(400)

  await page.getByRole('button', { name: 'Редактировать', exact: true }).click()
  await page.locator('select').filter({ has: page.locator('option[value=simple]') }).selectOption('simple')
  await page.getByRole('button', { name: 'Сохранить (одобрение сбросится)' }).click()
  await expect(page.getByText('Простая (без LLM)')).toBeVisible()
  task = await (await call(page, parent)).json()
  expect(task).toMatchObject({ criteria: 'Соблюсти критерий №1', task_type: 'simple' })

  const first = `Первый этап ${suffix}`
  const second = `Второй этап ${suffix}`
  await addSubtask(page, first)
  await addSubtask(page, second, first)
  await expect(page.getByText('Готово подзадач: 0/2.')).toBeVisible()
  const firstPath = await page.getByRole('link', { name: first, exact: true }).getAttribute('href')
  const secondPath = await page.getByRole('link', { name: second, exact: true }).getAttribute('href')
  await page.getByRole('link', { name: second, exact: true }).click()
  await expect(page.getByText('Сдача откроется после завершения зависимостей.')).toBeVisible()
  expect((await call(page, `${secondPath}/submit`, 'POST', { report_text: 'пока рано' }, true)).status()).toBe(400)
  expect((await call(page, firstPath, 'PUT', { dependency_ids_json: JSON.stringify([Number(secondPath.split('/').pop())]) }, true)).status()).toBe(400)
  expect((await call(page, firstPath, 'PUT', { visibility: 'public' }, true)).status()).toBe(400)

  const alice = await browser.newPage()
  await login(alice, 'alice', 'alicepass')
  expect((await call(alice, `${parent}/subtasks`)).status()).toBe(404)
  expect((await call(alice, `${parent}/subtasks`, 'POST', { subtasks: [{ title: 'X', description: 'X' }] })).status()).toBe(403)
  await alice.close()

  await page.goto(firstPath)
  await page.getByRole('button', { name: /Одобрить задачу/ }).click()
  await page.getByRole('link', { name: 'Сдать отчёт' }).click()
  await page.getByPlaceholder('Опишите, что вы сделали').fill('Учебный этап выполнен.')
  await page.getByRole('button', { name: 'Отправить на проверку' }).click()
  await page.waitForURL(/\/submission\/\d+$/)
  await expect.poll(async () => (await (await call(page, parent)).json()).subtasks_done).toBe(1)
  await page.goto(parent)
  await expect(page.getByRole('progressbar', { name: 'Прогресс подзадач' })).toHaveAttribute('value', '50')
  await expect(page.getByText('Готово подзадач: 1/2.')).toBeVisible()
  if (process.env.LMS_SCREENSHOTS === '1') await page.screenshot({ path: '../.tmp/artifacts/tasks.png' })
  await page.getByRole('link', { name: second, exact: true }).click()
  await page.getByRole('button', { name: /Одобрить задачу/ }).click()
  await expect(page.getByRole('link', { name: 'Сдать отчёт' })).toBeVisible()
})

test('mock runner: параллельные области, пауза и продолжение, история, демонстрация и права', async ({ page, browser }) => {
  await login(page)
  await assertMock(page)
  const alice = await browser.newPage()
  await login(alice, 'alice', 'alicepass')
  const aliceUser = await (await call(alice, '/users/me')).json()
  const me = await (await call(page, '/users/me')).json()
  const friends = await (await call(page, '/friends/')).json()
  if (!friends.some((f) => f.id === aliceUser.id)) {
    await call(page, '/friends/request', 'POST', { to_user_id: aliceUser.id })
    const incoming = await (await call(alice, '/friends/requests')).json()
    const req = incoming.find((r) => r.from.id === me.id)
    if (req) expect((await call(alice, `/friends/${req.link_id}/accept`, 'POST')).ok()).toBeTruthy()
  }
  const group = await (await call(page, '/groups/', 'POST', { name: `Группа читателей ${suffix}` })).json()
  expect((await call(page, `/groups/${group.id}/members`, 'POST', { user_id: aliceUser.id })).status()).toBe(201)
  const sample = { title: 'Проверка контура', description: 'Тест', criteria: 'Тест', workspace: 'demo-a', model: 'mock/fast' }
  expect((await call(page, '/projects/', 'POST', { ...sample, workspace: '/tmp' })).status()).toBe(400)
  expect((await call(page, '/projects/', 'POST', { ...sample, model: 'example/unknown' })).status()).toBe(400)
  expect((await call(page, '/projects/', 'POST', { ...sample, path: 'outside' })).status()).toBe(422)
  const title = `Демо проект ${suffix}`
  const a = await projectForm(page, title, 'demo-a', group.id)
  const b = await projectForm(page, `Второй проект ${suffix}`, 'demo-b')
  const c = (await (await call(page, '/projects/', 'POST', sample)).json()).id
  await page.goto(a)
  await page.getByRole('button', { name: 'Редактировать проект' }).click()
  await page.getByLabel('Критерии готовности').fill('Локальные проверки, демонстрация и журнал')
  await page.getByRole('button', { name: 'Сохранить проект' }).click()
  await expect(page.getByText('Локальные проверки, демонстрация и журнал', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Запустить', exact: true }).click()
  await expect(page.getByLabel('Управление запуском').getByText('В работе')).toBeVisible()
  const start = { action: 'start', expected_job_id: null }
  expect((await call(page, `${b}/actions`, 'POST', { ...start, session_id: 'ses_external' })).status()).toBe(422)
  expect((await call(page, `/projects/${c}/actions`, 'POST', start)).status()).toBe(409)
  expect((await call(page, `${b}/actions`, 'POST', start)).ok()).toBeTruthy()
  await expect.poll(async () => (await (await call(page, b)).json()).job?.status).toBe('running')
  expect((await (await call(page, a)).json()).job.status).toBe('running')
  await page.getByRole('button', { name: 'Пауза', exact: true }).click()
  await expect(page.getByLabel('Управление запуском').getByText('На паузе')).toBeVisible()
  const paused = (await (await call(page, a)).json()).job
  await page.reload()
  await page.getByRole('button', { name: 'Продолжить', exact: true }).click()
  await expect(page.getByLabel('Управление запуском').getByText('Выполнен')).toBeVisible({ timeout: 12000 })
  const completed = await (await call(page, a)).json()
  expect(completed.job).toMatchObject({ session_id: paused.session_id, provider_session_id: paused.provider_session_id, progress: 100 })
  expect(completed.history).toHaveLength(2)
  expect((await call(page, a, 'PUT', { ...sample, model: 'mock/standard', group_id: group.id })).status()).toBe(409)
  await expect(page.getByTestId('project-job')).toHaveCount(2)
  await page.getByRole('button', { name: 'Открыть демонстрацию' }).click()
  await expect(page.getByTestId('project-demo')).toContainText('имитация результата')
  if (process.env.LMS_SCREENSHOTS === '1') await page.screenshot({ path: '../.tmp/artifacts/project.png' })

  await alice.goto(a)
  await expect(alice.getByText(/Только чтение/)).toBeVisible()
  await expect(alice.getByRole('button', { name: 'Новый запуск' })).toHaveCount(0)
  expect((await call(alice, `${a}/actions`, 'POST', start)).status()).toBe(403)
  expect((await call(alice, a, 'PUT', sample)).status()).toBe(403)
  expect((await call(alice, b)).status()).toBe(404)
  await alice.close()

  await page.goto(`/projects/${c}`)
  await page.getByRole('button', { name: 'Запустить', exact: true }).click()
  await page.getByRole('button', { name: 'Отменить запуск' }).click()
  await expect(page.getByLabel('Управление запуском').getByText('Отменён')).toBeVisible()
})

test('нельзя одновременно отправить отчёт родителю и добавить ему подзадачу', async ({ page }) => {
  await login(page)
  await assertMock(page)
  const res = await call(page, '/tasks/', 'POST', {
    title: `Атомарность плана ${suffix}`, description: 'Локальный тест', task_type: 'simple',
    visibility: 'personal', deadline: '2028-01-12T14:30',
  }, true)
  expect(res.status()).toBe(201)
  const id = (await res.json()).id
  const parent = `/tasks/${id}`
  expect((await call(page, `${parent}/approve`, 'POST', { task_id: id, agreed: true })).ok()).toBeTruthy()
  const result = await Promise.all([
    call(page, `${parent}/subtasks`, 'POST', { subtasks: [{ title: 'Подзадача', description: 'Локальный тест' }] }),
    call(page, `${parent}/submit`, 'POST', { report_text: 'Учебная сдача' }, true),
  ])
  expect(result.filter((answer) => answer.status() === 201)).toHaveLength(1)
  const state = await (await call(page, parent)).json()
  expect(state.subtasks_count + state.submissions_count).toBe(1)
  expect(state.is_locked).toBe(state.submissions_count > 0)
})
