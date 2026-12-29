"""Private imported and live Telegram study chat sources."""
import sqlalchemy as sa
from alembic import op

revision = "f906ecf82c31"
down_revision = "f905ab9c6821"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "study_chats",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("telegram_chat_id", sa.BigInteger(), nullable=False),
        sa.Column("title", sa.String(200), nullable=False),
        sa.Column("stream_binding_id", sa.String(43)), sa.Column("stream_bot_id", sa.BigInteger()),
        sa.Column("stream_proof_digest", sa.String(64)), sa.Column("stream_proof_expires_at", sa.Integer()),
        sa.Column("stream_started_at", sa.BigInteger()), sa.Column("stream_proof_message_id", sa.BigInteger()),
        sa.UniqueConstraint("user_id", "telegram_chat_id", name="uq_study_chat_owner_telegram"), if_not_exists=True,
    )
    op.create_index("ix_study_chats_telegram_chat_id", "study_chats", ["telegram_chat_id"], if_not_exists=True)
    op.create_table(
        "study_chat_messages",
        sa.Column("chat_id", sa.Integer(), sa.ForeignKey("study_chats.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("source", sa.String(6), primary_key=True),
        sa.Column("telegram_message_id", sa.BigInteger(), primary_key=True),
        sa.Column("sent_at", sa.String(32)),
        sa.Column("author", sa.String(200), nullable=False), sa.Column("text", sa.Text(), nullable=False),
        if_not_exists=True,
    )


def downgrade():
    op.drop_table("study_chat_messages")
    op.drop_table("study_chats")
