from fastapi import (
    FastAPI,
    Request,
    status,
    Depends,
    HTTPException,
    Query,
    Security,
)
from fastapi.responses import JSONResponse, Response
from typing import Annotated, Any, Literal
import anyio
import json
import msgpack
import psutil
import time

from sqlalchemy.exc import (
    MultipleResultsFound,
    NoResultFound,
    DataError,
    OperationalError,
)
from sqlalchemy import text
from sqlalchemy.types import Integer
from sqlmodel import Session, String, select, true, update, col, literal
from sqlalchemy.sql import and_, exists
from starlette.concurrency import run_in_threadpool
from starlette.middleware.cors import CORSMiddleware
from starlette.middleware.gzip import GZipMiddleware
import logging
from sqlalchemy import bindparam
from sqlmodel import ARRAY
from datetime import datetime
from uuid import uuid4
import sentry_sdk
from app.assignments import (
    duplicate_document_assignments,
    duplicate_document_community_assignments,
    batch_insert_assignments,
    parse_assignment_pairs,
    diff_district_assignments,
    write_district_assignments,
    assignments_count_and_hash,
    find_shatter_problems,
    MAX_REPORTED_PROBLEMS,
    DuplicateGeoIdError,
)
from app.core.db import get_session
from app.core.dependencies import (
    get_document,
    get_document_public,
    get_protected_document,
    get_districtr_map,
    parse_document_id,
)
from app.core.models import DocumentID
from app.core.config import settings
from app.core.security import (
    TokenScope,
    auth,
    client_ip_from_request,
    mint_session_token,
    require_session,
    verify_session_turnstile,
)
import app.admin_ops.main as admin_ops
import app.cms.main as cms
import app.exports.main as exports
from app.models import DocumentCommentCreate
from app.district_notes.models import (
    DEFAULT_MAX_COMMENT_LENGTH,
    DEFAULT_MAX_COMMENTS_PER_DISTRICT,
)
from app.district_notes.services import (
    duplicate_district_notes,
    sync_district_notes,
)
import app.contiguity.main as contiguity
import app.evaluation.main as evaluation
from app.evaluation.context import COUNTY_CONTEXT
from app.evaluation.types import MetricsEnvelope
import app.save_share.main as save_share
import app.submissions.main as submissions
from app.submissions.models import (
    FormConfig,
    Submission,
    SubmissionStatus,
)
import app.thumbnails.main as thumbnails
from app.stats_refresh import start_nightly_stats_refresh
from app.maintenance import MaintenanceMiddleware, start_maintenance_poller
from app.models import (
    Assignments,
    ColorsSetResult,
    CommunityAssignments,
    DocumentType,
    DistrictrMap,
    DistrictrMapsToGroups,
    Document,
    DocumentCreate,
    DocumentCreatePublic,
    DocumentPublic,
    DocumentMetadata,
    MAX_COMMUNITY_NAME_LENGTH,
    UUIDType,
    ShatterResult,
    BBoxGeoJSONs,
    MapGroup,
    AssignmentsCreate,
    NumDistrictsSetResult,
    check_zone_labels_for_plan,
    validate_zone_order,
    MAX_NUM_DISTRICTS,
)
from pydantic_geojson import FeatureModel, PolygonModel
from pydantic import BaseModel, ValidationError
from pydantic_geojson._base import Coordinates
from sqlalchemy.sql import func
from sqlalchemy.dialects.postgresql import array as pg_array
from sqlalchemy.sql.functions import coalesce
from app.utils import (
    EXTENT_FILTER_CONDITION_SQL,
    extent_county_of_path,
    extent_filter_bbox,
    extent_filter_names,
    extent_ids_without_units,
    get_gerrydb_numeric_cols,
    update_or_select_district_stats,
    district_stats_to_feature_collection,
    publish_district_stats_to_s3,
    stats_cdn_url,
    RowFormat,
    package_rows,
)
from app.evaluation.context import (
    elections_from_columns,
    demographic_columns_from_columns,
)
from app.evaluation.dual_graph import DualLevelGraph
from app.evaluation.graph_loader import get_graph
from contextlib import asynccontextmanager
from fiona.transform import transform
from fastapi.responses import RedirectResponse
from fastapi import BackgroundTasks
from ._sanitize import (
    CommentDict,
    _load_existing_community_metadata,
    _validate_community_save_payload,
)


def _traces_sampler(context: dict) -> float:
    # Every open tab polls site settings once a minute; tracing those would
    # drown out the rest.
    if context.get("asgi_scope", {}).get("path") == "/api/cms/site_settings":
        return 0
    return settings.SENTRY_TRACES_SAMPLE_RATE


if settings.ENVIRONMENT in ("production", "qa"):
    sentry_sdk.init(
        dsn="https://b14aae02017e3a9c425de4b22af7dd0c@o4507623009091584.ingest.us.sentry.io/4507623009746944",
        traces_sampler=_traces_sampler,
        # relative to the traced rate, so one knob scales both
        profiles_sample_rate=1.0,
        environment=settings.ENVIRONMENT.value,
    )


@asynccontextmanager
async def lifespan(app: FastAPI):
    # Sync-route concurrency; default 40 would cap below the DB pool
    # (60 per worker process, app/core/db.py). Needs a running event loop,
    # hence lifespan.
    anyio.to_thread.current_default_thread_limiter().total_tokens = 80
    # Publishes stale district stats overnight for plans nobody is editing
    # (app/stats_refresh.py); a no-op without S3.
    start_nightly_stats_refresh()
    start_maintenance_poller()
    yield


app = FastAPI(lifespan=lifespan)
app.include_router(admin_ops.router)
app.include_router(cms.router)
app.include_router(exports.router)
app.include_router(submissions.router)
app.include_router(save_share.router)
app.include_router(thumbnails.router)

logger = logging.getLogger(__name__)
logging.basicConfig(level=logging.INFO)
VERBOSE_LOGGING = settings.VERBOSE_LOGGING


# Added before CORS so CORS wraps it and browsers can read the 503.
app.add_middleware(MaintenanceMiddleware)

# Set all CORS enabled origins
if settings.BACKEND_CORS_ORIGINS or settings.BACKEND_CORS_ORIGIN_REGEX:
    allow_origins = [str(origin).strip("/") for origin in settings.BACKEND_CORS_ORIGINS]
    app.add_middleware(
        CORSMiddleware,
        allow_origins=allow_origins,
        allow_origin_regex=settings.BACKEND_CORS_ORIGIN_REGEX,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
        # Let the browser read export filenames cross-origin.
        expose_headers=["Content-Disposition"],
    )

app.add_middleware(GZipMiddleware, minimum_size=1000)


@app.middleware("http")
async def add_security_headers(request: Request, call_next):
    response = await call_next(request)
    response.headers["Strict-Transport-Security"] = (
        "max-age=63072000; includeSubDomains"
    )
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    return response


@app.middleware("http")
async def log_slow_requests(request: Request, call_next):
    start = time.monotonic()
    response = await call_next(request)
    duration = time.monotonic() - start
    if duration > 30:
        logger.warning(
            "SLOW %s %s %s %.1fs",
            request.method,
            request.url.path,
            response.status_code,
            duration,
        )
    return response


@app.exception_handler(OperationalError)
async def db_operational_error_handler(request: Request, exc: OperationalError):
    msg = str(exc.orig) if exc.orig else str(exc)
    if "statement timeout" in msg or "lock timeout" in msg:
        logger.warning("DB TIMEOUT %s %s — %s", request.method, request.url.path, msg)
        return JSONResponse(status_code=504, content={"detail": "Database timeout"})
    logger.error("DB ERROR %s %s — %s", request.method, request.url.path, msg)
    return JSONResponse(status_code=500, content={"detail": "Database error"})


def update_timestamp(
    session: Session,
    document_id: str,
) -> datetime:
    update_stmt = (
        update(Document)
        .where(col(Document.document_id) == document_id)
        .values(updated_at=func.now())
        .returning(
            col(Document.updated_at)
        )  # The `returning` on this makes it into a DML statement
    )
    updated_at = session.connection().execute(update_stmt).scalar_one()
    return updated_at


# Route-handler async convention:
#   Plain `def` handlers run in FastAPI's anyio threadpool (limiter: 80 threads),
#   which is the right place for blocking SQLAlchemy/boto3 work.
#   `async def` is reserved for handlers that genuinely `await` something
#   (Turnstile verification, `request.body()`, graph threadpool calls).
#   New endpoints: default to `def` unless the body has a real `await`.


@app.get("/")
def root():
    return {"message": "Hello World"}


@app.get("/db_is_alive")
def db_is_alive(session: Session = Depends(get_session)):
    try:
        session.connection().execute(text("SELECT 1"))
        return {"message": "DB is alive"}
    except Exception as e:
        logger.error(e)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail="DB is unreachable"
        )


class SessionCreate(BaseModel):
    turnstile_token: str


@app.post("/api/session")
async def create_session(data: SessionCreate, request: Request):
    """Mint a stateless session token, verifying Turnstile when configured."""
    if settings.TURNSTILE_SESSION_SECRET_KEY:
        await verify_session_turnstile(
            data.turnstile_token, client_ip_from_request(request)
        )
    token, expires_at = mint_session_token()
    return {"token": token, "expires_at": expires_at.isoformat()}


@app.post("/api/session/admin")
async def create_admin_session(
    _auth: dict = Security(auth.verify, scopes=[TokenScope.review_content]),
):
    """Mint a session token for a signed-in moderator (the CMS metrics page
    calls the session-gated /evaluation server-side and cannot solve
    Turnstile). The scoped access token stands in for the human check."""
    token, expires_at = mint_session_token()
    return {"token": token, "expires_at": expires_at.isoformat()}


@app.get("/api/document/{document_id}/stats", dependencies=[Depends(require_session)])
def get_document_stats(
    background_tasks: BackgroundTasks,
    document: Annotated[Document, Depends(get_protected_document)],
    document_id: DocumentID = Depends(parse_document_id),
    session: Session = Depends(get_session),
):
    """Per-zone district stats as a GeoJSON FeatureCollection.

    For public (public_id) reads, redirects to the S3-hosted
    `plans/display/{public_id}.geojson` when it's at least as fresh as the
    document's assignments. Otherwise computes inline and enqueues a
    background republish so the next viewer is served from the CDN.

    Edit-mode reads always compute inline so the editor never sees stale
    data, but still trigger a background republish for downstream viewers.
    """
    public_id = document.public_id
    is_public_read = document_id.is_public
    cdn_fresh = (
        document.stats_published_at is not None
        and document.stats_published_at >= document.assignments_updated_at
    )

    if is_public_read and cdn_fresh and public_id is not None:
        cdn = stats_cdn_url(
            public_id, cache_buster=str(int(document.stats_published_at.timestamp()))
        )
        if cdn:
            return RedirectResponse(
                url=cdn, status_code=status.HTTP_307_TEMPORARY_REDIRECT
            )

    rows = update_or_select_district_stats(
        session, document.document_id, background_tasks
    )

    # Always (re)publish in the background when S3 is configured and the
    # object is stale relative to the latest assignments. Skipped silently if
    # there's no S3 client or no public_id.
    if settings.get_s3_client() is not None and public_id is not None and not cdn_fresh:
        background_tasks.add_task(
            publish_district_stats_to_s3,
            document_id=document.document_id,
            public_id=public_id,
        )

    return district_stats_to_feature_collection(rows)


# Sync def: a cold get_graph (S3 fetch + npz parse) inside compute_metrics
# runs for seconds; a plain def hands the whole request to FastAPI's
# threadpool so it never blocks the event loop (or ALB health checks).
@app.get(
    "/api/document/{document_id}/evaluation",
    response_model=MetricsEnvelope,
    dependencies=[Depends(require_session)],
)
def get_document_evaluation(
    background_tasks: BackgroundTasks,
    document: Annotated[Document, Depends(get_protected_document)],
    # TODO: consider using Annotated more consistently across dependencies.
    session: Annotated[Session, Depends(get_session)],
):
    return evaluation.update_or_select_document_evaluation(
        background_tasks, session, document
    )


@app.get("/api/counties")
def get_counties(statefps: Annotated[list[str], Query(min_length=1)]):
    """List counties ({geoid, name}) for the given 2-digit state FIPS codes."""
    names = COUNTY_CONTEXT.county_names_for_states(statefps)
    return [{"geoid": g, "name": n} for g, n in sorted(names.items())]


# matches createMapObject in apiHandlers.ts
@app.post(
    "/api/create_document",
    response_model=DocumentCreatePublic,
    status_code=status.HTTP_201_CREATED,
    dependencies=[Depends(require_session)],
)
def create_document(
    data: DocumentCreate,
    session: Session = Depends(get_session),
):
    # Get DistrictrMap to inherit num_districts and other fields
    districtr_map_stmt = select(DistrictrMap).where(
        DistrictrMap.districtr_map_slug == data.districtr_map_slug
    )
    districtr_map = session.exec(districtr_map_stmt).first()
    if not districtr_map:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"DistrictrMap matching {data.districtr_map_slug} does not exist.",
        )

    # Determine num_districts: from copied document if copying, otherwise from DistrictrMap
    num_districts = districtr_map.num_districts
    num_communities = None
    community_metadata_list = None
    copied_document = None

    if data.copy_from_doc is not None:
        copy_document_id = parse_document_id(data.copy_from_doc)
        if not copy_document_id:
            raise HTTPException(status_code=404, detail="Document not found")
        copied_document = get_protected_document(
            document_id=copy_document_id, session=session
        )
        # Inherit num_districts from source document, with fallback to DistrictrMap
        num_districts = copied_document.num_districts or districtr_map.num_districts
        if copied_document.map_type == "community":
            num_communities = copied_document.num_communities
            community_metadata_list = copied_document.community_metadata_list

    # A copy keeps its source's extent_filter: the copied assignments belong to
    # it. A new plan's ids must each name an area with units in the module.
    extent_filter: dict | None = None
    if copied_document is not None:
        if (
            data.extent_filter is not None
            and data.extent_filter.model_dump() != copied_document.extent_filter
        ):
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail="A copy keeps the source plan's extent_filter",
            )
        extent_filter = copied_document.extent_filter
    elif data.extent_filter is not None:
        states = districtr_map.statefps or []
        if states and any(fips[:2] not in states for fips in data.extent_filter.ids):
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail="extent_filter may only list counties in this map's state(s)",
            )
        empty_ids = extent_ids_without_units(
            session, districtr_map.parent_layer, data.extent_filter.ids
        )
        if empty_ids:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail=(
                    "extent_filter lists counties with no units in this map: "
                    + ", ".join(empty_ids)
                ),
            )
        extent_filter = data.extent_filter.model_dump()
        # County-scoped plans start at 2 districts regardless of the map's
        # default; the count is editable in the editor on modifiable maps.
        if districtr_map.num_districts_modifiable:
            num_districts = 2

    # "Make a copy" sends the source's labels and order; check them like
    # PUT /api/assignments does, since DocumentMetadata reads them leniently.
    if data.metadata is not None and (
        data.metadata.zone_aliases is not None or data.metadata.zone_order is not None
    ):
        try:
            validate_zone_order(data.metadata.zone_order)
        except ValueError as exc:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc)
            )
        problem = check_zone_labels_for_plan(
            data.metadata.zone_aliases, data.metadata.zone_order, num_districts or 0
        )
        if problem:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=problem
            )

    document_type = data.document_type or (
        copied_document.document_type if copied_document is not None else None
    )
    if document_type is None:
        document_type = (
            DocumentType.COI if data.map_type == "community" else DocumentType.DISTRICT
        )
    else:
        document_type = DocumentType(document_type)

    document_map_type = (
        data.map_type
        or ("community" if document_type == DocumentType.COI else None)
        or (copied_document.map_type if copied_document is not None else None)
        or districtr_map.map_type
        or "default"
    )
    # Normalize: map_type is the canonical source of truth for document_type.
    # community map_type => COI, everything else => DISTRICT.
    document_type = (
        DocumentType.COI if document_map_type == "community" else DocumentType.DISTRICT
    )
    if document_map_type != "community":
        num_communities = None
        community_metadata_list = None
    elif extent_filter is not None:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=(
                "A community map covers its whole module; "
                "extent_filter is for district plans"
            ),
        )

    # Reject copying across map_type boundaries: source and target must match, otherwise
    # assignments can't be carried over (community_assignments and assignments have
    # different shapes) and the copy would silently produce an empty doc.
    if copied_document is not None and copied_document.map_type != document_map_type:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=(
                f"Cannot copy a {copied_document.map_type!r} map into a "
                f"{document_map_type!r} map. Start a new map instead."
            ),
        )

    # Reject initial assignments when creating a community map: batch_insert_assignments
    # writes to document.assignments (district-mode table), which would silently orphan
    # data from a community document that reads from document.community_assignments.
    if (
        document_map_type == "community"
        and data.assignments is not None
        and len(data.assignments) > 0
        and copied_document is None
    ):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=(
                "Initial assignments cannot be provided when creating a community map. "
                "Create the document first, then PUT /api/assignments with "
                "map_type='community'."
            ),
        )

    # Generate UUID for document_id
    document_id = str(uuid4())

    # Create Document object
    new_document = Document(
        document_id=document_id,
        districtr_map_slug=data.districtr_map_slug,
        map_type=document_map_type,
        document_type=document_type,
        num_districts=num_districts,
        num_communities=num_communities,
        community_metadata_list=community_metadata_list,
        extent_filter=extent_filter,
    )
    session.add(new_document)
    session.flush()  # Flush to get the public_id assigned

    # Map-from-portal pathway: create a draft submission alongside the
    # document. Its submission_id UUID is the capability the client later
    # uses to finalize (submit to the portal's gallery).
    draft_submission_id: str | None = None
    if data.portal_id is not None:
        # portal_id is advisory metadata: a portal page can outlive its
        # FormConfig (config deleted, cached page), and losing the draft
        # must degrade to "a normal map", never "no map".
        try:
            submissions.get_form_config(data.portal_id, session, require_accepting=True)
        except HTTPException as exc:
            if exc.status_code != status.HTTP_404_NOT_FOUND:
                raise
            logger.warning(
                f"create_document: no form config for portal {data.portal_id!r}; "
                "creating the map without a draft submission"
            )
        else:
            # The map belongs to the portal it was started from.
            new_document.portal_id = data.portal_id
            session.add(new_document)
            draft = Submission(
                portal_id=data.portal_id,
                map_public_id=new_document.public_id,
                status=SubmissionStatus.draft,
            )
            session.add(draft)
            session.flush()
            draft_submission_id = draft.submission_id

    total_assignments = 0
    skipped_geo_ids: list[str] = []
    zone_label_remapping: dict[str, int] = {}

    if copied_document is not None:
        logger.info(
            f"Copying document. Origin document: {copied_document.document_id} to {document_id}"
        )
        assert copied_document.document_id is not None
        if document_map_type == "community":
            total_assignments = duplicate_document_community_assignments(
                from_document_id=copied_document.document_id,
                to_document_id=document_id,
                session=session,
            )
            total_assignments = total_assignments or 0
        else:
            total_assignments = duplicate_document_assignments(
                from_document_id=copied_document.document_id,
                to_document_id=document_id,
                session=session,
            )
            total_assignments = total_assignments or 0
        # Carry the source document's zone notes/descriptions to the new document so
        # the first save against the copy can satisfy coverage validation. Form
        # comments (written testimony) deliberately stay with the original.
        duplicated_notes = duplicate_district_notes(
            from_document_id=copied_document.document_id,
            to_document_id=document_id,
            session=session,
        )
        if VERBOSE_LOGGING and duplicated_notes:
            logger.info(
                f"Duplicated {duplicated_notes} zone note(s) from "
                f"{copied_document.document_id} to {document_id}"
            )

    elif data.assignments is not None and len(data.assignments) > 0:
        max_records = 914_231
        if len(data.assignments) > max_records:
            # Texas had 914_231 in the 2010 Census
            # https://www.census.gov/geographies/reference-files/time-series/geo/tallies.html
            # We don't expect any maps larger than that
            raise HTTPException(
                status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
                detail=f"Upload size exceeds maximum allowed limit ({max_records} records)",
            )

        # Warm the graph LRU before the insert: batch_insert_assignments calls
        # get_graph, and a cold load (S3 fetch + deserialize) takes seconds.
        # This def handler already runs in the threadpool, off the event loop.
        get_graph(districtr_map.gerrydb_table_name)

        try:
            insert_result = batch_insert_assignments(
                document_id=document_id,
                assignments=data.assignments,
                districtr_map_slug=data.districtr_map_slug,
                session=session,
                extent_ids=extent_filter["ids"] if extent_filter else None,
            )
            total_assignments = insert_result.inserted
            skipped_geo_ids = insert_result.skipped_geo_ids
            zone_label_remapping = insert_result.zone_label_remapping
            # On modifiable maps the uploaded plan can grow the district count
            # beyond the map's default, but never shrink it — a partial plan
            # keeps the default and the user can still lower it manually.
            if (
                districtr_map.num_districts_modifiable
                and insert_result.max_assigned_zone is not None
                and insert_result.max_assigned_zone > (districtr_map.num_districts or 2)
            ):
                new_document.num_districts = insert_result.max_assigned_zone
                session.add(new_document)
                # The response select below reads through session.connection(),
                # which does not autoflush.
                session.flush()
            if zone_label_remapping:
                # Same path as the editor's own notes, so the map's length and
                # count limits (0 = descriptions disabled) apply.
                sync_district_notes(
                    document_id=document_id,
                    notes=[
                        DocumentCommentCreate(
                            zone=new_zone,
                            text=f"Originally labeled as {original_label or '(blank)'}",
                        )
                        for original_label, new_zone in zone_label_remapping.items()
                    ],
                    session=session,
                )
        except NoResultFound:
            session.rollback()
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="No districtr map found matching requested map",
            )
        except DuplicateGeoIdError:
            session.rollback()
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Duplicate geoids found in input data. Ensure all geoids are unique",
            )
        except ValueError as exc:
            session.rollback()
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail=str(exc),
            )

    if data.metadata is not None:
        # Inline (without an inner commit) so that the session.rollback() checks below
        # can still undo the document insert, partitions, assignment copy, and
        # duplicated comments. The standalone /api/document/{id}/metadata endpoint
        # still commits via its own handler.
        logger.info(f"Updating metadata for document: {document_id}")
        session.connection().execute(
            update(Document)
            .where(Document.document_id == document_id)  # type: ignore
            .values(map_metadata=data.metadata.model_dump(exclude_unset=True))
        )
        if data.portal_id is not None:
            # A creation payload can already carry a submitted-tier status
            # (e.g. copies); apply the same auto-collect flip as the
            # metadata endpoint, with the same moderation pass (the gallery
            # card renders the map's name/description).
            for flipped_id in submissions.auto_finalize_draft_submissions(
                session, new_document.public_id, data.metadata.draft_status
            ):
                submissions.moderate_submission(flipped_id, session)

    stmt = (
        select(  # type: ignore[no-matching-overload] # ty: ignore[no-matching-overload]
            col(Document.document_id),
            col(Document.public_id),
            col(Document.created_at),
            col(Document.districtr_map_slug),
            col(DistrictrMap.gerrydb_table_name).label("gerrydb_table"),
            Document.updated_at,
            col(DistrictrMap.uuid).label("map_uuid"),
            col(DistrictrMap.parent_layer).label("parent_layer"),
            col(DistrictrMap.child_layer).label("child_layer"),
            col(DistrictrMap.tiles_s3_path).label("tiles_s3_path"),
            col(DistrictrMap.name).label("map_module"),
            coalesce(Document.num_districts, DistrictrMap.num_districts).label(
                "num_districts"
            ),
            col(Document.num_communities),
            col(Document.community_metadata_list),
            col(DistrictrMap.num_districts_modifiable).label(
                "num_districts_modifiable"
            ),
            col(DistrictrMap.extent).label("extent"),
            col(Document.map_type).label("map_type"),
            col(Document.document_type).label("document_type"),
            col(Document.extent_filter),
            col(DistrictrMap.statefps).label("statefps"),
            literal(MAX_COMMUNITY_NAME_LENGTH).label("community_name_length_limit"),
            coalesce(
                col(DistrictrMap.comment_length_limit), DEFAULT_MAX_COMMENT_LENGTH
            ).label("comment_length_limit"),
            coalesce(
                col(DistrictrMap.comment_count_limit), DEFAULT_MAX_COMMENTS_PER_DISTRICT
            ).label("comment_count_limit"),
            coalesce(total_assignments).label("inserted_assignments"),
            col(Document.map_metadata),
        )
        .where(col(Document.document_id) == document_id)
        .join(
            DistrictrMap,
            col(Document.districtr_map_slug) == DistrictrMap.districtr_map_slug,
            isouter=True,
        )
        .limit(1)
    )

    doc = (
        session.connection()
        .execute(
            stmt,
        )
        .one()
    )

    if not doc.map_uuid:
        session.rollback()
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"DistrictrMap matching {data.districtr_map_slug} does not exist.",
        )
    if not doc.document_id:
        session.rollback()
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Document creation failed - no doc id",
        )
    if not doc.parent_layer:
        session.rollback()
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="Document creation failed - no parent layer",
        )
    # Same county zoom as GET /api/document (forks use this response directly).
    # Read-only, so it runs before the commit: a failure here creates nothing.
    extent = doc.extent
    if doc.extent_filter:
        extent = (
            extent_filter_bbox(session, doc.parent_layer, doc.extent_filter["ids"])
            or extent
        )

    session.commit()

    doc_dict = dict(doc._mapping)
    doc_dict["extent"] = extent
    doc_dict["extent_filter_names"] = (
        extent_filter_names(doc.extent_filter) if doc.extent_filter else None
    )
    doc_dict["skipped_geo_ids"] = skipped_geo_ids
    doc_dict["zone_label_remapping"] = zone_label_remapping
    doc_dict["submission_id"] = draft_submission_id
    return doc_dict


def _graph_for_shatter_check(
    session: Session, document_id: str
) -> DualLevelGraph | None:
    """The map's graph for _reject_shatter_problems, or None (with a warning)
    when it can't be loaded: saving must not depend on it. Called before the
    save takes the document's row lock, because a cold load can take seconds."""
    gerrydb_table_name = session.exec(
        select(DistrictrMap.gerrydb_table_name)
        .join(
            Document,
            col(Document.districtr_map_slug) == col(DistrictrMap.districtr_map_slug),
        )
        .where(Document.document_id == document_id)
    ).one()
    try:
        return get_graph(gerrydb_table_name)
    except HTTPException:
        logger.warning(
            "Graph %s unavailable; saving without the shatter check", gerrydb_table_name
        )
        return None


def _reject_shatter_problems(
    G: DualLevelGraph,
    changed: list[str],
    plan: dict[str, int | None],
) -> None:
    """422 if the save breaks the shattered-parent contract in the parents it
    touches (see find_shatter_problems). Runs before anything is written."""
    problems = find_shatter_problems(G, changed, plan)
    if problems:
        shown = problems[:MAX_REPORTED_PROBLEMS]
        more = len(problems) - len(shown)
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=(
                "Not saved: this map's broken-up districts don't match their blocks ("
                + "; ".join(shown)
                + (f"; and {more} more" if more else "")
                + "). Reload the map to check and repair them."
            ),
        )


def _reject_units_outside_extent(
    extent_filter: dict,
    changed: list[str],
    plan: dict[str, int | None],
) -> None:
    """422 if the save adds or changes a unit outside the plan's extent_filter.
    Runs before anything is written. The editor selects only units inside the
    extent, so a save from it passes."""
    # Membership is read from the unit ID, which only the county layer allows.
    # A layer whose areas are not encoded in unit IDs (a city) has to look
    # membership up in extent data stored in the backend.
    plan_counties = set(extent_filter["ids"])
    outside = [
        geo_id
        for geo_id in changed
        if geo_id in plan and extent_county_of_path(geo_id) not in plan_counties
    ]
    if outside:
        shown = outside[:MAX_REPORTED_PROBLEMS]
        more = len(outside) - len(shown)
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=(
                "Not saved: these units are outside this plan's counties ("
                + "; ".join(shown)
                + (f"; and {more} more" if more else "")
                + "). Reload the map."
            ),
        )


def _sync_update_assignments(
    data: AssignmentsCreate,
    session: Session,
) -> dict:
    """Sync core of update_assignments, run in the threadpool by its async wrapper."""
    document_id = data.document_id
    assignments = data.assignments
    last_updated_at = data.last_updated_at
    document_row = session.exec(
        select(Document.map_type, Document.extent_filter).where(
            Document.document_id == document_id
        )
    ).one_or_none()
    if document_row is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Document not found: {document_id}",
        )
    actual_map_type, extent_filter = document_row
    requested_map_type = data.map_type or actual_map_type
    requested_is_community = requested_map_type == "community"
    actual_is_community = actual_map_type == "community"
    if requested_is_community != actual_is_community:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=(
                "Map type mismatch: document uses "
                f"`{actual_map_type}` save semantics but request specified "
                f"`{requested_map_type}`."
            ),
        )

    is_community_map = actual_is_community

    # District labels and panel order must fit the plan's district count: the
    # one this request sets, or the stored one. Checked before anything writes.
    if data.metadata is not None and (
        data.metadata.zone_aliases is not None or data.metadata.zone_order is not None
    ):
        # Bounded before the check below, which loops over every district; the
        # count's own update further down checks it again.
        if data.metadata.num_districts is not None and not (
            2 <= data.metadata.num_districts <= MAX_NUM_DISTRICTS
        ):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Number of districts must be at least 2 and at most {MAX_NUM_DISTRICTS}",
            )
        num_districts = (
            data.metadata.num_districts
            or session.exec(
                select(coalesce(Document.num_districts, DistrictrMap.num_districts))
                .join(
                    DistrictrMap,
                    col(Document.districtr_map_slug)
                    == col(DistrictrMap.districtr_map_slug),
                )
                .where(Document.document_id == document_id)
            ).one_or_none()
        )
        problem = check_zone_labels_for_plan(
            data.metadata.zone_aliases, data.metadata.zone_order, num_districts or 0
        )
        if problem:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=problem
            )

    assignment_table = (
        "document.community_assignments" if is_community_map else "document.assignments"
    )
    assignment_column = "community_id" if is_community_map else "zone"
    comment_dicts: list[CommentDict] | None = (
        [
            CommentDict(comment_id=c.comment_id, zone=c.zone, text=c.text)
            for c in data.comments
        ]
        if data.comments is not None
        else None
    )

    if VERBOSE_LOGGING:
        logger.info(
            f"PUT /api/assignments: document_id={document_id}, "
            f"requested_map_type={requested_map_type}, "
            f"actual_map_type={actual_map_type}, "
            f"assignment_count={len(assignments)}, "
            f"comment_count={len(data.comments) if data.comments else 0}, "
            f"has_metadata={data.metadata is not None}, "
            f"has_community_metadata_list="
            f"{data.metadata is not None and data.metadata.community_metadata_list is not None}, "
            f"num_communities={data.metadata.num_communities if data.metadata else None}"
        )

    validated_community_metadata = None
    if is_community_map:
        if VERBOSE_LOGGING:
            logger.info(
                f"Community save validation for document {document_id}: "
                f"incoming_comments={comment_dicts}"
            )
        validated_community_metadata = _validate_community_save_payload(
            metadata=data.metadata,
        )
        if VERBOSE_LOGGING:
            logger.info(
                f"Community save validation passed for document {document_id}, "
                f"validated_metadata={'present' if validated_community_metadata else 'None'}"
            )

    shatter_graph = (
        None if is_community_map else _graph_for_shatter_check(session, document_id)
    )

    # FOR UPDATE: saves to one document run one at a time, so the diff below
    # (which picks the district_unions rows to evict) is against the version the
    # conflict check passed.
    db_last_updated_at = session.exec(
        select(Document.updated_at)
        .where(Document.document_id == document_id)
        .with_for_update()
    ).one_or_none()

    if (
        db_last_updated_at is not None
        and db_last_updated_at > last_updated_at
        and not data.overwrite
    ):
        if VERBOSE_LOGGING:
            logger.warning(
                f"Conflict detected for document {document_id}: "
                f"db_last_updated_at={db_last_updated_at!r} > last_updated_at={last_updated_at!r}"
            )
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Document has been updated since the last update",
        )
    # Track whether anything actually changed so we can skip the updated_at bump on
    # true no-op requests (which would otherwise break optimistic concurrency for
    # other clients).
    mutated = False
    inserted_count = 0
    # Zones whose membership changed; only their district_unions rows are
    # evicted below. Community maps don't feed district_unions.
    dirty_zones: set[int] = set()
    if not is_community_map:
        try:
            plan = parse_assignment_pairs(assignments)
        except DuplicateGeoIdError as e:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Duplicate geo_id in assignments: {e}",
            )
        except ValueError as e:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e))
        changed, dirty_zones = diff_district_assignments(session, document_id, plan)
        mutated = bool(changed)
        if changed:
            if extent_filter:
                _reject_units_outside_extent(extent_filter, changed, plan)
            if shatter_graph is not None:
                _reject_shatter_problems(shatter_graph, changed, plan)
            write_district_assignments(session, document_id, plan)
    else:
        # The assignments field is always a full replacement set:
        #   [] means "delete all assignments" (user cleared everything)
        #   [...] means "replace with these assignments"
        # Always DELETE existing rows, then INSERT new ones if any.
        delete_result = session.connection().execute(
            text(f"DELETE FROM {assignment_table} WHERE document_id = :document_id"),
            {"document_id": document_id},
        )
        if delete_result.rowcount and delete_result.rowcount > 0:
            mutated = True
        inserted_count = 0
        has_assignments = len(assignments) > 0
        if has_assignments:
            # For community maps, build the set of valid community_ids so we can reject
            # orphan-producing writes before they hit the table. 0 is the "unassigned"
            # sentinel; positive ids must exist in the effective metadata list. Skip the
            # check entirely when no metadata has been established yet (either in this
            # request or previously persisted) — that's the bootstrap path where the UI
            # writes assignments before the metadata save lands.
            valid_community_ids: set[int] | None = None
            if is_community_map:
                if validated_community_metadata is not None:
                    effective_metadata = validated_community_metadata
                else:
                    effective_metadata = _load_existing_community_metadata(
                        session, document_id
                    )
                if effective_metadata:
                    valid_community_ids = {c.id for c in effective_metadata} | {0}

            load_id, _ = str(uuid4()).split("-", maxsplit=1)
            temp_table_name = f"temp_assignments_{load_id}"
            session.connection().execute(
                text(
                    f"CREATE TEMP TABLE {temp_table_name} (document_id UUID, geo_id TEXT, zone INT) ON COMMIT DROP"
                )
            )

            cursor = session.connection().connection.cursor()
            with cursor.copy(
                f"COPY {temp_table_name} (document_id, geo_id, zone) FROM STDIN"
            ) as copy:
                for assignment in assignments:
                    geo_id = assignment[0]
                    zone_val = assignment[1] if len(assignment) > 1 else None
                    if is_community_map and zone_val is None:
                        zone_val = 0
                    if (
                        valid_community_ids is not None
                        and zone_val not in valid_community_ids
                    ):
                        raise HTTPException(
                            status_code=status.HTTP_400_BAD_REQUEST,
                            detail=(
                                f"Assignment references unknown community_id {zone_val!r}; "
                                "it is not in the document's community metadata list."
                            ),
                        )
                    copy.write_row([document_id, geo_id, zone_val])

            inserted_count = (
                session.connection()
                .execute(
                    text(f"""
                INSERT INTO {assignment_table} (document_id, geo_id, {assignment_column})
                SELECT document_id, geo_id, zone
                FROM {temp_table_name}
                """),
                )
                .rowcount
            )
            if inserted_count and inserted_count > 0:
                mutated = True
            if VERBOSE_LOGGING:
                logger.info(
                    f"Inserted {inserted_count} {'community' if is_community_map else ''} "
                    f"assignments to document {document_id}"
                )

    if data.metadata is not None:
        if data.metadata.num_districts is not None:
            districtr_map = session.exec(
                select(DistrictrMap)
                .join(
                    Document,
                    col(Document.districtr_map_slug)
                    == col(DistrictrMap.districtr_map_slug),
                )
                .where(Document.document_id == document_id)
            ).first()
            if districtr_map and not getattr(
                districtr_map, "num_districts_modifiable", True
            ):
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail="Number of districts is not modifiable for this map",
                )
            if not 2 <= data.metadata.num_districts <= MAX_NUM_DISTRICTS:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=f"Number of districts must be at least 2 and at most {MAX_NUM_DISTRICTS}",
                )
            stmt = text("""UPDATE document.document
                SET num_districts = :num_districts
                WHERE document_id = :document_id""").bindparams(
                bindparam(key="document_id", type_=UUIDType),
                bindparam(key="num_districts", type_=Integer),
            )
            session.connection().execute(
                stmt,
                {
                    "document_id": document_id,
                    "num_districts": data.metadata.num_districts,
                },
            )

        if data.metadata.color_scheme is not None:
            stmt = text("""UPDATE document.document
                SET color_scheme = :colors
                WHERE document_id = :document_id""").bindparams(
                bindparam(key="document_id", type_=UUIDType),
                bindparam(key="colors", type_=ARRAY(String)),
            )
            session.connection().execute(
                stmt, {"document_id": document_id, "colors": data.metadata.color_scheme}
            )

        if data.metadata.num_communities is not None:
            stmt = text("""UPDATE document.document
                SET num_communities = :num_communities
                WHERE document_id = :document_id""").bindparams(
                bindparam(key="document_id", type_=UUIDType),
                bindparam(key="num_communities", type_=Integer),
            )
            session.connection().execute(
                stmt,
                {
                    "document_id": document_id,
                    "num_communities": data.metadata.num_communities,
                },
            )

        if data.metadata.community_metadata_list is not None:
            metadata_to_save = (
                validated_community_metadata
                if validated_community_metadata is not None
                else data.metadata.community_metadata_list
            )
            stmt = (
                update(Document)
                .where(col(Document.document_id) == document_id)
                .values(
                    community_metadata_list=[
                        (
                            community.model_dump()
                            if hasattr(community, "model_dump")
                            else community
                        )
                        for community in metadata_to_save
                    ]
                )
            )
            session.connection().execute(
                stmt,
            )

        # District labels and panel order live in map_metadata; null leaves each
        # as stored. A key-level merge, so other map_metadata fields stay.
        map_metadata_patch = {
            key: value
            for key, value in (
                ("zone_aliases", data.metadata.zone_aliases),
                ("zone_order", data.metadata.zone_order),
            )
            if value is not None
        }
        if map_metadata_patch:
            stmt = text("""UPDATE document.document
                SET map_metadata = (
                    COALESCE(map_metadata::jsonb, '{}'::jsonb) || CAST(:patch AS jsonb)
                )::json
                WHERE document_id = :document_id""").bindparams(
                bindparam(key="document_id", type_=UUIDType),
            )
            session.connection().execute(
                stmt,
                {"document_id": document_id, "patch": json.dumps(map_metadata_patch)},
            )

    if data.metadata is not None and (
        data.metadata.num_districts is not None
        or data.metadata.color_scheme is not None
        or data.metadata.num_communities is not None
        or data.metadata.community_metadata_list is not None
        or data.metadata.zone_aliases is not None
        or data.metadata.zone_order is not None
    ):
        mutated = True

    # Sync zone notes (None = no change, [] = delete all)
    if data.comments is not None:
        for c in data.comments:
            if c.zone is None:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="Each comment must specify a zone (int).",
                )
        if VERBOSE_LOGGING:
            logger.info(
                f"Syncing zone notes for document {document_id}: "
                f"{len(data.comments)} notes"
            )
        sync_district_notes(
            document_id=document_id,
            notes=data.comments,
            session=session,
        )
        # The sync always hits the DB (delete/insert/update), so count it.
        mutated = True

    if dirty_zones:
        # Always include zone IS NULL (the unassigned row): its demographic
        # totals are derived from all assigned zones, so any zone change
        # invalidates it.
        session.connection().execute(
            text(
                "DELETE FROM document.district_unions "
                "WHERE document_id = :document_id "
                "AND (zone = ANY(:dirty) OR zone IS NULL)"
            ),
            {"document_id": document_id, "dirty": sorted(dirty_zones)},
        )

    if mutated:
        updated_at = update_timestamp(session, document_id)
    else:
        # No-op request (e.g. assignments=[] on an already-empty doc with no metadata
        # or comment changes). Keep updated_at pinned to its current value so other
        # clients' optimistic-concurrency windows aren't invalidated.
        updated_at = session.exec(
            select(Document.updated_at).where(Document.document_id == document_id)
        ).one()
    if dirty_zones:
        # Bump assignments_updated_at so /stats can tell that the CDN object
        # is stale and republish, even on the path that doesn't otherwise
        # change document.updated_at.
        session.connection().execute(
            text(
                "UPDATE document.document SET assignments_updated_at = NOW() "
                "WHERE document_id = :document_id"
            ),
            {"document_id": document_id},
        )
    response: dict[str, Any] = {"updated_at": updated_at}
    if is_community_map:
        response["assignments_inserted"] = inserted_count
    else:
        # The client compares the hash with its own to confirm the save without
        # downloading the plan. Read before commit: the document row lock keeps
        # another save from landing in between.
        response["assignments_inserted"], response["assignments_hash"] = (
            assignments_count_and_hash(session, document_id)
        )
    session.commit()
    # After the commit, so the row lock isn't held for it. Counted from the
    # plan just written, as GET /api/document/{id}/contiguity counts it. The
    # save has landed, so nothing here may fail it: without a graph, or if
    # the count raises, the field is left out.
    if data.include_contiguity:
        if is_community_map or shatter_graph is None:
            logger.info(
                "Save of %s asked for contiguity; none without a district graph",
                document_id,
            )
        else:
            try:
                response["contiguity"] = contiguity.plan_number_connected_components(
                    shatter_graph, plan
                )
            except Exception:
                logger.exception("Contiguity for the save of %s failed", document_id)
    if VERBOSE_LOGGING:
        logger.info(
            f"PUT /api/assignments complete: document_id={document_id}, "
            f"assignments_inserted={response['assignments_inserted']}, updated_at={updated_at}"
        )
    return response


@app.put("/api/assignments", dependencies=[Depends(require_session)])
async def update_assignments(
    request: Request,
    session: Session = Depends(get_session),
):
    """
    Update assignments for a document with optimistic concurrency control.

    This endpoint replaces all existing assignments for a document with the provided
    assignments. It uses optimistic concurrency control to prevent overwriting changes
    made by other clients.

    Wire format (NOTE: the contract is not visible in the signature):
        This endpoint takes the raw ``request`` body instead of a Pydantic body
        parameter, so neither the request schema nor an example appears in OpenAPI.
        - REQUEST: ``Content-Type: application/msgpack``. The body is a msgpack-encoded
          map that is decoded and then validated against ``AssignmentsCreate`` (see
          ``app/models.py``). Sending JSON will fail to decode (400).
        - RESPONSE: plain JSON (a dict, serialized by FastAPI), NOT msgpack — see
          Returns below. The frontend sends ``Accept: application/json`` accordingly.
        We bypass the body param to avoid Pydantic re-validating the full assignments
        list twice and to keep the large payload off the JSON path.

    The last_updated_at parameter is used for conflict detection:
    - The client should provide the timestamp of the last known update to the document
    - The server compares this with the document's current updated_at timestamp in the database
    - If the database timestamp is newer (document was modified by another client),
      a 409 Conflict error is raised unless overwrite=True
    - This ensures that concurrent updates don't silently overwrite each other's changes. They
      must be explicitly allowed by setting overwrite=True.

    Args:
        request (Request): Raw request whose msgpack body decodes to an
            ``AssignmentsCreate`` payload:
            - document_id: The ID of the document to update
            - assignments: Full replacement set of positional pairs
              ``[[geo_id, zone], ...]`` (NOT objects). ``[]`` means "clear all".
              ``zone`` is an int, or null/absent for unassigned (community maps
              coerce a missing/null zone to the 0 "unassigned" sentinel).
            - last_updated_at: Timestamp of the client's last known update (for conflict detection)
            - overwrite: If True, allows overwriting even if document was updated by another client
            - map_type: Optional; must match the document's stored map_type ("default" vs "community")
            - metadata: Optional metadata to update the document
            - comments: Optional list of district/community comments to sync
            - include_contiguity: Optional; also return the saved plan's
              contiguity (district maps)
        session (Session): Database session dependency

    Returns:
        dict (JSON): Response containing:
            - assignments_inserted: Number of assignments stored after the save
            - updated_at: New timestamp after the update
            - assignments_hash: District maps only. SHA-256 of the stored plan
              (see ``assignments_count_and_hash``); the client compares it with
              its own hash to confirm the save.
            - contiguity: Only with include_contiguity, on a district map whose
              graph loads. {zone: number of connected pieces} for the saved
              plan, as GET /api/document/{id}/contiguity returns it; left out
              (the save still succeeds) when it can't be counted.

    Raises:
        HTTPException: 400 if the body cannot be msgpack-decoded, no changes are
            provided, or an assignment pair is invalid (repeated or non-string
            geo_id, zone not an integer or out of range)
        HTTPException: 404 if the document does not exist
        HTTPException: 409 if document was updated by another client and overwrite=False
        HTTPException: 422 if the decoded body fails AssignmentsCreate validation, or
            (district maps) the save breaks the shattered-parent contract in the
            parents it touches, names a geo_id the map doesn't have, or adds or
            changes a unit outside the plan's extent_filter
    """
    body_bytes = await request.body()
    try:
        raw = msgpack.unpackb(body_bytes, raw=False)
    except Exception as e:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Could not decode msgpack body: {e}",
        )
    try:
        data = AssignmentsCreate.model_validate(raw)
    except ValidationError as e:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            # Without ctx (a validator's ValueError, which JSON can't carry) or
            # the input (which can be a whole oversized payload).
            detail=e.errors(
                include_url=False, include_context=False, include_input=False
            ),
        )

    has_assignments = len(data.assignments) > 0
    has_metadata = data.metadata is not None
    has_comments = data.comments is not None
    if not has_assignments and not has_metadata and not has_comments:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="No changes provided",
        )

    return await run_in_threadpool(_sync_update_assignments, data, session)


@app.get(
    "/api/gerrydb/edges/{districtr_map_slug}",
    response_model=list[ShatterResult],
)
def get_children(
    districtr_map_slug: str,
    parent_geoid: list[str] = Query(default=[]),
    session: Session = Depends(get_session),
):
    gerrydb_table_name = (
        session.connection()
        .execute(
            select(DistrictrMap.gerrydb_table_name).where(
                DistrictrMap.districtr_map_slug == districtr_map_slug
            )
        )
        .scalar_one()
    )
    try:
        G = get_graph(gerrydb_table_name)
    except HTTPException:
        # Graph unavailable — no shatter children to report rather than a
        # hard failure on what may otherwise be a working document load.
        return []
    return [
        ShatterResult(parent_path=parent, child_path=child)
        for parent in parent_geoid
        if parent in G
        for child in sorted(G.children_of(parent))
    ]


@app.patch(
    "/api/assignments/{document_id}/reset",
    status_code=status.HTTP_200_OK,
    dependencies=[Depends(require_session)],
)
def reset_map(
    document: Annotated[Document, Depends(get_document)],
    session: Session = Depends(get_session),
):
    # The document row first, as PUT /api/assignments locks it: the other order
    # can deadlock with a save in flight.
    session.connection().execute(
        text(
            "UPDATE document.document "
            "SET color_scheme = NULL, assignments_updated_at = NOW() "
            "WHERE document_id = :document_id"
        ).bindparams(bindparam(key="document_id", type_=UUIDType)),
        {"document_id": document.document_id},
    )
    for table in ("document.document_assignments", "document.community_assignments"):
        session.connection().execute(
            text(f"DELETE FROM {table} WHERE document_id = :document_id").bindparams(
                bindparam(key="document_id", type_=UUIDType)
            ),
            {"document_id": document.document_id},
        )

    session.connection().execute(
        text(
            "DELETE FROM document.district_unions WHERE document_id = :document_id"
        ).bindparams(bindparam(key="document_id", type_=UUIDType)),
        {"document_id": document.document_id},
    )

    session.commit()

    return {
        "message": "Assignments reset",
        "document_id": document.document_id,
    }


@app.patch(
    "/api/document/{document_id}/update_colors",
    response_model=ColorsSetResult,
    dependencies=[Depends(require_session)],
)
def update_colors(
    colors: list[str],
    document: Annotated[Document, Depends(get_document)],
    session: Session = Depends(get_session),
):
    # Get num_districts from Document, with fallback to DistrictrMap
    districtr_map = session.exec(
        select(DistrictrMap).where(
            DistrictrMap.districtr_map_slug == document.districtr_map_slug
        )
    ).one()

    num_districts = document.num_districts or districtr_map.num_districts

    if num_districts is not None and num_districts != len(colors):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Number of colors provided ({len(colors)}) does not match number of zones ({num_districts})",
        )

    stmt = text("""UPDATE document.document
        SET color_scheme = :colors
        WHERE document_id = :document_id""").bindparams(
        bindparam(key="document_id", type_=UUIDType),
        bindparam(key="colors", type_=ARRAY(String)),
    )
    session.connection().execute(
        stmt, {"document_id": document.document_id, "colors": colors}
    )
    session.commit()
    return ColorsSetResult(colors=colors)


@app.put(
    "/api/document/{document_id}/num_districts",
    response_model=NumDistrictsSetResult,
    dependencies=[Depends(require_session)],
)
def update_num_districts(
    num_districts: int,
    document: Annotated[Document, Depends(get_document)],
    session: Session = Depends(get_session),
):
    if not 2 <= num_districts <= MAX_NUM_DISTRICTS:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Number of districts must be at least 2 and at most {MAX_NUM_DISTRICTS}",
        )

    districtr_map = session.exec(
        select(DistrictrMap).where(
            DistrictrMap.districtr_map_slug == document.districtr_map_slug
        )
    ).first()
    if districtr_map and not getattr(districtr_map, "num_districts_modifiable", True):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Number of districts is not modifiable for this map",
        )

    stmt = text("""UPDATE document.document
        SET num_districts = :num_districts
        WHERE document_id = :document_id""").bindparams(
        bindparam(key="document_id", type_=UUIDType),
        bindparam(key="num_districts", type_=Integer),
    )
    session.connection().execute(
        stmt, {"document_id": document.document_id, "num_districts": num_districts}
    )
    session.commit()
    return NumDistrictsSetResult(num_districts=num_districts)


@app.get("/api/get_assignments/{document_id}")
def get_assignments(
    document: Annotated[Document, Depends(get_protected_document)],
    format: RowFormat = Query(
        default=RowFormat.msgpack,
        description="Response format: msgpack (default), json, or csv.",
    ),
    session: Session = Depends(get_session),
):
    """
    The primary endpoint to get a row-like list of assignments.

    Every row is the triple (geo_id, zone, parent_path), in that fixed order:
    - geo_id (str): the assigned unit's path.
    - zone (int | null): district number, or null when unassigned. For community
      maps this is community_id with 0 ("unassigned") mapped to null.
    - parent_path (str | null): parent unit for shattered children, else null.

    The serialization is chosen by the `format` query param (see `package_rows`),
    and the SAME columns are present in all three — only the framing differs:
    - msgpack (default): `[[geo_id, zone, parent_path], ...]` — a POSITIONAL array
      of triples (no keys), Content-Type application/msgpack. This is the hot path
      the frontend consumes; keys are dropped to keep the payload small.
    - json: `[{"geo_id", "zone", "parent_path"}, ...]` — an array of objects keyed
      by column name, Content-Type application/json.
    - csv: a header row `geo_id,zone,parent_path` plus one row per assignment,
      Content-Type text/csv, sent as an attachment download.

    NOTE: there is no FastAPI `response_model` here (the body is a raw `Response`),
    so the msgpack shape above is the only place this contract is documented.
    """
    gerrydb_table_name, child_layer, map_type = session.exec(
        select(
            DistrictrMap.gerrydb_table_name,
            DistrictrMap.child_layer,
            Document.map_type,
        )
        .join(
            Document,
            onclause=col(Document.districtr_map_slug)
            == DistrictrMap.districtr_map_slug,
        )
        .where(Document.document_id == document.document_id)
    ).one()
    is_community_map = map_type == "community"

    if is_community_map:
        stmt = select(
            CommunityAssignments.geo_id,
            func.nullif(CommunityAssignments.community_id, 0).label("zone"),
        ).where(CommunityAssignments.document_id == document.document_id)
    else:
        stmt = select(Assignments.geo_id, Assignments.zone).where(
            Assignments.document_id == document.document_id
        )
    assignment_rows = session.exec(stmt).all()

    # parent_path marks shattered children so the client can rebuild shatter
    # state. Non-shatterable maps have no parents — skip the graph entirely.
    rows = None
    if child_layer is not None and assignment_rows:
        try:
            G = get_graph(gerrydb_table_name)
        except HTTPException:
            # Graph unavailable — still serve the assignment data itself,
            # just without shatter-reconstruction metadata.
            pass
        else:
            parents = G.parents_of([row.geo_id for row in assignment_rows])
            rows = [
                (row.geo_id, row.zone, parent)
                for row, parent in zip(assignment_rows, parents)
            ]
    if rows is None:
        rows = [(row.geo_id, row.zone, None) for row in assignment_rows]

    return package_rows(
        rows,
        fmt=format,
        columns=["geo_id", "zone", "parent_path"],
        filename=(
            f"assignments_{document.public_id}.csv" if format == RowFormat.csv else None
        ),
    )


@app.get("/api/document/{document_id}", response_model=DocumentPublic)
def get_document_object(
    document_id: DocumentID = Depends(parse_document_id),
    session: Session = Depends(get_session),
):
    try:
        return get_document_public(document_id=document_id, session=session)
    except NoResultFound:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Document not found: {document_id}",
        )
    except MultipleResultsFound:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Multiple documents found for ID: {document_id}",
        )


# Curated galleries name their maps; beyond this a gallery should list a portal.
MAX_LISTED_IDS = 50


@app.get("/api/documents/list")
def get_document_list(
    session: Session = Depends(get_session),
    ids: list[int] = Query(
        default=[],
        max_length=MAX_LISTED_IDS,
        description="Curated gallery: these maps, in this order.",
    ),
    portal_id: str | None = Query(
        default=None,
        description="Portal gallery: maps submitted to this portal.",
    ),
    draft_status: Literal["ready_to_share", "in_progress"] = Query(
        default="ready_to_share",
        description="Portal galleries only: finished or in-progress maps.",
    ),
    offset: int = Query(default=0, ge=0),
    limit: int = Query(default=100, le=100),
    include_hidden: bool = Query(
        default=False,
        description="With ids only: keep maps taken down by a moderator or "
        "collected by closed portals (the CMS's own metadata lookups). A "
        "listing convenience, not an access check: any map's metadata is "
        "fetchable by its public_id.",
    ),
):
    """A gallery's maps: either a curated list of up to 50 ids, or one
    portal's submitted maps at one status. There is no unfiltered listing."""
    if bool(ids) == bool(portal_id):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=f"Pass either ids (up to {MAX_LISTED_IDS}) or portal_id.",
        )
    if include_hidden and not ids:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="include_hidden only applies to an ids lookup.",
        )

    def _submission_exists(*conditions):
        return exists(
            select(literal(1))
            .select_from(Submission)
            .where(and_(Submission.map_public_id == Document.public_id, *conditions))
            .correlate(Document)
        )

    stmt = (
        select(  # type: ignore[no-matching-overload]
            Document.public_id,
            Document.map_metadata,
            Document.updated_at,
            Document.document_type,
            col(DistrictrMap.name).label("map_module"),
            # Blur, don't drop: galleries render nsfw maps behind an opt-in
            # reveal, the same as written submissions.
            _submission_exists(
                col(Submission.nsfw).is_(True), col(Submission.hidden).is_(False)
            ).label("nsfw"),
        )
        .join(
            DistrictrMap,
            col(Document.districtr_map_slug) == col(DistrictrMap.districtr_map_slug),
            isouter=True,
        )
        .offset(offset)
        .limit(limit)
    )

    # Public listings drop taken-down maps (Hide is the one moderation
    # lever) and maps of closed portals. include_hidden is the CMS hub's own
    # metadata lookup, which shows all of them.
    if not include_hidden:
        stmt = stmt.where(~_submission_exists(col(Submission.hidden).is_(True)))
        stmt = stmt.where(
            ~exists(
                select(literal(1))
                .select_from(Submission)
                .join(FormConfig, col(FormConfig.portal_id) == Submission.portal_id)
                .where(
                    and_(
                        Submission.map_public_id == Document.public_id,
                        col(FormConfig.accepting).is_(False),
                    )
                )
                .correlate(Document)
            )
        )

    if ids:
        # Curated galleries show exactly the maps named, in the editor's
        # order (a fixed order is also what makes offset paging safe).
        stmt = stmt.where(col(Document.public_id).in_(ids)).order_by(
            func.array_position(pg_array(ids, type_=Integer), col(Document.public_id)),
            col(Document.public_id),
        )
    else:
        # A map is in a portal's gallery when it belongs to that portal
        # (document.portal_id) and a visible submission row carries it.
        # Membership and moderation authority share one key, the portal, so
        # nobody can list a map in a portal whose reviewers can't take it down.
        submission_visible = exists(
            select(literal(1))
            .select_from(Submission)
            .join(FormConfig, col(FormConfig.portal_id) == Submission.portal_id)
            .where(
                and_(
                    Submission.map_public_id == Document.public_id,
                    col(Submission.portal_id) == Document.portal_id,
                    col(Submission.status) == SubmissionStatus.submitted,
                    col(Submission.hidden).is_(False),
                    col(FormConfig.accepting).is_(True),
                )
            )
            .correlate(Document)
        )
        # this is fine to keep as ->> because you're comparing to text
        stmt = (
            stmt.where(col(Document.portal_id) == portal_id)
            .where(submission_visible)
            .where(col(Document.map_metadata)["draft_status"].astext == draft_status)
            .order_by(col(Document.public_id).desc())
        )

    results = session.exec(stmt).all()
    return [
        {
            "public_id": row[0],
            "map_metadata": row[1],
            "updated_at": row[2],
            "document_type": row[3],
            "map_module": row[4],
            "nsfw": row[5],
        }
        for row in results
    ]


@app.get(
    "/api/document/{document_id}/unassigned",
    dependencies=[Depends(require_session)],
)
def get_unassigned_geoids(
    document: Annotated[Document, Depends(get_protected_document)],
    exclude_ids: list[str] = Query(default=[]),
    session: Session = Depends(get_session),
):
    """
    Return the document's still-unassigned geo_ids, grouped into spatially
    contiguous clusters so the client can zoom to each gap.

    Response (msgpack, Content-Type application/msgpack; there is no FastAPI
    `response_model`, so this is the only description of the wire shape):
        {"components": [[geo_id, ...], ...]}
    Each inner list is one connected component of adjacent unassigned units
    (geo_id strings). Adjacency is computed on the hybrid dual graph, which
    carries both parent-unit and child-block nodes, so unassigned parents and
    unassigned shattered blocks are grouped by true geographic adjacency rather
    than by collapsing children up to their parent. Units with no adjacent
    neighbors come back as singletons; if the graph itself is unavailable,
    every unassigned id comes back as its own singleton instead. Ids the
    graph doesn't recognize (e.g. a document predating a graph regeneration)
    are silently omitted — not expected in steady state. An empty `components` list means nothing is
    unassigned.

    `exclude_ids` is a client-supplied set of already-shattered parent geo_ids
    (see the SQL comment below) and is filtered out of the result.
    """
    districtr_map = get_districtr_map(
        document_id=DocumentID(document_id=document.document_id), session=session
    )
    parent_layer = districtr_map.parent_layer

    # Enumerate geo_ids that could be unassigned: the union of any rows already
    # tracked in document.assignments (covers shattered children) and every parent
    # path. Then keep only those whose effective assignment is NULL.
    # IMPORTANT: This pathway relies on the client to explicitly provide `exclude_ids`.
    # These IDs reflect the already shattered parent geos, allowing the unassigned query
    # to know which parent units are shattered without joining on the parent/child edges.
    # When we shatter a unit, we populate all blocks in the document, so we always have those
    # fully listed.
    # A county-filtered plan only owes completeness for its selected counties.
    county_where = (
        f"WHERE {EXTENT_FILTER_CONDITION_SQL}" if document.extent_filter else ""
    )
    stmt = text(
        f"""
        WITH possible_ids AS (
            SELECT DISTINCT geo_id FROM document.assignments WHERE document_id = :doc_uuid
            UNION
            SELECT path AS geo_id FROM gerrydb.{parent_layer}
            {county_where}
        )
        SELECT possible_ids.geo_id
        FROM possible_ids
        LEFT JOIN document.assignments doc
            ON possible_ids.geo_id = doc.geo_id
            AND doc.document_id = :doc_uuid
        WHERE doc.zone IS NULL
            AND possible_ids.geo_id <> ALL(:exclude_ids)
        """
    ).bindparams(
        bindparam(key="doc_uuid", type_=UUIDType),
        bindparam(key="exclude_ids", type_=ARRAY(String)),
    )
    params: dict = {"doc_uuid": document.document_id, "exclude_ids": exclude_ids}
    if document.extent_filter:
        params["extent_ids"] = document.extent_filter["ids"]
    try:
        result = session.execute(stmt, params)
        unassigned_ids = [row[0] for row in result.fetchall()]
    except DataError:
        logger.warning("No results found for unassigned geoids")
        unassigned_ids = []

    components: list[list[str]] = []
    if unassigned_ids:
        try:
            G = get_graph(districtr_map.gerrydb_table_name)
            # Non-contiguous unassigned parents are intentionally NOT expanded.
            # Ids not in the graph are silently dropped by connected_components
            # -- gerrydb/graph node counts are verified in sync across all
            # states, so not expected here.
            components = [
                sorted(component)
                for component in G.connected_components(unassigned_ids)
            ]
        except HTTPException:
            # Graph unavailable — fall back to one component per id.
            components = [[gid] for gid in unassigned_ids]

    payload = msgpack.packb({"components": components}, use_bin_type=True)
    return Response(content=payload, media_type="application/msgpack")


@app.get(
    "/api/document/{document_id}/contiguity",
    dependencies=[Depends(require_session)],
)
def check_document_contiguity(
    document: Annotated[Document, Depends(get_protected_document)],
    zone: list[int] = Query(default=[]),
    session: Session = Depends(get_session),
):
    if document.map_type == "community":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Contiguity checks are not supported for community maps",
        )

    districtr_map = get_districtr_map(
        document_id=DocumentID(document_id=document.document_id), session=session
    )

    gerrydb_name = districtr_map.gerrydb_table_name
    kwargs = {"zones": zone} if len(zone) > 0 else {}
    G = get_graph(gerrydb_name)
    zone_assignments = contiguity.get_assigned_nodes(
        session, document.document_id, districtr_map, G=G, **kwargs
    )

    results = {}
    for zone_blocks in zone_assignments:
        logger.info(f"Checking contiguity for zone {zone_blocks.zone}")
        results[zone_blocks.zone] = contiguity.subgraph_number_connected_components(
            G=G, subgraph_nodes=zone_blocks.nodes
        )

    return results


@app.get(
    "/api/document/{document_id}/contiguity/{zone}/connected_component_bboxes",
    dependencies=[Depends(require_session)],
)
def get_connected_component_bboxes(
    zone: int,
    document: Annotated[Document, Depends(get_protected_document)],
    session: Session = Depends(get_session),
):
    """
    Return one bounding box per spatially contiguous piece of a single `zone`,
    so the client can flag/zoom to disconnected fragments of a district.

    Response (msgpack, Content-Type application/msgpack; no FastAPI
    `response_model`, so this docstring is the wire contract):
        `BBoxGeoJSONs.model_dump()` -> {"features": [<GeoJSON Feature>, ...]}
    Each feature is a GeoJSON Feature wrapping a bbox Polygon (5-point closed
    ring) for one connected component, with coordinates reprojected to
    EPSG:4326 (lon/lat) and properties {"bbox": [minx, miny, maxx, maxy],
    "n_geos": <component size>}; single-geometry components also carry
    "geo_ids": [geo_id] so the client can zoom to the exact rendered geometry.
    Features are sorted largest component first, so features[0] is the zone's
    main body and the rest are fragments. A single connected zone yields one
    feature; N pieces yield N.

    Only supported for district maps — community maps return 400.
    """
    if document.map_type == "community":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Contiguity checks are not supported for community maps",
        )

    districtr_map = get_districtr_map(
        document_id=DocumentID(document_id=document.document_id), session=session
    )
    gerrydb_name = districtr_map.gerrydb_table_name
    G = get_graph(gerrydb_name)
    node_bboxes = contiguity.get_assigned_nodes_bboxes(
        session,
        document.document_id,
        districtr_map,
        zone,
        G=G,
    )
    if not node_bboxes:
        raise HTTPException(status_code=404, detail="Zone not found")

    node_data = {nb.node: nb for nb in node_bboxes}
    zone_connected_components = G.connected_components(list(node_data))

    srid_table = districtr_map.parent_layer
    from_srid = (
        session.connection()
        .execute(
            text("""SELECT srid
                FROM geometry_columns
                WHERE f_table_name = :table_name
                    AND f_table_schema = 'gerrydb'
                LIMIT 1"""),
            {"table_name": srid_table},
        )
        .scalar()
    )

    bboxes = []
    # Largest first: features[0] is the main body, the rest are fragments.
    zone_connected_components = sorted(zone_connected_components, key=len, reverse=True)
    for zone_connected_component in zone_connected_components:
        minx, miny, maxx, maxy = (
            float("inf"),
            float("inf"),
            float("-inf"),
            float("-inf"),
        )
        for node in zone_connected_component:
            nb = node_data[node]
            minx = min(minx, nb.xmin)
            miny = min(miny, nb.ymin)
            maxx = max(maxx, nb.xmax)
            maxy = max(maxy, nb.ymax)

        (_minx, _maxx), (_miny, _maxy) = transform(
            xs=[minx, maxx],
            ys=[miny, maxy],
            src_crs=f"EPSG:{from_srid}",
            dst_crs="EPSG:4326",
        )

        polygon = PolygonModel(
            coordinates=[
                [
                    Coordinates(lon=_minx, lat=_miny),
                    Coordinates(lon=_maxx, lat=_miny),
                    Coordinates(lon=_maxx, lat=_maxy),
                    Coordinates(lon=_minx, lat=_maxy),
                    Coordinates(lon=_minx, lat=_miny),
                ]
            ]
        )
        properties: dict = {
            "bbox": [_minx, _miny, _maxx, _maxy],
            "n_geos": len(zone_connected_component),
        }
        if len(zone_connected_component) == 1:
            # Single-geometry components carry their geo_id so the client can
            # snap to the area, then zoom to the rendered geometry's true bbox.
            properties["geo_ids"] = [str(n) for n in zone_connected_component]
        bboxes.append(FeatureModel(properties=properties, geometry=polygon))

    payload = msgpack.packb(
        BBoxGeoJSONs(features=bboxes).model_dump(), use_bin_type=True
    )
    return Response(content=payload, media_type="application/msgpack")


@app.put(
    "/api/document/{document_id}/metadata",
    status_code=status.HTTP_200_OK,
    dependencies=[Depends(require_session)],
)
def update_districtrmap_metadata(
    metadata: DocumentMetadata,
    document: Document = Depends(get_document),
    session: Session = Depends(get_session),
):
    try:
        # Merge into the existing metadata: the frontend sends partial updates
        # (e.g. just draft_status), and replacing the whole JSON would wipe the
        # other fields (name, tags set at creation, ...).
        previous = document.map_metadata or {}
        merged = {
            **previous,
            # District labels and panel order are written only by the
            # conflict-checked PUT /api/assignments; a stale tab's form here would
            # otherwise silently overwrite them.
            **metadata.model_dump(
                exclude_unset=True, exclude={"zone_aliases", "zone_order"}
            ),
        }
        stmt = (
            update(Document)
            .where(Document.document_id == document.document_id)  # type: ignore
            .values(map_metadata=merged)
        )
        session.connection().execute(stmt)
        # Auto-collect portals: reaching a submitted-tier status flips this
        # map's draft submission to submitted (live reference, no clone);
        # regressing withdraws it.
        flipped = submissions.auto_finalize_draft_submissions(
            session, document.public_id, merged.get("draft_status")
        )
        # Auto entries are live references, so the rendered card text (map
        # name/description) can change AFTER the first check. Re-check
        # submitted live-ref entries only when either field actually changed:
        # the client resends unchanged values on most saves, and a re-check
        # would undo a portal admin's manual unblur.
        recheck: set[int] = set(flipped)
        if any(previous.get(k) != merged.get(k) for k in ("name", "description")):
            recheck.update(
                session.exec(
                    select(Submission.id).where(
                        and_(
                            col(Submission.map_public_id) == document.public_id,
                            col(Submission.status) == SubmissionStatus.submitted,
                            col(Submission.map_is_clone).is_(False),
                        )
                    )
                ).all()
            )
        for submission_id in recheck:
            submissions.moderate_submission(submission_id, session)
        session.commit()

    except Exception as e:
        logger.error(f"Unexpected error: {e}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="An unexpected error occurred",
        )


@app.get(
    "/api/gerrydb/views",
    #  response_model=list[DistrictrMapPublic]
)
def get_projects(
    session: Session = Depends(get_session),
    group: str = Query(default="states"),
    offset: int = Query(default=0, ge=0),
    limit: int = Query(default=100, le=1000),
):
    gerrydb_views = session.exec(
        select(DistrictrMap)
        .join(
            DistrictrMapsToGroups,
            col(DistrictrMapsToGroups.districtrmap_uuid) == DistrictrMap.uuid,
        )
        .filter(col(DistrictrMapsToGroups.group_slug) == group)
        .filter(col(DistrictrMap.visible) == true())
        .order_by(col(DistrictrMap.name).asc())
        .offset(offset)
        .limit(limit)
    ).all()
    return gerrydb_views


@app.get("/api/group/{group_slug}", response_model=MapGroup)
def get_group(
    *,
    session: Session = Depends(get_session),
    group_slug: str,
):
    stmt = select(
        MapGroup,
    ).where(
        MapGroup.slug == group_slug,
    )
    group = session.exec(stmt).first()

    if not group:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Group matching {group_slug} does not exist.",
        )
    return {
        "name": group.name,
        "slug": group.slug,
    }


@app.get("/_debug/cache")
def debug_graph_lru_cache() -> dict[str, Any]:
    """
    GerryDB graph LRU cache stats (hits/misses/size).

    Per-graph heap size is not available: the cache does not expose individual entries.
    ``process.rss_*`` is whole-worker RSS for rough correlation only.
    """
    info = get_graph.cache_info()
    rss = psutil.Process().memory_info().rss

    return {
        "cache": "gerrydb_graph_lru",
        "cache_info": info,
        "process": {
            "rss_bytes": rss,
            "rss_mb": round(rss / 1024 / 1024, 2),
            "note": "Resident set size of this worker process, not LRU cache only.",
        },
    }


@app.get("/_debug/modules")
def debug_modules(session: Session = Depends(get_session)) -> dict[str, Any]:
    """
    All modules (DistrictrMap rows), including invisible ones, with the
    elections and demographic columns available on each module's gerrydb table.
    """
    districtr_maps = session.exec(
        select(DistrictrMap).order_by(col(DistrictrMap.districtr_map_slug).asc())
    ).all()

    modules = []
    for districtr_map in districtr_maps:
        columns = (
            get_gerrydb_numeric_cols(session, districtr_map.gerrydb_table_name)
            if districtr_map.gerrydb_table_name
            else []
        )
        modules.append(
            {
                "districtr_map_slug": districtr_map.districtr_map_slug,
                "name": districtr_map.name,
                "visible": districtr_map.visible,
                "map_type": districtr_map.map_type,
                "num_districts": districtr_map.num_districts,
                "num_districts_modifiable": districtr_map.num_districts_modifiable,
                "elections": elections_from_columns(columns),
                "demographic_columns": demographic_columns_from_columns(columns),
            }
        )

    return {"count": len(modules), "modules": modules}
