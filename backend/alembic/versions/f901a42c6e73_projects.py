"""Task dependencies and the local project queue."""
import sqlalchemy as sa
from alembic import op

revision = "f901a42c6e73"
down_revision = "d8e2f6a9c415"
branch_labels = None
depends_on = None


def upgrade():
    bind = op.get_bind()
    if "dependency_ids" not in {c["name"] for c in sa.inspect(bind).get_columns("tasks")}:
        op.add_column("tasks", sa.Column("dependency_ids", sa.JSON(), nullable=True))
    op.create_table(
        "projects",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("owner_id", sa.Integer(), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("group_id", sa.Integer(), sa.ForeignKey("groups.id", ondelete="SET NULL")),
        sa.Column("title", sa.String(200), nullable=False),
        sa.Column("description", sa.Text(), nullable=False),
        sa.Column("criteria", sa.Text(), nullable=False),
        sa.Column("workspace", sa.String(64), nullable=False),
        sa.Column("model", sa.String(160), nullable=False),
        sa.Column("mode", sa.String(12), nullable=False),
        sa.Column("binding", sa.String(64), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        if_not_exists=True,
    )
    op.create_table(
        "project_jobs",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("project_id", sa.String(36), sa.ForeignKey("projects.id"), nullable=False),
        sa.Column("workspace", sa.String(64), nullable=False),
        sa.Column("session_id", sa.String(36), nullable=False),
        sa.Column("provider_session_id", sa.String(128)),
        sa.Column("status", sa.String(20), nullable=False),
        sa.Column("requested", sa.String(12)),
        sa.Column("progress", sa.Integer(), nullable=False),
        sa.Column("events", sa.JSON(), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("finished_at", sa.DateTime()),
        if_not_exists=True,
    )
    for table, column in (("projects", "owner_id"), ("projects", "group_id"),
                          ("project_jobs", "project_id"), ("project_jobs", "status")):
        op.create_index(f"ix_{table}_{column}", table, [column], if_not_exists=True)
    for column in ("project_id", "workspace"):
        name = "uq_project_jobs_active_project" if column == "project_id" else "uq_project_jobs_active_workspace"
        op.create_index(name, "project_jobs", [column], unique=True,
                        sqlite_where=sa.text("status IN ('queued', 'running')"), if_not_exists=True)


def downgrade():
    op.drop_table("project_jobs")
    op.drop_table("projects")
    op.drop_column("tasks", "dependency_ids")
