"""wave4 fixes: defense_passed_at + unique indexes (with dedupe)"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "b7d5e8f9c304"
down_revision: Union[str, Sequence[str], None] = "a1c4e9f7b203"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    cols = [c["name"] for c in inspector.get_columns("submissions")]
    if "defense_passed_at" not in cols:
        with op.batch_alter_table("submissions") as batch:
            batch.add_column(sa.Column("defense_passed_at", sa.DateTime(), nullable=True))

    # Дубликаты (если успели появиться до уникальности) — оставляем первую строку
    op.execute("DELETE FROM friend_links WHERE id NOT IN (SELECT MIN(id) FROM friend_links GROUP BY from_id, to_id)")
    op.execute("DELETE FROM friend_accesses WHERE id NOT IN (SELECT MIN(id) FROM friend_accesses GROUP BY from_id, to_id)")
    op.execute("DELETE FROM group_members WHERE id NOT IN (SELECT MIN(id) FROM group_members GROUP BY group_id, user_id)")
    op.execute("DELETE FROM reviews WHERE id NOT IN (SELECT MIN(id) FROM reviews GROUP BY submission_id, reviewer_id)")
    op.execute("DELETE FROM weekly_quest_claims WHERE id NOT IN (SELECT MIN(id) FROM weekly_quest_claims GROUP BY user_id, week_key, quest_code)")
    op.execute("DELETE FROM prompt_votes WHERE id NOT IN (SELECT MIN(id) FROM prompt_votes GROUP BY prompt_version_id, user_id)")

    op.execute("CREATE UNIQUE INDEX IF NOT EXISTS uq_friend_links_pair ON friend_links (from_id, to_id)")
    op.execute("CREATE UNIQUE INDEX IF NOT EXISTS uq_friend_access_pair ON friend_accesses (from_id, to_id)")
    op.execute("CREATE UNIQUE INDEX IF NOT EXISTS uq_group_member ON group_members (group_id, user_id)")
    op.execute("CREATE UNIQUE INDEX IF NOT EXISTS uq_review_once ON reviews (submission_id, reviewer_id)")
    op.execute("CREATE UNIQUE INDEX IF NOT EXISTS uq_weekly_claim ON weekly_quest_claims (user_id, week_key, quest_code)")
    op.execute("CREATE UNIQUE INDEX IF NOT EXISTS uq_prompt_vote_once ON prompt_votes (prompt_version_id, user_id)")


def downgrade() -> None:
    op.drop_index("uq_prompt_vote_once", table_name="prompt_votes")
    op.drop_index("uq_weekly_claim", table_name="weekly_quest_claims")
    op.drop_index("uq_review_once", table_name="reviews")
    op.drop_index("uq_group_member", table_name="group_members")
    op.drop_index("uq_friend_access_pair", table_name="friend_accesses")
    op.drop_index("uq_friend_links_pair", table_name="friend_links")
    with op.batch_alter_table("submissions") as batch:
        batch.drop_column("defense_passed_at")
