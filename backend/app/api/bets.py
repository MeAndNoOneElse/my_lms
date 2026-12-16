from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session
from datetime import datetime, timedelta

from app.database import get_db
from app.auth import get_current_user
from app import schemas, models
from app.crud import create_notification, user_can_view_task, update_user_coins

router = APIRouter(prefix="/bets", tags=["bets"])

BET_TYPES = ("race", "quality", "combo", "challenge")


def _bet_out(db, bet):
    ch = db.query(models.User).filter(models.User.id == bet.challenger_id).first()
    op = db.query(models.User).filter(models.User.id == bet.opponent_id).first()
    task = db.query(models.Task).filter(models.Task.id == bet.task_id).first()
    return {
        "id": bet.id, "challenger_id": bet.challenger_id, "challenger_username": ch.username if ch else None,
        "opponent_id": bet.opponent_id, "opponent_username": op.username if op else None,
        "task_id": bet.task_id, "task_title": task.title if task else None,
        "bet_type": bet.bet_type, "amount": bet.amount,
        "deadline": bet.deadline.isoformat() if bet.deadline else None,
        "expires_at": bet.expires_at.isoformat() if bet.expires_at else None,
        "status": bet.status, "winner_id": bet.winner_id, "result_note": bet.result_note,
        "created_at": bet.created_at.isoformat() if bet.created_at else None,
    }


def _done_submission(db, bet, user_id, require_positive=False):
    """Первая зачтённая сдача пользователя ПОСЛЕ старта пари (принятия)."""
    since = bet.accepted_at or bet.created_at
    subs = (
        db.query(models.Submission)
        .filter(models.Submission.task_id == bet.task_id, models.Submission.user_id == user_id,
                models.Submission.status == models.SubmissionStatus.DONE)
        .order_by(models.Submission.checked_at.asc())
        .all()
    )
    for sub in subs:
        if require_positive and not (sub.final_score and sub.final_score > 0):
            continue
        when = sub.checked_at or sub.created_at
        if since and when and when < since:
            continue
        return sub
    return None


def _payout(db, bet, winner_id, note):
    bet.status = "resolved"
    bet.winner_id = winner_id
    bet.result_note = note
    bet.resolved_at = datetime.utcnow()
    db.add(bet)
    winner = db.query(models.User).filter(models.User.id == winner_id).first()
    if winner:
        update_user_coins(db, winner, bet.amount * 2, type="bet_win", description=f"Выигрыш пари #{bet.id}: {note}")
    for uid in (bet.challenger_id, bet.opponent_id):
        create_notification(db, uid, "bet_resolved",
                            "Пари выиграно: +" + str(bet.amount * 2) + " монет" if uid == winner_id else "Пари проиграно",
                            note, "/bets")
    db.commit()


def _refund_both(db, bet, note):
    bet.status = "refunded"
    bet.result_note = note
    bet.resolved_at = datetime.utcnow()
    db.add(bet)
    for uid in (bet.challenger_id, bet.opponent_id):
        u = db.query(models.User).filter(models.User.id == uid).first()
        if u:
            update_user_coins(db, u, bet.amount, type="bet_refund", description=f"Возврат ставки пари #{bet.id}: {note}")
        create_notification(db, uid, "bet_refunded", "Ставка возвращена", note, "/bets")
    db.commit()


def resolve_bet(db: Session, bet) -> models.Bet:
    """Ленивое разрешение пари по фактическим сдачам и срокам (вызывается при чтении и после сдач)."""
    now = datetime.utcnow()
    if bet.status == "pending":
        expiry0 = bet.expires_at or bet.deadline
        if expiry0 and now > expiry0:
            bet.status = "refunded"
            bet.result_note = "Срок ожидания пари истёк, ставка возвращена вызвавшему"
            bet.resolved_at = now
            db.add(bet)
            ch = db.query(models.User).filter(models.User.id == bet.challenger_id).first()
            if ch:
                update_user_coins(db, ch, bet.amount, type="bet_refund", description=f"Возврат ставки истёкшего пари #{bet.id}")
            create_notification(db, bet.challenger_id, "bet_refunded", "Ставка возвращена", "Вызванный не ответил в срок — пари истекло, ставка возвращена.", "/bets")
            db.commit()
        return bet
    if bet.status != "active":
        return bet
    now = datetime.utcnow()
    _rp = bet.bet_type in ("race", "challenge")
    ch_sub = _done_submission(db, bet, bet.challenger_id, require_positive=_rp)
    op_sub = _done_submission(db, bet, bet.opponent_id, require_positive=_rp)

    if bet.bet_type == "challenge":
        # Вызванный должен был сдать задачу к сроку bet.deadline
        if op_sub and bet.deadline and (op_sub.checked_at or op_sub.created_at) <= bet.deadline:
            _payout(db, bet, bet.opponent_id, "Вызванный сдал задачу до срока")
            return bet
        if bet.deadline and now > bet.deadline:
            _payout(db, bet, bet.challenger_id, "Вызванный не сдал задачу до срока")
        return bet

    if bet.bet_type == "race":
        if ch_sub and op_sub:
            winner = bet.challenger_id if (ch_sub.checked_at or ch_sub.created_at) <= (op_sub.checked_at or op_sub.created_at) else bet.opponent_id
            _payout(db, bet, winner, "Гонка: раньше зачтена сдача")
            return bet
        if ch_sub or op_sub:
            winner = bet.challenger_id if ch_sub else bet.opponent_id
            _payout(db, bet, winner, "Гонка: сдачу успел только победитель")
            return bet
    elif bet.bet_type in ("quality", "combo"):
        _task_row = db.query(models.Task).filter(models.Task.id == bet.task_id).first()
        _expiry = bet.expires_at or bet.deadline
        _waiting = False
        for _sx in (ch_sub, op_sub):
            if _sx and (_sx.defense_status or "") == "pending":
                _waiting = True
        if _task_row and _task_row.task_type == "live_check" and not (_expiry and now > _expiry):
            _waiting = True  # живые отзывы ещё могут изменить балл — ждём срока
        if _waiting:
            return bet
        if ch_sub and op_sub:
            ch_score, op_score = ch_sub.final_score or 0, op_sub.final_score or 0
            if ch_score != op_score:
                _payout(db, bet, bet.challenger_id if ch_score > op_score else bet.opponent_id, f"Качество: {max(ch_score, op_score)} против {min(ch_score, op_score)}")
            elif bet.bet_type == "combo":
                winner = bet.challenger_id if (ch_sub.checked_at or ch_sub.created_at) <= (op_sub.checked_at or op_sub.created_at) else bet.opponent_id
                _payout(db, bet, winner, "Комбо: равенство по баллам, победила ранняя сдача")
            else:
                _refund_both(db, bet, "Качество: ничья по баллам, ставки возвращены")
            return bet
    # Срок жизни истёк без результата
    expiry = bet.expires_at or bet.deadline
    if expiry and now > expiry:
        if bet.bet_type in ("quality", "combo") and (ch_sub or op_sub) and not (ch_sub and op_sub):
            winner = bet.challenger_id if ch_sub else bet.opponent_id
            _payout(db, bet, winner, "Срок пари истёк: сдача только у победителя")
        else:
            _refund_both(db, bet, "Срок пари истёк без результата, ставки возвращены")
    return bet


@router.post("/", status_code=201)
def create_bet(req: schemas.BetCreate, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    if req.bet_type not in BET_TYPES:
        raise HTTPException(status_code=400, detail="Тип пари: race, quality, combo или challenge")
    if req.opponent_id == current_user.id:
        raise HTTPException(status_code=400, detail="Нельзя спорить с самим собой")
    if not req.amount or req.amount <= 0:
        raise HTTPException(status_code=400, detail="Ставка должна быть положительной")
    if req.amount > 100000:
        raise HTTPException(status_code=400, detail="Ставка слишком большая")
    opponent = db.query(models.User).filter(models.User.id == req.opponent_id).first()
    if not opponent:
        raise HTTPException(status_code=404, detail="Соперник не найден")
    task = db.query(models.Task).filter(models.Task.id == req.task_id).first()
    if not task:
        raise HTTPException(status_code=404, detail="Задача не найдена")
    if not user_can_view_task(db, task, current_user.id) or not user_can_view_task(db, task, opponent.id):
        raise HTTPException(status_code=400, detail="Задача должна быть доступна обоим участникам пари")
    if bet_type_deadline_required(req):
        pass
    if req.bet_type == "challenge" and not req.deadline:
        raise HTTPException(status_code=400, detail="Для вызова «не сделает до срока» нужен дедлайн пари")
    # Исход не должен быть известен заранее: уже зачтённые сдачи по задаче запрещают пари
    _past_done = db.query(models.Submission).filter(
        models.Submission.task_id == task.id,
        models.Submission.status == models.SubmissionStatus.DONE,
        models.Submission.final_score > 0,
    ).all()
    _past_users = {x.user_id for x in _past_done}
    if req.bet_type == "challenge" and opponent.id in _past_users:
        raise HTTPException(status_code=400, detail="Соперник уже сдал эту задачу — вызов «не сделает» нечестен")
    if req.bet_type in ("race", "quality", "combo") and (current_user.id in _past_users or opponent.id in _past_users):
        raise HTTPException(status_code=400, detail="Задача уже сдана одним из участников — пари на неё закрыто")
    if current_user.coins < req.amount:
        raise HTTPException(status_code=400, detail="Недостаточно монет для ставки")
    existing = db.query(models.Bet).filter(
        models.Bet.challenger_id == current_user.id, models.Bet.opponent_id == opponent.id,
        models.Bet.task_id == task.id, models.Bet.status.in_(["pending", "active"]),
    ).first()
    if existing:
        raise HTTPException(status_code=400, detail="У вас уже есть активное пари с этим соперником по этой задаче")
    # Эскроу вызвавшего
    current_user.coins -= req.amount
    db.add(current_user)
    from app.crud import Transaction
    db.add(Transaction(user_id=current_user.id, amount=-req.amount, type="bet_hold", description=f"Ставка в пари по задаче #{task.id}"))
    expires = req.deadline if req.bet_type == "challenge" else (task.deadline or (datetime.utcnow() + timedelta(days=7)))
    bet = models.Bet(
        challenger_id=current_user.id, opponent_id=opponent.id, task_id=task.id,
        bet_type=req.bet_type, amount=req.amount, deadline=req.deadline,
        expires_at=expires, status="pending",
    )
    db.add(bet)
    db.commit()
    db.refresh(bet)
    create_notification(db, opponent.id, "bet_created", f"Вызов на пари: {current_user.username}", f"Ставка {req.amount} монет по задаче «{task.title}». Принять или отклонить на странице пари.", "/bets")
    db.commit()
    return _bet_out(db, bet)


def bet_type_deadline_required(req):
    return False


@router.get("/")
def list_my_bets(db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    bets = db.query(models.Bet).filter(
        (models.Bet.challenger_id == current_user.id) | (models.Bet.opponent_id == current_user.id)
    ).order_by(models.Bet.id.desc()).all()
    out = []
    for bet in bets:
        resolve_bet(db, bet)
        out.append(_bet_out(db, bet))
    return out


@router.post("/{bet_id}/accept")
def accept_bet(bet_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    bet = db.query(models.Bet).filter(models.Bet.id == bet_id).first()
    if not bet:
        raise HTTPException(status_code=404, detail="Пари не найдено")
    resolve_bet(db, bet)
    if bet.opponent_id != current_user.id or bet.status != "pending":
        raise HTTPException(status_code=400, detail="Принять может только вызванный, пока пари ожидает и не истекло")
    if current_user.coins < bet.amount:
        raise HTTPException(status_code=400, detail="Недостаточно монет для ставки")
    current_user.coins -= bet.amount
    db.add(current_user)
    from app.crud import Transaction
    db.add(Transaction(user_id=current_user.id, amount=-bet.amount, type="bet_hold", description=f"Ставка в пари #{bet.id}"))
    bet.status = "active"
    bet.accepted_at = datetime.utcnow()
    db.add(bet)
    db.commit()
    create_notification(db, bet.challenger_id, "bet_accepted", "Пари принято", f"Соперник принял пари на {bet.amount} монет (задача #{bet.task_id}).", "/bets")
    db.commit()
    resolve_bet(db, bet)
    return _bet_out(db, bet)


@router.post("/{bet_id}/decline")
def decline_bet(bet_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    bet = db.query(models.Bet).filter(models.Bet.id == bet_id).first()
    if not bet:
        raise HTTPException(status_code=404, detail="Пари не найдено")
    if bet.opponent_id != current_user.id or bet.status != "pending":
        raise HTTPException(status_code=400, detail="Отклонить может только вызванный, пока пари ожидает")
    bet.status = "declined"
    bet.resolved_at = datetime.utcnow()
    db.add(bet)
    challenger = db.query(models.User).filter(models.User.id == bet.challenger_id).first()
    if challenger:
        update_user_coins(db, challenger, bet.amount, type="bet_refund", description=f"Возврат ставки отклонённого пари #{bet.id}")
    create_notification(db, bet.challenger_id, "bet_declined", "Пари отклонено", "Вызванный отклонил вызов, ставка возвращена.", "/bets")
    db.commit()
    return _bet_out(db, bet)


@router.post("/{bet_id}/cancel")
def cancel_bet(bet_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    bet = db.query(models.Bet).filter(models.Bet.id == bet_id).first()
    if not bet:
        raise HTTPException(status_code=404, detail="Пари не найдено")
    if bet.challenger_id != current_user.id or bet.status != "pending":
        raise HTTPException(status_code=400, detail="Отменить может только вызвавший, пока пари ожидает")
    bet.status = "cancelled"
    bet.resolved_at = datetime.utcnow()
    db.add(bet)
    update_user_coins(db, current_user, bet.amount, type="bet_refund", description=f"Возврат ставки отменённого пари #{bet.id}")
    create_notification(db, bet.opponent_id, "bet_cancelled", "Пари отменено", "Вызвавший отменил вызов.", "/bets")
    db.commit()
    return _bet_out(db, bet)
