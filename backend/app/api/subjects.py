from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session
from typing import List

from app.database import get_db
from app.auth import get_current_user
from app.crud import (
    get_subjects, get_subject, create_subject,
    get_directions, get_direction, create_direction, record_task_revision,
)
from app import schemas, models

router = APIRouter(prefix="/subjects", tags=["subjects"])


# ---------- Направления (объявлены раньше /{subject_id}, иначе "directions" попадёт в subject_id) ----------
@router.get("/directions", response_model=List[schemas.DirectionOut])
def list_directions(db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    return get_directions(db)


@router.post("/directions", response_model=schemas.DirectionOut, status_code=status.HTTP_201_CREATED)
def create_direction_endpoint(
    direction: schemas.DirectionCreate,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    existing = db.query(models.Direction).filter(models.Direction.name == direction.name).first()
    if existing:
        raise HTTPException(status_code=400, detail="Направление с таким названием уже существует")
    return create_direction(
        db,
        name=direction.name,
        description=direction.description,
        created_by_id=current_user.id,
    )


@router.get("/directions/{direction_id}", response_model=schemas.DirectionOut)
def get_direction_endpoint(direction_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    direction = get_direction(db, direction_id)
    if not direction:
        raise HTTPException(status_code=404, detail="Направление не найдено")
    return direction


# ---------- Предметы ----------
@router.get("/", response_model=List[schemas.SubjectOut])
def list_subjects(db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    return get_subjects(db)


@router.post("/", response_model=schemas.SubjectOut, status_code=status.HTTP_201_CREATED)
def create_subject_endpoint(
    subject: schemas.SubjectCreate,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    existing = db.query(models.Subject).filter(models.Subject.name == subject.name).first()
    if existing:
        raise HTTPException(status_code=400, detail="Предмет с таким названием уже существует")
    return create_subject(
        db,
        name=subject.name,
        description=subject.description,
        color=subject.color,
        created_by_id=current_user.id,
    )


@router.get("/{subject_id}", response_model=schemas.SubjectOut)
def get_subject_endpoint(subject_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    subject = get_subject(db, subject_id)
    if not subject:
        raise HTTPException(status_code=404, detail="Предмет не найден")
    return subject


# ---------- Удаление справочников ----------
@router.delete("/directions/{direction_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_direction_endpoint(direction_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    direction = get_direction(db, direction_id)
    if not direction:
        raise HTTPException(status_code=404, detail="Направление не найдено")
    # Задачи сохраняем: просто снимаем направление (и фиксируем в истории изменений)
    _affected = db.query(models.Task).filter(models.Task.direction_id == direction_id).all()
    db.query(models.Task).filter(models.Task.direction_id == direction_id).update({models.Task.direction_id: None})
    db.delete(direction)
    db.commit()
    for _t in _affected:
        db.refresh(_t)
        record_task_revision(db, _t, current_user.id, summary="Направление удалено")
    return None


@router.delete("/{subject_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_subject_endpoint(subject_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    subject = get_subject(db, subject_id)
    if not subject:
        raise HTTPException(status_code=404, detail="Предмет не найден")
    # Задачи сохраняем: снимаем предмет; предмет также убираем из всех сезонов
    _affected = db.query(models.Task).filter(models.Task.subject_id == subject_id).all()
    db.query(models.Task).filter(models.Task.subject_id == subject_id).update({models.Task.subject_id: None})
    db.query(models.SeasonSubject).filter(models.SeasonSubject.subject_id == subject_id).delete()
    from app.api.knowledge import KnowledgeMaterial
    db.query(KnowledgeMaterial).filter(KnowledgeMaterial.subject_id == subject_id).update({
        KnowledgeMaterial.subject_id: None,
        KnowledgeMaterial.version: KnowledgeMaterial.version + 1,
    })
    db.delete(subject)
    db.commit()
    for _t in _affected:
        db.refresh(_t)
        record_task_revision(db, _t, current_user.id, summary="Предмет удалён")
    return None
