import asyncio
import httpx
import json
import logging
import re

from app.config import settings
from app.crud import create_llm_log

logger = logging.getLogger(__name__)

DEFAULT_TASK_CREATION_PROMPT = (
    "Ты — опытный ментор в LMS-соревновании «Semester League». "
    "Определи параметры задачи: "
    "D — объём работы от 1 до 10 (1 — тест за 15 минут, 2 — лёгкая лаба/отчёт, "
    "3 — нужно разобраться, 4 — средняя задача с кодом и тестами, 5 — средне-сложная, "
    "6 — сложная, 7 — довольно сложная, 8 — очень сложная, 9 — крайне сложная, "
    "10 — максимально сложная, например компилятор или полноценное приложение). "
    "K_hard — коэффициент сложности от 0.5 до 3.0: 0.5 обычная лёгкая задача, "
    "1.0 средняя, 1.5 выше средней, 2.0 сложная, 2.5 очень сложная, 3.0 экстремальная. "
    "K_hard не должен просто повторять D: учитывай глубину проработки, риски и требования к качеству. "
    'Верни строго JSON: {"D": <1-10>, "K_hard": <0.5-3.0>, "justification": "<обоснование на русском>"}.'
)

DEFAULT_DEFENSE_GENERATE_PROMPT = (
    "Ты — проверяющий на защите проекта в LMS «Semester League». "
    "По задаче и отчёту участника составь ровно 5 проверочных вопросов: "
    "первые 3 — сложные тестовые с 4 вариантами ответа (один правильный, укажи его индекс correct_index 0-3 и варианты options), "
    "последние 2 — открытые (expected_answer — эталонный краткий ответ для проверки). "
    "Вопросы должны проверять понимание именно выполненной работы из отчёта и темы задачи, а не общую эрудицию. "
    'Верни строго JSON: {"questions":[{"type":"test","question":"...","options":["...","...","...","..."],"correct_index":0},'
    '{"type":"open","question":"...","expected_answer":"..."}]}'
)

DEFAULT_DEFENSE_EVALUATE_PROMPT = "Ты проверяешь открытые ответы на защите. Для каждого вопроса определи, правильно ли ответил участник (по смыслу, допускаются формулировки своими словами). Верни строго JSON: {\"results\": [true/false, ...]} — по одному булевому значению на каждый вопрос по порядку."



async def check_submission_with_llm(
    task_description: str,
    criteria: str,
    report_text: str,
    git_link: str = None,
    files: list = None,
    user_id: int = None,
    db=None,
    prompt_version: int = None,
    weight: float = 0,  # больше не используется в формуле, оставлен для обратной совместимости
    task_d: int = None,  # объём задачи из создания: при проверке НЕ переопределяем
    prompt_override: str = None,  # текст версии промпта проверки из задачи (если задан)
) -> dict:
    """
    Отправляет один запрос к LLM (Nemotron 3.5 Super VL через OpenRouter)
    для проверки отчёта. Объём D при проверке не оценивается: используется
    task_d из создания задачи. Возвращает dict с s_comp/k_match/ai.
    """
    if prompt_version is None:
        prompt_version = settings.PROMPT_VERSION

    # SYSTEM_PROMPT больше не содержит плейсхолдеров .format() — собираем контекст явно,
    # чтобы свободный текст задачи/критериев не ломал форматирование.
    files_text = "\n".join(files) if files else "Файлы не прикреплены (это нормально, если задача их не требовала)"
    system_prompt = (prompt_override or settings.SYSTEM_PROMPT) + (
        "\n\nЗадача:\n" + (task_description or "(описание не указано)")
        + "\n\nКритерии оценивания:\n" + (criteria or "(не указаны — проверяй по описанию задачи)")
        + "\n\nОтчёт участника:\n" + (report_text or "")
        + f"\n\nGit: {git_link or 'не указан (нормально, если задача его не требовала)'}"
        + "\n\nПрикреплённые файлы:\n" + files_text
        + (f"\n\nОбъём задачи D={task_d} уже определён при создании — не перепроверяй и не возвращай его." if task_d else "")
    )

    messages = [
        {"role": "system", "content": system_prompt},
        {"role": "user", "content": "Проверь отчёт по задаче выше и верни JSON с S_comp, K_match, AI и justification. Объём D не оценивай и не возвращай."}
    ]

    prompt_text = system_prompt + "\n\n" + messages[1]["content"]

    try:
        async with httpx.AsyncClient(timeout=120.0) as client:
            response = await client.post(
                "https://openrouter.ai/api/v1/chat/completions",
                headers={
                    "Authorization": f"Bearer {settings.OPENROUTER_API_KEY}",
                    "Content-Type": "application/json",
                },
                json={
                    "model": "nvidia/nemotron-3.5-super-vl:free",
                    "messages": messages,
                    "temperature": 0.3,
                    "max_tokens": 3000,
                },
            )
            response.raise_for_status()
            data = response.json()
            llm_response = data["choices"][0]["message"]["content"]
            if not llm_response:
                raise ValueError("Empty content from LLM")
    except Exception as e:
        logger.error(f"LLM error: {e}")
        if db and user_id:
            create_llm_log(
                db=db,
                user_id=user_id,
                prompt=prompt_text,
                response=str(e),
                prompt_version=prompt_version,
                model="nemotron-3.5-super-vl",
                score=None,
            )
        return {"error": str(e), "d": task_d, "s_comp": None, "k_match": None, "ai": None, "justification": None, "prompt": prompt_text, "response": None}

    # Пытаемся извлечь JSON из ответа. D игнорируем, даже если модель его вернула:
    # объём берётся только из создания задачи (task_d).
    s_comp = None
    k_match = None
    ai = None
    justification = None
    try:
        start = llm_response.find("{")
        end = llm_response.rfind("}") + 1
        if start != -1 and end != 0:
            json_str = llm_response[start:end]
            parsed = json.loads(json_str)
            s_comp = int(parsed.get("S_comp", 0))
            k_match = float(parsed.get("K_match", 0))
            ai = int(parsed.get("AI", 0))
            justification = parsed.get("justification", "")
    except Exception as e:
        logger.warning(f"Не удалось распарсить JSON ответа LLM: {e}, ответ: {llm_response}")
        if llm_response is None:
            return {"error": "Empty LLM response", "d": task_d, "s_comp": None, "k_match": None, "ai": None, "justification": None, "prompt": prompt_text, "response": None}
        scm = re.search(r'["\']?S_comp["\']?\s*:\s*(\d+)', llm_response)
        kmm = re.search(r'["\']?K_match["\']?\s*:\s*([\d.]+)', llm_response)
        aim = re.search(r'["\']?AI["\']?\s*:\s*(\d+)', llm_response)
        if scm:
            s_comp = int(scm.group(1))
        if kmm:
            k_match = float(kmm.group(1))
        if aim:
            ai = int(aim.group(1))
        justification = llm_response

    if db and user_id:
        create_llm_log(
            db=db,
            user_id=user_id,
            prompt=prompt_text,
            response=llm_response,
            prompt_version=prompt_version,
            model="nemotron-3.5-super-vl",
            score=s_comp,
        )

    # Если LLM не вернул валидные данные — считаем ошибкой
    if s_comp is None and k_match is None and ai is None:
        return {"error": "LLM returned no valid data", "d": task_d, "s_comp": None, "k_match": None, "ai": None, "justification": justification or str(llm_response), "prompt": prompt_text, "response": llm_response}

    # Нормализуем диапазоны; отсутствующие значения трактуем как 0, а не как пропуск формулы
    s_comp = max(0, min(100, s_comp)) if s_comp is not None else 0
    k_match = max(0.0, min(1.0, k_match)) if k_match is not None else 0.0
    ai = max(0, min(100, ai)) if ai is not None else 0
    return {
        "d": task_d,
        "s_comp": s_comp,
        "k_match": k_match,
        "ai": ai,
        "justification": justification,
        "prompt": prompt_text,
        "response": llm_response,
    }


async def determine_task_complexity(
    task_description: str,
    criteria: str,
    files_content: list = None,
    prompt_version: int = None,
    past_tasks: list = None,
    subject_name: str = None,
    direction_name: str = None,
    _attempt: int = 0,
    db=None,
    user_id: int = None,
    prompt_override: str = None,
) -> dict:
    """
    Определяет параметры задачи через LLM (Nemotron 3.5 Super VL):
    D — объём работы (1-10), K_hard — коэффициент сложности (0.5-3.0).
    past_tasks — список прошлых задач с описанием и сложностью D для калибровки.
    subject_name / direction_name — предмет и направление задачи.
    """
    if not settings.OPENROUTER_API_KEY:
        return {"error": "Анализ LLM не настроен", "d": None, "k_hard": 1.0}
    if prompt_version is None:
        prompt_version = settings.PROMPT_VERSION

    # Формируем примеры прошлых задач для калибровки
    calibration_text = ""
    if past_tasks:
        calibration_text = "\n\nПримеры прошлых задач с определённой сложностью (для калибровки):\n"
        for i, pt in enumerate(past_tasks, 1):
            calibration_text += f"\n{i}. Задача: {pt.title}\n"
            calibration_text += f"   Описание: {pt.description}\n"
            calibration_text += f"   Сложность D: {pt.d}\n"

    system_prompt = (prompt_override or DEFAULT_TASK_CREATION_PROMPT) + calibration_text

    files_text = ""
    if files_content:
        files_text = "\n\nПрикреплённые файлы с заданиями:\n" + "\n".join(
            f"--- {f['filename']} ---\n{f['content']}" for f in files_content
        )

    subject_text = f"\nПредмет: {subject_name}" if subject_name else ""
    direction_text = f"\nНаправление: {direction_name}" if direction_name else ""

    messages = [
        {"role": "system", "content": system_prompt},
        {"role": "user", "content": (
            f"Задача: {task_description}\n"
            f"Критерии оценивания: {criteria}\n"
            f"{subject_text}{direction_text}"
            f"{files_text}"
        )}
    ]

    prompt_text = system_prompt + "\n\n" + messages[1]["content"]

    try:
        async with httpx.AsyncClient(timeout=120.0) as client:
            response = await client.post(
                "https://openrouter.ai/api/v1/chat/completions",
                headers={
                    "Authorization": f"Bearer {settings.OPENROUTER_API_KEY}",
                    "Content-Type": "application/json",
                },
                json={
                    "model": "nvidia/nemotron-3.5-super-vl:free",
                    "messages": messages,
                    "temperature": 0.3,
                    "max_tokens": 3000,
                },
            )
            response.raise_for_status()
            data = response.json()
            llm_response = data["choices"][0]["message"]["content"]
            if not llm_response:
                raise ValueError("Empty content from LLM")
    except Exception as e:
        logger.error(f"LLM complexity error: {e}")
        if _attempt < 2:
            # Повторные запросы с паузой: бесплатный тариф OpenRouter часто отдаёт 429
            await asyncio.sleep(5 if _attempt == 0 else 15)
            return await determine_task_complexity(
                task_description=task_description,
                criteria=criteria,
                files_content=files_content,
                prompt_version=prompt_version,
                past_tasks=past_tasks,
                subject_name=subject_name,
                direction_name=direction_name,
                _attempt=_attempt + 1,
                db=db,
                user_id=user_id,
                prompt_override=prompt_override,
            )
        return {"error": str(e), "d": None, "k_hard": 1.0, "justification": None, "prompt": prompt_text, "response": None}

    d = None
    k_hard = None
    justification = None
    try:
        start = llm_response.find("{")
        end = llm_response.rfind("}") + 1
        if start != -1 and end != 0:
            json_str = llm_response[start:end]
            parsed = json.loads(json_str)
            d = int(parsed.get("D", parsed.get("d", 0)))
            raw_k = parsed.get("K_hard", parsed.get("K_HARD", parsed.get("k_hard")))
            k_hard = float(raw_k) if raw_k is not None else None
            justification = parsed.get("justification", "")
    except Exception as e:
        logger.warning(f"Не удалось распарсить JSON ответа LLM (complexity): {e}, ответ: {llm_response}")
        import re
        dm = re.search(r'["\']?D["\']?\s*:\s*(\d+)', llm_response)
        km = re.search(r'["\']?K_hard["\']?\s*:\s*([\d.]+)', llm_response, re.IGNORECASE)
        if dm:
            d = int(dm.group(1))
        if km:
            k_hard = float(km.group(1))
        justification = llm_response

    if d is None:
        if _attempt < 2:
            await asyncio.sleep(5 if _attempt == 0 else 15)
            return await determine_task_complexity(
                task_description=task_description,
                criteria=criteria,
                files_content=files_content,
                prompt_version=prompt_version,
                past_tasks=past_tasks,
                subject_name=subject_name,
                direction_name=direction_name,
                _attempt=_attempt + 1,
                db=db,
                user_id=user_id,
                prompt_override=prompt_override,
            )
        return {"error": "LLM returned no valid D", "d": None, "k_hard": 1.0, "justification": justification or str(llm_response), "prompt": prompt_text, "response": llm_response}

    # Ограничиваем диапазоны; если LLM не вернула K_hard — нейтральное значение
    d = max(1, min(10, d))
    k_hard = max(0.5, min(3.0, k_hard)) if k_hard is not None else 1.0

    if db and user_id:
        try:
            create_llm_log(db=db, user_id=user_id, prompt=prompt_text, response=llm_response, prompt_version=prompt_version, model="nemotron-3.5-super-vl", score=d, kind="task_creation")
        except Exception:
            pass

    return {
        "d": d,
        "k_hard": k_hard,
        "justification": justification,
        "prompt": prompt_text,
        "response": llm_response,
    }


async def _nemotron_chat(messages, prompt_version, db=None, user_id=None, kind="task_creation", score=None) -> str:
    """Один запрос к Nemotron 3.5 Super VL (free) через OpenRouter с повторами при 429."""
    prompt_text = "\n\n".join(m.get("content", "") for m in messages)
    last_err = None
    for attempt in range(3):
        try:
            async with httpx.AsyncClient(timeout=120.0) as client:
                response = await client.post(
                    "https://openrouter.ai/api/v1/chat/completions",
                    headers={
                        "Authorization": f"Bearer {settings.OPENROUTER_API_KEY}",
                        "Content-Type": "application/json",
                    },
                    json={
                        "model": "nvidia/nemotron-3.5-super-vl:free",
                        "messages": messages,
                        "temperature": 0.3,
                        "max_tokens": 3000,
                    },
                )
                response.raise_for_status()
                data = response.json()
                content = data["choices"][0]["message"]["content"]
                if not content:
                    raise ValueError("Empty content from LLM")
                if db and user_id:
                    try:
                        create_llm_log(db=db, user_id=user_id, prompt=prompt_text, response=content, prompt_version=prompt_version, model="nemotron-3.5-super-vl", score=score, kind=kind)
                    except Exception:
                        pass
                return content
        except Exception as e:
            last_err = e
            logger.error(f"LLM error ({kind}): {e}")
            if attempt < 2:
                await asyncio.sleep(5 if attempt == 0 else 15)
    if db and user_id:
        try:
            create_llm_log(db=db, user_id=user_id, prompt=prompt_text, response=str(last_err), prompt_version=prompt_version, model="nemotron-3.5-super-vl", score=score, kind=kind)
        except Exception:
            pass
    raise RuntimeError(str(last_err))


def _extract_json_object(text: str):
    start = text.find("{")
    end = text.rfind("}") + 1
    if start == -1 or end == 0:
        return None
    try:
        return json.loads(text[start:end])
    except Exception:
        return None


async def generate_defense_questions(task_description, criteria, report_text, git_link=None, db=None, user_id=None, prompt_version=None, prompt_override=None) -> list:
    """Генерирует 5 защитных вопросов: 3 тестовых с известным ответом + 2 открытых с эталоном."""
    if prompt_version is None:
        prompt_version = settings.PROMPT_VERSION
    system_prompt = prompt_override or DEFAULT_DEFENSE_GENERATE_PROMPT
    messages = [
        {"role": "system", "content": system_prompt},
        {"role": "user", "content": f"Задача:\n{task_description}\n\nКритерии:\n{criteria}\n\nОтчёт участника:\n{report_text}\n\nGit: {git_link or 'нет'}"},
    ]
    content = await _nemotron_chat(messages, prompt_version, db=db, user_id=user_id, kind="defense_generate")
    parsed = _extract_json_object(content)
    questions = (parsed or {}).get("questions") if parsed else None
    if not isinstance(questions, list) or len(questions) < 5:
        raise ValueError("LLM не вернула 5 вопросов защиты")
    normalized = []
    tests = [q for q in questions if isinstance(q, dict) and q.get("type") == "test"][:3]
    opens = [q for q in questions if isinstance(q, dict) and q.get("type") == "open"][:2]
    for q in tests:
        options = [str(o) for o in (q.get("options") or [])][:4]
        while len(options) < 4:
            options.append("")
        try:
            ci = int(q.get("correct_index", 0))
        except Exception:
            ci = 0
        normalized.append({"type": "test", "question": str(q.get("question", "")), "options": options, "correct_index": max(0, min(3, ci))})
    for q in opens:
        normalized.append({"type": "open", "question": str(q.get("question", "")), "expected_answer": str(q.get("expected_answer", ""))})
    if len(normalized) < 5:
        raise ValueError("LLM вернула меньше 5 корректных вопросов")
    return normalized[:5]


async def evaluate_open_answers(items, db=None, user_id=None, prompt_version=None, prompt_override=None) -> list:
    """Проверяет открытые ответы: один запрос LLM на все открытые вопросы. items: [{question, expected_answer, answer}] -> [bool]."""
    if not items:
        return []
    if prompt_version is None:
        prompt_version = settings.PROMPT_VERSION
    listing = "\n\n".join(
        f"Вопрос {i + 1}: {it.get('question', '')}\nЭталонный ответ: {it.get('expected_answer', '')}\nОтвет участника: {it.get('answer', '')}"
        for i, it in enumerate(items)
    )
    messages = [
        {"role": "system", "content": prompt_override or DEFAULT_DEFENSE_EVALUATE_PROMPT},
        {"role": "user", "content": listing},
    ]
    try:
        content = await _nemotron_chat(messages, prompt_version, db=db, user_id=user_id, kind="defense_evaluate")
    except Exception:
        return [False] * len(items)
    parsed = _extract_json_object(content)
    results = (parsed or {}).get("results") if parsed else None
    if not isinstance(results, list):
        return [False] * len(items)
    return [bool(results[i]) if i < len(results) else False for i in range(len(items))]


async def decompose_task_with_llm(task_description, criteria, task_d=None, db=None, user_id=None, prompt_version=None) -> list:
    """Предлагает разбить большую задачу на 2–5 подзадач: [{title, description, criteria}]."""
    if prompt_version is None:
        prompt_version = settings.PROMPT_VERSION
    system_prompt = (
        "Ты — опытный ментор LMS «Semester League». Задача ниже слишком большая для одного участника. "
        "Предложи разбить её на 2–5 самостоятельных подзадач, которые можно раздать разным участникам команды. "
        "Каждая подзадача должна быть самодостаточной (свой результат и свои критерии проверки), "
        "а вместе они покрывают исходную задачу без дублей и пропусков. "
        'Верни строго JSON: {"subtasks":[{"title":"...","description":"...","criteria":"..."}]}.'
    )
    messages = [
        {"role": "system", "content": system_prompt},
        {"role": "user", "content": f"Задача (D={task_d or 'неизвестен'}):\n{task_description}\n\nКритерии:\n{criteria or '(не указаны)'}"},
    ]
    content = await _nemotron_chat(messages, prompt_version, db=db, user_id=user_id, kind="task_decompose")
    parsed = _extract_json_object(content)
    raw = (parsed or {}).get("subtasks") if parsed else None
    if not isinstance(raw, list) or not raw:
        raise ValueError("LLM не вернула подзадачи")
    out = []
    for item in raw[:5]:
        if not isinstance(item, dict):
            continue
        title = str(item.get("title") or "").strip()
        desc = str(item.get("description") or "").strip()
        if not title or not desc:
            continue
        out.append({"title": title[:200], "description": desc, "criteria": str(item.get("criteria") or "").strip()})
    if not out:
        raise ValueError("LLM вернула пустые подзадачи")
    return out
