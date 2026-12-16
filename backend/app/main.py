from fastapi import FastAPI, Depends
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy.orm import Session

from app.database import engine, Base, get_db
from app.config import settings
from app.api import auth, users, tasks, submissions, rating, shop, achievements, profile, logs, exchange, subjects, seasons, notifications, friends, groups, quests, bets, prompts
from app.seeds import seed_database

app = FastAPI(title="Semester League LMS", version="1.0.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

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


@app.on_event("startup")
def on_startup():
    # Применяем миграции Alembic до create_all/seed: существующая БД
    # при этом не пересоздаётся, а только доводится до актуальной схемы.
    try:
        from alembic import config as alembic_config
        from alembic import command as alembic_command
        cfg = alembic_config.Config("alembic.ini")
        alembic_command.upgrade(cfg, "head")
    except Exception as e:  # pragma: no cover - не роняем приложение из-за миграций
        import logging
        logging.getLogger(__name__).warning(f"Alembic upgrade skipped: {e}")
    Base.metadata.create_all(bind=engine)
    db = next(get_db())
    try:
        seed_database(db)
    finally:
        db.close()


@app.get("/")
def root():
    return {"message": "Semester League LMS API", "status": "ok"}


@app.get("/health")
def health():
    return {"status": "healthy"}
