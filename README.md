# Semester League — LMS-соревнование для друзей

[![CI](https://github.com/MeAndNoOneElse/my_lms/actions/workflows/ci.yml/badge.svg)](https://github.com/MeAndNoOneElse/my_lms/actions/workflows/ci.yml)

Учебная LMS-платформа для небольшой группы друзей: участники соревнуются
в решении задач, отчёты проверяет LLM (Nemotron 3.5 Super VL через OpenRouter),
рейтинг идёт по сезонам («семестрам»). Вокруг — магазин и коробки, реальные
валюты, стрики, друзья с уровнями доступа, группы и командные задачи,
живые ревью, пари и еженедельные квесты.

## Быстрый старт

Требуется Docker с Docker Compose.

```bash
cp backend/.env.example backend/.env   # впишите OPENROUTER_API_KEY и SECRET_KEY
docker compose up --build
```

- Frontend: http://localhost:3000
- Backend: http://localhost:8000 (`/` и `/health` — служебные ответы)

При первом запуске база создаётся автоматически, миграции Alembic применяются
при старте бэкенда, сиды создают сезон, справочники и магазин. Тестовые
пользователи (`testuser` / `testpass123`, `alice` / `alicepass`, `bob` / `bobpass`)
создаются **только** при `SEED_DEMO_USERS=true` (в локальном `.env.example` он включён;
известные пароли на сервере недопустимы). На сервере: `SEED_DEMO_USERS=false` и
bootstrap-владелец через `SEED_ADMIN_USERNAME` / `SEED_ADMIN_PASSWORD` с сильным паролем.

База (`backend/data/app.db`) и загруженные файлы лежат в bind-mount
`./backend/data` и **не коммитятся в Git**. Никогда не удаляйте их при
пересборке: `docker compose down` без `-v` безопасен, `down -v` здесь не нужен.

## Стек

- Backend: Python + FastAPI, JWT, SQLAlchemy, SQLite, Alembic
- Frontend: React + Vite
- LLM: `nvidia/nemotron-3.5-super-vl:free` через OpenRouter
- Контейнеры: Docker Compose (backend `:8000`, frontend `:3000`)

## Что умеет сегодня

- Задачи: обычные, простые (без LLM), с защитой и **живой проверкой** (макс. 200),
  групповые и командные с декомпозицией LLM на подзадачи, история изменений задач
- Сезоны с голосованием всех участников, зал славы сезонов, календарь по объёму D
- Друзья (поиск по id, заявки, уровни доступа) и группы
- Рейтинг, степени достижений, стрики, личная аналитика
- Магазин: рейтинг → монеты, коробки, предметы, редкие реальные валюты
- Еженедельные квесты, пари на монетах между двумя участниками
- Версии промптов LLM с голосованием электората и выбором версии в задаче
- Уведомления со ссылками, логи LLM, страница «Инфо»

Подробные правила — в [PLAYBOOK.md](PLAYBOOK.md). Журнал работ — [WORKLOG.md](WORKLOG.md).
Участие в разработке: [CONTRIBUTING.md](CONTRIBUTING.md). Безопасность: [SECURITY.md](SECURITY.md).

## Тесты

Браузерные регрессии лежат в `frontend/tests/` и запускаются **последовательно**
(общая БД и лимит бесплатного LLM):

```bash
cd frontend
npx playwright test tests/task_revisions.spec.js --workers=1
npx playwright test tests/wave4_social.spec.js --workers=1
npx playwright test tests/security_wave4.spec.js --workers=1
```

CI на GitHub проверяет синтаксис бэкенда, сборку фронтенда и smoke-запуск
Docker Compose (без LLM-ключа).

## Лицензия

Файл лицензии пока не добавлен — до его появления все права сохраняются за владельцем.
