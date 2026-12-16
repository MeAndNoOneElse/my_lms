from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session
from typing import List

from app.database import get_db
from app.auth import get_current_user
from app.crud import (
    get_items, get_item, buy_item, get_user_items, use_item,
    get_boxes, open_user_box, get_user_unopened_boxes, buy_box,
    buy_real_currency, create_redemption, confirm_redemption, cancel_redemption,
    get_my_redemptions, get_pending_redemptions_for_others,
    REAL_CURRENCY_PRICES, REAL_CURRENCY_LABELS,
)
from app import schemas, models

router = APIRouter(prefix="/shop", tags=["shop"])


@router.get("/items", response_model=List[schemas.ItemOut])
def list_items(db: Session = Depends(get_db)):
    return get_items(db)


@router.post("/items/buy", response_model=schemas.UserItemOut)
def buy_item_endpoint(
    request: schemas.BuyItemRequest,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    user_item = buy_item(db, current_user, request.item_id)
    if not user_item:
        raise HTTPException(status_code=400, detail="Не удалось купить предмет (недостаточно монет или предмет не найден)")
    try:
        from app.crud import create_notification
        create_notification(db, current_user.id, "purchase", f"Куплен предмет: {user_item.item.name if user_item.item else ''}", "Предмет уже в вашем хранилище.", "/inventory")
        db.commit()
    except Exception:
        pass
    return user_item


@router.get("/items/mine", response_model=List[schemas.UserItemOut])
def my_items(
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    return get_user_items(db, current_user.id)


@router.post("/items/{user_item_id}/use")
def use_item_endpoint(
    user_item_id: int,
    request: schemas.UseItemRequest = schemas.UseItemRequest(),
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    try:
        ui = use_item(db, current_user.id, user_item_id, request.target_type, request.target_id)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    if not ui:
        raise HTTPException(status_code=400, detail="Не удалось использовать предмет")
    try:
        from app.crud import create_notification
        create_notification(db, current_user.id, "item_used", "Предмет использован", "Предмет применён из хранилища.", "/inventory")
        db.commit()
    except Exception:
        pass
    return {"message": "Предмет использован"}


def _user_box_out(db: Session, user_box) -> dict:
    box = db.query(models.Box).filter(models.Box.id == user_box.box_id).first()
    item = None
    if user_box.item_id:
        item = db.query(models.Item).filter(models.Item.id == user_box.item_id).first()
    won_box = None
    if getattr(user_box, "won_box_id", None):
        won_box = db.query(models.Box).filter(models.Box.id == user_box.won_box_id).first()
    return {
        "id": user_box.id,
        "box_id": user_box.box_id,
        "box_name": box.name if box else "",
        "box_level": box.level if box else 1,
        "item_id": user_box.item_id,
        "item_name": item.name if item else None,
        "won_coins": getattr(user_box, "won_coins", None),
        "won_currency_code": getattr(user_box, "won_currency_code", None),
        "won_currency_amount": getattr(user_box, "won_currency_amount", None),
        "won_box_id": getattr(user_box, "won_box_id", None),
        "won_box_name": won_box.name if won_box else None,
        "opened_at": user_box.opened_at,
        "is_opened": bool(getattr(user_box, "is_opened", False)),
    }


@router.post("/boxes/buy", response_model=schemas.UserBoxOut)
def buy_box_endpoint(
    request: schemas.BuyBoxRequest,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    user_box = buy_box(db, current_user, request.box_id)
    if not user_box:
        raise HTTPException(status_code=400, detail="Не удалось купить коробку (недостаточно монет или коробка не найдена)")
    try:
        from app.crud import create_notification
        create_notification(db, current_user.id, "purchase", "Куплена коробка", "Коробка уже в хранилище — откройте её с анимацией.", "/inventory")
        db.commit()
    except Exception:
        pass
    return _user_box_out(db, user_box)


@router.post("/boxes/open", response_model=schemas.UserBoxOut)
def open_box_endpoint(
    request: schemas.OpenUserBoxRequest,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    user_box = open_user_box(db, current_user, request.user_box_id)
    if not user_box:
        raise HTTPException(status_code=400, detail="Не удалось открыть коробку")
    out = _user_box_out(db, user_box)
    try:
        from app.crud import create_notification, check_achievements
        won = out.get("item_name") or (f"Монеты ×{out['won_coins']}" if out.get("won_coins") else None) or (f"{out['won_currency_code']} ×{out['won_currency_amount']}" if out.get("won_currency_code") else None) or (f"Вложенная коробка: {out.get('won_box_name')}" if out.get("won_box_name") else out.get("box_name"))
        create_notification(db, current_user.id, "box_opened", f"Выпало из коробки: {won}", "Подробности — в хранилище.", "/inventory")
        db.commit()
        check_achievements(db, current_user)
    except Exception:
        pass
    return out


@router.get("/boxes/unopened", response_model=List[schemas.UserBoxOut])
def my_unopened_boxes(
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    boxes = get_user_unopened_boxes(db, current_user.id)
    return [_user_box_out(db, b) for b in boxes]


@router.get("/boxes", response_model=List[schemas.BoxOut])
def list_boxes(db: Session = Depends(get_db)):
    boxes = db.query(models.Box).all()
    result = []
    for box in boxes:
        box_items = db.query(models.BoxItem).filter(models.BoxItem.box_id == box.id).all()
        items_out = []
        for bi in box_items:
            item = None
            contained_box = None
            if bi.item_id:
                item = db.query(models.Item).filter(models.Item.id == bi.item_id).first()
            if bi.contained_box_id:
                contained_box = db.query(models.Box).filter(models.Box.id == bi.contained_box_id).first()
            items_out.append({
                "coins_amount": getattr(bi, "coins_amount", None),
                "currency_code": getattr(bi, "currency_code", None),
                "currency_amount": getattr(bi, "currency_amount", None),
                "item_id": bi.item_id,
                "item_name": item.name if item else None,
                "contained_box_id": bi.contained_box_id,
                "contained_box_name": contained_box.name if contained_box else None,
                "contained_box_level": contained_box.level if contained_box else None,
                "probability": bi.probability,
            })
        result.append({
            "id": box.id,
            "code": box.code,
            "name": box.name,
            "description": box.description,
            "cost_coins": box.cost_coins,
            "level": box.level,
            "items": items_out,
        })
    return result


# ---------- Реальная валюта: покупка за монеты и списание после покупки друзьями в реале ----------
def _redemption_out(req, current_user_id: int) -> dict:
    confirmers = []
    confirmed_by_me = False
    for c in (req.confirmations or []):
        name = c.user.username if c.user else str(c.user_id)
        confirmers.append(name)
        if c.user_id == current_user_id:
            confirmed_by_me = True
    return {
        "id": req.id,
        "user_id": req.user_id,
        "username": req.user.username if req.user else None,
        "currency": req.currency,
        "amount": req.amount,
        "status": req.status,
        "needed_confirmations": req.needed_confirmations,
        "confirmations_count": len(confirmers),
        "confirmed_by_me": confirmed_by_me,
        "confirmers": confirmers,
        "created_at": req.created_at,
        "completed_at": req.completed_at,
    }


@router.get("/currency/prices")
def real_currency_prices():
    return {
        code: {"price_coins": price, "label": REAL_CURRENCY_LABELS.get(code, code)}
        for code, price in REAL_CURRENCY_PRICES.items()
    }


@router.post("/currency/buy")
def buy_real_currency_endpoint(
    request: schemas.BuyRealCurrencyRequest,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    user = buy_real_currency(db, current_user, request.currency, request.amount)
    if not user:
        raise HTTPException(status_code=400, detail="Не удалось купить реальную валюту (недостаточно монет или неверная валюта)")
    try:
        from app.crud import create_notification
        create_notification(db, current_user.id, "currency_bought", "Куплена реальная валюта", f"{request.currency} ×{request.amount} зачислено на баланс.", "/shop")
        db.commit()
    except Exception:
        pass
    return {
        "currency": request.currency,
        "amount": request.amount,
        "balance": getattr(user, request.currency),
        "coins": user.coins,
    }


@router.post("/currency/redeem", response_model=schemas.RedemptionOut, status_code=201)
def create_redemption_endpoint(
    request: schemas.RedemptionCreate,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    req = create_redemption(db, current_user, request.currency, request.amount)
    if not req:
        raise HTTPException(status_code=400, detail="Недостаточно валюты на балансе или неверная валюта")
    # Перезагружаем с подтверждениями для сериализатора
    req = db.query(models.RedemptionRequest).filter(models.RedemptionRequest.id == req.id).first()
    try:
        from app.crud import create_notification
        create_notification(db, req.user_id, "redemption_confirmed", f"Покупка подтверждена: {req.currency} ×{req.amount}", "Друг отметил покупку в реальной жизни." + (" Заявка завершена, валюта списана." if req.status == "completed" else ""), "/shop")
        db.commit()
    except Exception:
        pass
    return _redemption_out(req, current_user.id)


@router.get("/currency/redeem/mine", response_model=List[schemas.RedemptionOut])
def my_redemptions(db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    return [_redemption_out(r, current_user.id) for r in get_my_redemptions(db, current_user.id)]


@router.get("/currency/redeem/pending", response_model=List[schemas.RedemptionOut])
def pending_redemptions(db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    return [_redemption_out(r, current_user.id) for r in get_pending_redemptions_for_others(db, current_user.id)]


@router.post("/currency/redeem/{redemption_id}/confirm", response_model=schemas.RedemptionOut)
def confirm_redemption_endpoint(
    redemption_id: int,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    try:
        req = confirm_redemption(db, current_user, redemption_id)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    req = db.query(models.RedemptionRequest).filter(models.RedemptionRequest.id == req.id).first()
    return _redemption_out(req, current_user.id)


@router.post("/currency/redeem/{redemption_id}/cancel", response_model=schemas.RedemptionOut)
def cancel_redemption_endpoint(
    redemption_id: int,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    req = cancel_redemption(db, current_user, redemption_id)
    if not req:
        raise HTTPException(status_code=400, detail="Не удалось отменить заявку")
    return _redemption_out(req, current_user.id)
