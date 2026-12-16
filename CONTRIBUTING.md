# Участие в разработке Semester League

Спасибо за интерес! Проект развивается маленькой командой друзей; правила ниже
держат его работоспособным и одинаковым для всех, включая владельца.

## Быстрый старт

```bash
cp backend/.env.example backend/.env   # впишите OPENROUTER_API_KEY и SECRET_KEY
docker compose up --build
```

- Frontend: http://localhost:3000, backend: http://localhost:8000
- Тестовые аккаунты сида: `testuser`/`testpass123`, `alice`/`alicepass`, `bob`/`bobpass` (только локально)
- Подробная архитектура и бизнес-правила: [PLAYBOOK.md](PLAYBOOK.md)

## Ветви и коммиты

- Работаем ветками от `main`: `feature/<коротко>`, `fix/<коротко>`, `docs/<коротко>`, `chore/<коротко>`
- Прямые push в `main` запрещены после однократной настройки branch protection владельцем (чек-лист «Настройки GitHub» ниже; пока она не включена, правило обязательное по договорённости, но технически не принудительное), все изменения — через pull request
- Коммиты в стиле Conventional Commits, атомарные, по-русски или по-английски:

  ```
  feat(tasks): история изменений задачи с диффом полей
  fix(bets): пари не разрешается по сдачам до его принятия
  test(security): регрессия prompt-bypass через прямой API
  docs(playbook): правила версий промптов
  ```

- Миграции Alembic: новая миграция всегда поверх текущей head, без правки уже
  применённых миграций. База пользователя при этом не пересоздаётся:
  `docker compose down` без `-v`, файл `backend/data/app.db` не трогаем вручную.

## Pull request

1. Опишите, что и зачем (шаблон PR в `.github/pull_request_template.md` сам подставится).
2. Прогоните затронутые проверки — CI обязателен, но CI сервера не знает ваших сценариев.
3. Если менялось документированное поведение: обновите подходящий раздел **PLAYBOOK.md** точечно (не переписывая файл целиком) и добавьте запись в **WORKLOG.md**.
4. Минимум одно одобрение владельца (`CODEOWNERS`). Автор не мержит свой PR сам.

## Проверка перед PR

Локально поднимаем стек и гоняем тесты **последовательно** (общая тестовая БД,
лимит бесплатного LLM; параллельные сьюты вредят):

```bash
docker compose up --build -d
cd frontend
npx playwright test tests/task_revisions.spec.js --workers=1
npx playwright test tests/wave4_social.spec.js --workers=1
npx playwright test tests/security_wave4.spec.js --workers=1
npx playwright test tests/task_redesign.spec.js --workers=1
```

Полный список сьютов — в `frontend/tests/`. Для изменений авторизации, доступов,
загрузок файлов и экономики обязательно прогнать `security_wave4` и при необходимости
добавить свой сценарий злоумышленника.

CI (`.github/workflows/ci.yml`) проверяет: компиляцию Python, сборку фронтенда
и smoke-запуск Docker Compose. CD (`.github/workflows/cd.yml`) публикует образы
в GHCR при push в `main`; деплой на сервер запускается вручную из вкладки Actions
после настройки secrets `DEPLOY_HOST`, `DEPLOY_USER`, `DEPLOY_SSH_KEY`, `DEPLOY_PATH`.

## Никогда не коммитьте

- `backend/.env` и любые секреты (ключи только через переменные окружения/CI secrets)
- `backend/data/` — базу и загруженные пользователями файлы
- `frontend/node_modules/`, `dist/`, `test-results/`, `playwright-report/`
- Дампы базы, скриншоты с токенами, личные данные участников

`.gitignore` и `.dockerignore` это обеспечивают; если сомневаетесь — проверьте
`git status` перед коммитом.

## Настройки GitHub (один раз владельцем)

Файлы `.github/` задают автоматику, но часть правил включается в интерфейсе
репозитория `MeAndNoOneElse/my_lms` (**Settings**):

1. **Branches → Add rule** для `main`: Require a pull request before merging,
   Require approvals (1) и **Require review from Code Owners**, Require status checks
   (точные имена джобов CI: `Backend — синтаксис и зависимости`, `Frontend — сборка`,
   `Docker — сборка и smoke-проверка`), Require branch to be up to date before merging.
2. **General**: включить Auto-delete head branches после merge.
3. **Security**: включить Dependabot alerts и Dependabot security updates,
   Secret scanning / push protection, Private vulnerability reporting.
4. **Actions**: разрешить workflows, для CD деплоя создать Environment `production`
   с **required reviewers** (иначе environment — только подпись), secrets `DEPLOY_*`
   (см. комментарии в `.github/workflows/cd.yml`).
5. **Packages (GHCR)**: образы `my_lms-backend`/`my_lms-frontend` после первой
   публикации сделать публичными **или** завести fine-grained PAT с правом
   `read:packages`, положить его в секрет `GHCR_READ_TOKEN` — деплой-скрипт сам
   выполнит `docker login` на сервере перед pull (и `git pull --ff-only`, если в
   `DEPLOY_PATH` лежит checkout репозитория).

## Код-стиль

- Python: существующий стиль проекта, 4 пробела, типы там, где они уже есть; без новых тяжёлых зависимостей без обсуждения
- Frontend: React без TypeScript, классы Tailwind; иконки из `lucide-react`
- Тексты интерфейса — русский; терминология: внешняя единица за задачу — **рейтинг**, не «баллы»
- Все LLM-вызовы — только `nvidia/nemotron-3.5-super-vl:free`, все типы промптов версионированы (см. PLAYBOOK, раздел про промпты)

## Уязвимости

См. [SECURITY.md](SECURITY.md) — не публикуйте эксплойты в открытых issue.
