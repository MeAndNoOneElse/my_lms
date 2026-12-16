from datetime import datetime, timedelta
from sqlalchemy.orm import Session

from app.models import User, Season, Achievement, Item, Box, BoxItem, ItemType, Task, Submission, SubmissionStatus, Invitation, Subject, Direction
from app.core.security import hash_password
from app import schemas



# ---------- Каталог магазина (предметы и коробки) ----------
SHOP_ITEMS = [
    # code, name, description, type, cost_coins
    ("strike_freeze_1d", "Заморозка стрика на 1 день", "Стрик не сгорит: заморозка на сутки", ItemType.STRIKE_FREEZE, 500),
    ("strike_freeze_3d", "Заморозка стрика на 3 дня", "Стрик не сгорит: заморозка на 3 дня", ItemType.STRIKE_FREEZE, 1200),
    ("boost_1x2_1d", "Бустер ×1.2 к баллам", "×1.2 к итоговому баллу S на следующей проверенной сдаче", ItemType.BOOST, 800),
    ("deadline_extend", "Перенос дедлайна", "Применяется к задаче: дедлайн +7 дней", ItemType.DEADLINE_EXTEND, 350),
    ("shield_deadline", "Щит дедлайна", "На следующей проверке S_ddl = 100 (бонус за дедлайн максимум)", ItemType.SHIELD, 900),
    ("second_chance", "Вторая попытка", "Повторная отправка: предыдущая попытка копируется, файлы прикрепляются заново; предмет списывается при отправке", ItemType.SECOND_CHANCE, 1500),
    ("avatar_gold", "Золотая аватарка", "Косметическая аватарка профиля", ItemType.COSMETIC, 1000),
    ("frame_legend", "Рамка «Легенда»", "Косметическая рамка профиля", ItemType.COSMETIC, 1500),
    ("title_hero", "Титул «Герой сезона»", "Косметический титул профиля", ItemType.COSMETIC, 1200),
]

# Составы коробок: вероятность % в сумме = 100.
# Ожидаемый возврат монетами по каждой платной коробке ≈ 70% цены (в большой массе).
SHOP_BOXES = [
    # code, name, description, cost, level, [(kind, value, probability)] kind: coin|item|box|currency:(code,amount)
    ("box_free", "Бесплатная коробка", "Пробная коробка для newcomers", 0, 1, [
        ("coin", 5, 50), ("coin", 15, 30),
        ("item", "strike_freeze_1d", 12), ("item", "boost_1x2_1d", 5), ("item", "avatar_gold", 3),
    ]),
    ("box_starter", "Стартовая коробка", "Базовые улучшения и косметика", 40, 1, [
        ("coin", 10, 30), ("coin", 40, 25), ("coin", 100, 15),
        ("item", "strike_freeze_1d", 12), ("item", "boost_1x2_1d", 8),
        ("item", "deadline_extend", 6), ("item", "avatar_gold", 4),
    ]),
    ("box_premium", "Премиум-коробка", "Редкие предметы и бустеры", 100, 1, [
        ("coin", 20, 30), ("coin", 100, 30), ("coin", 300, 12),
        ("item", "boost_1x2_1d", 10), ("item", "deadline_extend", 8),
        ("item", "frame_legend", 5), ("item", "title_hero", 3), ("item", "second_chance", 2),
    ]),
    ("box_level2", "Коробка 2 уровня", "Может содержать коробки 3 уровня и редкие предметы", 250, 2, [
        ("coin", 60, 28), ("coin", 240, 27), ("coin", 700, 12),
        ("box", "box_level3", 15),
        ("item", "boost_1x2_1d", 8), ("item", "shield_deadline", 3),
        ("item", "strike_freeze_1d", 4), ("item", "frame_legend", 3),
    ]),
    ("box_level3", "Коробка 3 уровня", "Эпические коробки 4 уровня и ценные призы", 500, 3, [
        ("coin", 120, 26), ("coin", 550, 26), ("coin", 1600, 11),
        ("box", "box_level4", 12),
        ("item", "second_chance", 5), ("item", "shield_deadline", 5),
        ("item", "boost_1x2_1d", 8), ("item", "title_hero", 4), ("item", "frame_legend", 3),
    ]),
    ("box_level4", "Коробка 4 уровня", "Легендарный уровень — редчайшие предметы", 1000, 4, [
        ("coin", 250, 26), ("coin", 1000, 24), ("coin", 3500, 11),
        ("item", "shield_deadline", 8), ("item", "second_chance", 8),
        ("item", "boost_1x2_1d", 10), ("item", "frame_legend", 5), ("item", "title_hero", 4),
        ("currency", ("chocolates", 1), 2), ("currency", ("cocoa", 1), 1), ("currency", ("kozinaki", 1), 1),
    ]),
]


def sync_shop_catalog(db: Session):
    """Идемпотентно приводит предметы и составы коробок к SHOP_ITEMS/SHOP_BOXES."""
    for code, name, desc, itype, cost in SHOP_ITEMS:
        item = db.query(Item).filter(Item.code == code).first()
        if item:
            item.name, item.description, item.type, item.cost_coins = name, desc, itype, cost
        else:
            db.add(Item(code=code, name=name, description=desc, type=itype, cost_coins=cost))
    db.flush()
    for code, name, desc, cost, level, _contents in SHOP_BOXES:
        box = db.query(Box).filter(Box.code == code).first()
        if box:
            box.name, box.description, box.cost_coins, box.level = name, desc, cost, level
        else:
            db.add(Box(code=code, name=name, description=desc, cost_coins=cost, level=level))
    db.flush()
    for code, _name, _desc, _cost, _level, contents in SHOP_BOXES:
        box = db.query(Box).filter(Box.code == code).first()
        if not box:
            continue
        db.query(BoxItem).filter(BoxItem.box_id == box.id).delete()
        for kind, value, prob in contents:
            db.add(BoxItem(
                box_id=box.id,
                item_id=db.query(Item).filter(Item.code == value).first().id if kind == "item" else None,
                contained_box_id=db.query(Box).filter(Box.code == value).first().id if kind == "box" else None,
                coins_amount=int(value) if kind == "coin" else None,
                currency_code=value[0] if kind == "currency" else None,
                currency_amount=int(value[1]) if kind == "currency" else None,
                probability=prob,
            ))
    db.commit()


def seed_database(db: Session):
    """Создаёт сезон, достижения, предметы и коробки; пользователей — только по env-гейтам.

    SEED_DEMO_USERS=true включает известные тестовые учётки (только локально).
    SEED_ADMIN_USERNAME/PASSWORD задают bootstrap-владельца с непубличным паролем.
    """
    from app.config import settings as _settings

    admin_user = None
    if _settings.SEED_ADMIN_USERNAME and _settings.SEED_ADMIN_PASSWORD:
        admin_user = db.query(User).filter(User.username == _settings.SEED_ADMIN_USERNAME).first()
        if not admin_user:
            admin_user = User(
                username=_settings.SEED_ADMIN_USERNAME,
                hashed_password=hash_password(_settings.SEED_ADMIN_PASSWORD),
                is_invited=False,
                coins=100,
            )
            db.add(admin_user)
            db.commit()
            db.refresh(admin_user)


    # Тестовые пользователи — только при явном SEED_DEMO_USERS=true (локальная разработка/тесты)
    test_user = db.query(User).filter(User.username == "testuser").first()
    alice = db.query(User).filter(User.username == "alice").first()
    bob = db.query(User).filter(User.username == "bob").first()
    if _settings.SEED_DEMO_USERS:
        if not test_user:
            test_user = User(username="testuser", hashed_password=hash_password("testpass123"), is_invited=True, coins=100)
            db.add(test_user)
            db.commit()
            db.refresh(test_user)
        if not alice:
            alice = User(username="alice", hashed_password=hash_password("alicepass"), is_invited=True, coins=250)
            db.add(alice)
            db.commit()
            db.refresh(alice)
        if not bob:
            bob = User(username="bob", hashed_password=hash_password("bobpass"), is_invited=True, coins=180)
            db.add(bob)
            db.commit()
            db.refresh(bob)

    # Владелец справочников: admin, иначе первый существующий пользователь.
    # Без пользователей справочники/прошлые задачи не сеем (создадутся после bootstrap-владельца).
    owner_user = admin_user or test_user or db.query(User).order_by(User.id).first()

    # Сезон
    season = db.query(Season).filter(Season.is_active == True).first()
    if not season:
        now = datetime.utcnow()
        season = Season(
            name="Сезон 1 (осень 2026)",
            start_date=now,
            end_date=now + timedelta(days=120),
            is_active=True,
        )
        db.add(season)
        db.commit()

    # Предметы (предметные области)
    subjects_data = [
        ("Математика", "Математические задачи и головоломки", "blue"),
        ("Программирование", "Задачи по программированию и разработке ПО", "green"),
        ("Физика", "Задачи по физике и естественным наукам", "red"),
        ("Литература", "Чтение и анализ литературных произведений", "purple"),
        ("История", "Исторические исследования и эссе", "orange"),
        ("Иностранные языки", "Изучение иностранных языков", "pink"),
    ]
    for name, desc, color in (subjects_data if owner_user else []):
        exists = db.query(Subject).filter(Subject.name == name).first()
        if not exists:
            db.add(Subject(
                name=name,
                description=desc,
                color=color,
                created_by_id=owner_user.id,
            ))
    db.commit()

    # Направления
    directions_data = [
        ("Алгоритмы", "Задачи на алгоритмы и структуры данных"),
        ("Веб-разработка", "Создание веб-сайтов и веб-приложений"),
        ("Мобильная разработка", "Приложения для iOS и Android"),
        ("Анализ данных", "Обработка и анализ данных, машинное обучение"),
        ("Кибербезопасность", "Защита информации и тестирование на проникновение"),
        ("Дизайн", "UI/UX дизайн и графика"),
    ]
    for name, desc in (directions_data if owner_user else []):
        exists = db.query(Direction).filter(Direction.name == name).first()
        if not exists:
            db.add(Direction(
                name=name,
                description=desc,
                created_by_id=owner_user.id,
            ))
    db.commit()

    # Прошлые задачи с определённой сложностью D для калибровки LLM
    past_tasks_data = [
        ("Тест онлайн на 15 минут", "Пройти тест по Python на платформе Stepik", "Код работает, тесты пройдены", "personal", True, 1, None, None),
        ("Лаба по сортировке", "Написать функцию быстрой сортировки с отчётом", "Код работает, есть отчёт о тестировании", "personal", True, 2, None, None),
        ("Лаба по чтению кода", "Разобраться в чужом коде и написать отчёт", "Отчёт о разборе кода с комментариями", "personal", True, 3, None, None),
        ("Быстрая сортировка на Python", "Реализовать quicksort с тестами", "Код работает корректно, есть тесты, чистый код", "personal", True, 4, None, None),
        ("Приложение учёта финансов", "Создать приложение для личных финансов с графиками и экспортом в PDF", "Код работает, есть тесты, документация", "personal", True, 5, None, None),
        ("Компилятор простого языка", "Написать компилятор с лексическим и синтаксическим анализом", "Компилятор работает, есть тесты, документация", "personal", True, 7, None, None),
        ("Полноценное веб-приложение", "Разработать веб-приложение с фронтендом и бэкендом", "Приложение работает, есть тесты, документация, код чистый", "personal", True, 10, None, None),
    ]
    for title, desc, criteria, visibility, criteria_approved, d_val, subject_id, direction_id in (past_tasks_data if owner_user else []):
        exists = db.query(Task).filter(Task.title == title).first()
        if not exists:
            db.add(Task(
                title=title,
                description=desc,
                criteria=criteria,
                deadline=None,
                visibility=visibility,
                k_hard=1.0,
                d=d_val,
                subject_id=subject_id,
                direction_id=direction_id,
                author_id=owner_user.id,
                is_locked=True,
                is_approved=True,
                approvals_count=1,
                approvals_needed=1,
            ))
    db.commit()

    # Достижения
    achievements_data = [
        ("first_step", "Первый шаг", "Первая сданная задача", "👣"),
        ("workaholic", "Трудоголик", "10 сданных задач", "💼"),
        ("season_titan", "Сезонный титан", "Первое место в рейтинге сезона", "🏆"),
        ("night_owl", "Бессонная ночь", "Сдача в 00:00–06:00", "🦉"),
        ("marathoner", "Марафонец", "Сдачи в каждый день недели", "🏃"),
        ("last_minute", "Лови момент", "Сдача за 1 час до дедлайна", "⏰"),
        ("collector", "Коллекционер", "Все предметы из одной коробки", "🎒"),
        ("perfect_score", "Идеал", "Оценка 100 за задачу", "💯"),
        ("half_score", "Золотая середина", "Оценка ровно 50 за задачу", "🥈"),
        ("sweet_tooth", "Аппетит", "Первая шоколадка из топ-1", "🍫"),
        ("veteran", "Ветеран", "Участие в 2+ сезонах", "🎖️"),
        ("helper", "Бескорыстный", "Согласился с критериями чужой задачи", "🤝"),
    ]
    for code, name, desc, icon in achievements_data:
        exists = db.query(Achievement).filter(Achievement.code == code).first()
        if not exists:
            db.add(Achievement(code=code, name=name, description=desc, icon=icon))
    db.commit()
    # Синхронизируем каталог достижений с определениями из crud (новые ачивки, описания, пороги)
    from app.crud import sync_achievement_catalog
    sync_achievement_catalog(db)
    db.commit()
    # Базовые (сидовые) версии промптов LLM
    from app.crud import sync_prompt_versions
    sync_prompt_versions(db)
    db.commit()

    # Предметы магазина
    items_data = [
        ("strike_freeze_1d", "Заморозка стрика на 1 день", "Останавливает обнуление стрика на сутки", ItemType.STRIKE_FREEZE, 50),
        ("boost_1x2_1d", "Бустер ×1.2 к баллам на день", "Умножает полученные баллы за задачу на 1.2 в течение дня", ItemType.BOOST, 80),
        ("deadline_extend", "Перенос дедлайна", "Переносит дедлайн задачи за штраф в монетах", ItemType.DEADLINE_EXTEND, 30),
        ("avatar_gold", "Золотая аватарка", "Косметическая аватарка профиля", ItemType.COSMETIC, 100),
        ("frame_legend", "Рамка «Легенда»", "Косметическая рамка профиля", ItemType.COSMETIC, 150),
        ("title_hero", "Титул «Герой сезона»", "Косметический титул профиля", ItemType.COSMETIC, 120),
    ]
    for code, name, desc, type, cost in items_data:
        exists = db.query(Item).filter(Item.code == code).first()
        if not exists:
            db.add(Item(code=code, name=name, description=desc, type=type, cost_coins=cost))
    db.commit()

    # Коробки
    boxes_data = [
        ("box_free", "Бесплатная коробка", "Пробная коробка для newcomers", 0, 1),
        ("box_starter", "Стартовая коробка", "Базовые улучшения и косметика", 40, 1),
        ("box_premium", "Премиум-коробка", "Редкие предметы и бустеры", 100, 1),
        ("box_level2", "Коробка 2 уровня", "Может содержать коробки 3 уровня и редкие предметы", 250, 2),
        ("box_level3", "Коробка 3 уровня", "Эпические коробки 4 уровня и ценные призы", 500, 3),
        ("box_level4", "Коробка 4 уровня", "Легендарный уровень — редчайшие предметы", 1000, 4),
    ]
    for code, name, desc, cost, level in boxes_data:
        exists = db.query(Box).filter(Box.code == code).first()
        if not exists:
            db.add(Box(code=code, name=name, description=desc, cost_coins=cost, level=level))
    db.commit()

    # Предметы в коробках с вероятностями
    # Стартовая коробка (уровень 1)
    starter_box = db.query(Box).filter(Box.code == "box_starter").first()
    if starter_box:
        starter_items = [
            ("strike_freeze_1d", 40, None),
            ("boost_1x2_1d", 25, None),
            ("avatar_gold", 20, None),
            ("frame_legend", 10, None),
            ("title_hero", 5, None),
        ]
        for item_code, prob, contained_box_code in starter_items:
            item = db.query(Item).filter(Item.code == item_code).first() if item_code else None
            contained_box = db.query(Box).filter(Box.code == contained_box_code).first() if contained_box_code else None
            if item or contained_box:
                exists = db.query(BoxItem).filter(
                    BoxItem.box_id == starter_box.id,
                    BoxItem.item_id == (item.id if item else None),
                    BoxItem.contained_box_id == (contained_box.id if contained_box else None),
                ).first()
                if not exists:
                    db.add(BoxItem(
                        box_id=starter_box.id,
                        item_id=item.id if item else None,
                        contained_box_id=contained_box.id if contained_box else None,
                        probability=prob,
                    ))

    # Бесплатная коробка (уровень 1)
    free_box = db.query(Box).filter(Box.code == "box_free").first()
    if free_box:
        free_items = [
            ("strike_freeze_1d", 50, None),
            ("boost_1x2_1d", 30, None),
            ("avatar_gold", 20, None),
        ]
        for item_code, prob, contained_box_code in free_items:
            item = db.query(Item).filter(Item.code == item_code).first() if item_code else None
            contained_box = db.query(Box).filter(Box.code == contained_box_code).first() if contained_box_code else None
            if item or contained_box:
                exists = db.query(BoxItem).filter(
                    BoxItem.box_id == free_box.id,
                    BoxItem.item_id == (item.id if item else None),
                    BoxItem.contained_box_id == (contained_box.id if contained_box else None),
                ).first()
                if not exists:
                    db.add(BoxItem(
                        box_id=free_box.id,
                        item_id=item.id if item else None,
                        contained_box_id=contained_box.id if contained_box else None,
                        probability=prob,
                    ))

    # Премиум коробка (уровень 1)
    premium_box = db.query(Box).filter(Box.code == "box_premium").first()
    if premium_box:
        premium_items = [
            ("boost_1x2_1d", 35, None),
            ("deadline_extend", 20, None),
            ("frame_legend", 20, None),
            ("title_hero", 15, None),
            ("avatar_gold", 10, None),
        ]
        for item_code, prob, contained_box_code in premium_items:
            item = db.query(Item).filter(Item.code == item_code).first() if item_code else None
            contained_box = db.query(Box).filter(Box.code == contained_box_code).first() if contained_box_code else None
            if item or contained_box:
                exists = db.query(BoxItem).filter(
                    BoxItem.box_id == premium_box.id,
                    BoxItem.item_id == (item.id if item else None),
                    BoxItem.contained_box_id == (contained_box.id if contained_box else None),
                ).first()
                if not exists:
                    db.add(BoxItem(
                        box_id=premium_box.id,
                        item_id=item.id if item else None,
                        contained_box_id=contained_box.id if contained_box else None,
                        probability=prob,
                    ))

    # Коробка 2 уровня — содержит коробки 3 уровня и предметы
    level2_box = db.query(Box).filter(Box.code == "box_level2").first()
    if level2_box:
        level3_box = db.query(Box).filter(Box.code == "box_level3").first()
        level2_items = [
            ("boost_1x2_1d", 30, None),
            ("deadline_extend", 20, None),
            (None, 25, "box_level3"),
            ("frame_legend", 15, None),
            ("title_hero", 10, None),
        ]
        for item_code, prob, contained_box_code in level2_items:
            item = db.query(Item).filter(Item.code == item_code).first() if item_code else None
            contained_box = db.query(Box).filter(Box.code == contained_box_code).first() if contained_box_code else None
            if item or contained_box:
                exists = db.query(BoxItem).filter(
                    BoxItem.box_id == level2_box.id,
                    BoxItem.item_id == (item.id if item else None),
                    BoxItem.contained_box_id == (contained_box.id if contained_box else None),
                ).first()
                if not exists:
                    db.add(BoxItem(
                        box_id=level2_box.id,
                        item_id=item.id if item else None,
                        contained_box_id=contained_box.id if contained_box else None,
                        probability=prob,
                    ))

    # Коробка 3 уровня — содержит коробки 4 уровня
    level3_box = db.query(Box).filter(Box.code == "box_level3").first()
    if level3_box:
        level4_box = db.query(Box).filter(Box.code == "box_level4").first()
        level3_items = [
            ("frame_legend", 30, None),
            ("title_hero", 20, None),
            (None, 25, "box_level4"),
            ("avatar_gold", 15, None),
            ("boost_1x2_1d", 10, None),
        ]
        for item_code, prob, contained_box_code in level3_items:
            item = db.query(Item).filter(Item.code == item_code).first() if item_code else None
            contained_box = db.query(Box).filter(Box.code == contained_box_code).first() if contained_box_code else None
            if item or contained_box:
                exists = db.query(BoxItem).filter(
                    BoxItem.box_id == level3_box.id,
                    BoxItem.item_id == (item.id if item else None),
                    BoxItem.contained_box_id == (contained_box.id if contained_box else None),
                ).first()
                if not exists:
                    db.add(BoxItem(
                        box_id=level3_box.id,
                        item_id=item.id if item else None,
                        contained_box_id=contained_box.id if contained_box else None,
                        probability=prob,
                    ))

    # Коробка 4 уровня — только редкие предметы
    level4_box = db.query(Box).filter(Box.code == "box_level4").first()
    if level4_box:
        level4_items = [
            ("frame_legend", 40, None),
            ("title_hero", 30, None),
            ("avatar_gold", 20, None),
            ("deadline_extend", 10, None),
        ]
        for item_code, prob, contained_box_code in level4_items:
            item = db.query(Item).filter(Item.code == item_code).first() if item_code else None
            contained_box = db.query(Box).filter(Box.code == contained_box_code).first() if contained_box_code else None
            if item or contained_box:
                exists = db.query(BoxItem).filter(
                    BoxItem.box_id == level4_box.id,
                    BoxItem.item_id == (item.id if item else None),
                    BoxItem.contained_box_id == (contained_box.id if contained_box else None),
                ).first()
                if not exists:
                    db.add(BoxItem(
                        box_id=level4_box.id,
                        item_id=item.id if item else None,
                        contained_box_id=contained_box.id if contained_box else None,
                        probability=prob,
                    ))

    sync_shop_catalog(db)

    # Тестовые сдачи (submissions) с разными оценками
    submission_data = [
        # testuser сдачи
        ("Простой тест на чётность", "Написать функцию is_even(n)", 1.0, (test_user.id if test_user else -1), "pending_server", None, None, None, None),
        ("Быстрая сортировка на Python", "Реализовать quicksort с тестами", 2.5, (test_user.id if test_user else -1), "done", 85, 2.5, 85 * 2.5, "Хорошая работа, код чистый"),
        ("Приложение учёта финансов", "Создать приложение для личных финансов", 5.0, (test_user.id if test_user else -1), "done", 72, 5.0, 72 * 5.0, "Хорошее приложение, но есть баги"),
        # alice сдачи
        ("Тест онлайн на 15 минут", "Пройти тест по Python", 1.0, (alice.id if alice else -1), "done", 95, 1.0, 95 * 1.0, "Отлично!"),
        ("Лаба по сортировке", "Написать функцию сортировки", 2.0, (alice.id if alice else -1), "done", 78, 2.0, 78 * 2.0, "Хорошая работа"),
        ("Быстрая сортировка на Python", "Реализовать quicksort с тестами", 4.0, (alice.id if alice else -1), "done", 60, 4.0, 60 * 4.0, "Можно лучше"),
        # bob сдачи
        ("Лаба по чтению кода", "Разобраться в чужом коде", 3.0, (bob.id if bob else -1), "done", 55, 3.0, 55 * 3.0, "Средний результат"),
        ("Быстрая сортировка на Python", "Реализовать quicksort с тестами", 4.0, (bob.id if bob else -1), "done", 90, 4.0, 90 * 4.0, "Отличная реализация"),
    ]
    now = datetime.utcnow()
    for title, desc, weight, user_id, status, llm_score, task_weight, final_points, justification in submission_data:
        if not user_id or user_id < 0:
            continue  # демо-пользователь не сеется (прод) — его тестовые сдачи не создаём
        task = db.query(Task).filter(Task.title == title).first()
        if task:
            exists = db.query(Submission).filter(Submission.task_id == task.id, Submission.user_id == user_id).first()
            if not exists:
                db.add(Submission(
                    task_id=task.id,
                    user_id=user_id,
                    report_text=f"Отчёт по задаче {title}",
                    git_link="https://github.com/example/repo",
                    status=status,
                    d=task.d,
                    s_comp=llm_score if llm_score else None,
                    k_match=0.9 if llm_score else None,
                    ai=20 if llm_score else None,
                    s_ddl=100 if llm_score else None,
                    s_base=int(10 * task.d) if task.d else None,
                    k_hard=1.0,
                    final_score=int(final_points) if final_points else None,
                    justification=justification,
                    prompt_version=1,
                    llm_model="nemotron-3.5-super-vl",
                    files_deleted=True,
                    created_at=now - timedelta(days=hash(title) % 10),
                    checked_at=now - timedelta(days=hash(title) % 10) if status == "done" else None,
                ))
    db.commit()
    if test_user:
        seed_invitations(db, test_user)
    # История изменений: v1 для задач без ревизий с датой создания задачи
    try:
        from app.crud import backfill_task_revisions
        backfill_task_revisions(db)
    except Exception:
        pass
    return test_user


# ---------- Тестовые приглашения ----------
def seed_invitations(db: Session, creator_user: User):
    """Создаёт несколько тестовых приглашений для нового пользователя."""
    from app.crud import generate_invitation
    existing = db.query(Invitation).filter(Invitation.created_by_id == creator_user.id).first()
    if not existing:
        for _ in range(3):
            generate_invitation(db, creator_user.id, expires_in_days=30)
        db.commit()
