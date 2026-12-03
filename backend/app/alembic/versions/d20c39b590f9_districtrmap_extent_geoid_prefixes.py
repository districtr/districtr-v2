"""districtrmap extent_geoid_prefixes: block-ID prefixes that cover a module

Adds a nullable list of census block-ID prefixes. A census block can belong to
the module only if its 15-digit ID starts with one of the listed prefixes; the
list may also admit blocks outside the module. NULL means the list has not
been computed. The migration fills nothing: the CLI command
`set-extent-geoid-prefixes --all` computes the lists from the block layers.

districtrmap is a small table (hundreds of rows); ADD COLUMN with no default
is a metadata-only change.

Revision ID: d20c39b590f9
Revises: 71fa732b1bbc
Create Date: 2026-12-03

"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "d20c39b590f9"
down_revision: Union[str, None] = "71fa732b1bbc"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "districtrmap",
        sa.Column("extent_geoid_prefixes", sa.ARRAY(sa.String()), nullable=True),
    )


def downgrade() -> None:
    # Drops the computed lists with the column; rerun
    # `set-extent-geoid-prefixes --all` after upgrading again.
    op.drop_column("districtrmap", "extent_geoid_prefixes")
