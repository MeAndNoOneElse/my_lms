"""Optional Google identity and a separate, owner-only Calendar grant."""
import asyncio
import base64
import hashlib
import logging
import re
import secrets
import time
from datetime import date, datetime, timedelta, timezone
from types import SimpleNamespace
from typing import Literal
from urllib.parse import quote, urlencode, urlsplit
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import httpx
from cryptography.fernet import Fernet, InvalidToken
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.responses import RedirectResponse
from jose import JWTError, jwt
from jose.exceptions import JWKError
from pydantic import BaseModel, Field
from sqlalchemy import DDL, JSON, Boolean, Column, ForeignKey, Integer, String, Text, delete, event, or_, select, update
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from sqlalchemy.orm import Session

from app.auth_deps import get_current_user
from app.config import settings
from app.core.security import create_access_token
from app.database import Base, SessionLocal, begin_serialized_write, get_db
from app.models import User

router = APIRouter(prefix="/google", tags=["google"])
logger = logging.getLogger(__name__)

AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth"
TOKEN_URL = "https://oauth2.googleapis.com/token"
JWKS_URL = "https://www.googleapis.com/oauth2/v3/certs"
CALENDAR_API = "https://www.googleapis.com/calendar/v3"
CALENDAR_LIST_URL = f"{CALENDAR_API}/users/me/calendarList"
CALENDAR_SCOPE = "https://www.googleapis.com/auth/calendar.events.readonly"
CALENDAR_LIST_SCOPE = "https://www.googleapis.com/auth/calendar.calendarlist.readonly"
IDENTITY_SCOPE = "openid email"
CALLBACK_PATH = "/api/google/callback"
FRONTEND_CALLBACK_PATH = "/google/oauth/callback"
FLOW_TTL = 600
SYNC_INTERVAL = 30 * 60
RETRY_INTERVAL = 5 * 60
OPERATION_TTL = 5 * 60
PAGE_LIMIT = 10
PROOF = r"^[A-Za-z0-9_-]{43}$"
PROVIDER_VALUE = r"^[!-~]{1,8192}$"
Purpose = Literal["login", "link", "calendar"]


class GoogleLink(Base):
    __tablename__ = "google_oauth_links"

    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    google_sub = Column(String(255), unique=True, nullable=False)
    calendar_token = Column(Text, nullable=True)
    calendar_expires_at = Column(Integer, nullable=True)
    calendar_refresh_token = Column(Text, nullable=True)
    calendar_id = Column(String(1024), nullable=True)
    calendar_events = Column(JSON, nullable=True)
    last_synced_at = Column(Integer, nullable=True)
    sync_after = Column(Integer, nullable=True, index=True)
    sync_error = Column(String(200), nullable=True)
    calendar_operation = Column(String(43), nullable=True)
    operation_deadline = Column(Integer, nullable=True)


class GoogleFlow(Base):
    __tablename__ = "google_oauth_flows"

    state_hash = Column(String(64), primary_key=True)
    browser_hash = Column(String(64), nullable=False)
    purpose = Column(String(8), nullable=False)
    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), index=True, nullable=True)
    verifier = Column(String(43), nullable=False)
    nonce = Column(String(43), nullable=False)
    expires_at = Column(Integer, index=True, nullable=False)
    claimed = Column(Boolean, nullable=False, default=False)


# SQLite deployments do not enforce database-wide foreign keys for legacy
# LMS tables. Clean up these grants explicitly before a removed ID can recur.
event.listen(GoogleFlow.__table__, "after_create", DDL("""
    CREATE TRIGGER IF NOT EXISTS google_oauth_cleanup_owner AFTER DELETE ON users
    BEGIN
        DELETE FROM google_oauth_flows WHERE user_id = OLD.id;
        DELETE FROM google_oauth_links WHERE user_id = OLD.id;
    END
""").execute_if(dialect="sqlite"))


class FinishRequest(BaseModel):
    state: str = Field(pattern=PROOF, min_length=43, max_length=43)
    browser_secret: str = Field(pattern=PROOF, min_length=43, max_length=43)
    code: str | None = Field(default=None, pattern=PROVIDER_VALUE, max_length=8192)
    cancelled: bool = False


def _now():
    return int(time.time())


def _digest(value):
    return hashlib.sha256(value.encode("ascii")).hexdigest()


def _configured():
    if not (settings.GOOGLE_OAUTH_ENABLED and settings.GOOGLE_OAUTH_CLIENT_ID and settings.GOOGLE_OAUTH_CLIENT_SECRET):
        return False
    uri = settings.GOOGLE_OAUTH_REDIRECT_URI
    if not uri or not uri.isascii() or any(char.isspace() for char in uri) or "\\" in uri:
        return False
    try:
        parsed = urlsplit(uri)
        host = parsed.hostname
        parsed.port  # Reject an invalid configured port.
    except ValueError:
        return False
    secure = parsed.scheme == "https" or (
        parsed.scheme == "http" and host in {"localhost", "127.0.0.1", "::1"}
    )
    return bool(secure and host and parsed.username is None and parsed.path == CALLBACK_PATH
                and "?" not in uri and "#" not in uri)


def _calendar_cipher():
    if not _configured() or not settings.GOOGLE_CALENDAR_TOKEN_KEY:
        return None
    try:
        key = settings.GOOGLE_CALENDAR_TOKEN_KEY.encode("ascii")
        return Fernet(key)
    except ValueError:
        return None


def _require_enabled(purpose):
    if not _configured():
        raise HTTPException(503, "Вход через Google отключён")
    if purpose == "calendar" and _calendar_cipher() is None:
        raise HTTPException(503, "Google Календарь отключён")


def _private(response: Response):
    response.headers["Cache-Control"] = "no-store"
    response.headers["Referrer-Policy"] = "no-referrer"


def _owner_write(db, user_id):
    begin_serialized_write(db)
    if db.scalar(select(User.id).where(User.id == user_id, User.is_active.is_(True)).with_for_update()) is None:
        raise HTTPException(401, "Пользователь не найден")


def _active_user(user: User = Depends(get_current_user)):
    if not user.is_active:
        raise HTTPException(401, "Войдите в LMS и начните заново")
    return user


def _calendar_state(link):
    if link is None or link.calendar_expires_at is None:
        return "disconnected"
    if not link.calendar_refresh_token:
        return "reauth_required"
    return "connected"


def _start(db: Session, purpose: Purpose, user_id: int | None = None):
    _require_enabled(purpose)
    login_hint = None
    if user_id is not None:
        _owner_write(db, user_id)
        link = db.get(GoogleLink, user_id)
        if purpose == "link" and link is not None:
            raise HTTPException(409, "Аккаунт Google уже связан")
        if purpose == "calendar" and link is None:
            raise HTTPException(409, "Сначала свяжите аккаунт Google")
        if purpose == "calendar":
            login_hint = link.google_sub

    state, browser_secret, verifier, nonce = (secrets.token_urlsafe(32) for _ in range(4))
    now = _now()
    db.execute(delete(GoogleFlow).where(GoogleFlow.expires_at <= now))
    db.add(GoogleFlow(
        state_hash=_digest(state), browser_hash=_digest(browser_secret),
        verifier=verifier, nonce=nonce, purpose=purpose, user_id=user_id,
        expires_at=now + FLOW_TTL,
    ))
    db.commit()

    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode("ascii")).digest()).rstrip(b"=").decode("ascii")
    params = {
        "client_id": settings.GOOGLE_OAUTH_CLIENT_ID,
        "redirect_uri": settings.GOOGLE_OAUTH_REDIRECT_URI,
        "response_type": "code",
        "scope": f"{IDENTITY_SCOPE} {CALENDAR_LIST_SCOPE} {CALENDAR_SCOPE}" if purpose == "calendar" else IDENTITY_SCOPE,
        "access_type": "offline" if purpose == "calendar" else "online",
        "include_granted_scopes": "false",
        "prompt": "consent select_account" if purpose == "calendar" else "select_account",
        "state": state,
        "nonce": nonce,
        "code_challenge": challenge,
        "code_challenge_method": "S256",
    }
    if login_hint:
        params["login_hint"] = login_hint
    return {
        "authorization_url": f"{AUTHORIZE_URL}?{urlencode(params)}",
        "state": state,
        "browser_secret": browser_secret,
    }


def _google_client():
    return httpx.Client(timeout=8, follow_redirects=False, trust_env=False)


def _json(response):
    try:
        response.raise_for_status()
        data = response.json()
    except (httpx.HTTPError, ValueError):
        raise HTTPException(502, "Google временно не отвечает") from None
    if not isinstance(data, dict):
        raise HTTPException(502, "Некорректный ответ Google")
    return data


def _subject(identity_token, access_token, jwks, nonce):
    if not isinstance(identity_token, str) or len(identity_token) > 8192:
        raise HTTPException(502, "Google не подтвердил личность")
    try:
        kid = jwt.get_unverified_header(identity_token).get("kid")
        keys = jwks.get("keys")
        if not isinstance(kid, str) or not isinstance(keys, list):
            raise JWTError()
        key = next((key for key in keys if isinstance(key, dict) and key.get("kid") == kid
                    and key.get("kty") == "RSA" and key.get("use") in {None, "sig"}
                    and key.get("alg") in {None, "RS256"}), None)
        if key is None:
            raise JWTError()
        claims = jwt.decode(
            identity_token, key, algorithms=["RS256"], access_token=access_token,
            issuer=("https://accounts.google.com", "accounts.google.com"),
            audience=settings.GOOGLE_OAUTH_CLIENT_ID,
            options={"require_exp": True, "require_iat": True, "require_iss": True,
                     "require_aud": True, "require_sub": True, "leeway": 0},
        )
        client_id = settings.GOOGLE_OAUTH_CLIENT_ID
        audience, authorized_party = claims["aud"], claims.get("azp")
        multiple_audiences = isinstance(audience, list) and len(audience) > 1
        if (authorized_party is not None or multiple_audiences) and authorized_party != client_id:
            raise JWTError()
        subject = claims["sub"]
        if (not subject or len(subject) > 255 or not subject.isascii() or claims.get("nonce") != nonce
                or type(claims["exp"]) is not int or claims["exp"] <= time.time()
                or type(claims["iat"]) is not int or claims["iat"] > time.time() + 60
                or claims.get("email_verified") is not True
                or not isinstance(claims.get("email"), str) or not claims["email"].strip()):
            raise JWTError()
    except (JWTError, JWKError, TypeError, ValueError, OverflowError):
        raise HTTPException(502, "Google не подтвердил личность") from None
    return subject


def _exchange(code, verifier, nonce):
    try:
        with _google_client() as client:
            response = client.post(TOKEN_URL, data={
                "code": code,
                "code_verifier": verifier,
                "client_id": settings.GOOGLE_OAUTH_CLIENT_ID,
                "client_secret": settings.GOOGLE_OAUTH_CLIENT_SECRET,
                "redirect_uri": settings.GOOGLE_OAUTH_REDIRECT_URI,
                "grant_type": "authorization_code",
            })
            if response.status_code == 400:
                raise HTTPException(400, "Код Google недействителен или истёк; начните заново")
            tokens = _json(response)
            jwks = _json(client.get(JWKS_URL))
    except httpx.HTTPError:
        raise HTTPException(502, "Google временно не отвечает") from None
    access_token = tokens.get("access_token")
    if not isinstance(access_token, str) or not re.fullmatch(PROVIDER_VALUE, access_token):
        raise HTTPException(502, "Некорректный ответ Google")
    subject = _subject(tokens.get("id_token"), access_token, jwks, nonce)
    return subject, tokens


def _claim(db, request, purpose, user_id):
    state_hash = _digest(request.state)
    claimed = db.execute(update(GoogleFlow).where(
        GoogleFlow.state_hash == state_hash,
        GoogleFlow.browser_hash == _digest(request.browser_secret),
        GoogleFlow.purpose == purpose,
        GoogleFlow.user_id == user_id,
        GoogleFlow.expires_at > _now(),
        GoogleFlow.claimed.is_(False),
    ).values(claimed=True))
    if not claimed.rowcount:
        raise HTTPException(400, "Запрос Google истёк или не был начат в этой вкладке")
    flow = db.get(GoogleFlow, state_hash)
    verifier, nonce = flow.verifier, flow.nonce
    db.commit()
    return state_hash, verifier, nonce


def _consume(db, state_hash, user_id):
    if user_id is not None:
        _owner_write(db, user_id)
    removed = db.execute(delete(GoogleFlow).where(
        GoogleFlow.state_hash == state_hash, GoogleFlow.expires_at > _now(),
    ))
    if not removed.rowcount:
        raise HTTPException(400, "Запрос Google отменён или истёк")


def _token_value(value):
    return isinstance(value, str) and re.fullmatch(PROVIDER_VALUE, value)


def _validate_calendar_scope(tokens, *, required):
    scope = tokens.get("scope")
    if scope is None and not required:
        return
    calendar_scopes = {CALENDAR_SCOPE, CALENDAR_LIST_SCOPE}
    allowed_scopes = {"openid", "email", "https://www.googleapis.com/auth/userinfo.email"} | calendar_scopes
    scopes = set(scope.split()) if isinstance(scope, str) else set()
    if not calendar_scopes <= scopes or scopes - allowed_scopes:
        raise HTTPException(403, "Не выдано отдельное разрешение на чтение Google Календаря")


def _encrypt_token(token):
    return _calendar_cipher().encrypt(token.encode("ascii")).decode("ascii")


def _store_access(link, tokens):
    expiry = tokens.get("expires_in")
    token_type = tokens.get("token_type")
    if (not _token_value(tokens.get("access_token")) or type(expiry) is not int or expiry <= 0
            or not isinstance(token_type, str) or token_type.lower() != "bearer"):
        raise HTTPException(502, "Некорректный ответ Google")
    link.calendar_token = _encrypt_token(tokens["access_token"])
    link.calendar_expires_at = _now() + min(expiry, 3600)


def _store_calendar(link, tokens):
    _validate_calendar_scope(tokens, required=True)
    if not _token_value(tokens.get("refresh_token")):
        raise HTTPException(409, "Google не выдал доступ для обновления. Проверьте разрешения в аккаунте Google и подключите календарь заново")
    _store_access(link, tokens)
    link.calendar_refresh_token = _encrypt_token(tokens["refresh_token"])
    link.calendar_operation = link.operation_deadline = None
    link.sync_error = None
    link.sync_after = _now() if link.calendar_id else None


def _finish(db, request, purpose, user_id=None):
    _require_enabled(purpose)
    state_hash, verifier, nonce = _claim(db, request, purpose, user_id)
    if request.cancelled or not request.code:
        _consume(db, state_hash, user_id)
        db.commit()
        raise HTTPException(400, "Подтверждение Google отменено")
    subject, tokens = _exchange(request.code, verifier, nonce)
    _consume(db, state_hash, user_id)
    if purpose == "login":
        username = db.scalar(select(User.username).join(GoogleLink).where(
            GoogleLink.google_sub == subject, User.is_active.is_(True),
        ))
        if username is None:
            raise HTTPException(403, "Войдите в LMS обычным способом и свяжите аккаунт Google в настройках")
        db.commit()
        return {"access_token": create_access_token(data={"sub": username})}

    link = db.get(GoogleLink, user_id)
    if purpose == "link":
        if link is not None:
            raise HTTPException(409, "Аккаунт Google уже связан")
        db.add(GoogleLink(user_id=user_id, google_sub=subject))
        try:
            db.commit()
        except IntegrityError:
            db.rollback()
            raise HTTPException(409, "Этот аккаунт Google уже связан с LMS") from None
        return {"linked": True}

    if link is None or link.google_sub != subject:
        raise HTTPException(409, "Выберите тот же аккаунт Google, который связан с LMS")
    _store_calendar(link, tokens)
    db.commit()
    return {"calendar": "connected"}


@router.get("/config", dependencies=[Depends(_private)])
def configuration():
    return {"enabled": _configured()}


@router.get("/callback", include_in_schema=False)
def callback(request: Request):
    _require_enabled("login")
    query = request.query_params
    state, code = query.get("state", ""), query.get("code", "")
    params = {}
    if re.fullmatch(PROOF, state):
        params["state"] = state
        if query.get("error") or not re.fullmatch(PROVIDER_VALUE, code):
            params["cancelled"] = "true"
        else:
            params["code"] = code
    return RedirectResponse(
        f"{FRONTEND_CALLBACK_PATH}#{urlencode(params)}", status_code=303,
        headers={"Cache-Control": "no-store", "Referrer-Policy": "no-referrer"},
    )


@router.post("/login/start", dependencies=[Depends(_private)])
def login_start(db: Session = Depends(get_db)):
    return _start(db, "login")


@router.post("/login/finish", dependencies=[Depends(_private)])
def login_finish(request: FinishRequest, db: Session = Depends(get_db)):
    return _finish(db, request, "login")


@router.get("/status", dependencies=[Depends(_private)])
def status(user: User = Depends(_active_user), db: Session = Depends(get_db)):
    link = db.get(GoogleLink, user.id)
    return {
        "enabled": _configured(), "linked": link is not None,
        "calendar_enabled": _calendar_cipher() is not None, "calendar": _calendar_state(link),
        "calendar_id": link.calendar_id if link else None,
        "last_synced_at": _timestamp(link.last_synced_at) if link else None,
        "sync_error": link.sync_error if link else None,
    }


@router.post("/link/start", dependencies=[Depends(_private)])
def link_start(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    return _start(db, "link", user.id)


@router.post("/link/finish", dependencies=[Depends(_private)])
def link_finish(request: FinishRequest, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    return _finish(db, request, "link", user.id)


@router.delete("/link", dependencies=[Depends(_private)], status_code=204)
def unlink(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    _owner_write(db, user.id)
    db.execute(delete(GoogleFlow).where(GoogleFlow.user_id == user.id))
    db.execute(delete(GoogleLink).where(GoogleLink.user_id == user.id))
    db.commit()


@router.post("/calendar/start", dependencies=[Depends(_private)])
def calendar_start(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    return _start(db, "calendar", user.id)


@router.post("/calendar/finish", dependencies=[Depends(_private)])
def calendar_finish(request: FinishRequest, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    return _finish(db, request, "calendar", user.id)


@router.delete("/calendar", dependencies=[Depends(_private)], status_code=204)
def disconnect_calendar(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    _owner_write(db, user.id)
    db.execute(delete(GoogleFlow).where(GoogleFlow.user_id == user.id, GoogleFlow.purpose == "calendar"))
    link = db.get(GoogleLink, user.id)
    if link is not None:
        _clear_calendar(link)
    db.commit()


def _reauth_required():
    return HTTPException(409, "Подключите Google Календарь повторно")


class GrantLost(Exception):
    pass


class CalendarUnavailable(Exception):
    pass


class CalendarTooLarge(HTTPException):
    def __init__(self):
        super().__init__(422, "Слишком много записей в Google Календаре; выберите менее загруженный календарь")


def _timestamp(value):
    return datetime.fromtimestamp(value, timezone.utc).isoformat() if value is not None else None


def _clear_calendar(link, *, revoked=False):
    link.calendar_token = link.calendar_refresh_token = None
    link.calendar_expires_at = 0 if revoked else None
    link.calendar_id = link.calendar_events = link.last_synced_at = None
    link.sync_after = link.sync_error = link.calendar_operation = link.operation_deadline = None


def _decrypt_token(token):
    try:
        value = _calendar_cipher().decrypt(token.encode("ascii")).decode("ascii")
    except (InvalidToken, ValueError, AttributeError):
        raise GrantLost() from None
    if not _token_value(value):
        raise GrantLost()
    return value


def _refresh(client, grant):
    grant.check()
    response = client.post(TOKEN_URL, data={
        "client_id": settings.GOOGLE_OAUTH_CLIENT_ID,
        "client_secret": settings.GOOGLE_OAUTH_CLIENT_SECRET,
        "grant_type": "refresh_token",
        "refresh_token": _decrypt_token(grant.calendar_refresh_token),
    })
    if response.status_code == 400:
        try:
            error = response.json()
        except ValueError:
            error = None
        if isinstance(error, dict) and error.get("error") == "invalid_grant":
            raise GrantLost()
    tokens = _json(response)
    try:
        _validate_calendar_scope(tokens, required=False)
    except HTTPException:
        raise GrantLost() from None
    refresh = tokens.get("refresh_token")
    if refresh is not None and not _token_value(refresh):
        raise HTTPException(502, "Некорректный ответ Google")
    _store_access(grant, tokens)
    if refresh is not None:
        grant.calendar_refresh_token = _encrypt_token(refresh)
    return tokens["access_token"]


def _calendar_get(client, grant, url, params):
    if not grant.calendar_token or grant.calendar_expires_at <= _now() + 30:
        access = _refresh(client, grant)
    else:
        access = _decrypt_token(grant.calendar_token)
    grant.check()
    response = client.get(url, params=params, headers={"Authorization": f"Bearer {access}"})
    if response.status_code == 401:
        access = _refresh(client, grant)
        grant.check()
        response = client.get(url, params=params, headers={"Authorization": f"Bearer {access}"})
    if response.status_code == 401:
        raise GrantLost()
    if response.status_code == 403:
        try:
            body = response.json()
            details = body["error"]["errors"]
            reasons = {item["reason"] for item in details}
        except (ValueError, KeyError, TypeError):
            reasons = set()
        if "insufficientPermissions" in reasons or "insufficient_scope" in response.headers.get("WWW-Authenticate", ""):
            raise GrantLost()
        if "forbidden" in reasons and url != CALENDAR_LIST_URL:
            raise CalendarUnavailable()
    if response.status_code in {404, 410} and url != CALENDAR_LIST_URL:
        raise CalendarUnavailable()
    return _json(response)


def _pages(client, grant, url, params):
    token = None
    seen = set()
    for _ in range(PAGE_LIMIT):
        data = _calendar_get(client, grant, url, {**params, **({"pageToken": token} if token else {})})
        items = data.get("items", [])
        if not isinstance(items, list):
            raise HTTPException(502, "Некорректный ответ Google Календаря")
        yield from items
        token = data.get("nextPageToken")
        if not token:
            return
        if not _token_value(token) or token in seen:
            raise HTTPException(502, "Некорректный ответ Google Календаря")
        seen.add(token)
    raise CalendarTooLarge()


def _calendar_list(client, grant):
    calendars = {}
    for item in _pages(client, grant, CALENDAR_LIST_URL, {
        "minAccessRole": "reader", "showDeleted": "false", "maxResults": 250,
        "fields": "nextPageToken,items(id,summary,summaryOverride,timeZone,primary,deleted)",
    }):
        if not isinstance(item, dict):
            raise HTTPException(502, "Некорректный ответ Google Календаря")
        if item.get("deleted"):
            continue
        calendar_id = item.get("id")
        if not _token_value(calendar_id) or len(calendar_id) > 1024 or calendar_id in {".", ".."}:
            raise HTTPException(502, "Некорректный ответ Google Календаря")
        title = item.get("summaryOverride") or item.get("summary")
        zone = item.get("timeZone")
        calendars[calendar_id] = {
            "id": calendar_id, "title": title[:1000] if isinstance(title, str) and title else "Без названия",
            "time_zone": zone[:100] if isinstance(zone, str) else None,
            "primary": item.get("primary") is True,
        }
    return sorted(calendars.values(), key=lambda calendar: (not calendar["primary"], calendar["title"]))


def _public_event(item):
    if isinstance(item, dict) and item.get("status") == "cancelled":
        return None
    try:
        event_id, title = item["id"], item.get("summary")
        if not isinstance(event_id, str) or not event_id or len(event_id) > 1024:
            raise ValueError()
        start, end = item["start"], item["end"]
        all_day = "date" in start
        if all_day:
            begin, finish = date.fromisoformat(start["date"]), date.fromisoformat(end["date"])
        else:
            def timed(value):
                parsed = datetime.fromisoformat(value["dateTime"])
                if parsed.tzinfo is None:
                    parsed = parsed.replace(tzinfo=ZoneInfo(value["timeZone"]))
                return parsed
            begin, finish = timed(start), timed(end)
        invalid = finish <= begin if all_day else finish.astimezone(timezone.utc) < begin.astimezone(timezone.utc)
        if invalid:
            raise ValueError()
    except (AttributeError, TypeError, ValueError, KeyError, OverflowError, ZoneInfoNotFoundError):
        raise HTTPException(502, "Некорректное время события Google Календаря") from None
    return {"id": event_id, "title": title[:1000] if isinstance(title, str) and title else "Без названия",
            "start": begin.isoformat(), "end": finish.isoformat(), "all_day": all_day}


def _sync_events(client, grant):
    now = datetime.fromtimestamp(_now(), timezone.utc)
    url = f"{CALENDAR_API}/calendars/{quote(grant.calendar_id, safe='')}/events"
    by_id = {}
    for item in _pages(client, grant, url, {
        "timeMin": (now - timedelta(days=45)).isoformat(), "timeMax": (now + timedelta(days=90)).isoformat(),
        "singleEvents": "true", "orderBy": "startTime", "showDeleted": "false",
        "maxResults": 250, "fields": "nextPageToken,items(id,summary,start,end,status)",
    }):
        public = _public_event(item)
        if public is not None:
            by_id[public["id"]] = public
    return list(by_id.values())


def _operate(db, user_id, action, selection=None, *, periodic=False):
    _require_enabled("calendar")
    _owner_write(db, user_id)
    link = db.get(GoogleLink, user_id)
    state = _calendar_state(link)
    if periodic and (state != "connected" or not link.sync_after or link.sync_after > _now()):
        db.rollback()
        return
    if state != "connected":
        raise _reauth_required()
    if action == "sync" and not link.calendar_id:
        raise HTTPException(409, "Сначала выберите календарь")
    if link.operation_deadline and link.operation_deadline > _now():
        raise HTTPException(409, "Обновление уже выполняется; попробуйте немного позже")
    operation = secrets.token_urlsafe(32)
    link.calendar_operation, link.operation_deadline = operation, _now() + OPERATION_TTL
    token_fields = ("calendar_token", "calendar_refresh_token", "calendar_expires_at")
    grant = SimpleNamespace(**{field: getattr(link, field) for field in (*token_fields, "calendar_id")})
    db.commit()

    def still_connected():
        # Recheck before each request, including later pages and refreshes.
        # An HTTP request already sent at disconnect cannot be recalled.
        try:
            current = db.scalar(select(GoogleLink.user_id).join(User).where(
                GoogleLink.user_id == user_id, GoogleLink.calendar_operation == operation,
                GoogleLink.operation_deadline > _now(), User.is_active.is_(True),
            ))
        finally:
            db.rollback()
        if current is None:
            raise HTTPException(409, "Подключение изменилось. Повторите запрос")

    grant.check = still_connected
    problem = None
    forgotten = False
    unavailable = False
    result = None
    try:
        with _google_client() as client:
            if action == "sync":
                result = _sync_events(client, grant)
            else:
                result = _calendar_list(client, grant)
                if action == "selection" and not any(item["id"] == selection for item in result):
                    raise HTTPException(404, "Этот календарь недоступен")
    except GrantLost:
        forgotten, problem = True, _reauth_required()
    except CalendarUnavailable:
        unavailable, problem = True, HTTPException(409, "Календарь больше недоступен. Выберите другой календарь")
    except httpx.HTTPError:
        problem = HTTPException(502, "Google Календарь временно не отвечает")
    except HTTPException as error:
        problem = error

    _owner_write(db, user_id)
    link = db.get(GoogleLink, user_id)
    if link is None or link.calendar_operation != operation:
        raise HTTPException(409, "Подключение изменилось. Повторите запрос")
    now = _now()
    link.calendar_operation = link.operation_deadline = None
    for field in token_fields:
        setattr(link, field, getattr(grant, field))
    if forgotten:
        _clear_calendar(link, revoked=True)
        link.sync_error = problem.detail
    elif unavailable:
        link.calendar_id = link.calendar_events = link.last_synced_at = link.sync_after = None
        link.sync_error = problem.detail
    elif problem and action == "sync":
        link.sync_after = now + (86400 if isinstance(problem, CalendarTooLarge) else RETRY_INTERVAL)
        link.sync_error = problem.detail
    elif not problem and action == "selection" and link.calendar_id != selection:
        link.calendar_id, link.sync_after = selection, now
        link.calendar_events = link.last_synced_at = link.sync_error = None
    elif not problem and action == "sync":
        link.calendar_events, link.last_synced_at = result, now
        link.sync_after, link.sync_error = now + SYNC_INTERVAL, None
    db.commit()
    if problem:
        raise problem
    if action == "list":
        return {"calendars": result}
    if action == "sync":
        return {"last_synced_at": _timestamp(now), "event_count": len(result)}


@router.get("/events", dependencies=[Depends(_private)])
def events(user: User = Depends(_active_user), db: Session = Depends(get_db)):
    _require_enabled("calendar")
    link = db.get(GoogleLink, user.id)
    if _calendar_state(link) != "connected":
        raise _reauth_required()
    return {"events": link.calendar_events or [], "has_more": False}


class CalendarSelection(BaseModel):
    calendar_id: str = Field(pattern=PROVIDER_VALUE, max_length=1024)


@router.get("/calendar/list", dependencies=[Depends(_private)])
def list_calendars(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    return _operate(db, user.id, "list")


@router.put("/calendar/selection", dependencies=[Depends(_private)], status_code=204)
def select_calendar(payload: CalendarSelection, user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    _operate(db, user.id, "selection", selection=payload.calendar_id)


@router.post("/calendar/sync", dependencies=[Depends(_private)])
def sync_calendar(user: User = Depends(get_current_user), db: Session = Depends(get_db)):
    return _operate(db, user.id, "sync")


def sync_due():
    if _calendar_cipher() is None:
        return
    with SessionLocal() as db:
        now = _now()
        owners = db.scalars(select(GoogleLink.user_id).join(User).where(
            User.is_active.is_(True),
            GoogleLink.calendar_refresh_token.is_not(None), GoogleLink.calendar_id.is_not(None),
            GoogleLink.sync_after <= now,
            or_(GoogleLink.operation_deadline.is_(None), GoogleLink.operation_deadline <= now),
        ).order_by(GoogleLink.sync_after).limit(20)).all()
    for user_id in owners:
        with SessionLocal() as db:
            try:
                _operate(db, user_id, "sync", periodic=True)
            except HTTPException:
                pass  # UI status is sanitized; provider responses must never be logged.


async def serve():
    while _calendar_cipher() is not None:
        try:
            await asyncio.to_thread(sync_due)
        except SQLAlchemyError:
            logger.warning("Google Calendar sync database unavailable; will retry")
        await asyncio.sleep(60)
