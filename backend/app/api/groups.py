from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from app.database import get_db
from app.auth import get_current_user
from app import schemas, models
from app.crud import are_friends, create_notification, is_group_member

router = APIRouter(prefix="/groups", tags=["groups"])


def _group_out(db, group, current_user_id):
    members = db.query(models.GroupMember).filter(models.GroupMember.group_id == group.id).all()
    tasks_count = db.query(models.Task).filter(models.Task.group_id == group.id).count()
    member_users = []
    for m in members:
        u = db.query(models.User).filter(models.User.id == m.user_id).first()
        member_users.append({"id": m.user_id, "username": u.username if u else str(m.user_id), "role": m.role})
    return {
        "id": group.id, "name": group.name, "description": group.description,
        "owner_id": group.owner_id, "members": member_users,
        "members_count": len(members), "tasks_count": tasks_count,
        "my_role": next((m.role for m in members if m.user_id == current_user_id), None),
        "created_at": group.created_at.isoformat() if group.created_at else None,
    }


@router.post("/", status_code=201)
def create_group(req: schemas.GroupCreate, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    if not (req.name or "").strip():
        raise HTTPException(status_code=400, detail="Название группы обязательно")
    group = models.Group(name=req.name.strip(), description=req.description, owner_id=current_user.id)
    db.add(group)
    db.flush()
    db.add(models.GroupMember(group_id=group.id, user_id=current_user.id, role="owner"))
    db.commit()
    db.refresh(group)
    return _group_out(db, group, current_user.id)


@router.get("/")
def list_my_groups(db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    memberships = db.query(models.GroupMember).filter(models.GroupMember.user_id == current_user.id).all()
    out = []
    for m in memberships:
        g = db.query(models.Group).filter(models.Group.id == m.group_id).first()
        if g:
            out.append(_group_out(db, g, current_user.id))
    return out


@router.get("/{group_id}")
def get_group(group_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    group = db.query(models.Group).filter(models.Group.id == group_id).first()
    if not group:
        raise HTTPException(status_code=404, detail="Группа не найдена")
    if not is_group_member(db, group_id, current_user.id):
        raise HTTPException(status_code=403, detail="Вы не участник группы")
    return _group_out(db, group, current_user.id)


@router.post("/{group_id}/members", status_code=201)
def add_member(group_id: int, req: schemas.GroupMemberAdd, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    group = db.query(models.Group).filter(models.Group.id == group_id).first()
    if not group:
        raise HTTPException(status_code=404, detail="Группа не найдена")
    if not is_group_member(db, group_id, current_user.id):
        raise HTTPException(status_code=403, detail="Добавлять может только участник группы")
    target = db.query(models.User).filter(models.User.id == req.user_id).first()
    if not target:
        raise HTTPException(status_code=404, detail="Пользователь не найден")
    if is_group_member(db, group_id, target.id):
        raise HTTPException(status_code=400, detail="Пользователь уже в группе")
    # Группа — объединение друзей: добавить можно только друга (своему или владельцу)
    if target.id != current_user.id and not are_friends(db, current_user.id, target.id):
        raise HTTPException(status_code=400, detail="В группу можно добавлять только друзей")
    db.add(models.GroupMember(group_id=group_id, user_id=target.id, role="member"))
    db.commit()
    if target.id != current_user.id:
        create_notification(db, target.id, "group_invite", f"Добавление в группу: {group.name}", f"{current_user.username} добавил вас в группу «{group.name}».", f"/groups")
        db.commit()
    return _group_out(db, group, current_user.id)


@router.delete("/{group_id}/members/{user_id}")
def remove_member(group_id: int, user_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    group = db.query(models.Group).filter(models.Group.id == group_id).first()
    if not group:
        raise HTTPException(status_code=404, detail="Группа не найдена")
    member = db.query(models.GroupMember).filter(models.GroupMember.group_id == group_id, models.GroupMember.user_id == user_id).first()
    if not member:
        raise HTTPException(status_code=404, detail="Участник не найден в группе")
    if current_user.id != user_id and group.owner_id != current_user.id:
        raise HTTPException(status_code=403, detail="Удалять может только владелец группы или сам участник")
    if user_id == group.owner_id and current_user.id == user_id:
        raise HTTPException(status_code=400, detail="Владелец не может выйти из группы (удалите группу отдельно или передайте владение — пока недоступно)")
    db.delete(member)
    db.commit()
    return {"message": "Участник удалён"}
