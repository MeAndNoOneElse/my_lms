from datetime import date, datetime, timedelta, timezone
import hashlib
import re
import secrets
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Header
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import Column, DateTime, ForeignKey, Integer, JSON, String
from sqlalchemy.orm import Session

from app.database import Base, begin_serialized_write, get_db
from app.auth_deps import get_current_user
from app.models import User

router = APIRouter(prefix="/activity", tags=["local-activity"])


class UserActivity(Base):
    __tablename__ = "user_activity"
    user_id = Column(Integer, ForeignKey("users.id"), primary_key=True)
    digest = Column(String(64), nullable=True, unique=True)
    rows = Column(JSON, nullable=False, default=list)
    received_at = Column(DateTime, nullable=True)


class Row(BaseModel):
    model_config = ConfigDict(extra="forbid")
    day: date
    kind: Literal["app", "site"]
    name: str = Field(min_length=1, max_length=253)
    seconds: int = Field(strict=True, ge=1, le=90000)


class Snapshot(BaseModel):
    model_config = ConfigDict(extra="forbid")
    rows: list[Row] = Field(max_length=4000)


def digest(key):
    return hashlib.sha256(key.encode()).hexdigest()


@router.get("/")
def activity(db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    data = db.get(UserActivity, user.id)
    return {"rows": data.rows if data else [], "sync_enabled": bool(data and data.digest),
            "received_at": data.received_at.isoformat() + "Z" if data and data.received_at else None}


@router.post("/sync-key")
def new_key(db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    begin_serialized_write(db)
    row = db.get(UserActivity, user.id)
    if row is None:
        row = UserActivity(user_id=user.id, rows=[])
        db.add(row)
    key = "act_" + secrets.token_urlsafe(32)
    row.digest = digest(key)
    db.commit()
    return {"key": key}


@router.delete("/sync-key", status_code=204)
def revoke_key(db: Session = Depends(get_db), user: User = Depends(get_current_user)):
    begin_serialized_write(db)
    row = db.get(UserActivity, user.id)
    if row:
        row.digest = None
        db.commit()


@router.post("/ingest")
def ingest(snapshot: Snapshot, authorization: str = Header(default=""), db: Session = Depends(get_db)):
    if not re.fullmatch(r"Bearer act_[A-Za-z0-9_-]{43}", authorization):
        raise HTTPException(401, "Недействительный ключ синхронизации")
    begin_serialized_write(db)
    row = db.query(UserActivity).filter_by(digest=digest(authorization[7:])).one_or_none()
    if row is None:
        raise HTTPException(401, "Недействительный ключ синхронизации")
    today = datetime.now(timezone.utc).date()
    keys = set()
    for item in snapshot.rows:
        key = (item.day, item.kind, item.name)
        pattern = r"[a-z0-9.-]+" if item.kind == "site" else r"[\w][\w .+@:-]{0,99}"
        if (key in keys or not today - timedelta(days=32) <= item.day <= today + timedelta(days=1)
                or not re.fullmatch(pattern, item.name)
                or (item.kind == "site" and ("." not in item.name or ".." in item.name))):
            raise HTTPException(400, "Некорректный или повторяющийся агрегат")
        keys.add(key)
    row.rows = [item.model_dump(mode="json") for item in snapshot.rows]
    row.received_at = datetime.now(timezone.utc).replace(tzinfo=None)
    db.commit()
    return {"ok": True}
