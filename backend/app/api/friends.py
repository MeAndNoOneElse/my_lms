from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session
from datetime import datetime

from app.database import get_db
from app.auth import get_current_user
from app import schemas, models
from app.crud import (
    are_friends, friend_access_level, set_friend_access,
    get_friend_link_between, make_accepted_friendship, create_notification,
)

router = APIRouter(prefix="/friends", tags=["friends"])


def _user_brief(u):
    return {"id": u.id, "username": u.username, "avatar": u.avatar, "current_season_rating": u.current_season_rating or 0}


@router.get("/search")
def search_by_id(user_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    """Поиск пользователя по id (для заявок в друзья)."""
    target = db.query(models.User).filter(models.User.id == user_id).first()
    if not target:
        raise HTTPException(status_code=404, detail="Пользователь с таким id не найден")
    link = get_friend_link_between(db, current_user.id, target.id)
    if target.id == current_user.id:
        relation = "self"
    elif link and link.status == "accepted":
        relation = "friends"
    elif link and link.status == "pending":
        relation = "outgoing_pending" if link.from_id == current_user.id else "incoming_pending"
    else:
        relation = "none"  # нет связи или отклонённая заявка""
    return {**_user_brief(target), "relation": relation, "my_access_level": friend_access_level(db, current_user.id, target.id) if relation == "friends" else None}


@router.get("/")
def list_friends(db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    out = []
    links = db.query(models.FriendLink).filter(
        models.FriendLink.status == "accepted",
        ((models.FriendLink.from_id == current_user.id) | (models.FriendLink.to_id == current_user.id)),
    ).all()
    for link in links:
        fid = link.to_id if link.from_id == current_user.id else link.from_id
        friend = db.query(models.User).filter(models.User.id == fid).first()
        if friend:
            out.append({**_user_brief(friend), "friend_id": friend.id,
                        "my_access_level": friend_access_level(db, current_user.id, fid),
                        "their_access_level": friend_access_level(db, fid, current_user.id)})
    return out


@router.get("/requests")
def list_requests(db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    incoming = db.query(models.FriendLink).filter(
        models.FriendLink.to_id == current_user.id, models.FriendLink.status == "pending",
    ).all()
    out = []
    for link in incoming:
        u = db.query(models.User).filter(models.User.id == link.from_id).first()
        if u:
            out.append({"link_id": link.id, "from": _user_brief(u), "created_at": link.created_at.isoformat() if link.created_at else None})
    return out


@router.post("/request")
def send_request(req: schemas.FriendRequestCreate, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    if req.to_user_id == current_user.id:
        raise HTTPException(status_code=400, detail="Нельзя добавить самого себя")
    target = db.query(models.User).filter(models.User.id == req.to_user_id).first()
    if not target:
        raise HTTPException(status_code=404, detail="Пользователь не найден")
    link = get_friend_link_between(db, current_user.id, target.id)
    if link and link.status == "accepted":
        raise HTTPException(status_code=400, detail="Вы уже друзья")
    if link and link.status == "pending":
        raise HTTPException(status_code=400, detail="Заявка уже отправлена или ожидает вашего решения")
    if link and link.status == "declined":
        # Переиспользуем отклонённую строку вместо дубля
        link.from_id, link.to_id, link.status = current_user.id, target.id, "pending"
        link.responded_at = None
        db.add(link)
        db.commit()
        create_notification(db, target.id, "friend_request", f"Заявка в друзья: {current_user.username}", "Подтвердите заявку на странице друзей.", "/friends")
        db.commit()
        return {"message": "Заявка отправлена"}
    link = models.FriendLink(from_id=current_user.id, to_id=target.id, status="pending")
    db.add(link)
    db.commit()
    create_notification(db, target.id, "friend_request", f"Заявка в друзья: {current_user.username}", "Подтвердите заявку на странице друзей.", "/friends")
    db.commit()
    return {"message": "Заявка отправлена"}


@router.post("/{link_id}/accept")
def accept_request(link_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    link = db.query(models.FriendLink).filter(models.FriendLink.id == link_id).first()
    if not link or link.to_id != current_user.id or link.status != "pending":
        raise HTTPException(status_code=400, detail="Заявка не найдена или уже обработана")
    link.status = "accepted"
    link.responded_at = datetime.utcnow()
    db.add(link)
    db.commit()
    from app.crud import ensure_friend_access_rows
    ensure_friend_access_rows(db, link.from_id, link.to_id, level=1)
    create_notification(db, link.from_id, "friend_accepted", f"Дружба подтверждена: {current_user.username}", "Вы теперь друзья.", "/friends")
    db.commit()
    return {"message": "Дружба подтверждена"}


@router.post("/{link_id}/decline")
def decline_request(link_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    link = db.query(models.FriendLink).filter(models.FriendLink.id == link_id).first()
    if not link or link.to_id != current_user.id or link.status != "pending":
        raise HTTPException(status_code=400, detail="Заявка не найдена или уже обработана")
    link.status = "declined"
    link.responded_at = datetime.utcnow()
    db.add(link)
    db.commit()
    return {"message": "Заявка отклонена"}


@router.patch("/access")
def update_access(req: schemas.FriendAccessUpdate, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    if req.level not in (1, 2, 3):
        raise HTTPException(status_code=400, detail="Уровень доступа должен быть 1, 2 или 3")
    if not are_friends(db, current_user.id, req.friend_id):
        raise HTTPException(status_code=400, detail="Можно менять доступ только друзьям")
    set_friend_access(db, current_user.id, req.friend_id, req.level)
    return {"message": "Уровень доступа обновлён", "level": req.level}


@router.delete("/{friend_id}")
def remove_friend(friend_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    link = get_friend_link_between(db, current_user.id, friend_id)
    if link:
        db.delete(link)
    db.query(models.FriendAccess).filter(
        ((models.FriendAccess.from_id == current_user.id) & (models.FriendAccess.to_id == friend_id)) |
        ((models.FriendAccess.from_id == friend_id) & (models.FriendAccess.to_id == current_user.id))
    ).delete(synchronize_session=False)
    db.commit()
    return {"message": "Друг удалён"}
