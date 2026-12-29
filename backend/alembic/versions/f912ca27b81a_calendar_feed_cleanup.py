"""Revoke calendar feeds when their owner is removed on SQLite."""
from alembic import op

revision = "f912ca27b81a"
down_revision = "f911ba1b7210"
branch_labels = None
depends_on = None


def upgrade():
    if op.get_context().dialect.name == "sqlite":
        op.execute("DELETE FROM calendar_feeds WHERE user_id NOT IN (SELECT id FROM users)")
        op.execute("""
            CREATE TRIGGER IF NOT EXISTS calendar_feeds_cleanup_owner AFTER DELETE ON users
            BEGIN
                DELETE FROM calendar_feeds WHERE user_id = OLD.id;
            END
        """)


def downgrade():
    if op.get_context().dialect.name == "sqlite":
        op.execute("DROP TRIGGER IF EXISTS calendar_feeds_cleanup_owner")
