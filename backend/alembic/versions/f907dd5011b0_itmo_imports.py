"""Private ITMO schedule and grade snapshots."""
import sqlalchemy as sa
from alembic import op

revision = "f907dd5011b0"
down_revision = "f906ecf82c31"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "itmo_imports",
        sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("kind", sa.String(8), primary_key=True),
        sa.Column("items", sa.JSON(), nullable=False),
        sa.Column("imported_at", sa.Integer(), nullable=False),
        if_not_exists=True,
    )


def downgrade():
    op.drop_table("itmo_imports")
