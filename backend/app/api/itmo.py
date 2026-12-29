"""Private, user-provided copies of ITMO schedules and grades."""

import csv
import io
import re
from datetime import UTC, date, datetime
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, StringConstraints, ValidationError, field_validator, model_validator
from sqlalchemy import DDL, JSON, Column, ForeignKey, Integer, String, event
from sqlalchemy.orm import Session

from app.auth import get_current_user
from app.database import Base, begin_serialized_write, get_db
from app.itmo_official import official_preflight
from app.models import User

router = APIRouter(prefix="/itmo", tags=["itmo"])

MAX_BYTES = 256 * 1024
MAX_ROWS = 500
NO_STORE = {"Cache-Control": "no-store"}
Section = Literal["schedule", "grades"]
ImportFormat = Literal["json", "table"]
Title = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=250)]
Label = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]
Score = Annotated[float, Field(ge=0, le=100_000)]


class ItmoImport(Base):
    __tablename__ = "itmo_imports"

    user_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    kind = Column(String(8), primary_key=True)
    items = Column(JSON, nullable=False)
    imported_at = Column(Integer, nullable=False)


# SQLite does not enforce foreign keys for legacy LMS databases.
event.listen(ItmoImport.__table__, "after_create", DDL("""
    CREATE TRIGGER IF NOT EXISTS itmo_imports_cleanup_owner AFTER DELETE ON users
    BEGIN
        DELETE FROM itmo_imports WHERE user_id = OLD.id;
    END
""").execute_if(dialect="sqlite"))


def require_active_user(current_user: User = Depends(get_current_user)) -> User:
    if not current_user.is_active:
        raise HTTPException(status_code=403, detail="Аккаунт неактивен.", headers=NO_STORE)
    return current_user


class ImportModel(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, allow_inf_nan=False)


class Lesson(ImportModel):
    subject: Title
    starts_at: AwareDatetime
    ends_at: AwareDatetime | None = None
    location: Title | None = None
    kind: Label | None = None

    @field_validator("starts_at", "ends_at", mode="before")
    @classmethod
    def check_datetime(cls, value):
        if value is not None and (
            not isinstance(value, str)
            or not re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:\d{2})", value)
        ):
            raise ValueError("Ожидается дата и время ISO 8601 с часовым поясом.")
        return datetime.fromisoformat(value) if value is not None else None

    @model_validator(mode="after")
    def check_times(self):
        if self.ends_at is not None and self.ends_at <= self.starts_at:
            raise ValueError("Конец занятия должен быть позже начала.")
        return self


class Grade(ImportModel):
    subject: Title
    grade: Label | Score
    semester: Label | None = None
    assessment: Label | None = None


class ImportData(ImportModel):
    schedule: list[Lesson] | None = Field(default=None, min_length=1, max_length=MAX_ROWS)
    grades: list[Grade] | None = Field(default=None, min_length=1, max_length=MAX_ROWS)

    @model_validator(mode="after")
    def check_sections(self):
        if not self.model_fields_set or any(getattr(self, key) is None for key in self.model_fields_set):
            raise ValueError("Укажите непустое расписание и/или непустой список оценок.")
        return self


HEADERS = {
    "schedule": {
        "subject": ("предмет", "дисциплина"),
        "starts_at": ("начало с датой",),
        "ends_at": ("конец с датой",),
        "date": ("дата",),
        "start": ("начало", "время начала"),
        "end": ("конец", "окончание", "время окончания"),
        "location": ("место", "аудитория"),
        "kind": ("тип", "вид занятия"),
    },
    "grades": {
        "subject": ("предмет", "дисциплина", "наименование дисциплины"),
        "grade": ("оценка", "отметка", "балл"),
        "semester": ("семестр",),
        "assessment": ("контроль", "вид контроля", "форма контроля"),
    },
}


def bad_import(detail, code=422):
    return HTTPException(status_code=code, detail=detail, headers=NO_STORE)


def table_lesson(row, number):
    day = row.pop("date", None)
    start = row.pop("start", None)
    end = row.pop("end", None)
    if day is None and start is None and end is None:
        return row
    try:
        if not day or not start or not re.fullmatch(r"\d{2}:\d{2}", start):
            raise ValueError
        if re.fullmatch(r"\d{2}\.\d{2}\.\d{4}", day):
            day = datetime.strptime(day, "%d.%m.%Y").date().isoformat()
        elif re.fullmatch(r"\d{4}-\d{2}-\d{2}", day):
            day = date.fromisoformat(day).isoformat()
        else:
            raise ValueError
        row["starts_at"] = f"{day}T{start}+03:00"
        if end:
            if not re.fullmatch(r"\d{2}:\d{2}", end):
                raise ValueError
            row["ends_at"] = f"{day}T{end}+03:00"
    except ValueError:
        raise bad_import(f"Строка {number}: укажите дату и время в формате ДД.ММ.ГГГГ и ЧЧ:ММ.") from None
    return row


def parse_table(text, section):
    aliases = {name: key for key, names in HEADERS[section].items() for name in (key, *names)}
    first_line = text.lstrip().split("\n", 1)[0]
    delimiter = "\t" if "\t" in first_line else ";" if ";" in first_line else ","
    rows = csv.reader(io.StringIO(text, newline=""), delimiter=delimiter, strict=True)
    headers = next((row for row in rows if any(cell.strip() for cell in row)), [])
    columns = [aliases.get(cell.strip().lower().replace("ё", "е")) for cell in headers]
    required = {"subject", "grade"} if section == "grades" else {"subject"}
    column_set = set(columns)
    if None in column_set or len(column_set) != len(columns) or not required <= column_set:
        raise bad_import("Проверьте заголовки таблицы по образцу: нужны известные столбцы без повторов.")
    if section == "schedule":
        separate = column_set & {"date", "start", "end"}
        if separate and (not {"date", "start"} <= separate or column_set & {"starts_at", "ends_at"}):
            raise bad_import("Укажите дату и начало отдельными столбцами или один столбец «Начало с датой».")
        if not separate and "starts_at" not in column_set:
            raise bad_import("В таблице расписания отсутствует время начала.")

    items = []
    for cells in rows:
        if not any(cell.strip() for cell in cells):
            continue
        if len(cells) != len(columns):
            raise bad_import(f"Строка {rows.line_num}: число значений не совпадает с числом столбцов.")
        if len(items) == MAX_ROWS:
            raise bad_import(f"Таблица должна содержать до {MAX_ROWS} записей.")
        item = {column: value.strip() for column, value in zip(columns, cells) if value.strip()}
        items.append(table_lesson(item, rows.line_num) if section == "schedule" else item)
    return {section: items}


def validation_message(error):
    first = error.errors(include_input=False, include_context=False, include_url=False)[0]
    location = first["loc"]
    if not location or location[0] not in HEADERS:
        return "Укажите только расписание (schedule) и/или оценки (grades) в формате из примера."
    section = location[0]
    label = "Расписание" if section == "schedule" else "Оценки"
    if len(location) == 1 or not isinstance(location[1], int):
        return f"{label}: нужен список из 1–{MAX_ROWS} записей."
    label += f", запись {location[1] + 1}"
    if len(location) > 2 and location[2] in HEADERS[section]:
        label += f" ({location[2]})"
    if first["type"] == "extra_forbidden":
        return f"{label}: неизвестное поле."
    return f"{label}: проверьте обязательные поля, форматы и время начала/окончания по образцу."


async def read_import(request: Request, format: ImportFormat = "json", section: Section | None = None):
    if format == "table" and section is None:
        raise bad_import("Выберите, что импортируется: расписание или оценки.")
    data = bytearray()
    async for chunk in request.stream():
        if len(data) + len(chunk) > MAX_BYTES:
            raise bad_import("Размер файла или текста должен быть не больше 256 КБ.", 413)
        data.extend(chunk)
    try:
        text = data.decode("utf-8-sig")
        if format == "json":
            return ImportData.model_validate_json(text)
        return ImportData.model_validate(parse_table(text, section))
    except ValidationError as error:
        raise bad_import(validation_message(error)) from None
    except UnicodeDecodeError:
        raise bad_import("Сохраните файл в кодировке UTF-8.") from None
    except csv.Error:
        raise bad_import("Некорректная таблица. Проверьте разделители и кавычки.") from None


def same_active_owner(owner: User):
    return (
        User.id == owner.id,
        User.username == owner.username,
        User.is_active.is_(True),
    )


def read_snapshot(db: Session, owner: User, section: Section | None = None):
    rows = db.query(ItmoImport, User.created_at).join(User).filter(*same_active_owner(owner))
    if section is not None:
        rows = rows.filter(ItmoImport.kind == section)
    snapshot = {"mode": "manual", "schedule": None, "grades": None}
    for row, owner_created_at in rows:
        if owner_created_at == owner.created_at:
            snapshot[row.kind] = {
                "imported_at": datetime.fromtimestamp(row.imported_at, UTC),
                "items": row.items,
            }
    return snapshot


def lock_writes(db: Session, owner: User):
    query = db.query(User.created_at).filter(*same_active_owner(owner))
    if db.get_bind().dialect.name == "sqlite":
        begin_serialized_write(db)
    else:
        query = query.with_for_update()
    row = query.one_or_none()
    if row is None or row.created_at != owner.created_at:
        raise HTTPException(status_code=403, detail="Аккаунт недоступен.", headers=NO_STORE)


def save_snapshot(db: Session, owner: User, payload: ImportData):
    """Replace supplied sections atomically from validated, normalized data."""
    lock_writes(db, owner)
    imported_at = int(datetime.now(UTC).timestamp())
    for kind, items in payload.model_dump(mode="json", exclude_unset=True).items():
        if kind == "schedule":
            items = sorted(items, key=lambda item: datetime.fromisoformat(item["starts_at"]))
        db.merge(ItmoImport(user_id=owner.id, kind=kind, items=items, imported_at=imported_at))
    db.flush()
    result = read_snapshot(db, owner)
    db.commit()
    return result


@router.get("/status")
def get_status(
    response: Response,
    current_user: User = Depends(require_active_user),
    db: Session = Depends(get_db),
):
    response.headers.update(NO_STORE)
    rows = (
        db.query(ItmoImport.kind, ItmoImport.imported_at, User.created_at)
        .join(User)
        .filter(*same_active_owner(current_user))
        .all()
    )
    last_import_at = {"schedule": None, "grades": None}
    last_import_at.update({
        kind: datetime.fromtimestamp(timestamp, UTC)
        for kind, timestamp, owner_created_at in rows
        if owner_created_at == current_user.created_at
    })
    return {
        "mode": "manual",
        "official": official_preflight(),
        "last_import_at": last_import_at,
    }


@router.get("/data")
def get_data(
    response: Response,
    current_user: User = Depends(require_active_user),
    db: Session = Depends(get_db),
):
    response.headers.update(NO_STORE)
    return read_snapshot(db, current_user)


@router.get("/schedule")
def get_schedule(
    response: Response,
    current_user: User = Depends(require_active_user),
    db: Session = Depends(get_db),
):
    response.headers.update(NO_STORE)
    return {"schedule": read_snapshot(db, current_user, section="schedule")["schedule"]}


@router.put("/data")
def import_data(
    response: Response,
    current_user: User = Depends(require_active_user),
    db: Session = Depends(get_db),
    payload: ImportData = Depends(read_import),
):
    response.headers.update(NO_STORE)
    return save_snapshot(db, current_user, payload)


@router.delete("/data", status_code=204)
def delete_data(
    current_user: User = Depends(require_active_user),
    db: Session = Depends(get_db),
):
    lock_writes(db, current_user)
    db.query(ItmoImport).filter_by(user_id=current_user.id).delete()
    db.commit()
    return Response(status_code=204, headers=NO_STORE)
