"""Optional Telegram login and expiring browser-bound challenges."""
import sqlalchemy as sa
from alembic import op

revision = "f904c52d7a14"
down_revision = "f903f4191a80"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "telegram_links",
        sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("telegram_id", sa.BigInteger(), nullable=False, unique=True),
        sa.Column("binding_id", sa.String(43), nullable=False, unique=True),
        if_not_exists=True,
    )
    op.create_table(
        "telegram_login_challenges",
        sa.Column("id", sa.String(64), primary_key=True),
        sa.Column("browser_digest", sa.String(64), nullable=False),
        sa.Column("code_digest", sa.String(64), nullable=False),
        sa.Column("source_digest", sa.String(64), nullable=False),
        sa.Column("purpose", sa.String(5), nullable=False),
        sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="CASCADE")),
        sa.Column("telegram_id", sa.BigInteger()), sa.Column("binding_id", sa.String(43)),
        sa.Column("state", sa.String(10), nullable=False), sa.Column("attempts", sa.Integer(), nullable=False),
        sa.Column("last_update_id", sa.BigInteger()),
        sa.Column("created_at", sa.Integer(), nullable=False), sa.Column("expires_at", sa.Integer(), nullable=False),
        if_not_exists=True,
    )
    for suffix, cols in (("created_at", ["created_at"]), ("expires_at", ["expires_at"]), ("telegram_state", ["telegram_id", "state"])):
        op.create_index("ix_telegram_login_challenges_" + suffix, "telegram_login_challenges", cols, if_not_exists=True)


def downgrade():
    op.drop_table("telegram_login_challenges")
    op.drop_table("telegram_links")
