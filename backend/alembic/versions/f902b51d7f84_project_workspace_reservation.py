"""Reserve each real test workspace for one project."""
from alembic import op
import sqlalchemy as sa

revision = "f902b51d7f84"
down_revision = "f901a42c6e73"
branch_labels = None
depends_on = None


def upgrade():
    op.create_index("uq_project_real_workspace", "projects", ["workspace"], unique=True,
                    sqlite_where=sa.text("mode = 'opencode'"), if_not_exists=True)


def downgrade():
    op.drop_index("uq_project_real_workspace", table_name="projects")
