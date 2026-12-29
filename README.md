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
  групповые и командные, ручные подзадачи и декомпозиция LLM, зависимости,
  прогресс, история изменений
- Проекты: отдельный экран локального исполнения без отчёта и рейтинга.
  Очередь, пауза, продолжение сессии, отмена, проверки и демонстрация.
  [Контур OpenCode и права](PLAYBOOK.md#проекты-локальный-runner)
- Сезоны с голосованием всех участников, зал славы сезонов, календарь по объёму D
- Друзья (поиск по id, заявки, уровни доступа) и группы
- Рейтинг, степени достижений, стрики, личная аналитика
- Магазин: рейтинг → монеты, коробки, предметы, редкие реальные валюты
- Еженедельные квесты, пари на монетах между двумя участниками
- Версии промптов LLM с голосованием электората и выбором версии в задаче
- Уведомления со ссылками, логи LLM, страница «Инфо»
- Отдельный локальный трекер ПК и Firefox, временный допуск к конкретному видео,
  добровольная синхронизация в «Активность ПК» и опциональный вход по QR через Telegram.
  [Запуск и ограничения](PLAYBOOK.md#локальный-трекер-и-telegram-qr)
- [База знаний по предметам](PLAYBOOK.md#учебные-материалы-и-интеграции):
  лекции, конспекты и лабораторные с вложениями и уровнями доступа.
- [Учебные чаты и ИТМО](PLAYBOOK.md#учебные-материалы-и-интеграции):
  локальная сводка из выбранного Telegram-чата, личный импорт расписания и оценок ИТМО.
- [Моя неделя и календарь](PLAYBOOK.md#моя-неделя-и-календарь): пары, дедлайны,
  `.ics` и отзывная подписка. В настройках — [вход через Google и отдельное
  чтение Google Календаря](PLAYBOOK.md#google-вход-и-чтение-календаря), Telegram-дайджест.
- [Черновики, повторение и CI](PLAYBOOK.md#черновики-повторение-и-ci):
  создание задачи из сводки, личные учебные карточки и проверка CI по ссылке в сдаче.

Подробные правила — в [PLAYBOOK.md](PLAYBOOK.md). Журнал работ — [WORKLOG.md](WORKLOG.md).
Участие в разработке: [CONTRIBUTING.md](CONTRIBUTING.md). Безопасность: [SECURITY.md](SECURITY.md).

## Изолированная демонстрация и тесты

В корне проекта (Python и Node.js; существующие локальные зависимости можно использовать повторно):

```bash
python3 -m venv .tmp/venv
.tmp/venv/bin/pip install -r backend/requirements.txt
(cd frontend && npm ci)
bash scripts/demo-backend.sh                    # терминал 1: 127.0.0.1:18080
```

Во втором терминале:

```bash
cd frontend
LMS_API_TARGET=http://127.0.0.1:18080 npm run dev -- --port 13000
```

Откройте **http://127.0.0.1:13000** (`testuser` / `testpass123`).
В «Проектах» создайте проект в песочнице A или B, запустите, поставьте на паузу,
нажмите «Продолжить», затем «Открыть демонстрацию». Mock не запускает OpenCode,
не читает `backend/.env` и не трогает `backend/data`. База демонстрации —
`.tmp/demo-local/demo.db`; скрипт принимает отдельное имя тестовой папки и порт.

Из корня:

```bash
PYTHONPATH=backend .tmp/venv/bin/python -m unittest discover -s backend/tests -v
cd frontend
npm run build
LMS_TEST_URL=http://127.0.0.1:13000 LMS_SCREENSHOTS=1 npm run test:projects
LMS_TEST_URL=http://127.0.0.1:13000 npm run test:calendar
```

Снимки сохраняются в `.tmp/artifacts/`. При отсутствии браузера используйте
локальную установку из `frontend`:
`PLAYWRIGHT_BROWSERS_PATH="$PWD/.playwright-browsers" npx playwright install chromium`
и ту же переменную при тестах.

Дополнительные браузерные регрессии запускайте **последовательно** и только против
изолированной тестовой БД. Некоторые старые наборы требуют отдельной конфигурации LLM:

```bash
LMS_TEST_URL=http://127.0.0.1:13000 npx playwright test tests/task_revisions.spec.js tests/tasks_pagination.spec.js --workers=1
```

CI на GitHub проверяет синтаксис бэкенда, сборку фронтенда и smoke-запуск
Docker Compose (без LLM-ключа).

Отдельная проверка с настоящим SDK без вызова модели и условия живого
запуска: [разовый Bubblewrap-контур](PLAYBOOK.md#разовая-проверка-на-linux-x86-64-готовый-bubblewrap-launcher).

## Лицензия

Файл лицензии пока не добавлен — до его появления все права сохраняются за владельцем.
