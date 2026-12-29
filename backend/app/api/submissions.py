import asyncio

from fastapi import APIRouter, Depends, HTTPException, BackgroundTasks, Response
from pydantic import computed_field
from sqlalchemy.orm import Session
from typing import Optional
from datetime import datetime

from app.database import get_db
from app.auth import get_current_user
from app.crud import (
    get_submission, get_user_submissions, update_submission_result,
    get_tasks, get_task,
)
from app.llm import check_submission_with_llm
from app import schemas, models
from app.config import settings
from app.submission_ci import CiStatus, fetch_ci_status, parse_ci_link

router = APIRouter(prefix="/submissions", tags=["submissions"])


class SubmissionDetail(schemas.SubmissionOut):
    @computed_field
    @property
    def git_ci_url(self) -> str | None:
        reference = parse_ci_link(self.git_link)
        return reference.url if reference else None


@router.get("/", response_model=list[schemas.SubmissionOut])
def list_my_submissions(
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    return get_user_submissions(db, current_user.id)


def _get_visible_submission(
    sub_id: int,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    sub = get_submission(db, sub_id)
    if not sub:
        raise HTTPException(status_code=404, detail="Сдача не найдена")
    if sub.user_id != current_user.id:
        # Живую проверку могут смотреть ревьюеры и автор задачи, остальным — чужая сдача
        from app.crud import user_can_view_task
        task = db.query(models.Task).filter(models.Task.id == sub.task_id).first()
        eligible = False
        if task and task.task_type == "live_check" and user_can_view_task(db, task, current_user.id):
            eligible = current_user.id in _eligible_reviewer_ids(db, task, sub) or task.author_id == current_user.id
        if not eligible:
            raise HTTPException(status_code=403, detail="Чужая сдача")
    return sub


@router.get("/{sub_id}", response_model=SubmissionDetail)
def get_submission_endpoint(sub: models.Submission = Depends(_get_visible_submission)):
    return sub


@router.post("/{sub_id}/ci-status")
async def check_ci_status(
    response: Response,
    sub: models.Submission = Depends(_get_visible_submission),
) -> dict[str, CiStatus]:
    response.headers["Cache-Control"] = "no-store"
    return {"status": await fetch_ci_status(sub.git_link)}


@router.post("/{sub_id}/check")
def check_submission_endpoint(
    sub_id: int,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    sub = get_submission(db, sub_id)
    if not sub:
        raise HTTPException(status_code=404, detail="Сдача не найдена")
    if sub.user_id != current_user.id:
        raise HTTPException(status_code=403, detail="Чужая сдача")
    if sub.status not in ("pending_server", "error"):
        raise HTTPException(status_code=400, detail="Сдача уже проверялась")

    task = get_task(db, sub.task_id)
    if not task:
        raise HTTPException(status_code=404, detail="Задача не найдена")

    # Статус: на проверке сервером (уже установлен при создании)
    # Переходим к проверке LLM
    sub.status = "pending_llm"
    db.add(sub)
    db.commit()

    # Фоновая проверка LLM (объём D берётся из создания задачи, не переоценивается)
    background_tasks.add_task(
        run_llm_check,
        db=db,
        sub_id=sub_id,
        task_description=task.description,
        criteria=task.criteria,
        task_deadline=task.deadline,
        task_k_hard=task.k_hard,
        task_d=task.d,
        report_text=sub.report_text,
        git_link=sub.git_link,
        user_id=current_user.id,
        task_id=task.id,
        task_type=task.task_type,
    )
    return {"message": "Отправлено на проверку LLM", "status": "pending_llm"}


def _read_submission_files_text(task_id, sub_id):
    """Тексты прикреплённых к сдаче файлов для промпта LLM (файлы ещё на диске до проверки)."""
    from pathlib import Path
    from app.config import settings
    dir_path = Path(settings.FILE_STORAGE_PATH) / f"task_{task_id}" / f"submission_{sub_id}"
    texts = []
    if dir_path.exists():
        for f in sorted(dir_path.iterdir()):
            if f.is_file():
                try:
                    content = f.read_bytes().decode("utf-8", errors="replace")[:8000]
                except Exception:
                    content = "[бинарный файл]"
                texts.append(f"--- {f.name} ---\n{content}")
    return texts


def _task_prompt(db, task_id, prompt_type):
    """Текст версии промпта задачи (или последняя одобренная контура)."""
    from app.crud import get_prompt_text
    task = db.query(models.Task).filter(models.Task.id == task_id).first() if task_id else None
    vids = (getattr(task, "prompt_version_ids", None) or {}) if task else {}
    text, _vid = get_prompt_text(db, prompt_type, task.group_id if task else None, vids.get(prompt_type))
    return text


async def run_llm_check(db, sub_id, task_description, criteria, task_deadline, task_k_hard, report_text, git_link, user_id, task_id=None, task_type='normal', task_d=None):
    # Объём D не переоценивается: если task_d не передали — берём из задачи в БД
    if task_d is None and task_id:
        _t = db.query(models.Task).filter(models.Task.id == task_id).first()
        task_d = _t.d if _t else None
    _check_prompt = _task_prompt(db, task_id, "submission_check")
    result = await check_submission_with_llm(
        task_description=task_description,
        criteria=criteria,
        weight=0,  # вес больше не используется в формуле, передаём 0 для совместимости
        report_text=report_text,
        git_link=git_link,
        files=_read_submission_files_text(task_id, sub_id) if task_id else None,
        user_id=user_id,
        db=db,
        prompt_version=settings.PROMPT_VERSION,
        task_d=task_d,
        prompt_override=_check_prompt or None,
    )
    # Повторные попытки при временных ошибках бесплатного тарифа (429 и т.п.)
    for _delay in (5, 15):
        if "error" not in result:
            break
        await asyncio.sleep(_delay)
        result = await check_submission_with_llm(
            task_description=task_description,
            criteria=criteria,
            weight=0,
            report_text=report_text,
            git_link=git_link,
            files=_read_submission_files_text(task_id, sub_id) if task_id else None,
            user_id=user_id,
            db=db,
            prompt_version=settings.PROMPT_VERSION,
            task_d=task_d,
            prompt_override=_check_prompt or None,
        )

    # «Вторая попытка» НЕ срабатывает автоматически: это повторная отправка
    # пользователем (копия предыдущей попытки + файлы заново), см. tasks.py submit_report.
    if "error" in result:
        update_submission_result(
            db, sub_id,
            status="error",
            llm_response=result.get("response") or result.get("error"),
            prompt_used=result.get("prompt"),
        )
        try:
            from app.crud import create_notification
            create_notification(db, user_id, "check_failed", "Проверка отчёта не удалась", "LLM не ответила (например, лимит бесплатного тарифа). Повторите проверку кнопкой на странице сдачи.", f"/submission/{sub_id}")
            db.commit()
        except Exception:
            pass
        return

    update_submission_result(
        db, sub_id,
        status="done",
        d=task_d,
        s_comp=result.get("s_comp"),
        k_match=result.get("k_match"),
        ai=result.get("ai"),
        justification=result.get("justification"),
        prompt_used=result.get("prompt"),
        llm_response=result.get("response"),
        prompt_version=settings.PROMPT_VERSION,
        llm_model="nemotron-3.5-super-vl",
        task_deadline=task_deadline,
        task_k_hard=task_k_hard,
        task_d=task_d,
    )

    # Начисляем рейтинг (основа экономики: рейтинг → монеты → магазин)
    # и монеты за итоговый балл (1 монета за 1 балл)
    from app.crud import update_user_coins, get_submission
    updated_sub = get_submission(db, sub_id)
    user = db.query(models.User).filter(models.User.id == user_id).first()
    final = int(updated_sub.final_score or 0) if updated_sub else 0
    # Исходный S от LLM храним отдельно; для live_check LLM-часть капаем в 100 (живая часть добавляется отзывами)
    if updated_sub:
        updated_sub.llm_score = final
        if task_type == "live_check":
            credit_amt = min(final, 100)
            updated_sub.final_score = credit_amt
            updated_sub.live_credited = credit_amt
            final = credit_amt
        db.add(updated_sub)
        db.commit()
        db.refresh(updated_sub)
    if user and updated_sub and final:
        user.current_season_rating = (user.current_season_rating or 0) + final
        db.add(user)
        db.commit()
        update_user_coins(db, user, final, type="task", description=f"Задача #{sub_id}")
    # Уведомление сдававшему — всегда (и при 0 рейтинга, и при защите):
    # раньше при final_score=0 уведомления не было вовсе.
    try:
        from app.crud import create_notification, check_achievements
        if task_type == "defense":
            title = f"Проверка завершена: +{final} рейтинга"
            body = "LLM проверила отчёт. Если отчёт зачтён, вопросы защиты уже готовы на отдельной странице."
            link = f"/submission/{sub_id}"
        elif final:
            title = f"Проверка завершена: +{final} рейтинга"
            body = "LLM проверила ваш отчёт. Подробности и обоснование — на странице сдачи."
            link = f"/submission/{sub_id}"
        else:
            title = "Проверка завершена: +0 рейтинга"
            body = "LLM не зачла отчёт (подробности и обоснование — на странице сдачи). Можно доработать и сдать повторно, если задача это допускает."
            link = f"/submission/{sub_id}"
        create_notification(db, user_id, "check_done", title, body, link)
        db.commit()
        if user:
            check_achievements(db, user)
    except Exception:
        pass

    try:
        from app.crud import maybe_check_team_bonus
        if task_id:
            maybe_check_team_bonus(db, task_id)
    except Exception:
        pass

    # Задачи с защитой: если LLM зачла отчёт (K_match >= 0.6), сразу готовим
    # проверочные вопросы — пользователь ответит на отдельной странице в любое время.
    if task_type == "defense" and (result.get("k_match") or 0) >= 0.6:
        sub_row = db.query(models.Submission).filter(models.Submission.id == sub_id).first()
        if sub_row and not sub_row.defense_questions:
            try:
                from app.llm import generate_defense_questions
                questions = await generate_defense_questions(
                    task_description=task_description,
                    criteria=criteria,
                    report_text=report_text,
                    git_link=git_link,
                    db=db,
                    user_id=user_id,
                    prompt_override=_task_prompt(db, task_id, "defense_generate") or None,
                )
                sub_row.defense_questions = questions
                sub_row.defense_status = "pending"
                try:
                    from app.crud import create_notification
                    create_notification(db, user_id, "defense_ready", "Готовы вопросы защиты", "Ответьте на проверочные вопросы на отдельной странице защиты.", f"/defense/{sub_id}")
                except Exception:
                    pass
            except Exception:
                sub_row.defense_status = "generation_failed"
                try:
                    from app.crud import create_notification
                    create_notification(db, user_id, "defense_failed", "Вопросы защиты не сгенерировались", "LLM не ответила при генерации вопросов. Откройте страницу защиты и нажмите «Сгенерировать вопросы» ещё раз.", f"/defense/{sub_id}")
                except Exception:
                    pass
            db.add(sub_row)
            db.commit()



# ---------- Простые задачи: реальный балл вводит сам пользователь ----------
@router.post("/{sub_id}/real-score", response_model=SubmissionDetail)
def set_real_score(
    sub_id: int,
    request: schemas.RealScoreRequest,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    sub = get_submission(db, sub_id)
    if not sub:
        raise HTTPException(status_code=404, detail="Сдача не найдена")
    if sub.user_id != current_user.id:
        raise HTTPException(status_code=403, detail="Чужая сдача")
    task = get_task(db, sub.task_id)
    if not task or task.task_type != "simple":
        raise HTTPException(status_code=400, detail="Реальный балл можно ввести только для простой задачи")
    if sub.status != models.SubmissionStatus.DONE:
        raise HTTPException(status_code=400, detail="Сначала отметьте, что задачу написали")
    if request.score < 0 or request.score > 100:
        raise HTTPException(status_code=400, detail="Реальный балл должен быть от 0 до 100")

    additional = round((request.score / 100) * (task.d or 0) * 10 * (task.k_hard or 1.0))
    delta = additional - (sub.bonus_rating or 0)
    sub.real_score = request.score
    sub.bonus_rating = additional
    sub.final_score = 10 + additional
    db.add(sub)
    db.commit()

    if delta:
        current_user.current_season_rating = (current_user.current_season_rating or 0) + delta
        db.add(current_user)
        db.commit()
        from app.crud import update_user_coins
        update_user_coins(db, current_user, delta, type="task", description=f"Простая задача #{sub.task_id}: реальный балл {request.score}")
    try:
        from app.crud import check_achievements, create_notification
        if delta:
            create_notification(db, current_user.id, "simple_real_score", f"Реальный результат сохранён: +{delta} рейтинга", f"Вы ввели реальный результат {request.score}/100 по простой задаче. Итог по сдаче: {sub.final_score} рейтинга.", f"/submission/{sub.id}")
        else:
            create_notification(db, current_user.id, "simple_real_score", "Реальный результат сохранён", f"Вы ввели реальный результат {request.score}/100 по простой задаче. Итог по сдаче: {sub.final_score} рейтинга.", f"/submission/{sub.id}")
        db.commit()
        check_achievements(db, current_user)
    except Exception:
        pass
    db.refresh(sub)
    return sub


# ---------- Защита: вопросы, ответы, проверка ----------
def _sanitize_defense_questions(questions):
    clean = []
    for q in (questions or []):
        if q.get("type") == "test":
            clean.append({"type": "test", "question": q.get("question", ""), "options": q.get("options", [])})
        else:
            clean.append({"type": "open", "question": q.get("question", "")})
    return clean


@router.get("/{sub_id}/defense")
def get_defense(
    sub_id: int,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    sub = get_submission(db, sub_id)
    if not sub:
        raise HTTPException(status_code=404, detail="Сдача не найдена")
    if sub.user_id != current_user.id:
        raise HTTPException(status_code=403, detail="Чужая сдача")
    return {
        "submission_id": sub.id,
        "task_id": sub.task_id,
        "status": sub.status.value if hasattr(sub.status, "value") else str(sub.status),
        "defense_status": sub.defense_status or "none",
        "questions": _sanitize_defense_questions(sub.defense_questions),
        "answers": sub.defense_answers,
        "correct_count": sub.defense_correct_count,
        "bonus": sub.defense_bonus or 0,
        "needed_correct": 3,
        "final_score": sub.final_score,
        "k_match": sub.k_match,
        "has_questions": bool(sub.defense_questions),
    }


@router.post("/{sub_id}/defense/generate")
async def generate_defense(
    sub_id: int,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    sub = get_submission(db, sub_id)
    if not sub:
        raise HTTPException(status_code=404, detail="Сдача не найдена")
    if sub.user_id != current_user.id:
        raise HTTPException(status_code=403, detail="Чужая сдача")
    task = get_task(db, sub.task_id)
    if not task or task.task_type != "defense":
        raise HTTPException(status_code=400, detail="Защита доступна только для задач с защитой")
    if sub.defense_questions and sub.defense_status == "pending":
        return {"status": sub.defense_status, "has_questions": True}
    try:
        from app.llm import generate_defense_questions
        questions = await generate_defense_questions(
            task_description=task.description,
            criteria=task.criteria,
            report_text=sub.report_text,
            git_link=sub.git_link,
            db=db,
            user_id=current_user.id,
            prompt_override=_task_prompt(db, task.id, "defense_generate") or None,
        )
    except Exception as e:
        sub.defense_status = "generation_failed"
        db.add(sub)
        db.commit()
        try:
            from app.crud import create_notification
            create_notification(db, current_user.id, "defense_failed", "Вопросы защиты не сгенерировались", "LLM не ответила при генерации вопросов. Откройте страницу защиты и попробуйте ещё раз.", f"/defense/{sub.id}")
            db.commit()
        except Exception:
            pass
        raise HTTPException(status_code=502, detail=f"Не удалось сгенерировать вопросы защиты: {e}")
    sub.defense_questions = questions
    sub.defense_status = "pending"
    db.add(sub)
    db.commit()
    try:
        from app.crud import create_notification
        create_notification(db, current_user.id, "defense_ready", "Готовы вопросы защиты", "Ответьте на проверочные вопросы на отдельной странице защиты.", f"/defense/{sub.id}")
        db.commit()
    except Exception:
        pass
    return {"status": "pending", "has_questions": True, "questions_count": len(questions)}


@router.post("/{sub_id}/defense/answers")
async def submit_defense_answers(
    sub_id: int,
    request: schemas.DefenseAnswersRequest,
    db: Session = Depends(get_db),
    current_user: models.User = Depends(get_current_user),
):
    sub = get_submission(db, sub_id)
    if not sub:
        raise HTTPException(status_code=404, detail="Сдача не найдена")
    if sub.user_id != current_user.id:
        raise HTTPException(status_code=403, detail="Чужая сдача")
    if not sub.defense_questions:
        raise HTTPException(status_code=400, detail="Вопросы защиты ещё не готовы")
    if sub.defense_status == "passed":
        raise HTTPException(status_code=400, detail="Защита уже пройдена")

    questions = sub.defense_questions
    answers = request.answers or []
    results = []
    open_items = []
    open_indexes = []
    for i, q in enumerate(questions):
        ans = answers[i] if i < len(answers) else None
        if q.get("type") == "test":
            try:
                results.append(int(ans) == int(q.get("correct_index", -1)))
            except Exception:
                results.append(False)
        else:
            open_indexes.append(i)
            open_items.append({"question": q.get("question", ""), "expected_answer": q.get("expected_answer", ""), "answer": ans or ""})
            results.append(False)  # заполнится после LLM-проверки открытых
    if open_items:
        from app.llm import evaluate_open_answers
        open_results = await evaluate_open_answers(open_items, db=db, user_id=current_user.id, prompt_override=_task_prompt(db, sub.task_id, "defense_evaluate") or None)
        for j, idx in enumerate(open_indexes):
            results[idx] = bool(open_results[j]) if j < len(open_results) else False

    correct = sum(1 for r in results if r)
    bonus = correct * 5 if correct >= 3 else 0
    delta = bonus - (sub.defense_bonus or 0)
    sub.defense_answers = answers
    sub.defense_correct_count = correct
    sub.defense_bonus = bonus
    sub.defense_status = "passed" if correct >= 3 else "failed"
    if correct >= 3:
        sub.defense_passed_at = datetime.utcnow()
    if delta:
        sub.final_score = (sub.final_score or 0) + delta
    db.add(sub)
    db.commit()

    if delta:
        current_user.current_season_rating = (current_user.current_season_rating or 0) + delta
        db.add(current_user)
        db.commit()
        from app.crud import update_user_coins
        update_user_coins(db, current_user, delta, type="defense_bonus", description=f"Защита сдачи #{sub_id}: +{delta} за {correct} правильных ответов")

    try:
        from app.crud import create_notification, check_achievements
        if sub.defense_status == "passed":
            create_notification(db, current_user.id, "defense_done", f"Защита пройдена: +{bonus} рейтинга", f"Правильных ответов: {correct} из 5. Итоговый рейтинг по сдаче: {sub.final_score}.", f"/submission/{sub.id}")
        else:
            create_notification(db, current_user.id, "defense_done", f"Защита не пройдена ({correct} из 5)", "Нужно минимум 3 правильных ответа. Можно ответить заново на странице защиты.", f"/defense/{sub.id}")
        db.commit()
        check_achievements(db, current_user)
    except Exception:
        pass

    return {
        "status": sub.defense_status,
        "correct_count": correct,
        "needed_correct": 3,
        "bonus": bonus,
        "final_score": sub.final_score,
        "results": results,
    }


# ---------- Живая проверка (тип live_check): отзывы участников ----------
def _eligible_reviewer_ids(db, task, submission):
    """Кто вправе ревьюить: участники группы (без сдавшего и автора задачи);
    без группы — все пользователи, кроме сдавшего и автора."""
    excluded = {submission.user_id, task.author_id}
    if task.group_id:
        from app.crud import get_group_member_ids
        ids = get_group_member_ids(db, task.group_id)
    else:
        # Без группы вправе ревьюить только те, кто видит задачу (публичную);
        # личную задачу посторонний не видит — и ревьюить не вправе (иначе оценка вслепую по id)
        from app.crud import user_can_view_task
        ids = [u.id for u in db.query(models.User.id).all() if user_can_view_task(db, task, u.id)]
    return [i for i in ids if i not in excluded]


def _live_breakdown(db, sub, task):
    all_reviews = db.query(models.Review).filter(models.Review.submission_id == sub.id).all()
    eligible = _eligible_reviewer_ids(db, task, sub)
    # В расчёт идут только отзывы ещё вправе-проверять; выбывшие из контура не двигают итог задним числом
    reviews = [r for r in all_reviews if r.reviewer_id in set(eligible)]
    llm_part = min(sub.llm_score if sub.llm_score is not None else (sub.final_score or 0), 100)
    if reviews and eligible:
        avg = sum(r.score for r in reviews) / len(reviews)
        human_part = round(avg * len(reviews) / len(eligible))
    else:
        human_part = 0
    return {
        "llm_part": llm_part,
        "human_part": human_part,
        "total": llm_part + human_part,
        "eligible_count": len(eligible),
        "reviews_count": len(reviews),
    }


def _recompute_live(db, sub, task):
    """Пересчитывает итог живой проверки и доначисляет/списывает разницу сдававшему."""
    from app.crud import update_user_coins
    bd = _live_breakdown(db, sub, task)
    delta = bd["total"] - (sub.live_credited or 0)
    sub.final_score = bd["total"]
    sub.live_credited = bd["total"]
    db.add(sub)
    db.commit()
    if delta:
        user = db.query(models.User).filter(models.User.id == sub.user_id).first()
        if user:
            user.current_season_rating = (user.current_season_rating or 0) + delta
            db.add(user)
            db.commit()
            update_user_coins(db, user, delta, type="live_review", description=f"Живая проверка сдачи #{sub.id}: {bd['llm_part']} LLM + {bd['human_part']} ревью")
    return bd


def _get_live_sub_or_404(db, sub_id):
    sub = get_submission(db, sub_id)
    if not sub:
        raise HTTPException(status_code=404, detail="Сдача не найдена")
    task = db.query(models.Task).filter(models.Task.id == sub.task_id).first()
    if not task or task.task_type != "live_check":
        raise HTTPException(status_code=400, detail="Живая проверка доступна только для задач типа live_check")
    return sub, task


@router.get("/{sub_id}/reviews")
def list_reviews(sub_id: int, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    sub, task = _get_live_sub_or_404(db, sub_id)
    from app.crud import user_can_view_task
    if sub.user_id != current_user.id and not user_can_view_task(db, task, current_user.id):
        raise HTTPException(status_code=403, detail="Нет доступа к этой сдаче")
    reviews = db.query(models.Review).filter(models.Review.submission_id == sub.id).order_by(models.Review.created_at.asc()).all()
    eligible = _eligible_reviewer_ids(db, task, sub)
    bd = _live_breakdown(db, sub, task)
    out = []
    for r in reviews:
        reviewer = db.query(models.User).filter(models.User.id == r.reviewer_id).first()
        out.append({
            "id": r.id, "reviewer_id": r.reviewer_id,
            "reviewer_username": reviewer.username if reviewer else None,
            "score": r.score, "text": r.text,
            "author_useful": r.author_useful, "reviewer_reward": r.reviewer_reward,
            "created_at": r.created_at.isoformat() if r.created_at else None,
        })
    return {
        "submission_id": sub.id, "task_id": task.id, "status": sub.status.value if hasattr(sub.status, "value") else str(sub.status),
        "llm_part": bd["llm_part"], "human_part": bd["human_part"], "total_final_score": sub.final_score,
        "eligible_count": bd["eligible_count"], "reviews_count": bd["reviews_count"],
        "can_review": current_user.id in eligible and sub.status == models.SubmissionStatus.DONE,
        "is_submitter": sub.user_id == current_user.id,
        "reviews": out,
    }


@router.post("/{sub_id}/reviews", status_code=201)
def create_review(sub_id: int, request: schemas.ReviewCreate, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    sub, task = _get_live_sub_or_404(db, sub_id)
    if sub.status != models.SubmissionStatus.DONE:
        raise HTTPException(status_code=400, detail="Отзыв можно дать только после проверки LLM")
    if current_user.id not in _eligible_reviewer_ids(db, task, sub):
        raise HTTPException(status_code=403, detail="Отзыв может дать только участник группы (не автор решения и не автор задачи)")
    if request.score < 0 or request.score > 100:
        raise HTTPException(status_code=400, detail="Оценка должна быть от 0 до 100")
    if not (request.text or "").strip():
        raise HTTPException(status_code=400, detail="Текст отзыва пустой")
    existing = db.query(models.Review).filter(models.Review.submission_id == sub.id, models.Review.reviewer_id == current_user.id).first()
    if existing:
        raise HTTPException(status_code=400, detail="Вы уже оставили отзыв на эту сдачу")
    review = models.Review(submission_id=sub.id, reviewer_id=current_user.id, score=request.score, text=request.text.strip())
    db.add(review)
    db.commit()
    db.refresh(review)
    bd = _recompute_live(db, sub, task)
    try:
        from app.crud import create_notification
        create_notification(db, sub.user_id, "live_review_new", "Новый живой отзыв на вашу работу",
                            f"Оценка {request.score}/100 от {current_user.username}. Человеческая часть теперь {bd['human_part']}, итог {bd['total']}.", f"/submission/{sub.id}")
        db.commit()
    except Exception:
        pass
    return {"id": review.id, "llm_part": bd["llm_part"], "human_part": bd["human_part"], "total": bd["total"]}


@router.post("/{sub_id}/reviews/{review_id}/rate")
def rate_review(sub_id: int, review_id: int, request: schemas.ReviewRate, db: Session = Depends(get_db), current_user: models.User = Depends(get_current_user)):
    sub, task = _get_live_sub_or_404(db, sub_id)
    if sub.user_id != current_user.id:
        raise HTTPException(status_code=403, detail="Отзыв оценивает автор решения")
    review = db.query(models.Review).filter(models.Review.id == review_id, models.Review.submission_id == sub.id).first()
    if not review:
        raise HTTPException(status_code=404, detail="Отзыв не найден")
    if review.author_useful is not None:
        raise HTTPException(status_code=400, detail="Отзыв уже оценён")
    reward = 10 if request.useful else 5
    review.author_useful = bool(request.useful)
    review.reviewer_reward = reward
    db.add(review)
    db.commit()
    reviewer = db.query(models.User).filter(models.User.id == review.reviewer_id).first()
    if reviewer:
        reviewer.current_season_rating = (reviewer.current_season_rating or 0) + reward
        db.add(reviewer)
        db.commit()
        from app.crud import update_user_coins, create_notification
        update_user_coins(db, reviewer, reward, type="live_review_reward", description=f"Награда за отзыв на сдачу #{sub.id}: +{reward}")
        create_notification(db, reviewer.id, "live_review_reward", f"Награда за отзыв: +{reward} рейтинга",
                            "Автор решения оценил ваш отзыв: " + ("полезен (+10)" if request.useful else "не полезен (+5)"), f"/submission/{sub.id}")
        db.commit()
    return {"id": review.id, "reviewer_reward": reward}
