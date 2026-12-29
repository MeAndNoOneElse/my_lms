"""Personal, opt-in Telegram digests built from current LMS access."""
from datetime import UTC, datetime, time, timedelta
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator
from sqlalchemy import Boolean, Column, Date, ForeignKey, Integer, String, or_, select
from sqlalchemy.orm import load_only

from app.api.itmo import ItmoImport
from app.crud import user_can_view_task
from app.database import Base
from app.models import Review, Submission, SubmissionStatus, Task


class DigestPreferences(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    enabled: bool = False
    timezone: str = Field(default="Europe/Moscow", min_length=1, max_length=64)
    send_at: str = Field(default="08:00", pattern=r"^(?:[01][0-9]|2[0-3]):[0-5][0-9]$")
    quiet_start: str | None = Field(default=None, pattern=r"^(?:[01][0-9]|2[0-3]):[0-5][0-9]$")
    quiet_end: str | None = Field(default=None, pattern=r"^(?:[01][0-9]|2[0-3]):[0-5][0-9]$")

    @field_validator("timezone")
    @classmethod
    def valid_timezone(cls, value):
        try:
            ZoneInfo(value)
        except (ValueError, ZoneInfoNotFoundError) as exc:
            raise ValueError("Укажите часовой пояс IANA, например Europe/Moscow.") from exc
        return value

    @model_validator(mode="after")
    def valid_quiet_hours(self):
        if (self.quiet_start is None) != (self.quiet_end is None):
            raise ValueError("Укажите начало и конец тихих часов.")
        if self.quiet_start is not None and self.quiet_start == self.quiet_end:
            raise ValueError("Начало и конец тихих часов должны различаться.")
        return self


class TelegramDigest(Base):
    __tablename__ = "telegram_digests"

    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    binding_id = Column(String(43), nullable=True)
    enabled = Column(Boolean, nullable=False)
    timezone = Column(String(64), nullable=False)
    send_at = Column(String(5), nullable=False)
    quiet_start = Column(String(5), nullable=True)
    quiet_end = Column(String(5), nullable=True)
    last_digest_day = Column(Date, nullable=True)
    last_attempt_at = Column(Integer, nullable=True)


def due_local_time(preferences, now):
    try:
        local = now.astimezone(ZoneInfo(preferences.timezone))
    except ZoneInfoNotFoundError:
        return None
    if preferences.last_digest_day and preferences.last_digest_day >= local.date():
        return None
    if preferences.last_attempt_at is not None:
        last_attempt = datetime.fromtimestamp(preferences.last_attempt_at, local.tzinfo)
        if last_attempt.date() >= local.date():
            return None
    clock = local.strftime("%H:%M")
    send_at = preferences.send_at
    start, end = preferences.quiet_start, preferences.quiet_end
    if start is not None:
        if _in_quiet_hours(clock, start, end):
            return None
        if _in_quiet_hours(send_at, start, end):
            send_at = end
    return local if clock >= send_at else None


def _in_quiet_hours(clock, start, end):
    return start <= clock < end if start < end else clock >= start or clock < end


def _label(value):
    return " ".join(value.split())[:120]


def _deadline_lines(db, user_id, start, end, zone):
    own_submissions = select(Submission.task_id).where(Submission.user_id == user_id)
    done_submissions = own_submissions.where(Submission.status == SubmissionStatus.DONE)
    tasks = db.scalars(
        select(Task).options(load_only(Task.title, Task.deadline, Task.author_id, Task.group_id, Task.visibility))
        .where(
            Task.deadline >= start, Task.deadline < end,
            or_(Task.author_id == user_id, Task.id.in_(own_submissions)),
            Task.id.not_in(done_submissions),
        )
        .order_by(Task.deadline, Task.id)
    )
    return [
        f"{task.deadline.replace(tzinfo=UTC).astimezone(zone):%H:%M} — {_label(task.title)}"
        for task in tasks if user_can_view_task(db, task, user_id)
    ]


def _lesson_lines(db, user_id, start, end):
    schedule = db.get(ItmoImport, (user_id, "schedule"))
    if schedule is None:
        return []
    lessons = []
    for item in schedule.items:
        lesson = datetime.fromisoformat(item["starts_at"])
        if start <= lesson < end:
            lessons.append((lesson, _label(item["subject"])))
    return [f"{lesson.astimezone(start.tzinfo):%H:%M} — {subject}" for lesson, subject in sorted(lessons)]


def _review_lines(db, user_id, now):
    since = (now - timedelta(hours=24)).replace(tzinfo=None)
    rows = db.execute(
        select(Task, Submission.user_id, Review.reviewer_id)
        .options(load_only(Task.author_id, Task.group_id, Task.visibility))
        .join(Submission, Submission.task_id == Task.id)
        .join(Review, Review.submission_id == Submission.id)
        .where(
            Task.task_type == "live_check",
            or_(Submission.user_id == user_id, Review.reviewer_id == user_id),
            Review.created_at >= since, Review.created_at <= now.replace(tzinfo=None),
        )
    )
    received = written = 0
    for task, submitter_id, reviewer_id in rows:
        if user_can_view_task(db, task, user_id):
            received += submitter_id == user_id
            written += reviewer_id == user_id
    lines = []
    if received:
        lines.append(f"Отзывы на ваши сдачи: {received}")
    if written:
        lines.append(f"Оставленные вами отзывы: {written}")
    return lines


def render(db, user_id, local):
    start = datetime.combine(local.date(), time.min, tzinfo=local.tzinfo)
    end = start + timedelta(days=1)
    sections = [
        ("Мои дедлайны", _deadline_lines(
            db, user_id, start.astimezone(UTC).replace(tzinfo=None),
            end.astimezone(UTC).replace(tzinfo=None), local.tzinfo,
        )),
        ("Мои пары", _lesson_lines(db, user_id, start, end)),
        ("Мои ревью за 24 часа", _review_lines(db, user_id, local.astimezone(UTC))),
    ]
    blocks = []
    for heading, lines in sections:
        if lines:
            shown = [f"• {line}" for line in lines[:6]]
            if len(lines) > 6:
                shown.append(f"И ещё: {len(lines) - 6}")
            blocks.append("\n".join([heading, *shown]))
    if blocks:
        return "\n\n".join([f"Дайджест LMS · {local:%d.%m.%Y}", *blocks])
    return None
