import {Metadata} from 'next';
import {DocumentObject} from '@/app/utils/api/apiHandlers/types';
import {API_URL} from '@/app/utils/api/constants';
import {routeForType} from '@constants/document/routes';
import {expandUUID} from '@/app/utils/map/editUrl';
import {isUUID} from './isUUID';

export const DISTRICTR_LOGO = {
  url: '/districtr_logo.jpg',
  width: 1136,
  height: 423,
};

export const OG_IMAGE_SIZE = {width: 1200, height: 630};

export const publicShareUrl = (doc: DocumentObject | null) =>
  doc?.public_id ? `districtr.org/${routeForType(doc.map_type)}/${doc.public_id}` : null;

export type MetadataProps = {
  params?: Promise<{public_id?: string}>;
  searchParams?: Promise<{[key: string]: string | string[] | undefined}>;
};

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

const mapTitle = (doc: DocumentObject | null) =>
  [doc?.map_metadata?.name || 'Districtr Map', doc?.map_module].filter(Boolean).join(' | ');

export async function generateMapPageMetadata({
  params,
  searchParams,
}: MetadataProps): Promise<Metadata> {
  const publicId = (await params)?.public_id;
  const search = await searchParams;
  const id = publicId ?? first(search?.document_id) ?? '';
  // The URL leaks the edit capability if the path id is a raw document UUID
  // (legacy links) or it carries a valid private_edit_id token (current links)
  const isPasswordLink = isUUID(id) || !!expandUUID(first(search?.private_edit_id) ?? '');

  if (isPasswordLink) {
    // Lead with the map title like any card; the edit-access warning is the
    // description. Anyone who sees the unfurl already holds the link.
    const doc = await fetch(`${API_URL}/api/document/${id}`, {next: {revalidate: 300}})
      .then(res => (res.ok ? (res.json() as Promise<NonNullable<DocumentObject>>) : null))
      .catch(() => null);
    const shareUrl = publicShareUrl(doc);
    const title = mapTitle(doc);
    const description =
      '🔒 Edit link: anyone who has it can edit this map. ' +
      (shareUrl
        ? `To share publicly, use ${shareUrl} instead.`
        : 'Only send it to people you trust.');
    const ogImageUrl = `/api/og/${id}?warn=1`;
    return {
      title,
      description,
      robots: {index: false, follow: false},
      openGraph: {
        title,
        description,
        siteName: 'Districtr 2.0',
        images: [{url: ogImageUrl, ...OG_IMAGE_SIZE}],
      },
      twitter: {card: 'summary_large_image', title, description, images: [ogImageUrl]},
    };
  }

  let mapDocument: DocumentObject | null = null;
  if (id) {
    mapDocument = await fetch(`${API_URL}/api/document/${id}`, {next: {revalidate: 300}})
      .then(res => (res.ok ? (res.json() as Promise<NonNullable<DocumentObject>>) : null))
      .catch(() => null);
  }
  if (!mapDocument) {
    // No document: fall back to the site-wide metadata from the root layout
    return {};
  }

  const title = mapTitle(mapDocument);
  const details = mapDocument.num_districts ? `${mapDocument.num_districts} districts` : null;
  const description =
    [mapDocument.map_metadata?.description, details].filter(Boolean).join(' — ') ||
    'Create districting maps';
  const ogImageUrl = `/api/og/${id}`;

  return {
    title,
    description,
    openGraph: {
      title,
      description,
      siteName: 'Districtr 2.0',
      images: [{url: ogImageUrl, ...OG_IMAGE_SIZE}, DISTRICTR_LOGO],
    },
    twitter: {
      card: 'summary_large_image',
      title,
      description,
      images: [ogImageUrl],
    },
  };
}
