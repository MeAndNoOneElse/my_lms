"""task revisions: история изменений задач"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "c3f7a9e1b204"
down_revision: Union[str, Sequence[str], None] = "b7d5e8f9c304"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    if "task_revisions" in inspector.get_table_names():
        return
    op.create_table(
        "task_revisions",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("task_id", sa.Integer(), sa.ForeignKey("tasks.id"), nullable=False),
        sa.Column("editor_id", sa.Integer(), sa.ForeignKey("users.id"), nullable=True),
        sa.Column("version_number", sa.Integer(), nullable=False, server_default="1"),
        sa.Column("summary", sa.String(300), nullable=True),
        sa.Column("changed_fields", sa.JSON(), nullable=True),
        sa.Column("snapshot", sa.JSON(), nullable=False, server_default="{}"),
        sa.Column("created_at", sa.DateTime(), nullable=True),
    )
    op.create_index("ix_task_revisions_task", "task_revisions", ["task_id"])
    op.create_index("ix_task_revisions_editor", "task_revisions", ["editor_id"])


def downgrade() -> None:
    op.drop_index("ix_task_revisions_editor", table_name="task_revisions")
    op.drop_index("ix_task_revisions_task", table_name="task_revisions")
    op.drop_table("task_revisions")
