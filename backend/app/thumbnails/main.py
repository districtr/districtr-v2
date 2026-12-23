import geopandas
from typing import Annotated
import io
import logging
import math
import matplotlib.pyplot as plt
import random
from sqlalchemy import text
from sqlmodel import Session, select
from uuid import UUID
from app.core.config import settings, s3_environment_folder
from fastapi import APIRouter, Security, status, BackgroundTasks, Depends, HTTPException
from fastapi.responses import RedirectResponse
from app.core.security import auth, TokenScope
from app.core.db import get_session, engine
from app.core.dependencies import get_document
from app.core.models import DocumentID
from app.models import Document
from urllib.parse import urlparse
from pathlib import Path
from boto3.exceptions import S3UploadFailedError
from app.core.io import file_exists, UnsupportedFileScheme

router = APIRouter(tags=["thumbnails"])
logger = logging.getLogger(__name__)

THUMBNAIL_BUCKET = settings.AWS_S3_BUCKET

DISTRICT_COLORS = [
    "#0099cd",
    "#ffca5d",
    "#00cd99",
    "#99cd00",
    "#cd0099",
    "#9900cd",
    "#8dd3c7",
    "#bebada",
    "#fb8072",
    "#80b1d3",
    "#fdb462",
    "#b3de69",
    "#fccde5",
    "#bc80bd",
    "#ccebc5",
    "#ffed6f",
    "#ffffb3",
    "#a6cee3",
    "#1f78b4",
    "#b2df8a",
    "#33a02c",
    "#fb9a99",
    "#e31a1c",
    "#fdbf6f",
    "#ff7f00",
    "#cab2d6",
    "#6a3d9a",
    "#b15928",
    "#64ffda",
    "#00B8D4",
    "#A1887F",
    "#76FF03",
    "#DCE775",
    "#B388FF",
    "#FF80AB",
    "#D81B60",
    "#26A69A",
    "#FFEA00",
    "#6200EA",
]


def get_thumbnail_environment_folder() -> str:
    return s3_environment_folder(settings.ENVIRONMENT)


def get_thumbnail_file_path(public_id: str | int) -> str:
    return f"s3://{THUMBNAIL_BUCKET}/thumbnails/{get_thumbnail_environment_folder()}/{public_id}.png"


def get_blank_thumbnail_file_path(districtr_map_slug: str) -> str:
    # districtr_map_slug is the same string in every environment (shared map
    # catalog), unlike public_id, so this one is intentionally unprefixed.
    return f"s3://{THUMBNAIL_BUCKET}/thumbnails/{districtr_map_slug}.png"


def write_image(out_path: str | Path, pic_IObytes: io.BytesIO) -> None:
    logger.info(f"Writing image to {out_path}.")
    url = urlparse(url=str(out_path))

    if url.scheme == "s3":
        logger.info("Saving to S3")
        bucket = url.netloc
        logger.info(f"s3 bucket: `{bucket}`")
        key = url.path.lstrip("/")
        logger.info(f"s3 key: `{key}`")
        s3 = settings.get_s3_client()
        assert s3, "S3 client is not available"

        response = s3.put_object(
            Bucket=bucket,
            Key=key,
            Body=pic_IObytes,
            ContentType="image/png",
        )
        logger.info(response)

    elif url.scheme == "":
        logger.info("Saving to file")
        with open(url.path, "wb") as f:
            f.write(pic_IObytes.read())

    else:
        raise UnsupportedFileScheme(f"Cannot write to {out_path}")


def generate_thumbnail(
    document_id: str,
    out_directory: str | None,
    session: Session | None = None,
) -> str:
    """Generate a document thumbnail, owning the DB session unless one is given.

    Background tasks must NOT receive the request-scoped session: it is closed at
    request teardown, so any connection the task then checks out is never returned
    to the pool (a leak). Called as a background task with ``session=None``, this
    opens and closes its own session. Tests may pass a session to share their
    transaction.
    """
    if session is not None:
        return _generate_thumbnail(session, document_id, out_directory)
    with Session(engine) as owned_session:
        return _generate_thumbnail(owned_session, document_id, out_directory)


def _generate_thumbnail(
    session: Session, document_id: str, out_directory: str | None
) -> str:
    """
    Generate a preview image of the map using GeoPandas.

    Args:
        session: The database session.
        document_id: The ID for the map
        out_directory: Directory to which the thumbnail should be written.

    Returns:
        Path to thumbnail file.
    """
    stmt = text("""
        SELECT color_scheme, public_id, parent_layer, child_layer, extent_filter
        FROM document.document doc
        JOIN districtrmap ON districtrmap.districtr_map_slug = doc.districtr_map_slug
        WHERE document_id = :document_id
    """)
    results = session.execute(stmt, {"document_id": document_id})
    color_scheme, public_id, parent_layer, child_layer, extent_filter = results.one()
    if color_scheme is None or len(color_scheme) == 0:
        color_scheme = DISTRICT_COLORS

    def coloration(row):
        if row["zone"] is None or math.isnan(row["zone"]):
            return "#CCCCCC"
        else:
            return color_scheme[int(row["zone"]) - 1 % len(color_scheme)]

    # check if distrct_unions exitst
    stmt = text(""" 
        SELECT COUNT(*) FROM document.district_unions WHERE document_id = :document_id
    """)
    results = session.execute(stmt, {"document_id": document_id})
    [count] = results.one()

    params: dict = {}
    if count == 0:
        validated_id = str(UUID(str(document_id)))
        # A county plan draws only its own counties.
        extent_where = ""
        if extent_filter:
            # Function-level: app.utils imports this module.
            from app.utils import EXTENT_FILTER_CONDITION_SQL

            extent_where = f"WHERE {EXTENT_FILTER_CONDITION_SQL}"
            params["extent_ids"] = extent_filter["ids"]
        sql = f"""
            SELECT ST_Collect(geometry) AS geom, zone
            FROM gerrydb.{parent_layer} geos
            LEFT JOIN document.assignments assigned ON geos.path = assigned.geo_id AND assigned.document_id = '{validated_id}'
            {extent_where}
            GROUP BY zone
        """
        if child_layer is not None:
            sql += f"""UNION
            (SELECT ST_Collect(geometry) AS geom, zone
            FROM document.assignments assigned
            INNER JOIN gerrydb.{child_layer} blocks ON blocks.path = assigned.geo_id
            WHERE assigned.document_id = '{validated_id}' AND zone IS NOT NULL
            GROUP BY zone)"""
    else:
        sql = f"""
            SELECT 
                zone,
                geometry as geom
            FROM document.district_unions
            WHERE document_id = '{document_id}'
            ORDER BY zone
        """

    # A SQLAlchemy connection, so the query binds its parameters like text().
    gdf = geopandas.read_postgis(
        sql=text(sql), con=session.connection(), params=params
    ).to_crs(epsg=3857)  # pyright: ignore
    if gdf.empty:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="No district unions found for document",
        )

    gdf["color"] = gdf.apply(lambda row: coloration(row), axis=1)

    geoplt = gdf.plot(figsize=(2.8, 2.8), color=gdf["color"])
    geoplt.set_axis_off()
    pic_IObytes = io.BytesIO()
    geoplt.figure.savefig(pic_IObytes, format="png")
    plt.close(geoplt.figure)
    pic_IObytes.seek(0)

    out_file = get_thumbnail_file_path(str(public_id))
    try:
        write_image(out_file, pic_IObytes)
    except (ValueError, S3UploadFailedError) as e:
        logger.error(f"Could not upload thumbnail for {public_id}")
        raise e
    finally:
        pic_IObytes.close()
        logger.info(f"Thumbnail uploaded for {public_id}")

    return out_file


def _resolve_public_id(raw_id: str, session: Session) -> int | None:
    """Thumbnails are always stored keyed by public_id, but this endpoint is
    also hit with a raw document_id (edit/password links carry the UUID in
    their OG image URL) — resolve to the real public_id in that case."""
    try:
        parsed = DocumentID(document_id=raw_id)
    except ValueError:
        return None
    if parsed.is_public:
        return int(parsed.value)
    return session.exec(
        select(Document.public_id).where(Document.document_id == parsed.value)
    ).first()


@router.get("/api/document/{public_id}/thumbnail", status_code=status.HTTP_200_OK)
def get_thumbnail(*, public_id: str, session: Session = Depends(get_session)):
    resolved_public_id = _resolve_public_id(public_id, session)
    if resolved_public_id is not None:
        thumbail_file_path = get_thumbnail_file_path(resolved_public_id)
        if file_exists(thumbail_file_path):
            return RedirectResponse(
                url=f"{settings.cnd_url}/thumbnails/{get_thumbnail_environment_folder()}/{resolved_public_id}.png"
            )

    return RedirectResponse(url="/home-megaphone.png")


@router.post("/api/document/{document_id}/thumbnail", status_code=status.HTTP_200_OK)
def make_thumbnail(
    *,
    document: Annotated[Document, Depends(get_document)],
    background_tasks: BackgroundTasks,
    auth_result: dict = Security(auth.verify, scopes=[TokenScope.create_content]),
):
    if document.document_id is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Document not found",
        )
    background_tasks.add_task(
        generate_thumbnail,
        document_id=document.document_id,
        out_directory=THUMBNAIL_BUCKET,
    )
    return {
        "message": "Generating thumbnail in background task",
        "public_id": document.public_id,
    }


def generate_blank(
    districtr_map_slug: str,
    out_directory: str | None,
    session: Session | None = None,
) -> str:
    """Generate a blank-map thumbnail, owning the DB session unless one is given.

    See ``generate_thumbnail`` for why background tasks must not reuse the
    request-scoped session.
    """
    if session is not None:
        return _generate_blank(session, districtr_map_slug, out_directory)
    with Session(engine) as owned_session:
        return _generate_blank(owned_session, districtr_map_slug, out_directory)


def _generate_blank(
    session: Session, districtr_map_slug: str, out_directory: str | None
) -> str:
    """
    Generate a preview image of a blank DistrictrMap using GeoPandas.

    Args:
        session: The database session.
        districtr_map_slug: The ID for the base map
        out_directory: Directory to which the thumbnail should be written.

    Returns:
        Path to thumbnail file.
    """
    stmt = text("""
        SELECT parent_layer
        FROM districtrmap
        WHERE districtr_map_slug = :districtr_map_slug
    """)
    results = session.execute(stmt, {"districtr_map_slug": districtr_map_slug})
    [parent_layer] = results.one()

    sql = f"""
    SELECT geometry AS geom
    FROM gerrydb.{parent_layer}
    """

    conn = session.connection().connection
    gdf = geopandas.read_postgis(sql=sql, con=conn).to_crs(epsg=3857)  # pyright: ignore

    # faint background coloring
    bg_colors = [
        (0.8, 0.8, 0.8, 0.4),  # light gray
        (0.7, 0.7, 1.0, 0.4),  # light blue
        (0.75, 1.0, 0.75, 0.4),  # light green
        (0.75, 0.85, 1.0, 0.4),  # lavender
    ]
    bg_color = random.choice(bg_colors)

    _, ax = plt.subplots(figsize=(5.6, 5.6), facecolor=bg_color)
    geoplt = gdf.plot(
        ax=ax, figsize=(5.6, 5.6), color="#fbeeac", linewidth=0.5, edgecolor="#444444"
    )
    geoplt.set_axis_off()
    pic_IObytes = io.BytesIO()
    geoplt.figure.savefig(pic_IObytes, format="png")
    plt.close(geoplt.figure)
    pic_IObytes.seek(0)

    out_file = get_blank_thumbnail_file_path(districtr_map_slug)
    try:
        write_image(out_file, pic_IObytes)
    except (ValueError, S3UploadFailedError) as e:
        logger.error(f"Could not upload blank map thumbnail for {districtr_map_slug}")
        raise e
    finally:
        pic_IObytes.close()
        logger.info(f"Thumbnail uploaded for {districtr_map_slug}")

    return out_file


@router.post(
    "/api/gerrydb/{districtr_map_slug}/thumbnail", status_code=status.HTTP_200_OK
)
def make_districtrmap_thumbnail(
    *,
    districtr_map_slug: str,
    background_tasks: BackgroundTasks,
    auth_result: dict = Security(auth.verify, scopes=[TokenScope.create_content]),
):
    background_tasks.add_task(
        generate_blank,
        districtr_map_slug=districtr_map_slug,
        out_directory=THUMBNAIL_BUCKET,
    )
    return {"message": "Generating blank map thumbnail in background task"}
