"""Opt-in Google sign-in and private calendar grants."""
import sqlalchemy as sa
from alembic import op

revision = "f908ab729c36"
down_revision = "f907dd5011b0"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "google_oauth_links",
        sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("google_sub", sa.String(255), nullable=False, unique=True),
        sa.Column("calendar_token", sa.Text(), nullable=True),
        sa.Column("calendar_expires_at", sa.Integer(), nullable=True),
        if_not_exists=True,
    )
    op.create_table(
        "google_oauth_flows",
        sa.Column("state_hash", sa.String(64), primary_key=True),
        sa.Column("browser_hash", sa.String(64), nullable=False),
        sa.Column("purpose", sa.String(8), nullable=False),
        sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=True),
        sa.Column("verifier", sa.String(43), nullable=False),
        sa.Column("nonce", sa.String(43), nullable=False),
        sa.Column("expires_at", sa.Integer(), nullable=False),
        sa.Column("claimed", sa.Boolean(), nullable=False),
        if_not_exists=True,
    )
    op.create_index("ix_google_oauth_flows_expires_at", "google_oauth_flows", ["expires_at"], if_not_exists=True)
    op.create_index("ix_google_oauth_flows_user_id", "google_oauth_flows", ["user_id"], if_not_exists=True)


def downgrade():
    op.drop_table("google_oauth_flows")
    op.drop_table("google_oauth_links")
