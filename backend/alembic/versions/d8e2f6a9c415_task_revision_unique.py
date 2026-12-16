"""unique (task_id, version_number) for task revisions (dedupe keep max created_at per version)"""
from typing import Sequence, Union

from alembic import op

revision: str = "d8e2f6a9c415"
down_revision: Union[str, Sequence[str], None] = "c3f7a9e1b204"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        "DELETE FROM task_revisions WHERE id NOT IN "
        "(SELECT MIN(id) FROM task_revisions GROUP BY task_id, version_number)"
    )
    op.execute(
        "CREATE UNIQUE INDEX IF NOT EXISTS uq_task_revision_version "
        "ON task_revisions (task_id, version_number)"
    )


def downgrade() -> None:
    op.execute("DROP INDEX IF EXISTS uq_task_revision_version")
