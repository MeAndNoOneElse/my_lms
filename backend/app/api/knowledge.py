"""Subject materials: server-side visibility for lists, individual items and files."""
from datetime import datetime, timedelta, timezone
from pathlib import PurePath
import re
from typing import Literal
from urllib.parse import quote, urlsplit

from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, Response, UploadFile
from pydantic import BaseModel, ConfigDict, Field, ValidationError
from sqlalchemy import Column, Date, DateTime, ForeignKey, Index, Integer, JSON, LargeBinary, String, Text, and_, exists, or_
from sqlalchemy.orm import Session

from app.auth_deps import get_current_user
from app.crud import is_group_member
from app.database import Base, begin_serialized_write, get_db
from app.models import GroupMember, Subject, User

router = APIRouter(prefix="/knowledge", tags=["knowledge"])
MaterialType = Literal["lecture", "notes", "lab"]
Scope = Literal["private", "group", "public"]
MaterialStatus = Literal["draft", "published", "archived"]
MAX_FILE = 8 * 1024 * 1024


def now():
    return datetime.now(timezone.utc).replace(tzinfo=None)


class KnowledgeMaterial(Base):
    __tablename__ = "knowledge_materials"
    id = Column(Integer, primary_key=True)
    author_id = Column(Integer, ForeignKey("users.id"), nullable=False, index=True)
    subject_id = Column(Integer, ForeignKey("subjects.id", ondelete="SET NULL"), nullable=True, index=True)
    subject_label = Column(String(200), nullable=False)
    group_id = Column(Integer, ForeignKey("groups.id", ondelete="SET NULL"), nullable=True, index=True)
    kind = Column(String(12), nullable=False)
    scope = Column(String(12), nullable=False)
    status = Column(String(12), nullable=False)
    title = Column(String(160), nullable=False)
    body = Column(Text, nullable=False)
    search = Column(Text, nullable=False)
    links = Column(JSON, nullable=False)
    attachment_name = Column(String(200), nullable=True)
    version = Column(Integer, nullable=False, default=1)
    updated_at = Column(DateTime, nullable=False, default=now, index=True)


class KnowledgeAttachment(Base):
    __tablename__ = "knowledge_attachments"
    material_id = Column(Integer, ForeignKey("knowledge_materials.id", ondelete="CASCADE"), primary_key=True)
    content = Column(LargeBinary, nullable=False)


class ReviewCard(Base):
    __tablename__ = "knowledge_review_cards"
    __table_args__ = (Index("ix_knowledge_review_cards_schedule", "owner_id", "next_review_on", "id"),)
    id = Column(Integer, primary_key=True)
    owner_id = Column(Integer, ForeignKey("users.id", ondelete="CASCADE"), nullable=False)
    material_id = Column(Integer, ForeignKey("knowledge_materials.id", ondelete="CASCADE"), nullable=False, index=True)
    question = Column(String(400), nullable=False)
    answer = Column(Text, nullable=False)
    next_review_on = Column(Date, nullable=False)
    last_review_on = Column(Date)
    stage = Column(Integer, nullable=False, default=0)
    version = Column(Integer, nullable=False, default=1)


class EditMaterial(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    title: str = Field(min_length=1, max_length=160)
    body: str = Field(default="", max_length=40000)
    subject_id: int | None = Field(default=None, gt=0)
    group_id: int | None = Field(default=None, gt=0)
    kind: MaterialType
    scope: Scope = "private"
    status: MaterialStatus = "draft"
    links: list[str] = Field(default_factory=list, max_length=12)
    version: int | None = Field(default=None, gt=0)
    remove_attachment: bool = False


class ConfirmCard(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    question: str = Field(min_length=1, max_length=400)
    answer: str = Field(min_length=1, max_length=4000)
    version: int = Field(gt=0)
    confirmed: Literal[True]


class RecordReview(BaseModel):
    model_config = ConfigDict(extra="forbid")
    result: Literal["again", "remembered"]
    version: int = Field(gt=0)


def private_cards(response: Response):
    response.headers["Cache-Control"] = "private, no-store"


def own_cards(db, uid):
    return db.query(ReviewCard, KnowledgeMaterial.title).join(
        KnowledgeMaterial, KnowledgeMaterial.id == ReviewCard.material_id,
    ).filter(ReviewCard.owner_id == uid, KnowledgeMaterial.author_id == uid)


def emit_card(card, title):
    return dict(
        id=card.id, material_id=card.material_id, material_title=title, question=card.question, answer=card.answer,
        next_review_on=card.next_review_on, last_review_on=card.last_review_on, version=card.version,
    )


def visible(uid):
    item = KnowledgeMaterial
    membership = exists().where(GroupMember.user_id == uid, GroupMember.group_id == item.group_id)
    return or_(item.author_id == uid, and_(
        item.status == "published",
        or_(item.scope == "public", and_(item.scope == "group", membership)),
    ))


def find(db, ident, uid):
    data = db.query(KnowledgeMaterial).filter(KnowledgeMaterial.id == ident, visible(uid)).one_or_none()
    if data is None:
        raise HTTPException(404, "Материал не найден")
    return data


def emit(data, uid, detail=False):
    value = dict(
        id=data.id, title=data.title, kind=data.kind, subject_id=data.subject_id, subject=data.subject_label,
        scope=data.scope, status=data.status, can_edit=data.author_id == uid,
        attachment=data.attachment_name, version=data.version, updated_at=data.updated_at.isoformat() + "Z",
        excerpt=data.body[:180],
    )
    if detail:
        value.update(body=data.body, links=data.links, group_id=data.group_id)
    return value


def edits(source):
    try:
        form = EditMaterial.model_validate_json(source)
    except ValidationError:
        raise HTTPException(422, "Проверьте название, предмет, тип, статус и объём текста") from None
    for link in form.links:
        try:
            p = urlsplit(link)
            if (len(link) > 2000 or p.scheme not in ("http", "https") or not p.hostname or p.username
                    or p.password or re.search(r"[\s\x00-\x1f\x7f\\]", link)):
                raise ValueError()
            if p.port == 0:
                raise ValueError()
        except ValueError:
            raise HTTPException(422, "Укажите обычные HTTP(S)-ссылки без учётных данных") from None
    if form.scope != "group" and form.group_id is not None:
        raise HTTPException(422, "Группу можно указать только при групповом доступе")
    return form


async def file_data(upload):
    if upload is None:
        return None
    filename = PurePath((upload.filename or "").replace("\\", "/")).name
    suffix = PurePath(filename).suffix.lower()
    if not filename or len(filename) > 180 or suffix not in {".pdf", ".txt", ".md"} or re.search(r"[\x00-\x1f\x7f]", filename):
        raise HTTPException(422, "Вложение: PDF, TXT или MD, имя до 180 символов")
    try:
        content = await upload.read(MAX_FILE + 1)
    finally:
        await upload.close()
    if len(content) > MAX_FILE:
        raise HTTPException(413, "Максимум 8 МБ на вложение")
    try:
        if not content or (suffix == ".pdf" and not content.startswith(b"%PDF-")):
            raise ValueError()
        if suffix != ".pdf":
            content.decode("utf-8")
    except ValueError:
        raise HTTPException(422, "Проверьте содержимое PDF или кодировку UTF-8 текстового файла") from None
    return filename, content


def update(db, obj, form, upload, uid):
    subject = db.get(Subject, form.subject_id) if form.subject_id else None
    if subject is None and not (obj.id and obj.subject_id is None and form.subject_id is None):
        raise HTTPException(422, "Выберите существующий предмет")
    if form.scope == "group" and (not form.group_id or not is_group_member(db, form.group_id, uid)):
        if not (form.status != "published" and obj.id and obj.scope == "group" and form.group_id == obj.group_id):
            raise HTTPException(403, "Для группового доступа выберите свою группу")
    if form.remove_attachment and upload:
        raise HTTPException(422, "Выберите замену файла или удаление, но не оба действия")
    if form.status == "published" and not (
        form.body or form.links or upload or (obj.attachment_name and not form.remove_attachment)
    ):
        raise HTTPException(422, "Для публикации добавьте текст, ссылку или файл")
    if subject:
        obj.subject_label = subject.name
    obj.subject_id, obj.title, obj.body, obj.kind = form.subject_id, form.title, form.body, form.kind
    obj.scope, obj.status, obj.group_id, obj.links = form.scope, form.status, form.group_id, form.links
    obj.search = f"{obj.subject_label}\n{obj.title}\n{obj.body}".casefold()
    obj.updated_at = now()
    if form.remove_attachment and obj.id:
        db.query(KnowledgeAttachment).filter_by(material_id=obj.id).delete()
        obj.attachment_name = None
    if upload:
        obj.attachment_name, content = upload
        db.flush()
        db.merge(KnowledgeAttachment(material_id=obj.id, content=content))
    db.commit()


@router.get("/")
def listing(
    subject_id: int | None = Query(None, gt=0),
    q: str = Query("", max_length=100),
    kind: MaterialType | None = None, status: MaterialStatus | None = None,
    mine: bool = False, offset: int = Query(0, ge=0, le=100000),
    db: Session = Depends(get_db), user: User = Depends(get_current_user),
):
    table = KnowledgeMaterial
    query = db.query(table).filter(visible(user.id))
    if subject_id is not None:
        query = query.filter(table.subject_id == subject_id)
    if kind:
        query = query.filter(table.kind == kind)
    if status:
        query = query.filter(table.status == status)
    if mine:
        query = query.filter(table.author_id == user.id)
    if q.strip():
        query = query.filter(table.search.contains(q.strip().casefold(), autoescape=True))
    rows = query.order_by(table.updated_at.desc(), table.id.desc()).offset(offset).limit(31).all()
    return {"items": [emit(it, user.id) for it in rows[:30]], "next_offset": offset + 30 if len(rows) > 30 else None}


@router.post("/", status_code=201)
async def create(
    material: str = Form(...), attachment: UploadFile | None = File(None),
    db: Session = Depends(get_db), user: User = Depends(get_current_user),
):
    form = edits(material)
    data = await file_data(attachment)
    begin_serialized_write(db)
    obj = KnowledgeMaterial(author_id=user.id, version=1)
    db.add(obj)
    update(db, obj, form, data, user.id)
    return emit(obj, user.id, detail=True)


@router.get("/cards/", dependencies=[Depends(private_cards)])
def list_cards(
    due: bool = True, offset: int = Query(0, ge=0),
    db: Session = Depends(get_db), user: User = Depends(get_current_user),
):
    today = now().date()
    query = own_cards(db, user.id)
    if due:
        query = query.filter(ReviewCard.next_review_on <= today)
    rows = query.order_by(ReviewCard.next_review_on, ReviewCard.id).offset(offset).limit(31).all()
    return {
        "items": [emit_card(card, title) for card, title in rows[:30]],
        "next_offset": offset + 30 if len(rows) > 30 else None,
        "today": today,
    }


@router.post("/{ident}/cards", status_code=201, dependencies=[Depends(private_cards)])
def create_card(
    ident: int, form: ConfirmCard,
    db: Session = Depends(get_db), user: User = Depends(get_current_user),
):
    begin_serialized_write(db)
    source = db.query(KnowledgeMaterial).filter_by(id=ident, author_id=user.id, kind="notes").with_for_update().one_or_none()
    if source is None:
        raise HTTPException(404, "Свой конспект не найден")
    if source.version != form.version:
        raise HTTPException(409, "Конспект уже изменён. Откройте актуальную версию")
    existing = db.query(ReviewCard).filter_by(
        owner_id=user.id, material_id=source.id, question=form.question, answer=form.answer,
    ).first()
    if existing is not None:
        return emit_card(existing, source.title)
    card = ReviewCard(
        owner_id=user.id, material_id=source.id, question=form.question, answer=form.answer, next_review_on=now().date(),
    )
    db.add(card)
    db.flush()
    value = emit_card(card, source.title)
    db.commit()
    return value


@router.post("/cards/{card_id}/review", dependencies=[Depends(private_cards)])
def review_card(
    card_id: int, form: RecordReview,
    db: Session = Depends(get_db), user: User = Depends(get_current_user),
):
    begin_serialized_write(db)
    row = own_cards(db, user.id).filter(ReviewCard.id == card_id).with_for_update().one_or_none()
    if row is None:
        raise HTTPException(404, "Карточка не найдена")
    card, title = row
    today = now().date()
    if card.version != form.version or card.next_review_on > today:
        raise HTTPException(409, "Карточка уже повторена или её срок ещё не наступил")
    intervals = (1, 3, 7, 14, 30)
    card.stage = min(card.stage + 1, len(intervals) - 1) if form.result == "remembered" else 0
    card.last_review_on = today
    card.next_review_on = today + timedelta(days=intervals[card.stage])
    card.version += 1
    value = emit_card(card, title)
    db.commit()
    return value


@router.get("/{ident}")
def detail(ident: int, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    return emit(find(db, ident, user.id), user.id, detail=True)


@router.put("/{ident}")
async def save(
    ident: int, material: str = Form(...), attachment: UploadFile | None = File(None),
    db: Session = Depends(get_db), user: User = Depends(get_current_user),
):
    obj = find(db, ident, user.id)
    if obj.author_id != user.id:
        raise HTTPException(403, "Редактировать может только автор")
    form = edits(material)
    data = await file_data(attachment)
    begin_serialized_write(db)
    db.expire_all()
    obj = find(db, ident, user.id)
    if obj.author_id != user.id:
        raise HTTPException(403, "Редактировать может только автор")
    if obj.version != form.version:
        raise HTTPException(409, "Материал уже изменён. Откройте актуальную версию")
    obj.version += 1
    update(db, obj, form, data, user.id)
    return emit(obj, user.id, detail=True)


@router.get("/{ident}/attachment")
def attachment(ident: int, db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    row = db.query(KnowledgeMaterial.attachment_name, KnowledgeAttachment.content).join(KnowledgeAttachment).filter(
        KnowledgeMaterial.id == ident, visible(user.id),
    ).one_or_none()
    if not row:
        raise HTTPException(404, "Вложение не найдено")
    return Response(row.content, media_type="application/octet-stream", headers={
        "Content-Disposition": f"attachment; filename*=UTF-8''{quote(row.attachment_name, safe='')}",
        "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff",
    })
