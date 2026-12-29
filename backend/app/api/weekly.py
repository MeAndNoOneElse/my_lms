"""Private weekly agenda and explicit calendar export."""
import logging
import re
from collections import Counter
from datetime import UTC, datetime, timedelta
from hashlib import sha256
from io import StringIO
from secrets import token_urlsafe

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import AwareDatetime
from sqlalchemy import Column, DDL, ForeignKey, Integer, String, event, or_, select
from sqlalchemy.orm import Session

from app.api.itmo import lock_writes, read_snapshot, require_active_user
from app.api.study_chat import StudyChat, StudyChatMessage
from app.database import Base, get_db
from app.models import GroupMember, Notification, Task, User

router = APIRouter(prefix="/week", tags=["study-week"])
PRIVATE = {"Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer"}
REVIEWS = ("check_done", "check_failed", "defense_ready")


class CalendarFeed(Base):
    __tablename__ = "calendar_feeds"

    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    digest = Column(String(64), nullable=False, unique=True)


event.listen(CalendarFeed.__table__, "after_create", DDL("""
    CREATE TRIGGER IF NOT EXISTS calendar_feeds_cleanup_owner AFTER DELETE ON users
    BEGIN
        DELETE FROM calendar_feeds WHERE user_id = OLD.id;
    END
""").execute_if(dialect="sqlite"))


class SensitiveAccessPaths(logging.Filter):
    def filter(self, record):
        args = record.args
        if isinstance(args, tuple) and len(args) == 5:
            path = str(args[2]).split("?", 1)[0]
            return not path.startswith(("/week/feed/", "/api/week/feed/")) and path not in {
                "/google/callback", "/api/google/callback",
            }
        return True


def protect_access_logs():
    logger = logging.getLogger("uvicorn.access")
    if not any(isinstance(item, SensitiveAccessPaths) for item in logger.filters):
        logger.addFilter(SensitiveAccessPaths())


def _utc(value):
    return value.astimezone(UTC) if value.tzinfo else value.replace(tzinfo=UTC)


def calendar_events(db, owner, start, end):
    # Own tasks and current groups, not the personal tasks of friends.
    uid = owner.id
    groups = select(GroupMember.group_id).where(GroupMember.user_id == uid)
    tasks = db.execute(
        select(Task.id, Task.title, Task.deadline).where(
            or_(Task.author_id == uid, Task.group_id.in_(groups)),
            Task.deadline >= start.replace(tzinfo=None), Task.deadline < end.replace(tzinfo=None),
        ).order_by(Task.deadline, Task.id)
    ).all()
    events = [
        {"id": f"task-{tid}", "title": title, "starts_at": _utc(deadline), "source": "task", "link": f"/tasks/{tid}"}
        for tid, title, deadline in tasks
    ]
    snapshot = read_snapshot(db, owner, section="schedule")["schedule"]
    if snapshot:
        for item in snapshot["items"]:
            begins = datetime.fromisoformat(item["starts_at"])
            if not start <= begins < end:
                continue
            end_time = item.get("ends_at")
            identity = f'{item["subject"]}\n{_utc(begins).isoformat()}\n{item.get("location") or ""}'
            events.append({
                "id": "lesson-" + sha256(identity.encode("utf-8")).hexdigest()[:24],
                "title": item["subject"], "starts_at": begins,
                "ends_at": datetime.fromisoformat(end_time) if end_time else None,
                "source": "itmo", "location": item.get("location"),
            })
    return sorted({item["id"]: item for item in events}.values(), key=lambda item: item["starts_at"])


@router.get("")
def week(
    response: Response, start: AwareDatetime, end: AwareDatetime,
    user: User = Depends(require_active_user), db: Session = Depends(get_db),
):
    if not 2000 <= start.year <= 2100 or not 2000 <= end.year <= 2100 or not timedelta() < end - start <= timedelta(days=8):
        raise HTTPException(422, "Выберите период не длиннее недели.")
    start, end = _utc(start), _utc(end)
    response.headers.update(PRIVATE)
    # Exports can use offsets or unqualified wall times. Prefilter a widened
    # date range, then apply the precise UTC interval; no text/author is read.
    chat_changes = Counter()
    dated = db.execute(select(StudyChat.id, StudyChat.title, StudyChatMessage.sent_at).join(
        StudyChatMessage, StudyChat.id == StudyChatMessage.chat_id,
    ).where(
        StudyChat.user_id == user.id,
        StudyChatMessage.sent_at >= (start - timedelta(days=1)).date().isoformat(),
        StudyChatMessage.sent_at < (end + timedelta(days=2)).date().isoformat(),
    ).execution_options(yield_per=200))
    for cid, title, sent in dated:
        try:
            if start <= _utc(datetime.fromisoformat(sent)) < end:
                chat_changes[(cid, title)] += 1
        except (ValueError, OverflowError):
            continue
    reviews = db.execute(
        select(Notification.id, Notification.title, Notification.created_at, Notification.link)
        .where(Notification.user_id == user.id, Notification.type.in_(REVIEWS),
               Notification.created_at >= start.replace(tzinfo=None),
               Notification.created_at < end.replace(tzinfo=None))
        .order_by(Notification.created_at.desc(), Notification.id.desc()).limit(20)
    ).all()
    return {
        "events": calendar_events(db, user, start, end),
        "chats": [{"id": cid, "title": title, "count": count}
                  for (cid, title), count in chat_changes.most_common(20)],
        "reviews": [{"id": nid, "title": title, "at": _utc(at),
                     "link": link if link and link.startswith(("/submission/", "/tasks/", "/defense/")) else None}
                    for nid, title, at, link in reviews],
    }


def _escape(value):
    return (value.replace("\\", "\\\\").replace("\r\n", "\n").replace("\r", "\n")
            .replace("\n", "\\n").replace(";", "\\;").replace(",", "\\,"))


def _fold(value):
    # RFC 5545: 75 octets, never split a UTF-8 code point; continuation includes the space.
    parts, current, size = [], [], 0
    for char in value:
        width = len(char.encode("utf-8"))
        if size + width > 75:
            parts.append("".join(current))
            current, size = [" "], 1
        current.append(char)
        size += width
    return "\r\n".join([*parts, "".join(current)])


def render_ics(events, now):
    def stamp(value):
        return _utc(value).strftime("%Y%m%dT%H%M%SZ")

    output = StringIO()
    def line(value):
        output.write(_fold(value) + "\r\n")
    for heading in ("BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Semester League//Study plan//RU", "CALSCALE:GREGORIAN"):
        line(heading)
    for item in events:
        line("BEGIN:VEVENT")
        line(f'UID:{item["id"]}@semester-league')
        line(f"DTSTAMP:{stamp(now)}")
        line(f'DTSTART:{stamp(item["starts_at"])}')
        if item.get("ends_at"):
            line(f'DTEND:{stamp(item["ends_at"])}')
        line(f'SUMMARY:{_escape(item["title"])}')
        if item.get("location"):
            line(f'LOCATION:{_escape(item["location"])}')
        line("END:VEVENT")
    line("END:VCALENDAR")
    return output.getvalue()


@router.get("/calendar.ics")
def calendar_download(user: User = Depends(require_active_user), db: Session = Depends(get_db)):
    return _calendar(db, user, attachment=True)


def _calendar(db, owner, *, attachment=False):
    now = datetime.now(UTC)
    events = calendar_events(db, owner, now, now + timedelta(days=90))
    headers = dict(PRIVATE)
    if attachment:
        headers["Content-Disposition"] = 'attachment; filename="semester-league.ics"'
    return Response(render_ics(events, now), media_type="text/calendar", headers=headers)


@router.get("/subscription")
def subscription_status(response: Response, user: User = Depends(require_active_user), db: Session = Depends(get_db)):
    response.headers.update(PRIVATE)
    return {"active": db.get(CalendarFeed, user.id) is not None}


@router.post("/subscription")
def rotate_subscription(response: Response, user: User = Depends(require_active_user), db: Session = Depends(get_db)):
    # The request authentication dependency has already read in this session.
    lock_writes(db, user)
    token = token_urlsafe(32)
    digest = sha256(token.encode("ascii")).hexdigest()
    record = db.get(CalendarFeed, user.id)
    if record:
        record.digest = digest
    else:
        db.add(CalendarFeed(user_id=user.id, digest=digest))
    db.commit()
    response.headers.update(PRIVATE)
    return {"path": f"/api/week/feed/{token}.ics"}


@router.delete("/subscription", status_code=204)
def revoke_subscription(user: User = Depends(require_active_user), db: Session = Depends(get_db)):
    lock_writes(db, user)
    record = db.get(CalendarFeed, user.id)
    if record:
        db.delete(record)
        db.commit()
    return Response(status_code=204, headers=PRIVATE)


@router.get("/feed/{token}.ics", include_in_schema=False)
def calendar_feed(token: str, db: Session = Depends(get_db)):
    if re.fullmatch(r"[A-Za-z0-9_-]{43}", token):
        digest = sha256(token.encode("ascii")).hexdigest()
        owner = db.scalar(select(User).join(CalendarFeed, User.id == CalendarFeed.user_id).where(
            CalendarFeed.digest == digest, User.is_active.is_(True),
        ))
        if owner is not None:
            return _calendar(db, owner)
    raise HTTPException(404, "Подписка недоступна.", headers=PRIVATE)
