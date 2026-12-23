"""add extent_filter to document

Revision ID: c41d2e77a1b9
Revises: 71fa732b1bbc
Create Date: 2026-08-04

JSONB rule for which units belong to the plan, shaped
{"layer": "county", "ids": ["47037", ...]} (ids are 5-char county FIPS,
STATEFP+COUNTYFP); NULL means no filter. Set once at document creation.
Nullable ADD COLUMN with no default is metadata-only (no table rewrite).

Downgrade drops the column and every plan's filter with it: after a
downgrade/upgrade cycle, county plans silently become whole-state plans.
"""

from typing import Sequence

from alembic import op

revision: str = "c41d2e77a1b9"
down_revision: str | None = "71fa732b1bbc"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute("ALTER TABLE document.document ADD COLUMN extent_filter JSONB")


def downgrade() -> None:
    op.execute("ALTER TABLE document.document DROP COLUMN extent_filter")
