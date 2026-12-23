from datetime import datetime
from enum import Enum, StrEnum
import re
import unicodedata
from typing import Annotated, Literal
from pydantic import BaseModel, StringConstraints, field_validator
from pydantic import Field as PydanticField
from sqlmodel import (
    Field,
    ForeignKey,
    UniqueConstraint,
    Column,
    MetaData,
    String,
    Boolean,
    Integer,
    Text,
    Index,
)
from sqlalchemy.types import ARRAY
from sqlalchemy.dialects.postgresql import JSON, JSONB, ENUM, TIMESTAMP
from sqlalchemy import Float, SmallInteger, text
import pydantic_geojson
from app.constants import DOCUMENT_SCHEMA
from app.core.models import UUIDType, TimeStampMixin, SQLModel
from app.save_share.models import (
    DocumentDraftStatus,
    DocumentShareStatus,
)
from geoalchemy2 import Geometry


MAX_COMMUNITY_NAME_LENGTH = 40
COMMUNITY_HTML_TAG_RE = re.compile(r"<[^>]+>")
COMMUNITY_CONTROL_CHAR_RE = re.compile(r"[\x00-\x1f\x7f]")
# Spelled out rather than \s so the frontend twin (app/src/app/utils/sanitize.ts)
# can match it exactly: JS's \s is a different set. This is str.isspace()'s set.
COMMUNITY_WHITESPACE_RE = re.compile(
    r"[\t\n\v\f\r \x1c-\x1f\x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+"
)


class GeoUnitType(StrEnum):
    VTD = "vtd"
    BLOCK_GROUP = "bg"
    BLOCK = "block"


def sanitize_community_name(name: str) -> str:
    """Normalize user-provided community names before validation/persistence.

    Strips HTML tags, control characters, and Unicode format codepoints
    (category Cf — bidi overrides, zero-width joiners, BOM, etc.) that NFKC
    normalization does not fold and would otherwise let a name spoof its
    rendered form or bury hidden bytes past the length cap.
    """
    normalized = unicodedata.normalize("NFKC", name)
    without_tags = COMMUNITY_HTML_TAG_RE.sub("", normalized)
    # Collapse all whitespace (including tabs, newlines) to single spaces first,
    # then remove remaining non-whitespace control characters.
    collapsed_whitespace = COMMUNITY_WHITESPACE_RE.sub(" ", without_tags)
    without_control_chars = COMMUNITY_CONTROL_CHAR_RE.sub("", collapsed_whitespace)
    without_format_chars = "".join(
        c for c in without_control_chars if unicodedata.category(c) != "Cf"
    )
    # Again after the removals, so cleaning a clean name changes nothing: a
    # dropped zero-width space can leave two spaces side by side, and a dropped
    # tag can leave a letter and its accent to compose.
    collapsed_again = COMMUNITY_WHITESPACE_RE.sub(" ", without_format_chars)
    return unicodedata.normalize("NFKC", collapsed_again).strip()


# The most districts a plan can have.
MAX_NUM_DISTRICTS = 538
# Digits in the largest district number: longer keys are refused before int(),
# which raises on strings past Python's 4,300-digit limit.
MAX_ZONE_KEY_DIGITS = len(str(MAX_NUM_DISTRICTS))


def _zone_key(zone: str) -> int | None:
    """The district number a zone_aliases key names: ASCII digits in canonical
    form ("3", not "03"), short enough to be a district; else None."""
    if not (0 < len(zone) <= MAX_ZONE_KEY_DIGITS and zone.isascii() and zone.isdigit()):
        return None
    number = int(zone)
    return number if number > 0 and str(number) == zone else None


def clean_zone_aliases(
    aliases: dict[str, str] | None, strict: bool = False
) -> dict[str, str] | None:
    """District labels, sanitized, with blank ones dropped. A key that isn't a
    district number is dropped when reading stored labels, and refused with
    `strict` (a client's write). The checks that need the plan's district count
    are in check_zone_labels_for_plan."""
    if aliases is None:
        return None
    if strict and len(aliases) > MAX_NUM_DISTRICTS:
        raise ValueError(f"At most {MAX_NUM_DISTRICTS} district labels")
    cleaned: dict[str, str] = {}
    for zone, alias in aliases.items():
        if _zone_key(zone) is None:
            if strict:
                raise ValueError(
                    f"District label keys must be district numbers: {zone[:12]!r}"
                )
            continue
        label = (
            # rstrip: a cut can end on a space the next cleaning would strip.
            sanitize_community_name(alias)[:MAX_COMMUNITY_NAME_LENGTH].rstrip()
            if isinstance(alias, str)
            else ""
        )
        if label:
            cleaned[zone] = label
    return cleaned


def validate_zone_order(order: list[int] | None) -> list[int] | None:
    """Strict check of a client's panel order: distinct positive district
    numbers. Their range is checked in check_zone_labels_for_plan."""
    if order is None:
        return None
    if len(order) > MAX_NUM_DISTRICTS:
        raise ValueError(f"At most {MAX_NUM_DISTRICTS} districts in zone_order")
    if any(zone < 1 for zone in order) or len(set(order)) != len(order):
        raise ValueError("zone_order must list distinct district numbers")
    return order


def check_zone_labels_for_plan(
    aliases: dict[str, str] | None, order: list[int] | None, num_districts: int
) -> str | None:
    """Why the labels or order don't fit a plan with `num_districts` districts,
    or None. Every district shows its label, or its number by default, and no
    two districts may show the same one."""
    if aliases is not None:
        for zone in aliases:
            if int(zone) > num_districts:
                return (
                    f"District {zone} is not in this plan of {num_districts} districts"
                )
        seen: set[str] = set()
        for zone in range(1, num_districts + 1):
            label = aliases.get(str(zone), str(zone))
            # Case-insensitive; the client twin uses toLowerCase().
            key = label.lower()
            if key in seen:
                # Users never see district numbers, only labels.
                return f"Two districts have the same label, {label!r}"
            seen.add(key)
    if order is not None and any(zone > num_districts for zone in order):
        return f"zone_order lists a district this plan of {num_districts} doesn't have"
    return None


class DistrictrMap(TimeStampMixin, SQLModel, table=True):
    uuid: str = Field(sa_column=Column(UUIDType, unique=True, primary_key=True))
    name: str = Field(nullable=False)
    districtr_map_slug: str = Field(nullable=False, unique=True)
    # This is intentionally not a foreign key on `GerryDBTable` because in some cases
    # this may be the GerryDBTable but in others the pop table may be a materialized
    # view of two GerryDBTables in the case of shatterable maps.
    # We'll want to enforce the constraint tha the gerrydb_table_name is either in
    # GerrydbTable.name or a materialized view of two GerryDBTables some other way.
    gerrydb_table_name: str | None = Field(nullable=True)
    # On fixed maps (num_districts_modifiable=False) this is the exact district
    # count and must not be NULL (batch_insert_assignments raises on such rows).
    # On modifiable/custom maps it is the default and floor for new documents:
    # a CSV upload can grow a document's count beyond it but never below it.
    num_districts: int | None = Field(nullable=True, default=None)
    # If False, users cannot change the number of districts on the frontend.
    num_districts_modifiable: bool = Field(
        sa_column=Column(Boolean, nullable=False, server_default="true")
    )
    tiles_s3_path: str | None = Field(nullable=True)
    parent_layer: str = Field(
        sa_column=Column(String, ForeignKey("gerrydbtable.name"), nullable=False)
    )
    child_layer: str | None = Field(
        sa_column=Column(
            String, ForeignKey("gerrydbtable.name"), default=None, nullable=True
        )
    )
    extent: list[float] | None = Field(sa_column=Column(ARRAY(Float), nullable=True))
    # schema? will need to contrain the schema
    # where does this go?
    # when you create the view, pull the columns that you need
    # we'll want discrete management steps
    # Gates discovery only: the views listing (GET /api/gerrydb/views) filters
    # on visible, so invisible maps do not appear in the frontend picker.
    # Documents reference maps by districtr_map_slug without filtering on
    # visible, so hiding a map never breaks documents already created on it.
    visible: bool = Field(sa_column=Column(Boolean, nullable=False, default=True))
    map_type: str = Field(
        sa_column=Column(
            ENUM("default", "local", "community", name="maptype"),
            nullable=False,
            server_default="default",
        )
    )
    # Additional comments as necessary for module limitations
    comment: str | None = Field(nullable=True)
    # Census unit (usually VTDs) that the parent layer is made up of
    parent_geo_unit_type: GeoUnitType | None = Field(
        sa_column=Column(String, nullable=True)
    )
    # Census unit (usually blocks) that the child layer is made up of
    child_geo_unit_type: GeoUnitType | None = Field(
        sa_column=Column(String, nullable=True)
    )
    # Name of the data source for the map
    data_source_name: str | None = Field(nullable=True)
    # State FIPS codes associated with this map
    statefps: list[str] | None = Field(sa_column=Column(ARRAY(String), nullable=True))
    # Maximum length of a comment
    comment_length_limit: int | None = Field(nullable=True)
    # Maximum number of comments per document
    comment_count_limit: int | None = Field(nullable=True)
    # Descriptive metadata for module pickers (CMS) and listings.
    description: str | None = Field(nullable=True)
    state_abbr: str | None = Field(nullable=True)
    state_name: str | None = Field(nullable=True)
    # Free text, e.g. "Congressional", "State House", "State Senate", "Custom"
    boundary_type: str | None = Field(nullable=True)


class DistrictrMapPublic(BaseModel):
    name: str
    districtr_map_slug: str
    gerrydb_table_name: str | None = None
    parent_layer: str
    child_layer: str | None = None
    tiles_s3_path: str | None = None
    num_districts: int | None = None
    num_districts_modifiable: bool = True
    visible: bool = True


class ConfigMapGroup(BaseModel):
    districtr_map_slug: str
    group_slug: str


class DistrictrMapUpdate(BaseModel):
    districtr_map_slug: str
    gerrydb_table_name: str | None
    name: str | None = None
    parent_layer: str | None = None
    child_layer: str | None = None
    tiles_s3_path: str | None = None
    num_districts: int | None = None
    num_districts_modifiable: bool | None = None
    visible: bool | None = None
    map_type: str = "default"
    comment: str | None = None
    parent_geo_unit_type: GeoUnitType | None = None
    child_geo_unit_type: GeoUnitType | None = None
    data_source_name: str | None = None
    statefps: list[str] | None = None
    comment_length_limit: int | None = None
    comment_count_limit: int | None = None
    description: str | None = None
    state_abbr: str | None = None
    state_name: str | None = None
    boundary_type: str | None = None


class GerryDBTable(TimeStampMixin, SQLModel, table=True):
    uuid: str = Field(sa_column=Column(UUIDType, unique=True, primary_key=True))
    # Must correspond to the layer name in the tileset
    name: str = Field(nullable=False, unique=True)


class DocumentMetadata(BaseModel):
    name: str | None = None
    group: str | None = None
    tags: list[str] | None = None
    description: str | None = None
    event_id: str | None = None
    draft_status: DocumentDraftStatus | None = DocumentDraftStatus.scratch
    # Read leniently: this model also shapes GET responses, so stored values
    # that no longer fit are dropped rather than failing the read.
    zone_aliases: dict[str, str] | None = None
    zone_order: list[int] | None = None

    @field_validator("zone_aliases")
    @classmethod
    def sanitize_zone_aliases(
        cls, value: dict[str, str] | None
    ) -> dict[str, str] | None:
        return clean_zone_aliases(value)


class CommunityMetadata(BaseModel):
    id: int
    render_order_id: int
    name: str
    description: str
    color: str
    createdAt: str
    descriptionCommentId: str | None = None

    @field_validator("name", mode="before")
    @classmethod
    def sanitize_name(cls, value: str) -> str:
        if isinstance(value, str):
            return sanitize_community_name(value)
        return value

    @field_validator("id")
    @classmethod
    def positive_id(cls, value: int) -> int:
        # id <= 0 is reserved: 0 is the "unassigned" sentinel used on the
        # assignments side, and negative ids are reserved for future system use.
        if value <= 0:
            raise ValueError(
                "Community id must be a positive integer; "
                "ids <= 0 are reserved (0 is the unassigned sentinel)."
            )
        return value


class DocumentType(str, Enum):
    DISTRICT = "district"
    COI = "coi"


class Document(TimeStampMixin, SQLModel, table=True):
    metadata = MetaData(schema=DOCUMENT_SCHEMA)
    document_id: str = Field(
        sa_column=Column(UUIDType, unique=True, primary_key=True, nullable=False)
    )
    # All documents get a public id by default so we don't need to backfill this number
    # and the document id can remain the universal unique identifier for documents.
    # Whether the document can be accessed with the public id should be determined
    # in the API business logic.
    public_id: int | None = Field(
        default=None,
        sa_column=Column(
            Integer,
            nullable=False,
            unique=True,
            autoincrement=True,
            index=True,
            server_default=text("nextval('document.document_public_id_seq')"),
        ),
    )
    districtr_map_slug: str = Field(
        sa_column=Column(
            Text,
            ForeignKey(DistrictrMap.districtr_map_slug),
            nullable=False,
        )
    )
    map_type: str = Field(
        sa_column=Column(
            ENUM("default", "local", "community", name="maptype", create_type=False),
            nullable=False,
            server_default="default",
        )
    )
    gerrydb_table: str | None = Field(nullable=True)
    num_districts: int | None = Field(nullable=True, default=None)
    num_communities: int | None = Field(nullable=True, default=None)
    color_scheme: list[str] | None = Field(
        sa_column=Column(ARRAY(String), nullable=True)
    )
    # The rule for which units belong to the plan (not `extent`, the module's
    # bounding box used for the opening zoom). Shape:
    # {"layer": "county", "ids": ["47037", ...]}; "county" is the only layer.
    # A unit belongs when the first five characters of its ID, after any
    # "vtd:" prefix, are in `ids` (see EXTENT_FILTER_CONDITION_SQL). None means
    # the whole map. Set once at creation; a copy keeps its source's, and
    # district plans alone carry one. Scopes the plan's universe: stats
    # totals, /unassigned, evaluation unit counts and county splits, the zoom,
    # the thumbnail, block-assignment uploads, saves, and on the client
    # tiles/demography/brush.
    extent_filter: dict | None = Field(sa_column=Column(JSONB, nullable=True))
    community_metadata_list: list[CommunityMetadata] | None = Field(
        sa_column=Column(JSON, nullable=True)
    )
    map_metadata: DocumentMetadata | None = Field(sa_column=Column(JSON, nullable=True))
    # The portal this map was created to fit, or None. A map belongs to at most
    # one portal: stamped at creation for maps started from a portal page and
    # on the clone for form/finalize submissions; other portals borrow a map by
    # listing its id. The FK to comments.form_configs (ON UPDATE CASCADE, ON
    # DELETE SET NULL) is appended in app/submissions/models.py: FormConfig
    # imports this module, so declaring it here would be circular.
    portal_id: str | None = Field(
        default=None,
        sa_column=Column(String(255), nullable=True, index=True),
    )
    document_type: DocumentType = Field(
        sa_column=Column(
            ENUM(
                DocumentType.DISTRICT.value,
                DocumentType.COI.value,
                name="documenttype",
                create_type=False,
            ),
            nullable=False,
            server_default=DocumentType.DISTRICT.value,
        )
    )
    # Bumped only on assignment writes that actually change geo_id → zone
    # mapping. Drives per-zone district_unions cache invalidation, the
    # CDN-vs-inline branch in /stats, and (with stats_published_at) which
    # plans the nightly refresh rebuilds (app/stats_refresh.py).
    assignments_updated_at: datetime = Field(
        sa_column=Column(
            TIMESTAMP(timezone=True),
            nullable=False,
            server_default=text("NOW()"),
        )
    )
    # Last successful upload of plans/display/{public_id}.geojson to S3,
    # stamped with the assignments_updated_at it was built from. Compared
    # against assignments_updated_at to decide if the CDN object is fresh
    # enough to redirect to; older means the nightly refresh's work list.
    stats_published_at: datetime | None = Field(
        sa_column=Column(TIMESTAMP(timezone=True), nullable=True)
    )


class ExtentFilter(BaseModel):
    """Stored and wire shape of `Document.extent_filter`."""

    # Only county filters exist; any other layer is rejected.
    layer: Literal["county"]
    # 5-char county FIPS. Capped above the largest state's county count (TX, 254).
    ids: Annotated[
        list[Annotated[str, StringConstraints(pattern=r"^[0-9]{5}$")]],
        PydanticField(min_length=1, max_length=300),
    ]

    @field_validator("ids")
    @classmethod
    def sort_and_dedupe_ids(cls, v: list[str]) -> list[str]:
        # Duplicates would make the client's maplibre match filters invalid.
        return sorted(set(v))


class DocumentCreate(BaseModel):
    districtr_map_slug: str
    map_type: str | None = None
    document_type: DocumentType | None = None
    metadata: DocumentMetadata | None = None
    copy_from_doc: str | int | None = None  # document_id to copy from
    assignments: list[list[str]] | None = None  # Option to load block assignments
    # Restricts the plan to a set of areas; set once at creation.
    extent_filter: ExtentFilter | None = None
    # Portal slug: when set, a draft submission is created alongside the
    # document (the map-from-portal auto-submit pathway).
    portal_id: str | None = None


# TODO: Remove this table
class MapDocumentUserSession(TimeStampMixin, SQLModel, table=True):
    """
    Tracks the user session for a given document
    """

    __tablename__ = "map_document_user_session"
    metadata = MetaData(schema=DOCUMENT_SCHEMA)
    session_id: int = Field(
        sa_column=Column(Integer, primary_key=True, autoincrement=True)
    )
    user_id: str = Field(sa_column=Column(String, nullable=False))
    document_id: str = Field(sa_column=Column(UUIDType, nullable=False))


class DocumentCommentPublic(BaseModel):
    """Public representation of a document comment."""

    comment_id: str
    zone: int | None = None
    text: str
    created_at: datetime | None = None
    updated_at: datetime | None = None


class DocumentCommentCreate(BaseModel):
    """Create/update a document comment. If comment_id is provided, it's an update."""

    comment_id: int | None = None
    # ge=0 mirrors comments.district_notes' zone_non_negative CHECK so bad
    # input 422s instead of surfacing as an IntegrityError 500.
    zone: int | None = Field(default=None, ge=0)
    text: str


class DocumentPublic(BaseModel):
    document_id: str
    public_id: int | None = None
    districtr_map_slug: str | None
    gerrydb_table: str | None
    parent_layer: str
    child_layer: str | None
    tiles_s3_path: str | None = None
    num_districts: int | None = None
    num_communities: int | None = None
    community_metadata_list: list[CommunityMetadata] | None = None
    num_districts_modifiable: bool = True
    created_at: datetime
    updated_at: datetime
    extent: list[float] | None = None
    map_metadata: DocumentMetadata | None
    extent_filter: ExtentFilter | None = None
    # Display names of extent_filter's areas, in the order of its ids.
    extent_filter_names: list[str] | None = None
    access: DocumentShareStatus = DocumentShareStatus.edit
    # True when an edit password is set, so read-only viewers can be offered an
    # "unlock to edit" affordance. The hash itself is never exposed.
    password_required: bool = False
    color_scheme: list[str] | None = None
    map_type: str
    document_type: DocumentType = DocumentType.DISTRICT
    map_module: str | None = None
    comment: str | None = None
    parent_geo_unit_type: GeoUnitType | None = None
    child_geo_unit_type: GeoUnitType | None = None
    data_source_name: str | None = None
    overlays: list["OverlayPublic"] | None = None
    statefps: list[str] | None = None
    document_comments: list["DocumentCommentPublic"] | None = None
    community_name_length_limit: int = MAX_COMMUNITY_NAME_LENGTH
    comment_length_limit: int | None = None
    comment_count_limit: int | None = None


class DocumentCreatePublic(DocumentPublic):
    inserted_assignments: int
    skipped_geo_ids: list[str] = []
    zone_label_remapping: dict[str, int] = {}
    # Draft-submission write capability, present when portal_id was given.
    submission_id: str | None = None


class Assignments(SQLModel, table=True):
    """Read-only view: one row per (document, unit), expanded from
    DocumentAssignments. Write to DocumentAssignments instead; alembic
    ignores this name (env.py)."""

    metadata = MetaData(schema=DOCUMENT_SCHEMA)
    document_id: str = Field(sa_column=Column(UUIDType, primary_key=True))
    geo_id: str = Field(primary_key=True)
    zone: int | None


class DocumentAssignments(SQLModel, table=True):
    """A document's district assignments as one jsonb object, {geo_id: zone}
    (zone null = unassigned). No row and {} both mean an empty plan."""

    __tablename__ = "document_assignments"
    metadata = MetaData(schema=DOCUMENT_SCHEMA)
    document_id: str = Field(sa_column=Column(UUIDType, primary_key=True))
    assignments: dict = Field(
        sa_column=Column(JSONB, nullable=False, server_default=text("'{}'::jsonb"))
    )


class CommunityAssignments(SQLModel, table=True):
    __tablename__ = "community_assignments"
    metadata = MetaData(schema=DOCUMENT_SCHEMA)
    document_id: str = Field(sa_column=Column(UUIDType, primary_key=True))
    community_id: int = Field(
        sa_column=Column(SmallInteger, primary_key=True, nullable=False)
    )
    geo_id: str = Field(sa_column=Column(String, primary_key=True, nullable=False))


class AssignmentsMetadata(BaseModel):
    color_scheme: list[str] | None = None
    num_districts: int | None = None
    num_communities: int | None = None
    community_metadata_list: list[CommunityMetadata] | None = None
    # District labels ({"3": "North Shore"}) and panel order (district numbers,
    # first row first), stored in document.map_metadata. {} / [] reset them to
    # the defaults (each district's number; 1..N), None leaves them as stored.
    zone_aliases: dict[str, str] | None = None
    zone_order: list[int] | None = None

    @field_validator("zone_aliases")
    @classmethod
    def check_zone_aliases(cls, value: dict[str, str] | None) -> dict[str, str] | None:
        return clean_zone_aliases(value, strict=True)

    @field_validator("zone_order")
    @classmethod
    def check_zone_order(cls, value: list[int] | None) -> list[int] | None:
        return validate_zone_order(value)


class AssignmentsCreate(BaseModel):
    document_id: str
    assignments: list[list[str | int | None]]  # [[geo_id, zone], ...]
    last_updated_at: datetime
    overwrite: bool = False
    map_type: str | None = None
    metadata: AssignmentsMetadata | None = None
    comments: list[DocumentCommentCreate] | None = None
    # District maps: also return the saved plan's contiguity, as the
    # contiguity endpoint counts it (see update_assignments).
    include_contiguity: bool = False


class AssignmentsResponse(SQLModel):
    geo_id: str
    zone: int | None
    parent_path: str | None
    # document_id: str


class GEOIDS(BaseModel):
    geoids: list[str]


class GEOIDSResponse(GEOIDS):
    updated_at: datetime


class AssignedGEOIDS(GEOIDS):
    zone: int | None


class ShatterResult(BaseModel):
    parent_path: str
    child_path: str


class BBoxGeoJSONs(BaseModel):
    features: list[
        pydantic_geojson.feature.FeatureModel
        | pydantic_geojson.multi_polygon.MultiPolygonModel
        | pydantic_geojson.polygon.PolygonModel
    ]


class ColorsSetResult(BaseModel):
    colors: list[str]


class NumDistrictsSetResult(BaseModel):
    num_districts: int


class MapGroup(SQLModel, table=True):
    __tablename__ = "map_group"
    slug: str = Field(primary_key=True, nullable=False)
    name: str = Field(nullable=False)


class DistrictrMapsToGroups(SQLModel, table=True):
    __tablename__ = "districtrmaps_to_groups"
    # Surrogate PK so external admin tooling (Django/Wagtail) can edit rows;
    # the (districtrmap_uuid, group_slug) pair remains unique.
    id: int | None = Field(default=None, primary_key=True)
    districtrmap_uuid: str = Field(
        sa_column=Column(
            UUIDType,
            ForeignKey("districtrmap.uuid", ondelete="CASCADE"),
            nullable=False,
        )
    )
    group_slug: str = Field(
        sa_column=Column(
            String,
            ForeignKey("map_group.slug", ondelete="CASCADE"),
            nullable=False,
        )
    )
    __table_args__ = (
        UniqueConstraint("districtrmap_uuid", "group_slug", name="group_map_unique"),
    )


class DistrictrMapOverlays(SQLModel, table=True):
    __tablename__ = "districtrmap_overlays"
    # Surrogate PK so external admin tooling (Django/Wagtail) can edit rows;
    # the (districtr_map_id, overlay_id) pair remains unique.
    id: int | None = Field(default=None, primary_key=True)
    districtr_map_id: str = Field(
        sa_column=Column(
            UUIDType,
            ForeignKey("districtrmap.uuid", ondelete="CASCADE"),
            nullable=False,
        )
    )
    overlay_id: str = Field(
        sa_column=Column(
            UUIDType,
            ForeignKey("overlay.overlay_id", ondelete="CASCADE"),
            nullable=False,
        )
    )
    __table_args__ = (
        UniqueConstraint(
            "districtr_map_id", "overlay_id", name="districtrmap_overlays_unique"
        ),
        # Created by migration 24137793FE9B; declared here so autogenerate
        # doesn't propose dropping it.
        Index("idx_districtrmap_overlays_overlay_id", "overlay_id"),
    )


class Overlay(TimeStampMixin, SQLModel, table=True):
    __tablename__ = "overlay"
    overlay_id: str = Field(sa_column=Column(UUIDType, unique=True, primary_key=True))
    name: str = Field(nullable=False)
    description: str | None = Field(nullable=True)
    data_type: str = Field(
        sa_column=Column(
            ENUM("geojson", "pmtiles", name="overlaydatatype", create_type=False),
            nullable=False,
        )
    )
    layer_type: str = Field(
        sa_column=Column(
            ENUM("fill", "line", "text", name="overlaylayertype", create_type=False),
            nullable=False,
        )
    )
    custom_style: dict | None = Field(sa_column=Column(JSON, nullable=True))
    source: str | None = Field(nullable=True)
    source_layer: str | None = Field(nullable=True)
    id_property: str | None = Field(nullable=True)  # Property name for text labels


class OverlayPublic(BaseModel):
    overlay_id: str
    name: str
    description: str | None
    data_type: str
    layer_type: str
    custom_style: dict | None
    source: str | None
    source_layer: str | None
    id_property: str | None


class DistrictUnions(TimeStampMixin, SQLModel, table=True):
    __tablename__ = "district_unions"
    metadata = MetaData(schema=DOCUMENT_SCHEMA)
    id: int = Field(sa_column=Column(Integer, primary_key=True, autoincrement=True))
    document_id: str = Field(
        sa_column=Column(
            UUIDType, ForeignKey(Document.document_id), index=True, nullable=False
        )
    )
    zone: int | None = Field(nullable=True)
    geometry: str | None = Field(
        sa_column=Column(Geometry("MULTIPOLYGON", srid=4326), nullable=True)
    )
    # Store demographic data as JSONB since different tables have different columns
    demographic_data: dict | None = Field(sa_column=Column(JSON, nullable=True))


class DistrictUnionsResponse(BaseModel):
    zone: int | None
    # Native GeoJSON object (Postgres ST_AsGeoJSON(...)::json) — avoids the
    # client-side double-parse of a JSON-encoded string inside the outer JSON.
    geometry: dict | None
    # float, not int: ACS-derived columns are prorated tract counts, so the
    # per-district sums carry fractional parts (decennial columns stay whole).
    demographic_data: dict[str, float] | None
    updated_at: datetime
