import asyncio
from contextlib import suppress

from fastapi import FastAPI
from sqlalchemy import inspect
from pathlib import Path

from app.database import engine, Base, SessionLocal
from app.api import auth, users, tasks, submissions, rating, shop, achievements, profile, logs, exchange, subjects, seasons, notifications, friends, groups, quests, bets, prompts, projects
from app.api import activity, google_calendar, itmo, knowledge, study_chat, telegram_login, weekly
from app.project_runner import policy, serve
from app.seeds import seed_database

app = FastAPI(title="Semester League LMS", version="1.0.0")

app.include_router(auth.router)
app.include_router(users.router)
app.include_router(tasks.router)
app.include_router(submissions.router)
app.include_router(rating.router)
app.include_router(shop.router)
app.include_router(achievements.router)
app.include_router(profile.router)
app.include_router(logs.router)
app.include_router(exchange.router)
app.include_router(subjects.router)
app.include_router(seasons.router)
app.include_router(notifications.router)
app.include_router(friends.router)
app.include_router(groups.router)
app.include_router(quests.router)
app.include_router(bets.router)
app.include_router(prompts.router)
app.include_router(projects.router)
app.include_router(activity.router)
app.include_router(telegram_login.router)
app.include_router(knowledge.router)
app.include_router(study_chat.router)
app.include_router(itmo.router)
app.include_router(google_calendar.router)
app.include_router(weekly.router)
weekly.protect_access_logs()


@app.on_event("startup")
async def on_startup():
    # Применяем миграции Alembic до create_all/seed: существующая БД
    # при этом не пересоздаётся, а только доводится до актуальной схемы.
    from alembic import config as alembic_config
    from alembic import command as alembic_command
    cfg = alembic_config.Config(str(Path(__file__).resolve().parents[1] / "alembic.ini"))
    with engine.connect() as connection:
        if engine.dialect.name == "sqlite":
            connection.exec_driver_sql("BEGIN IMMEDIATE")
        else:
            connection.begin()
        cfg.attributes["connection"] = connection
        if not inspect(connection).get_table_names():
            # Атомарно создаём и помечаем актуальную схему (без старых ALTER).
            Base.metadata.create_all(bind=connection)
            alembic_command.stamp(cfg, "head")
        else:
            alembic_command.upgrade(cfg, "head")
        connection.commit()
    with SessionLocal() as db:
        seed_database(db)
        telegram_login.prune(db)
    policy()  # fail closed before serving an invalid local runner configuration
    app.state.project_worker = asyncio.create_task(serve())
    app.state.telegram_worker = asyncio.create_task(telegram_login.serve())
    app.state.telegram_cleanup = asyncio.create_task(telegram_login.cleanup())
    app.state.google_calendar_worker = asyncio.create_task(google_calendar.serve())


@app.on_event("shutdown")
async def stop_runner():
    workers = (app.state.project_worker, app.state.telegram_worker, app.state.telegram_cleanup,
               app.state.google_calendar_worker)
    for worker in workers:
        worker.cancel()
    for worker in workers:
        with suppress(asyncio.CancelledError):
            await worker


@app.get("/")
def root():
    return {"message": "Semester League LMS API", "status": "ok"}


@app.get("/health")
def health():
    return {"status": "healthy"}
