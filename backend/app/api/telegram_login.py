"""Local Telegram QR authentication via outbound polling."""
import asyncio
import hashlib
import hmac
import logging
import re
import secrets
import time
from datetime import UTC, datetime

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel
from sqlalchemy import BigInteger, Column, ForeignKey, Index, Integer, String, select
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from sqlalchemy.orm import Session

from app.auth_deps import get_current_user
from app.config import settings
from app.core.security import create_access_token
from app.database import Base, SessionLocal, begin_serialized_write, get_db
from app.models import User
from app.telegram_digest import DigestPreferences, TelegramDigest, due_local_time, render


logger = logging.getLogger(__name__)
TTL_SECONDS = 120
RETAIN_SECONDS = 600
RATE_WINDOW_SECONDS = 60
STARTS_PER_IP = 12
STARTS_PER_USER = 5
STARTS_TOTAL = 90
CONFIRM_ATTEMPTS = 5
ACTIVE = ("pending", "started", "confirmed")
NONCE = r"[A-Za-z0-9_-]{43}"
BOT_USERNAME = r"[A-Za-z][A-Za-z0-9_]{4,31}"
BOT_TOKEN = r"[1-9][0-9]*:[A-Za-z0-9_-]{20,100}"
DIGEST_INTERVAL_SECONDS = 30


class TelegramLink(Base):
    __tablename__ = "telegram_links"

    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    telegram_id = Column(BigInteger, nullable=False, unique=True)
    binding_id = Column(String(43), nullable=False, unique=True)


class TelegramLoginChallenge(Base):
    __tablename__ = "telegram_login_challenges"
    __table_args__ = (
        Index("ix_telegram_login_challenges_created_at", "created_at"),
        Index("ix_telegram_login_challenges_expires_at", "expires_at"),
        Index("ix_telegram_login_challenges_telegram_state", "telegram_id", "state"),
    )

    id = Column(String(64), primary_key=True)
    browser_digest = Column(String(64), nullable=False)
    code_digest = Column(String(64), nullable=False)
    source_digest = Column(String(64), nullable=False)
    purpose = Column(String(5), nullable=False)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=True)
    telegram_id = Column(BigInteger, nullable=True)
    binding_id = Column(String(43), nullable=True)
    state = Column(String(10), nullable=False)
    attempts = Column(Integer, nullable=False)
    last_update_id = Column(BigInteger, nullable=True)
    created_at = Column(Integer, nullable=False)
    expires_at = Column(Integer, nullable=False)


class BrowserProof(BaseModel):
    challenge: str
    browser_secret: str


def _no_store(response: Response):
    response.headers["Cache-Control"] = "no-store"


router = APIRouter(
    prefix="/auth/telegram", tags=["telegram-auth"], dependencies=[Depends(_no_store)],
)


def _bot_config():
    if not getattr(settings, "TELEGRAM_LOGIN_ENABLED", False):
        return None
    if len(settings.SECRET_KEY) < 32:
        return None
    token = getattr(settings, "TELEGRAM_BOT_TOKEN", "")
    username = getattr(settings, "TELEGRAM_BOT_USERNAME", "")
    if not re.fullmatch(BOT_TOKEN, token) or not re.fullmatch(BOT_USERNAME, username):
        return None
    return token, username


def _require_enabled():
    config = _bot_config()
    if not config:
        raise HTTPException(503, "Вход через Telegram недоступен.")
    return config[1]


def _now():
    return int(time.time())


def _digest(value: str):
    return hashlib.sha256(value.encode()).hexdigest()


def _keyed_digest(value: str):
    return hmac.digest(settings.SECRET_KEY.encode(), value.encode(), "sha256").hex()


def _code_digest(challenge_id: str, code: str):
    return _keyed_digest(f"telegram-code:{challenge_id}:{code}")


def prune(db: Session):
    db.query(TelegramLoginChallenge).filter(
        TelegramLoginChallenge.expires_at <= _now() - RETAIN_SECONDS,
    ).delete()
    db.commit()


async def cleanup():
    while True:
        await asyncio.sleep(60)
        try:
            with SessionLocal() as db:
                prune(db)
        except SQLAlchemyError:
            logger.warning("Telegram challenge cleanup temporarily unavailable")


def _start(db: Session, request: Request, purpose: str, user_id: int | None = None):
    username = _require_enabled()
    begin_serialized_write(db)
    now = _now()
    rows = db.query(TelegramLoginChallenge)
    rows.filter(TelegramLoginChallenge.expires_at <= now - RETAIN_SECONDS).delete()
    recent = rows.filter(TelegramLoginChallenge.created_at > now - RATE_WINDOW_SECONDS)
    source = _keyed_digest(f"telegram-source:{request.client.host if request.client else 'unknown'}")
    if recent.count() >= STARTS_TOTAL or recent.filter_by(source_digest=source).count() >= STARTS_PER_IP:
        raise HTTPException(429, "Слишком много запросов. Повторите через минуту.")

    if user_id is not None:
        if db.get(TelegramLink, user_id):
            raise HTTPException(409, "Сначала отвяжите текущий аккаунт Telegram.")
        if recent.filter_by(purpose="link", user_id=user_id).count() >= STARTS_PER_USER:
            raise HTTPException(429, "Слишком много запросов. Повторите через минуту.")
        rows.filter_by(purpose="link", user_id=user_id).filter(
            TelegramLoginChallenge.state.in_(ACTIVE),
        ).update({"state": "rejected"})

    challenge, browser_secret = secrets.token_urlsafe(32), secrets.token_urlsafe(32)
    challenge_id = _digest(challenge)
    code = f"{secrets.randbelow(1_000_000):06d}"
    db.add(TelegramLoginChallenge(
        id=challenge_id, browser_digest=_digest(browser_secret),
        code_digest=_code_digest(challenge_id, code), source_digest=source,
        purpose=purpose, user_id=user_id, state="pending", attempts=0,
        created_at=now, expires_at=now + TTL_SECONDS,
    ))
    db.commit()
    return {
        "challenge": challenge,
        "browser_secret": browser_secret,
        "deep_link": f"https://t.me/{username}?start={challenge}",
        "code": code,
        "expires_in": TTL_SECONDS,
    }


def _poll(db: Session, proof: BrowserProof, purpose: str, user_id: int | None = None):
    _require_enabled()
    unavailable = {"state": "unavailable"}
    if not re.fullmatch(NONCE, proof.challenge) or not re.fullmatch(NONCE, proof.browser_secret):
        return unavailable

    # Polls are read-only until the bot has confirmed. Lock the row for the
    # final exchange, then repeat the checks against its current state.
    challenge_id = _digest(proof.challenge)
    browser_digest = _digest(proof.browser_secret)
    filters = (
        TelegramLoginChallenge.id == challenge_id,
        TelegramLoginChallenge.purpose == purpose,
        TelegramLoginChallenge.browser_digest == browser_digest,
    )
    if purpose == "link":
        filters += (TelegramLoginChallenge.user_id == user_id,)
    query = select(TelegramLoginChallenge).where(*filters)
    row = db.scalar(query)
    if not row:
        return unavailable
    if row.state in ACTIVE and row.expires_at <= _now():
        return {"state": "expired"}
    if row.state != "confirmed":
        return {"state": row.state}

    begin_serialized_write(db)
    row = db.scalar(query.with_for_update().execution_options(populate_existing=True))
    if not row:
        return unavailable
    if row.state != "confirmed":
        return {"state": row.state}
    if row.expires_at <= _now():
        return {"state": "expired"}

    row.state = "used"
    if purpose == "link":
        db.add(TelegramLink(user_id=user_id, telegram_id=row.telegram_id, binding_id=secrets.token_urlsafe(32)))
        try:
            db.commit()
        except IntegrityError:
            db.rollback()
            # A competing link may have won. The conflicting challenge is terminal.
            db.query(TelegramLoginChallenge).filter_by(id=challenge_id, state="confirmed").update(
                {"state": "rejected"},
            )
            db.commit()
            return {"state": "rejected"}
        return {"state": "linked"}

    user = db.scalar(select(User).join(TelegramLink, TelegramLink.user_id == User.id).where(
        TelegramLink.telegram_id == row.telegram_id,
        TelegramLink.binding_id == row.binding_id,
    ))
    if not user:
        row.state = "rejected"
        db.commit()
        return {"state": "rejected"}
    token = create_access_token(data={"sub": user.username})
    db.commit()
    return {"state": "authenticated", "access_token": token, "token_type": "bearer"}


@router.get("/config")
def get_config():
    return {"enabled": _bot_config() is not None}


@router.post("/login/start")
def start_login(request: Request, db: Session = Depends(get_db)):
    return _start(db, request, "login")


@router.post("/login/poll")
def poll_login(proof: BrowserProof, db: Session = Depends(get_db)):
    return _poll(db, proof, "login")


@router.get("/link")
def get_link(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    return {**get_config(), "linked": db.get(TelegramLink, user.id) is not None}


def _digest_settings(link, preferences):
    if link and preferences and preferences.binding_id == link.binding_id:
        values = DigestPreferences.model_validate(preferences, from_attributes=True)
    else:
        values = DigestPreferences()
    return {**values.model_dump(), "available": _bot_config() is not None, "linked": link is not None}


@router.get("/digest")
def get_digest(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    return _digest_settings(db.get(TelegramLink, user.id), db.get(TelegramDigest, user.id))


@router.put("/digest")
def update_digest(
    payload: DigestPreferences,
    user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    begin_serialized_write(db)
    link = db.get(TelegramLink, user.id, with_for_update=True)
    if not link:
        raise HTTPException(409, "Сначала привяжите Telegram по QR-коду.")
    if payload.enabled and _bot_config() is None:
        raise HTTPException(503, "Telegram-бот недоступен.")
    preferences = db.get(TelegramDigest, user.id, with_for_update=True)
    if preferences is None:
        preferences = TelegramDigest(user_id=user.id)
        db.add(preferences)
    preferences.binding_id = link.binding_id
    for key, value in payload.model_dump().items():
        setattr(preferences, key, value)
    result = _digest_settings(link, preferences)
    db.commit()
    return result


@router.post("/link/start")
def start_link(request: Request, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    return _start(db, request, "link", user.id)


@router.post("/link/poll")
def poll_link(proof: BrowserProof, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    return _poll(db, proof, "link", user.id)


@router.delete("/link", status_code=204)
def revoke_link(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    begin_serialized_write(db)
    db.query(TelegramLoginChallenge).filter_by(purpose="link", user_id=user.id).filter(
        TelegramLoginChallenge.state.in_(ACTIVE),
    ).update({"state": "rejected"})
    db.query(TelegramLink).filter_by(user_id=user.id).delete()
    db.query(TelegramDigest).filter_by(user_id=user.id).update({
        "binding_id": None, **DigestPreferences().model_dump(),
    })
    db.commit()


def _begin_telegram(db: Session, telegram_id: int, update_id: int, nonce: str):
    row = db.get(TelegramLoginChallenge, _digest(nonce), with_for_update=True)
    if not row or row.expires_at <= _now():
        return None
    if row.state != "pending":
        return None
    link = db.scalar(select(TelegramLink).where(TelegramLink.telegram_id == telegram_id))
    if row.purpose == "login" and not link:
        if row.last_update_id is not None:
            return None
        row.last_update_id = update_id
        return "Этот аккаунт Telegram не привязан. Сначала привяжите его в настройках LMS."
    if row.purpose == "link" and link:
        if row.last_update_id is not None:
            return None
        row.last_update_id = update_id
        return "Этот аккаунт Telegram уже привязан в LMS."

    # In a private chat /confirm always refers to the last accepted /start.
    db.query(TelegramLoginChallenge).filter_by(telegram_id=telegram_id, state="started").update(
        {"state": "rejected"},
    )
    row.telegram_id = telegram_id
    row.binding_id = link.binding_id if link else None
    row.last_update_id = update_id
    row.state = "started"
    action = "вход в LMS" if row.purpose == "login" else "привязку Telegram к аккаунту LMS"
    return (
        f"Вы подтверждаете {action}. Если вы сами начали этот запрос, отправьте "
        "/confirm КОД, заменив КОД шестью цифрами с экрана LMS. "
        "Используйте код только со своего экрана и никому его не пересылайте."
    )


def _confirm_telegram(db: Session, telegram_id: int, update_id: int, code: str):
    row = db.scalar(select(TelegramLoginChallenge).where(
        TelegramLoginChallenge.telegram_id == telegram_id,
        TelegramLoginChallenge.state == "started",
        TelegramLoginChallenge.expires_at > _now(),
        TelegramLoginChallenge.last_update_id < update_id,
    ).with_for_update())
    if not row:
        return None
    row.last_update_id = update_id
    if not hmac.compare_digest(row.code_digest, _code_digest(row.id, code)):
        row.attempts += 1
        if row.attempts >= CONFIRM_ATTEMPTS:
            row.state = "rejected"
            return "Слишком много неверных кодов. Создайте новый запрос в LMS."
        return "Неверный код. Введите шесть цифр с экрана LMS."
    row.state = "confirmed"
    return "Подтверждено. Вернитесь на экран LMS, где вы начали запрос."


def handle_update(update: dict):
    """Apply one Bot API update. This is not reachable over the LMS HTTP API."""
    update_id = update.get("update_id")
    message = update.get("message")
    if type(update_id) is not int or not isinstance(message, dict):
        return None
    chat, sender, text = message.get("chat"), message.get("from"), message.get("text")
    if not isinstance(chat, dict) or not isinstance(sender, dict) or not isinstance(text, str):
        return None
    telegram_id = sender.get("id")
    if (
        chat.get("type") != "private" or sender.get("is_bot") is not False
        or type(telegram_id) is not int or not 0 < telegram_id < 2**52
        or chat.get("id") != telegram_id
    ):
        return None
    start = re.fullmatch(rf"/start ({NONCE})", text.strip())
    confirm = re.fullmatch(r"/confirm ([0-9]{6})", text.strip())
    if not start and not confirm:
        return None

    with SessionLocal() as db:
        begin_serialized_write(db)
        if start:
            reply = _begin_telegram(db, telegram_id, update_id, start[1])
        else:
            reply = _confirm_telegram(db, telegram_id, update_id, confirm[1])
        db.commit()
    return (telegram_id, reply) if reply else None


class BotAPIError(Exception):
    def __init__(self, retry_after: int = 0, status: int | None = None):
        self.retry_after = retry_after
        self.status = status


async def _bot_call(transport, token, method, data):
    # Use the transport directly: httpx.AsyncClient's request logger would
    # include the bot credential, which Telegram requires in the URL path.
    request = httpx.Request("POST", f"https://api.telegram.org/bot{token}/{method}", json=data)
    async with asyncio.timeout(30):
        response = await transport.handle_async_request(request)
        try:
            await response.aread()
            body = response.json()
        finally:
            await response.aclose()
    if response.status_code == 200 and isinstance(body, dict) and body.get("ok") is True:
        return body["result"]
    if response.status_code == 429 and isinstance(body, dict):
        parameters = body.get("parameters")
        retry_after = parameters.get("retry_after") if isinstance(parameters, dict) else None
        if type(retry_after) is int and retry_after > 0:
            raise BotAPIError(retry_after, 429)
    raise BotAPIError(status=response.status_code)


def _due_digests():
    now = datetime.now(UTC)
    with SessionLocal() as db:
        preferences = db.scalars(
            select(TelegramDigest).join(
                TelegramLink, (TelegramLink.user_id == TelegramDigest.user_id)
                & (TelegramLink.binding_id == TelegramDigest.binding_id),
            ).join(User, User.id == TelegramDigest.user_id)
            .where(TelegramDigest.enabled.is_(True), User.is_active.is_(True))
            .order_by(TelegramDigest.user_id)
        )
        return [
            (row.user_id, row.binding_id) for row in preferences if due_local_time(row, now)
        ]


def _claim_digest(user_id, binding_id):
    with SessionLocal() as db:
        begin_serialized_write(db)
        link = db.get(TelegramLink, user_id, with_for_update=True)
        if not link or link.binding_id != binding_id:
            return None
        preferences = db.get(TelegramDigest, user_id, with_for_update=True)
        if not preferences or not preferences.enabled or preferences.binding_id != binding_id:
            return None
        if not db.scalar(select(User.is_active).where(User.id == user_id)):
            return None
        now = datetime.now(UTC)
        local = due_local_time(preferences, now)
        if local is None:
            return None
        text = render(db, user_id, local)
        chat_id = link.telegram_id
        # Persist the daily claim before calling Telegram. A timeout may mean
        # Telegram received the message, so an ambiguous send is never retried.
        preferences.last_digest_day = local.date()
        if text:
            preferences.last_attempt_at = int(now.timestamp())
        db.commit()
        return (chat_id, text) if text else None


async def _send_due_digests(bot_call):
    for user_id, binding_id in await asyncio.to_thread(_due_digests):
        delivery = await asyncio.to_thread(_claim_digest, user_id, binding_id)
        if not delivery:
            continue
        chat_id, text = delivery
        try:
            await bot_call("sendMessage", {
                "chat_id": chat_id,
                "text": text,
                "protect_content": True,
                "link_preview_options": {"is_disabled": True},
            })
        except BotAPIError as exc:
            logger.warning("Telegram digest delivery failed")
            if exc.status == 429:
                return exc.retry_after
        except (httpx.HTTPError, TimeoutError, ValueError, KeyError):
            logger.warning("Telegram digest delivery failed")
    return 0


async def serve():
    """Run one poller for a dedicated bot; the app cancels it on shutdown."""
    config = _bot_config()
    if config is None:
        if getattr(settings, "TELEGRAM_LOGIN_ENABLED", False):
            logger.warning("Telegram login is disabled: invalid bot settings")
        return
    token, username = config
    offset = None
    verified = False
    delay = 1
    next_digest_check = 0
    async with httpx.AsyncHTTPTransport(trust_env=False) as transport:
        from app.api import study_chat

        async def bot_call(method, payload):
            return await _bot_call(transport, token, method, payload)

        while True:
            try:
                if not verified:
                    bot = await _bot_call(transport, token, "getMe", {})
                    if not isinstance(bot, dict) or str(bot.get("username", "")).lower() != username.lower():
                        logger.warning("Telegram login bot username does not match the configured bot")
                        return
                    verified = True
                data = {"timeout": 20, "limit": 30, "allowed_updates": ["message"]}
                if offset is not None:
                    data["offset"] = offset
                updates = await _bot_call(transport, token, "getUpdates", data)
                if not isinstance(updates, list):
                    raise BotAPIError()
                if not updates:
                    # The empty batch acknowledges the offset. Telegram can
                    # randomize the next update ID after a week of inactivity.
                    offset = None
                for update in updates:
                    if not isinstance(update, dict) or type(update.get("update_id")) is not int:
                        continue
                    reply = await asyncio.to_thread(handle_update, update)
                    await study_chat.ingest_bot_update(update, bot_call)
                    offset = update["update_id"] + 1
                    if reply:
                        telegram_id, text = reply
                        await _bot_call(transport, token, "sendMessage", {"chat_id": telegram_id, "text": text})
                if time.monotonic() >= next_digest_check:
                    retry_after = 0
                    try:
                        retry_after = await _send_due_digests(bot_call)
                    except SQLAlchemyError:
                        logger.warning("Telegram digest temporarily unavailable")
                    next_digest_check = time.monotonic() + max(DIGEST_INTERVAL_SECONDS, retry_after)
                delay = 1
            except (BotAPIError, httpx.HTTPError, TimeoutError, ValueError, KeyError, SQLAlchemyError) as exc:
                logger.warning("Telegram login poller failed; retrying")
                await asyncio.sleep(max(delay, exc.retry_after if isinstance(exc, BotAPIError) else 0))
                delay = min(delay * 2, 60)
