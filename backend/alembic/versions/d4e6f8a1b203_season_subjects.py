"""season subjects

Revision ID: d4e6f8a1b203
Revises: c9e5a1b2d304
Create Date: 2026-12-12

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = 'd4e6f8a1b203'
down_revision: Union[str, Sequence[str], None] = 'c9e5a1b2d304'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        'season_subjects',
        sa.Column('id', sa.Integer(), nullable=False),
        sa.Column('season_id', sa.Integer(), nullable=False),
        sa.Column('subject_id', sa.Integer(), nullable=False),
        sa.Column('created_at', sa.DATETIME(), nullable=True),
        sa.ForeignKeyConstraint(['season_id'], ['seasons.id']),
        sa.ForeignKeyConstraint(['subject_id'], ['subjects.id']),
        sa.PrimaryKeyConstraint('id'),
        sa.UniqueConstraint('season_id', 'subject_id', name='uq_season_subject'),
    )
    op.create_index('ix_season_subjects_season_id', 'season_subjects', ['season_id'])
    op.create_index('ix_season_subjects_subject_id', 'season_subjects', ['subject_id'])


def downgrade() -> None:
    op.drop_index('ix_season_subjects_subject_id', table_name='season_subjects')
    op.drop_index('ix_season_subjects_season_id', table_name='season_subjects')
    op.drop_table('season_subjects')
