"""task types, simple real score, defense, llm log kind

Revision ID: e5f1a2b3c405
Revises: d4e6f8a1b203
Create Date: 2026-12-12

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = 'e5f1a2b3c405'
down_revision: Union[str, Sequence[str], None] = 'd4e6f8a1b203'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    with op.batch_alter_table('tasks') as batch_op:
        batch_op.add_column(sa.Column('task_type', sa.VARCHAR(length=20), nullable=False, server_default='normal'))

    with op.batch_alter_table('submissions') as batch_op:
        batch_op.add_column(sa.Column('real_score', sa.Integer(), nullable=True))
        batch_op.add_column(sa.Column('bonus_rating', sa.Integer(), nullable=False, server_default='0'))
        batch_op.add_column(sa.Column('defense_questions', sa.JSON(), nullable=True))
        batch_op.add_column(sa.Column('defense_answers', sa.JSON(), nullable=True))
        batch_op.add_column(sa.Column('defense_status', sa.VARCHAR(length=20), nullable=False, server_default='none'))
        batch_op.add_column(sa.Column('defense_correct_count', sa.Integer(), nullable=True))
        batch_op.add_column(sa.Column('defense_bonus', sa.Integer(), nullable=False, server_default='0'))

    with op.batch_alter_table('llm_logs') as batch_op:
        batch_op.add_column(sa.Column('kind', sa.VARCHAR(length=30), nullable=False, server_default='submission_check'))
        batch_op.add_column(sa.Column('task_id', sa.Integer(), nullable=True))


def downgrade() -> None:
    with op.batch_alter_table('llm_logs') as batch_op:
        batch_op.drop_column('task_id')
        batch_op.drop_column('kind')
    with op.batch_alter_table('submissions') as batch_op:
        batch_op.drop_column('defense_bonus')
        batch_op.drop_column('defense_correct_count')
        batch_op.drop_column('defense_status')
        batch_op.drop_column('defense_answers')
        batch_op.drop_column('defense_questions')
        batch_op.drop_column('bonus_rating')
        batch_op.drop_column('real_score')
    with op.batch_alter_table('tasks') as batch_op:
        batch_op.drop_column('task_type')
