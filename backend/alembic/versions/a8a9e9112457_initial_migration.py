"""initial migration (safe baseline)

Revision ID: a8a9e9112457
Revises:
Create Date: 2026-12-07 17:49:26.394977

BAЗОВАЯ МИГРАЦИЯ: создаёт все таблицы через SQLAlchemy metadata.
ВАЖНО: исходная автогенерация была ошибочной (drop таблиц из-за пустой
target_metadata) и заменена на безопасный create_all с тем же revision id,
чтобы существующая БД (уже stamped этой ревизией) не потеряла данные.
"""
from typing import Sequence, Union

from alembic import op


# revision identifiers, used by Alembic.
revision: str = 'a8a9e9112457'
down_revision: Union[str, Sequence[str], None] = None
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Создаёт все таблицы (идемпотентно для существующей БД)."""
    from app.database import Base
    from app import models  # noqa: F401 — регистрирует все модели в metadata
    Base.metadata.create_all(bind=op.get_bind())


def downgrade() -> None:
    """Удаляет все таблицы (только для пустой тестовой БД)."""
    from app.database import Base
    from app import models  # noqa: F401
    Base.metadata.drop_all(bind=op.get_bind())
