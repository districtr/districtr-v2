export const API_URL =
  typeof window === 'undefined'
    ? (process.env.NEXT_SERVER_API_URL ?? process.env.NEXT_PUBLIC_API_URL)
    : process.env.NEXT_PUBLIC_API_URL;

export const TILESET_URL = process.env.NEXT_PUBLIC_S3_BUCKET_URL;
export const CDN_URL = TILESET_URL;
/** Where the static ensemble packages are read from, one folder per map module.
 * Set to serve a package from somewhere other than the CDN, e.g. a local folder. */
export const ENSEMBLE_URL = (
  process.env.NEXT_PUBLIC_ENSEMBLE_URL || `${CDN_URL}/ensembles`
).replace(/\/+$/, '');

/** Matches the backend's `settings.ENVIRONMENT`, set alongside NEXT_PUBLIC_API_URL
 * per deployment. Used to scope direct CDN reads (e.g. thumbnails) so different
 * environments don't collide on the same S3 key. */
export const ENVIRONMENT = process.env.NEXT_PUBLIC_ENVIRONMENT ?? 'production';
export const GEODATA_URL =
  process.env.NEXT_PUBLIC_S3_BUCKET_URL_MIRROR1 ?? process.env.NEXT_PUBLIC_S3_BUCKET_URL;
export const PARQUET_URL =
  process.env.NEXT_PUBLIC_S3_BUCKET_URL_MIRROR2 ?? process.env.NEXT_PUBLIC_S3_BUCKET_URL;
/** The tiles-worker/ Cloudflare Worker, serving district tilesets as z/x/y tiles.
 * Unset: the map reads the PMTiles archives from TILESET_URL directly. */
export const TILES_WORKER_URL = process.env.NEXT_PUBLIC_TILES_WORKER_URL?.replace(/\/+$/, '');
/** With the Worker serving tiles, a map with a child layer loads its parent-only
 * archive until blocks are needed (see BlockSource). */
export const TILES_SPLIT = process.env.NEXT_PUBLIC_TILES_SPLIT === 'true';

export const TURNSTILE_SITE_KEY = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY ?? '';
export const TURNSTILE_SESSION_SITE_KEY = process.env.NEXT_PUBLIC_TURNSTILE_SESSION_SITE_KEY ?? '';

/** MapTiler API key for basemaps (Streets/Satellite) and geocoding. */
export const MAPTILER_API_KEY = process.env.NEXT_PUBLIC_MAPTILER_API_KEY ?? '';
