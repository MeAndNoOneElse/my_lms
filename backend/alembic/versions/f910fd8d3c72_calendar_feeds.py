"""Revocable personal calendar feed URLs."""
import sqlalchemy as sa
from alembic import op

revision = "f910fd8d3c72"
down_revision = "f910b1ae7412"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "calendar_feeds",
        sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("digest", sa.String(64), nullable=False, unique=True),
        if_not_exists=True,
    )


def downgrade():
    op.drop_table("calendar_feeds")
