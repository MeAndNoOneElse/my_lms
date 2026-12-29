"""Private aggregate snapshot for the optional local activity tracker."""
import sqlalchemy as sa
from alembic import op

revision = "f903f4191a80"
down_revision = "f902b51d7f84"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "user_activity", sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id"), primary_key=True),
        sa.Column("digest", sa.String(64), unique=True),
        sa.Column("rows", sa.JSON(), nullable=False), sa.Column("received_at", sa.DateTime()),
        if_not_exists=True,
    )


def downgrade():
    op.drop_table("user_activity")
