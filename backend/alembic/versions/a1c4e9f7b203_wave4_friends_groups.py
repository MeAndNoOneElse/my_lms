"""wave4: friends, groups, team subtasks, live reviews, bets, weekly quests, prompt versions"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "a1c4e9f7b203"
down_revision: Union[str, Sequence[str], None] = "f8b4d6e7a102"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "groups",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("name", sa.String(200), nullable=False),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("owner_id", sa.Integer(), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=True),
    )
    op.create_table(
        "group_members",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("group_id", sa.Integer(), sa.ForeignKey("groups.id"), nullable=False),
        sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("role", sa.String(16), nullable=False, server_default="member"),
        sa.Column("joined_at", sa.DateTime(), nullable=True),
    )
    op.create_index("ix_group_members_group", "group_members", ["group_id"])
    op.create_index("ix_group_members_user", "group_members", ["user_id"])

    with op.batch_alter_table("tasks") as batch:
        batch.add_column(sa.Column("group_id", sa.Integer(), nullable=True))
        batch.add_column(sa.Column("parent_task_id", sa.Integer(), nullable=True))
        batch.add_column(sa.Column("is_team", sa.Boolean(), nullable=True, server_default=sa.false()))
        batch.add_column(sa.Column("prompt_version_ids", sa.JSON(), nullable=True))
        batch.create_foreign_key("fk_tasks_group", "groups", ["group_id"], ["id"])
        batch.create_foreign_key("fk_tasks_parent", "tasks", ["parent_task_id"], ["id"])

    with op.batch_alter_table("submissions") as batch:
        batch.add_column(sa.Column("llm_score", sa.Integer(), nullable=True))
        batch.add_column(sa.Column("live_credited", sa.Integer(), nullable=True, server_default="0"))

    op.create_table(
        "friend_links",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("from_id", sa.Integer(), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("to_id", sa.Integer(), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("status", sa.String(16), nullable=False, server_default="pending"),
        sa.Column("created_at", sa.DateTime(), nullable=True),
        sa.Column("responded_at", sa.DateTime(), nullable=True),
    )
    op.create_index("ix_friend_links_from", "friend_links", ["from_id"])
    op.create_index("ix_friend_links_to", "friend_links", ["to_id"])

    op.create_table(
        "friend_accesses",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("from_id", sa.Integer(), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("to_id", sa.Integer(), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("level", sa.Integer(), nullable=False, server_default="1"),
    )
    op.create_index("ix_friend_accesses_from", "friend_accesses", ["from_id"])
    op.create_index("ix_friend_accesses_to", "friend_accesses", ["to_id"])

    op.create_table(
        "reviews",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("submission_id", sa.Integer(), sa.ForeignKey("submissions.id"), nullable=False),
        sa.Column("reviewer_id", sa.Integer(), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("score", sa.Integer(), nullable=False),
        sa.Column("text", sa.Text(), nullable=False),
        sa.Column("author_useful", sa.Boolean(), nullable=True),
        sa.Column("reviewer_reward", sa.Integer(), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=True),
    )
    op.create_index("ix_reviews_submission", "reviews", ["submission_id"])

    op.create_table(
        "bets",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("challenger_id", sa.Integer(), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("opponent_id", sa.Integer(), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("task_id", sa.Integer(), sa.ForeignKey("tasks.id"), nullable=False),
        sa.Column("bet_type", sa.String(20), nullable=False),
        sa.Column("amount", sa.Integer(), nullable=False),
        sa.Column("deadline", sa.DateTime(), nullable=True),
        sa.Column("expires_at", sa.DateTime(), nullable=True),
        sa.Column("status", sa.String(20), nullable=False, server_default="pending"),
        sa.Column("winner_id", sa.Integer(), sa.ForeignKey("users.id"), nullable=True),
        sa.Column("result_note", sa.String(300), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=True),
        sa.Column("accepted_at", sa.DateTime(), nullable=True),
        sa.Column("resolved_at", sa.DateTime(), nullable=True),
    )

    op.create_table(
        "weekly_quest_claims",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("week_key", sa.String(16), nullable=False),
        sa.Column("quest_code", sa.String(64), nullable=False),
        sa.Column("claimed_at", sa.DateTime(), nullable=True),
    )
    op.create_index("ix_weekly_claims_user", "weekly_quest_claims", ["user_id"])

    op.create_table(
        "prompt_versions",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("prompt_type", sa.String(32), nullable=False),
        sa.Column("group_id", sa.Integer(), sa.ForeignKey("groups.id"), nullable=True),
        sa.Column("version_number", sa.Integer(), nullable=False, server_default="1"),
        sa.Column("text", sa.Text(), nullable=False),
        sa.Column("created_by_id", sa.Integer(), sa.ForeignKey("users.id"), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=True),
    )
    op.create_index("ix_prompt_versions_type", "prompt_versions", ["prompt_type"])
    op.create_index("ix_prompt_versions_group", "prompt_versions", ["group_id"])

    op.create_table(
        "prompt_votes",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("prompt_version_id", sa.Integer(), sa.ForeignKey("prompt_versions.id"), nullable=False),
        sa.Column("user_id", sa.Integer(), sa.ForeignKey("users.id"), nullable=False),
        sa.Column("choice", sa.String(4), nullable=False, server_default="yes"),
        sa.Column("created_at", sa.DateTime(), nullable=True),
    )
    op.create_index("ix_prompt_votes_version", "prompt_votes", ["prompt_version_id"])
    op.create_index("ix_prompt_votes_user", "prompt_votes", ["user_id"])


def downgrade() -> None:
    op.drop_table("prompt_votes")
    op.drop_table("prompt_versions")
    op.drop_table("weekly_quest_claims")
    op.drop_table("bets")
    op.drop_table("reviews")
    op.drop_table("group_members")
    op.drop_table("groups")
    op.drop_table("friend_accesses")
    op.drop_table("friend_links")
    with op.batch_alter_table("submissions") as batch:
        batch.drop_column("live_credited")
        batch.drop_column("llm_score")
    with op.batch_alter_table("tasks") as batch:
        batch.drop_constraint("fk_tasks_parent", type_="foreignkey")
        batch.drop_constraint("fk_tasks_group", type_="foreignkey")
        batch.drop_column("prompt_version_ids")
        batch.drop_column("is_team")
        batch.drop_column("parent_task_id")
        batch.drop_column("group_id")
