from pydantic import field_validator
from pydantic_settings import BaseSettings


class Settings(BaseSettings):
    OPENROUTER_API_KEY: str = ""
    SECRET_KEY: str = "change-me-secret"
    ALGORITHM: str = "HS256"
    ACCESS_TOKEN_EXPIRE_MINUTES: int = 60
    DATABASE_URL: str = "sqlite:///./data/app.db"
    FILE_STORAGE_PATH: str = "./data/files"
    PROMPT_VERSION: int = 1
    # Сиды: публично известные тестовые учётки создаются ТОЛЬКО при явном true (локальная разработка).
    # На сервере: SEED_DEMO_USERS=false и задать SEED_ADMIN_* сильного владельца.
    SEED_DEMO_USERS: bool = False
    SEED_ADMIN_USERNAME: str = ""
    SEED_ADMIN_PASSWORD: str = ""
    # disabled | mock (no subprocess, no network) | opencode
    PROJECT_RUNNER_MODE: str = "disabled"
    PROJECT_RUNNER_CONFIG: str = ""
    TELEGRAM_LOGIN_ENABLED: bool = False
    TELEGRAM_BOT_TOKEN: str = ""
    TELEGRAM_BOT_USERNAME: str = ""
    GOOGLE_OAUTH_ENABLED: bool = False
    GOOGLE_OAUTH_CLIENT_ID: str = ""
    GOOGLE_OAUTH_CLIENT_SECRET: str = ""
    GOOGLE_OAUTH_REDIRECT_URI: str = ""
    GOOGLE_CALENDAR_TOKEN_KEY: str = ""
    ITMO_OAUTH_CLIENT_ID: str = ""
    ITMO_OAUTH_REDIRECT_URI: str = ""
    ITMO_SCHEDULE_CONTRACT_REF: str = ""
    ITMO_RECORD_BOOK_CONTRACT_REF: str = ""
    STUDY_CHAT_BOT_ENABLED: bool = False
    STUDY_CHAT_OLLAMA_ENABLED: bool = False

    @field_validator("GOOGLE_OAUTH_ENABLED", mode="before")
    @classmethod
    def empty_google_flag_is_disabled(cls, value):
        return False if value == "" else value

    SYSTEM_PROMPT: str = (
        "Ты — опытный ментор и проверяющий в LMS-соревновании «Semester League». "
        "Оцени отчёт участника по задаче и её критериям. Объём (D) НЕ оценивай и НЕ возвращай: "
        "он уже определён при создании задачи. Верни строго JSON: "
        '{{"S_comp": <0-100>, "K_match": <0-1>, "AI": <0-100>, "justification": "<обоснование>"}}.'
        " S_comp — процент полноты выполнения именно того, что требовала задача (0-100). "
        "K_match — доля соответствия отчёта задаче (0-1): если отчёт полностью решает задачу — близко к 1. "
        "AI — процент использования ИИ в отчёте (0-100).\n"
        "ВАЖНЫЕ ПРАВИЛА:\n"
        "1) Отсутствие прикреплённых файлов, кода или ссылки на Git НЕ штрафуй и НЕ считай неполнотой, "
        "если задача этого не требовала. Если в задаче нет требования «приложить файл/код/репозиторий», "
        "полноценного ответа в тексте отчёта достаточно для высокого K_match.\n"
        "2) Проверяй содержание, а не объём текста и не оформление. Короткий отчёт с верными ответами "
        "засчитай полностью.\n"
        "3) Арифметические и учебные примеры проверяй по каждому выражению отдельно: подставь ответы, "
        "учитывай порядок действий (умножение и деление раньше сложения и вычитания, скобки, корни). "
        "Если выражение решено верно (например, 2+2*2=6, а подбор знаков 2+sqrt(2*2)=4 даёт 4) — это "
        "правильный ответ, а не «тривиальная строка». Неверное выражение снижает оценку только за эту часть.\n"
        "4) Если критериев у задачи нет (пустые) — смотри только на описание задачи.\n"
        "5) В justification кратко укажи, что именно проверено по пунктам и где ошибка, если она есть."
    )

    class Config:
        env_file = ".env"


settings = Settings()
