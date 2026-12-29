"""Store the private Google Calendar selection, snapshot and sync lease."""
import sqlalchemy as sa
from alembic import op

revision = "f911ba1b7210"
down_revision = "f910fd8d3c72"
branch_labels = None
depends_on = None

TABLE = "google_oauth_links"


def upgrade():
    for name, type_ in (
        ("calendar_refresh_token", sa.Text),
        ("calendar_id", sa.String(1024)),
        ("calendar_events", sa.JSON),
        ("last_synced_at", sa.Integer),
        ("sync_after", sa.Integer),
        ("sync_error", sa.String(200)),
        ("calendar_operation", sa.String(43)),
        ("operation_deadline", sa.Integer),
    ):
        op.add_column(TABLE, sa.Column(name, type_, nullable=True))
    op.create_index("ix_google_oauth_links_sync_after", TABLE, ["sync_after"])
    op.execute(sa.text("UPDATE users SET created_at = CURRENT_TIMESTAMP WHERE created_at IS NULL"))
    # Primary-only online grants cannot be promoted to offline consent. Keep
    # the subject and marker for reauthorization, but discard the old token.
    op.execute(sa.text("UPDATE google_oauth_links SET calendar_token = NULL WHERE calendar_token IS NOT NULL"))
    if op.get_context().dialect.name == "sqlite":
        for table in ("google_oauth_links", "google_oauth_flows", "itmo_imports"):
            op.execute(sa.text(f"DELETE FROM {table} WHERE user_id IS NOT NULL AND user_id NOT IN (SELECT id FROM users)"))
        op.execute(sa.text("""
            CREATE TRIGGER IF NOT EXISTS google_oauth_cleanup_owner AFTER DELETE ON users
            BEGIN
                DELETE FROM google_oauth_flows WHERE user_id = OLD.id;
                DELETE FROM google_oauth_links WHERE user_id = OLD.id;
            END
        """))
        op.execute(sa.text("""
            CREATE TRIGGER IF NOT EXISTS itmo_imports_cleanup_owner AFTER DELETE ON users
            BEGIN
                DELETE FROM itmo_imports WHERE user_id = OLD.id;
            END
        """))


def downgrade():
    if op.get_context().dialect.name == "sqlite":
        op.execute(sa.text("DROP TRIGGER IF EXISTS google_oauth_cleanup_owner"))
        op.execute(sa.text("DROP TRIGGER IF EXISTS itmo_imports_cleanup_owner"))
    op.drop_index("ix_google_oauth_links_sync_after", table_name=TABLE)
    with op.batch_alter_table(TABLE) as batch:
        for column in (
            "calendar_refresh_token", "calendar_id", "calendar_events", "last_synced_at",
            "sync_after", "sync_error", "calendar_operation", "operation_deadline",
        ):
            batch.drop_column(column)
    op.execute(sa.text("UPDATE google_oauth_links SET calendar_token = NULL WHERE calendar_expires_at IS NOT NULL"))
