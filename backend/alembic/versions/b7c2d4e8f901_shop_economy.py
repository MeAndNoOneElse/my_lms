"""shop economy: cocoa, box winnings, redemption requests

Revision ID: b7c2d4e8f901
Revises: a8a9e9112457
Create Date: 2026-12-11

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = 'b7c2d4e8f901'
down_revision: Union[str, Sequence[str], None] = 'a8a9e9112457'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    with op.batch_alter_table('users') as batch_op:
        batch_op.add_column(sa.Column('cocoa', sa.Integer(), nullable=False, server_default='0'))

    with op.batch_alter_table('box_items') as batch_op:
        batch_op.add_column(sa.Column('coins_amount', sa.Integer(), nullable=True))
        batch_op.add_column(sa.Column('currency_code', sa.VARCHAR(length=20), nullable=True))
        batch_op.add_column(sa.Column('currency_amount', sa.Integer(), nullable=True))

    with op.batch_alter_table('user_boxes') as batch_op:
        batch_op.add_column(sa.Column('is_opened', sa.Boolean(), nullable=False, server_default='0'))
        batch_op.add_column(sa.Column('won_coins', sa.Integer(), nullable=True))
        batch_op.add_column(sa.Column('won_currency_code', sa.VARCHAR(length=20), nullable=True))
        batch_op.add_column(sa.Column('won_currency_amount', sa.Integer(), nullable=True))
        batch_op.add_column(sa.Column('won_box_id', sa.Integer(), nullable=True))
    # Ранее открытые коробки корректно помечаем открытыми
    op.execute("UPDATE user_boxes SET is_opened = 1 WHERE item_id IS NOT NULL")

    op.create_table(
        'redemption_requests',
        sa.Column('id', sa.Integer(), nullable=False),
        sa.Column('user_id', sa.Integer(), nullable=False),
        sa.Column('currency', sa.VARCHAR(length=20), nullable=False),
        sa.Column('amount', sa.Integer(), nullable=False),
        sa.Column('status', sa.VARCHAR(length=20), nullable=False),
        sa.Column('needed_confirmations', sa.Integer(), nullable=False),
        sa.Column('created_at', sa.DATETIME(), nullable=True),
        sa.Column('completed_at', sa.DATETIME(), nullable=True),
        sa.ForeignKeyConstraint(['user_id'], ['users.id']),
        sa.PrimaryKeyConstraint('id'),
    )
    op.create_table(
        'redemption_confirmations',
        sa.Column('id', sa.Integer(), nullable=False),
        sa.Column('redemption_id', sa.Integer(), nullable=False),
        sa.Column('user_id', sa.Integer(), nullable=False),
        sa.Column('created_at', sa.DATETIME(), nullable=True),
        sa.ForeignKeyConstraint(['redemption_id'], ['redemption_requests.id']),
        sa.ForeignKeyConstraint(['user_id'], ['users.id']),
        sa.PrimaryKeyConstraint('id'),
    )


def downgrade() -> None:
    op.drop_table('redemption_confirmations')
    op.drop_table('redemption_requests')
    with op.batch_alter_table('user_boxes') as batch_op:
        batch_op.drop_column('won_box_id')
        batch_op.drop_column('won_currency_amount')
        batch_op.drop_column('won_currency_code')
        batch_op.drop_column('won_coins')
        batch_op.drop_column('is_opened')
    with op.batch_alter_table('box_items') as batch_op:
        batch_op.drop_column('currency_amount')
        batch_op.drop_column('currency_code')
        batch_op.drop_column('coins_amount')
    with op.batch_alter_table('users') as batch_op:
        batch_op.drop_column('cocoa')
