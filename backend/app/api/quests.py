from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from app.database import get_db
from app.auth import get_current_user
from app import schemas, models
from app.crud import get_weekly_quests, current_week_key, weekly_quests_for_week, create_notification, update_user_coins

router = APIRouter(prefix="/quests", tags=["quests"])


@router.get("/weekly", response_model=list[schemas.WeeklyQuestOut])
def my_weekly_quests(db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    return get_weekly_quests(db, current_user)


@router.post("/weekly/{code}/claim")
def claim_weekly_quest(code: str, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    week_key, _ws = current_week_key()
    quests = {q["code"]: q for q in get_weekly_quests(db, current_user)}
    quest = quests.get(code)
    if not quest:
        raise HTTPException(status_code=404, detail="Квест не найден на этой неделе")
    if not quest["completed"]:
        raise HTTPException(status_code=400, detail="Квест ещё не выполнен")
    if quest["claimed"]:
        raise HTTPException(status_code=400, detail="Награда уже получена")
    db.add(models.WeeklyQuestClaim(user_id=current_user.id, week_key=week_key, quest_code=code))
    db.commit()
    update_user_coins(db, current_user, quest["reward_coins"], type="weekly_quest", description=f"Еженедельный квест: {quest['title']}")
    create_notification(db, current_user.id, "quest_reward", f"Награда за квест: +{quest['reward_coins']} монет", f"Выполнен квест недели «{quest['title']}».", "/quests")
    db.commit()
    return {"message": f"Начислено {quest['reward_coins']} монет", "coins": current_user.coins}
