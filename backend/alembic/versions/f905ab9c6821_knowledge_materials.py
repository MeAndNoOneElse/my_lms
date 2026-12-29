"""Subject knowledge base and separate binary attachments."""
import sqlalchemy as sa
from alembic import op

revision = "f905ab9c6821"
down_revision = "f904c52d7a14"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "knowledge_materials",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("author_id", sa.Integer(), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("subject_id", sa.Integer(), sa.ForeignKey("subjects.id", ondelete="SET NULL")),
        sa.Column("subject_label", sa.String(200), nullable=False),
        sa.Column("group_id", sa.Integer(), sa.ForeignKey("groups.id", ondelete="SET NULL")),
        sa.Column("kind", sa.String(12), nullable=False), sa.Column("scope", sa.String(12), nullable=False),
        sa.Column("status", sa.String(12), nullable=False), sa.Column("title", sa.String(160), nullable=False),
        sa.Column("body", sa.Text(), nullable=False), sa.Column("search", sa.Text(), nullable=False),
        sa.Column("links", sa.JSON(), nullable=False), sa.Column("attachment_name", sa.String(200)),
        sa.Column("version", sa.Integer(), nullable=False), sa.Column("updated_at", sa.DateTime(), nullable=False),
        if_not_exists=True,
    )
    for column in ("author_id", "subject_id", "group_id", "updated_at"):
        op.create_index("ix_knowledge_materials_" + column, "knowledge_materials", [column], if_not_exists=True)
    op.create_table(
        "knowledge_attachments",
        sa.Column("material_id", sa.Integer(), sa.ForeignKey("knowledge_materials.id", ondelete="CASCADE"), primary_key=True),
        sa.Column("content", sa.LargeBinary(), nullable=False),
        if_not_exists=True,
    )


def downgrade():
    op.drop_table("knowledge_attachments")
    op.drop_table("knowledge_materials")
