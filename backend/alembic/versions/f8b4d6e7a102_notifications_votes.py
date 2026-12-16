"""notifications, season votes, season status

Revision ID: f8b4d6e7a102
Revises: e5f1a2b3c405
Create Date: 2026-12-12

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = 'f8b4d6e7a102'
down_revision: Union[str, Sequence[str], None] = 'e5f1a2b3c405'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    with op.batch_alter_table('seasons') as batch_op:
        batch_op.add_column(sa.Column('status', sa.VARCHAR(length=20), nullable=False, server_default='active'))
        batch_op.add_column(sa.Column('votes_total', sa.Integer(), nullable=False, server_default='0'))
        batch_op.add_column(sa.Column('created_by_id', sa.Integer(), nullable=True))

    op.create_table(
        'season_votes',
        sa.Column('id', sa.Integer(), nullable=False),
        sa.Column('season_id', sa.Integer(), nullable=False),
        sa.Column('user_id', sa.Integer(), nullable=False),
        sa.Column('choice', sa.VARCHAR(length=10), nullable=False),
        sa.Column('created_at', sa.DATETIME(), nullable=True),
        sa.ForeignKeyConstraint(['season_id'], ['seasons.id']),
        sa.ForeignKeyConstraint(['user_id'], ['users.id']),
        sa.PrimaryKeyConstraint('id'),
        sa.UniqueConstraint('season_id', 'user_id', name='uq_season_vote'),
    )
    op.create_index('ix_season_votes_season_id', 'season_votes', ['season_id'])
    op.create_index('ix_season_votes_user_id', 'season_votes', ['user_id'])

    op.create_table(
        'notifications',
        sa.Column('id', sa.Integer(), nullable=False),
        sa.Column('user_id', sa.Integer(), nullable=False),
        sa.Column('type', sa.VARCHAR(length=40), nullable=False),
        sa.Column('title', sa.VARCHAR(length=300), nullable=False),
        sa.Column('body', sa.Text(), nullable=True),
        sa.Column('link', sa.VARCHAR(length=500), nullable=True),
        sa.Column('is_read', sa.Boolean(), nullable=False, server_default='0'),
        sa.Column('created_at', sa.DATETIME(), nullable=True),
        sa.ForeignKeyConstraint(['user_id'], ['users.id']),
        sa.PrimaryKeyConstraint('id'),
    )
    op.create_index('ix_notifications_user_id', 'notifications', ['user_id'])


def downgrade() -> None:
    op.drop_index('ix_notifications_user_id', table_name='notifications')
    op.drop_table('notifications')
    op.drop_index('ix_season_votes_user_id', table_name='season_votes')
    op.drop_index('ix_season_votes_season_id', table_name='season_votes')
    op.drop_table('season_votes')
    with op.batch_alter_table('seasons') as batch_op:
        batch_op.drop_column('created_by_id')
        batch_op.drop_column('votes_total')
        batch_op.drop_column('status')
