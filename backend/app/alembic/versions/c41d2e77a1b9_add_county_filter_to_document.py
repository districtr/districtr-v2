"""add county_filter to document

Revision ID: c41d2e77a1b9
Revises: 71fa732b1bbc
Create Date: 2026-08-04

5-char county FIPS (STATEFP+COUNTYFP) the plan is restricted to; NULL/empty
means no filter. Set once at document creation. Nullable ADD COLUMN with no
default is metadata-only (no table rewrite).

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
    op.execute("ALTER TABLE document.document ADD COLUMN county_filter VARCHAR[]")


def downgrade() -> None:
    op.execute("ALTER TABLE document.document DROP COLUMN county_filter")
