from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session
from typing import List

from app.database import get_db
from app.auth_deps import get_current_user
from app.core.security import create_access_token, hash_password, verify_password
from app.crud import (
    get_user_by_username, create_user, update_user_coins,
    generate_invitation, get_invitations_by_user, verify_invitation_code, use_invitation_code,
)
from app import schemas, models

router = APIRouter(prefix="/auth", tags=["auth"])


@router.post("/register", response_model=schemas.Token)
def register(user_in: schemas.UserRegister, db: Session = Depends(get_db)):
    if get_user_by_username(db, user_in.username):
        raise HTTPException(status_code=400, detail="Пользователь уже существует")

    # Регистрация только по коду приглашения
    if not user_in.invitation_code:
        raise HTTPException(
            status_code=400,
            detail="Требуется код приглашения. Обратитесь к любому участнику, чтобы получить код."
        )

    invitation = verify_invitation_code(db, user_in.invitation_code)
    if not invitation:
        raise HTTPException(
            status_code=400,
            detail="Код приглашения недействительный, истёкший или уже использованный."
        )

    user = create_user(
        db,
        user_in.username,
        user_in.password,
        is_invited=True,
        invited_by_id=invitation.created_by_id,
    )
    use_invitation_code(db, user_in.invitation_code, user.id)
    try:
        from app.crud import create_notification, check_achievements
        create_notification(db, invitation.created_by_id, "friend_joined", f"Новый друг: {user.username}", "Пользователь зарегистрировался по вашему приглашению.", "/invite")
        db.commit()
        # Достижение пригласителя должно записаться сразу (иначе в карточке holders=0)
        inviter_row = db.query(models.User).filter(models.User.id == invitation.created_by_id).first()
        if inviter_row:
            check_achievements(db, inviter_row)
            # Пригласивший и приглашённый сразу друзья (уровень доступа 2: рейтинг+профиль)
            from app.crud import make_accepted_friendship
            make_accepted_friendship(db, invitation.created_by_id, user.id, access_level=2)
    except Exception:
        pass

    token = create_access_token(data={"sub": user.username})
    return {"access_token": token}


@router.post("/token", response_model=schemas.Token)
def login(user_in: schemas.UserLogin, db: Session = Depends(get_db)):
    user = get_user_by_username(db, user_in.username)
    if not user or not verify_password(user_in.password, user.hashed_password):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Неверные учётные данные")
    token = create_access_token(data={"sub": user.username})
    return {"access_token": token}


@router.get("/me", response_model=schemas.UserOut)
def me(current_user: models.User = Depends(get_current_user)):
    return current_user


# ---------- Приглашения ----------

@router.post("/invite", response_model=schemas.InvitationOut)
def generate_invite(
    request: schemas.InvitationCreate,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    """Генерирует новый код приглашения. Один код = одна регистрация."""
    invitation = generate_invitation(db, current_user.id, request.expires_in_days)
    return invitation


@router.get("/invites", response_model=List[schemas.InvitationListOut])
def list_my_invites(
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    """Возвращает все приглашения, созданные текущим пользователем."""
    invitations = get_invitations_by_user(db, current_user.id)
    result = []
    for inv in invitations:
        used_by_username = None
        if inv.used_by_id:
            used_by = db.query(models.User).filter(models.User.id == inv.used_by_id).first()
            if used_by:
                used_by_username = used_by.username
        result.append(schemas.InvitationListOut(
            id=inv.id,
            code=inv.code,
            is_used=inv.is_used,
            expires_at=inv.expires_at,
            created_at=inv.created_at,
            used_by_username=used_by_username,
        ))
    return result


@router.get("/friends")
def list_invited_friends(
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    """Пользователи, которых пригласил текущий пользователь."""
    friends = (
        db.query(models.User)
        .filter(models.User.invited_by_id == current_user.id)
        .order_by(models.User.created_at.asc())
        .all()
    )
    result = []
    for f in friends:
        subs_count = (
            db.query(models.Submission)
            .filter(models.Submission.user_id == f.id, models.Submission.status == models.SubmissionStatus.DONE)
            .count()
        )
        result.append({
            "id": f.id,
            "username": f.username,
            "created_at": f.created_at.isoformat() if f.created_at else None,
            "current_season_rating": f.current_season_rating or 0,
            "submissions_count": subs_count,
        })
    return result


@router.delete("/invites/{invite_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_invite(
    invite_id: int,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    """Удалить неиспользованный ключ приглашения."""
    inv = (
        db.query(models.Invitation)
        .filter(models.Invitation.id == invite_id, models.Invitation.created_by_id == current_user.id)
        .first()
    )
    if not inv:
        raise HTTPException(status_code=404, detail="Приглашение не найдено")
    if inv.is_used:
        raise HTTPException(status_code=400, detail="Использованный ключ удалить нельзя — он уже привязан к регистрации")
    db.delete(inv)
    db.commit()
    return None


@router.post("/invites/{invite_id}/mark-used")
def mark_invite_used(
    invite_id: int,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    """Пометить ключ как использованный вручную (например, передан офлайн и уже не нужен)."""
    from datetime import datetime as _dt
    inv = (
        db.query(models.Invitation)
        .filter(models.Invitation.id == invite_id, models.Invitation.created_by_id == current_user.id)
        .first()
    )
    if not inv:
        raise HTTPException(status_code=404, detail="Приглашение не найдено")
    inv.is_used = True
    inv.used_at = _dt.utcnow()
    db.add(inv)
    db.commit()
    db.refresh(inv)
    return schemas.InvitationOut.model_validate(inv)
