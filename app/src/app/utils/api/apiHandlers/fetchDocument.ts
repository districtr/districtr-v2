import {DocumentObject, Assignment} from './types';
import {getDocument} from './getDocument';
import {idb} from '@/app/utils/idb/idb';
import {getAssignments} from './getAssignments';
import {isUUID} from '../../metadata/isUUID';
import {type SyncConflictResolution} from '@constants/document/sync';
import {MAP_TYPES} from '@constants/document/types';
import {decideLoad} from './decideLoad';

export interface DocumentFetchResult {
  document: DocumentObject;
  assignments: Assignment[];
  source: 'local' | 'remote';
  conflictResolution?: SyncConflictResolution;
}

export interface SyncConflictInfo {
  localDocument: DocumentObject;
  localLastUpdated: string;
  serverDocument: DocumentObject;
  serverLastUpdated: string;
}

// If remote updated and public, fetch from server
// If conflict, return ok: false, conflict status
type FetchDocumentResult = Promise<
  | {
      ok: true;
      response: {
        document: DocumentObject;
        assignments: Assignment[];
        updateLocal?: boolean;
        hasLocalEdits?: boolean;
      };
    }
  | {
      ok: false;
      error: string;
      response?: SyncConflictInfo;
    }
>;
export const fetchDocument = async (
  document_id: string,
  source: 'remote' | 'local' | 'auto' = 'auto'
): FetchDocumentResult => {
  const isPublic = !isUUID(document_id);
  const [idbDocument, remoteMetadata] = await Promise.all([
    isPublic ? Promise.resolve(null) : idb.getDocument(document_id),
    getDocument(document_id),
  ]);

  const serverDocument = remoteMetadata.ok ? remoteMetadata.response : null;
  const remoteTimestamp = remoteMetadata.ok ? new Date(remoteMetadata.response.updated_at) : null;
  const localTimestamp = new Date(
    idbDocument?.document_metadata.updated_at || '1970-01-01T00:00:00Z'
  );
  // decideLoad's contracts say which copies each outcome has, which is what the
  // non-null assertions below rely on.
  const decision = decideLoad(
    source,
    isPublic,
    remoteTimestamp && {updatedMs: remoteTimestamp.getTime()},
    idbDocument
      ? {
          updatedMs: localTimestamp.getTime(),
          updatedAt: idbDocument.document_metadata.updated_at,
          clientLastUpdated: idbDocument.clientLastUpdated,
          shouldFetchAssignments: idbDocument.shouldFetchAssignments === true,
        }
      : null
  );

  switch (decision.kind) {
    case 'error':
      return {
        ok: false,
        error: (!remoteMetadata.ok && remoteMetadata.error.detail) || 'Failed to fetch document',
      };
    case 'local':
      return {
        ok: true,
        response: {
          document: idbDocument!.document_metadata,
          assignments: idbDocument!.assignments,
          updateLocal: false,
          hasLocalEdits: decision.hasLocalEdits,
        },
      };
    case 'public': {
      // Community public views don't have a district-unions stats path, so fetch
      // raw assignments for them. District public views rely on PublicSource and
      // don't need per-geoid assignments here.
      const isCommunityPublic = serverDocument!.map_type === MAP_TYPES.COMMUNITY;
      let assignments: Assignment[] = [];
      if (isCommunityPublic) {
        const remoteAssignments = await getAssignments(serverDocument!);
        if (remoteAssignments.ok) {
          assignments = remoteAssignments.response;
        }
      }
      return {
        ok: true,
        response: {
          document: serverDocument!,
          assignments,
          updateLocal: false,
        },
      };
    }
    case 'remote': {
      const remoteAssignments = await getAssignments(serverDocument!);
      if (!remoteAssignments.ok) {
        return {
          ok: false,
          error: remoteAssignments.error.detail || 'Failed to fetch assignments',
        };
      }
      return {
        ok: true,
        response: {
          document: serverDocument!,
          assignments: remoteAssignments.response,
          updateLocal: true,
        },
      };
    }
    case 'conflict':
      return {
        ok: false,
        error: `Cloud Save Conflict: This document was updated at ${remoteTimestamp} and your last updates are from ${localTimestamp}.`,
        response: {
          localDocument: idbDocument!.document_metadata,
          localLastUpdated: localTimestamp.toISOString(),
          serverDocument: serverDocument!,
          serverLastUpdated: remoteTimestamp!.toISOString(),
        },
      };
    case 'merge': {
      const priorityDocument = decision.hasLocalEdits
        ? idbDocument!.document_metadata
        : serverDocument!;
      const subordinateDocument = decision.hasLocalEdits
        ? serverDocument!
        : idbDocument!.document_metadata;
      return {
        ok: true,
        response: {
          document: {
            // in case of missing fields or server-side trims
            ...subordinateDocument,
            ...priorityDocument,
            // Server-owned fields: no UI edits these locally, so the local copy's
            // values are never information — taking them from a winning local doc
            // would pin stale values against server-side changes. Keep them pinned
            // to the server even when local wins the merge.
            overlays: serverDocument!.overlays,
            statefps: serverDocument!.statefps,
          },
          assignments: idbDocument!.assignments,
          hasLocalEdits: decision.hasLocalEdits,
        },
      };
    }
  }
};
