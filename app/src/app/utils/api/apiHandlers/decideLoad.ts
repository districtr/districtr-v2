/**
 * Which copy of a document to load. fetchDocument gathers these inputs with its
 * awaits and Dates, then does what the decision says. This module has neither,
 * so LemmaScript can check the `//@` contracts on decideLoad (`bun run verify`).
 */

export type LoadSource = 'remote' | 'local' | 'auto';

/** The server's copy: its `updated_at`, in milliseconds. */
export type RemoteCopy = {updatedMs: number};

/** The browser's copy. */
export type LocalCopy = {
  /** `document_metadata.updated_at`, in milliseconds. */
  updatedMs: number;
  /** `document_metadata.updated_at`, as stored. */
  updatedAt: string;
  clientLastUpdated: string;
  shouldFetchAssignments: boolean;
};

export type LoadDecision =
  /** The server gave no document and there is no local copy to load instead. */
  | {kind: 'error'}
  /** The server gave no document: load the local copy as it is. */
  | {kind: 'local'; hasLocalEdits: boolean}
  /** A public document: the server's copy, never stored in the browser. */
  | {kind: 'public'}
  /** Load the server's document and assignments, and store them in the browser. */
  | {kind: 'remote'}
  /** Both copies exist and were last saved at different times. */
  | {kind: 'conflict'}
  /** Both copies are from the same save: load the local assignments. The local
   * document wins the merge if it has edits, and the server's wins otherwise. */
  | {kind: 'merge'; hasLocalEdits: boolean};

export function decideLoad(
  source: LoadSource,
  isPublic: boolean,
  remote: RemoteCopy | null,
  local: LocalCopy | null
): LoadDecision {
  //@ verify
  //@ ensures source === 'remote' ==> \result.kind !== 'local' && \result.kind !== 'merge'
  //@ ensures remote !== null && local !== null && local.updatedMs === remote.updatedMs ==> \result.kind !== 'conflict'
  //@ ensures \result.kind === 'local' || \result.kind === 'merge' ==> local !== null && \result.hasLocalEdits === (local.clientLastUpdated !== local.updatedAt)
  //@ ensures \result.kind === 'conflict' || \result.kind === 'merge' ==> local !== null && remote !== null
  //@ ensures \result.kind === 'public' || \result.kind === 'remote' ==> remote !== null
  if (remote === null) {
    // The backend has no record of this document (a local-only or offline map, or
    // the server lost it). A complete local copy loads instead, so the user keeps
    // their map and can sync later. An explicit remote fetch (the Revert handlers)
    // must report the failure: returning the local copy as a successful "remote"
    // result would ingest the same local edits again and never show the error.
    if (local !== null && source !== 'remote') {
      return {kind: 'local', hasLocalEdits: local.clientLastUpdated !== local.updatedAt};
    }
    return {kind: 'error'};
  }
  if (isPublic) return {kind: 'public'};
  if (local === null || source === 'remote' || local.shouldFetchAssignments) {
    return {kind: 'remote'};
  }
  if (local.updatedMs !== remote.updatedMs) return {kind: 'conflict'};
  return {kind: 'merge', hasLocalEdits: local.clientLastUpdated !== local.updatedAt};
}
