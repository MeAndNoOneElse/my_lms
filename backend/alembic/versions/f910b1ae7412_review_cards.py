"""Private review cards and their repetition dates."""
import sqlalchemy as sa
from alembic import op

revision = "f910b1ae7412"
down_revision = "f909d59e4913"
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        "knowledge_review_cards",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("owner_id", sa.Integer(), sa.ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
        sa.Column("material_id", sa.Integer(), sa.ForeignKey("knowledge_materials.id", ondelete="CASCADE"), nullable=False),
        sa.Column("question", sa.String(400), nullable=False),
        sa.Column("answer", sa.Text(), nullable=False),
        sa.Column("next_review_on", sa.Date(), nullable=False),
        sa.Column("last_review_on", sa.Date()),
        sa.Column("stage", sa.Integer(), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
        if_not_exists=True,
    )
    op.create_index("ix_knowledge_review_cards_material_id", "knowledge_review_cards", ["material_id"], if_not_exists=True)
    op.create_index(
        "ix_knowledge_review_cards_schedule", "knowledge_review_cards", ["owner_id", "next_review_on", "id"],
        if_not_exists=True,
    )


def downgrade():
    op.drop_table("knowledge_review_cards")
