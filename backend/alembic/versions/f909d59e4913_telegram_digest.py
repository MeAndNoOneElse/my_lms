"""Personal Telegram digest preferences and daily delivery marker."""
import sqlalchemy as sa
from alembic import op

revision = "f909d59e4913"
down_revision = "f908ab729c36"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "telegram_digests",
        sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("binding_id", sa.String(43), nullable=True),
        sa.Column("enabled", sa.Boolean(), nullable=False),
        sa.Column("timezone", sa.String(64), nullable=False),
        sa.Column("send_at", sa.String(5), nullable=False),
        sa.Column("quiet_start", sa.String(5), nullable=True),
        sa.Column("quiet_end", sa.String(5), nullable=True),
        sa.Column("last_digest_day", sa.Date(), nullable=True),
        sa.Column("last_attempt_at", sa.Integer(), nullable=True),
        if_not_exists=True,
    )


def downgrade():
    op.drop_table("telegram_digests")
