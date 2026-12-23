import {LANG_MAPPING} from '../language';
import type {PlanGalleryProps} from '@/app/components/Cms/RichTextEditor/extensions/PlanGallery/PlanGallery';
import type {CommentGalleryProps} from '@/app/components/Cms/RichTextEditor/extensions/CommentGallery/CommentGallery';
import type {MapCreateButtonsProps} from '@/app/components/Cms/RichTextEditor/extensions/MapCreateButtons/MapCreateButtons';

/**
 * Public content client for the Wagtail CMS service.
 *
 * Server components prefer CMS_URL (reachable from inside docker, e.g. http://cms:8000);
 * the browser uses NEXT_PUBLIC_CMS_URL (e.g. http://localhost:8001).
 * Mirrors how API_URL is resolved in `./constants`.
 */
export const CMS_API_URL =
  typeof window === 'undefined'
    ? (process.env.CMS_URL ?? process.env.NEXT_PUBLIC_CMS_URL)
    : process.env.NEXT_PUBLIC_CMS_URL;

export type CmsContentTypes = 'portals' | 'places' | 'static';

/** StreamField blocks returned in `content.body` */
export interface RichTextBlock {
  type: 'rich_text';
  /** HTML string (b/i/u/s, h1-h6, ul/ol/li, blockquote, a, img, span color) */
  value: string;
  id: string;
}

export interface BoilerplateBlock {
  type: 'boilerplate';
  value: {customContent: string | null};
  id: string;
}

export interface SectionHeaderBlock {
  type: 'section_header';
  value: {title: string};
  id: string;
}

export interface PlanGalleryBlock {
  /** plan_gallery is the submissions gallery: the CMS content API resolves it
   * to `portalId` + `draftStatus`. curated_gallery carries `ids`. */
  type: 'plan_gallery' | 'curated_gallery';
  value: PlanGalleryProps;
  id: string;
}

export interface CommentGalleryBlock {
  type: 'comment_gallery';
  /** camelCase props matching COMMENT_GALLERY_ATTRIBUTES; ids/tags may be null (no
   * filter). `tags` is the CMS block's name for the portal slugs whose gallery this is. */
  value: CommentGalleryProps;
  id: string;
}

export interface FormBlock {
  type: 'form';
  value: {
    /** null = all modules allowed */
    allowListModules: string[] | null;
    /** The following are injected from the portal's FormConfig by the CMS
     * content API; null on pages without a form config. */
    portalId?: string | null;
    collectionMode?: string | null;
    fields?: string[] | null;
    requiredFields?: string[] | null;
    requireEmailConfirm?: boolean;
    customFields?: Array<{
      key: string;
      label: string;
      fieldType: 'text' | 'textarea';
      required: boolean;
    }> | null;
  };
  id: string;
}

export interface MapCreateButtonsBlock {
  type: 'map_create_buttons';
  value: MapCreateButtonsProps;
  id: string;
}

export type CMSBodyBlock =
  | RichTextBlock
  | BoilerplateBlock
  | SectionHeaderBlock
  | PlanGalleryBlock
  | CommentGalleryBlock
  | FormBlock
  | MapCreateButtonsBlock;

export interface CMSContent {
  title: string;
  subtitle: string;
  slug: string;
  language: keyof typeof LANG_MAPPING;
  body: CMSBodyBlock[];
  updated_at: string;
}

export interface PortalCMSContent extends CMSContent {
  districtr_map_slug: string | null;
}
export interface PlacesCMSContent extends CMSContent {
  districtr_map_slugs: string[] | null;
  /** Whether the place page offers the "Draw a single county" menu. */
  show_county_plans: boolean;
}
/** Static site pages (about, rules, ...) carry no map association. */
export type StaticCMSContent = CMSContent;

interface CmsContentTypesEnum {
  portals: PortalCMSContent;
  places: PlacesCMSContent;
  static: StaticCMSContent;
}

export interface CMSContentResponseWithLanguages<
  T extends keyof CmsContentTypesEnum = CmsContentTypes,
> {
  content: CmsContentTypesEnum[T];
  available_languages: string[];
  type: T;
}

export interface CMSContentListItem {
  slug: string;
  title: string;
  language: string;
  /** Map association for portal entries */
  districtr_map_slug?: string | null;
  /** Map associations for places entries */
  districtr_map_slugs?: string[] | null;
}

/**
 * Shared fetch for the public CMS endpoints: resolves `path` against
 * CMS_API_URL, logs and returns null on a network error or non-2xx response,
 * and parses the body as T. A null return covers every "no usable content"
 * case the callers care about (404 missing page, 403 group_only gallery, etc.).
 */
async function cmsFetch<T>(path: string, init?: RequestInit): Promise<T | null> {
  const url = `${CMS_API_URL}${path}`;
  try {
    const response = await fetch(url, init);
    if (!response.ok) {
      console.error(`CMS request failed (${response.status}): ${url}`);
      return null;
    }
    return (await response.json()) as T;
  } catch (error) {
    console.error(error);
    return null;
  }
}

/**
 * Fetch a single live CMS page by slug. The CMS falls back to English when the
 * requested language has no live page; returns null on 404 (no live page at all).
 */
export const getCMSContent = <T extends CmsContentTypes>(
  type: T,
  slug: string,
  language: string = 'en'
): Promise<CMSContentResponseWithLanguages<T> | null> =>
  cmsFetch<CMSContentResponseWithLanguages<T>>(
    `/api/content/${type}/slug/${slug}?language=${language}`
  );

/**
 * Fetch a draft snapshot minted by the Wagtail editor's "Preview on site"
 * button. Tokens are single-purpose uuids with a short server-side TTL;
 * no-store keeps drafts out of every cache.
 */
export const getCMSPreview = (token: string): Promise<CMSContentResponseWithLanguages | null> =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(token)
    ? cmsFetch<CMSContentResponseWithLanguages>(`/api/content/preview/${token}`, {
        cache: 'no-store',
      })
    : Promise.resolve(null);

export const listCMSContent = async (
  type: CmsContentTypes,
  params: {language?: string} = {}
): Promise<CMSContentListItem[] | null> => {
  // The server caps each page at 100 rows spanning ALL languages; page
  // through so listings don't silently truncate once slug × language rows
  // exceed one page.
  const PAGE = 100;
  const all: CMSContentListItem[] = [];
  for (let offset = 0; ; offset += PAGE) {
    const searchParams = new URLSearchParams({offset: String(offset), limit: String(PAGE)});
    if (params.language) searchParams.set('language', params.language);
    const rows = await cmsFetch<CMSContentListItem[]>(
      `/api/content/${type}/list?${searchParams.toString()}`
    );
    if (rows === null) return offset === 0 ? null : all;
    all.push(...rows);
    if (rows.length < PAGE) return all;
  }
};
