import {afterEach, beforeEach, describe, expect, mock, spyOn, test} from 'bun:test';
import {idb} from '@/app/utils/idb/idb';
import {fetchDocument} from './fetchDocument';

// mock.module updates already-imported bindings in place, so fetchDocument's
// getDocument and getAssignments imports point at these mocks.
const getDocumentMock = mock(async (_id?: string) => ({}) as any);
const getAssignmentsMock = mock(async (_doc: unknown) => ({}) as any);
mock.module('./getDocument', () => ({getDocument: getDocumentMock}));
mock.module('./getAssignments', () => ({getAssignments: getAssignmentsMock}));

const PRIVATE_ID = 'b3f5c9d2-1c1e-4d3a-9a55-0f6f1e2d3c4b';
const PUBLIC_ID = '1234';
// The same instant written two ways, and an earlier one.
const SAVED = '2026-02-02T00:00:00.000Z';
const SAVED_NO_MS = '2026-02-02T00:00:00Z';
const EARLIER = '2026-01-01T00:00:00Z';

const serverDoc = (fields: object = {}) => ({
  document_id: PRIVATE_ID,
  updated_at: SAVED,
  map_type: 'default',
  num_districts: 4,
  overlays: ['server overlay'],
  statefps: ['08'],
  ...fields,
});
const localAssignments = [{document_id: PRIVATE_ID, geo_id: 'local', zone: 1}];
const serverAssignments = [{document_id: PRIVATE_ID, geo_id: 'server', zone: 2}];
// A copy saved at the same instant as the server's, with nothing edited since.
// It holds a field the server's copy lacks and its own values for the rest.
const localCopy = (fields: object = {}) => ({
  id: PRIVATE_ID,
  document_metadata: {
    document_id: PRIVATE_ID,
    updated_at: SAVED_NO_MS,
    num_districts: 9,
    local_only: 'kept',
    overlays: ['local overlay'],
    statefps: ['99'],
  },
  assignments: localAssignments,
  clientLastUpdated: SAVED_NO_MS,
  ...fields,
});

const found = (document: object = serverDoc()) => ({ok: true, response: document});
const notFound = (error: object = {detail: 'Document not found'}) => ({ok: false, error});
const fetched = {ok: true, response: serverAssignments};
const fromServer = (document: object = serverDoc()) => ({
  ok: true,
  response: {document, assignments: serverAssignments, updateLocal: true},
});

type Case = {
  name: string;
  id?: string;
  source?: 'remote' | 'local' | 'auto';
  /** What getDocument resolves to. */
  remote: object;
  /** What idb.getDocument resolves to. */
  local?: ReturnType<typeof localCopy>;
  /** What getAssignments resolves to. */
  assignments?: object;
  expected: object;
  fetchesAssignments?: boolean;
};

const olderLocal = localCopy({
  document_metadata: {...localCopy().document_metadata, updated_at: EARLIER},
});
const editedLocal = localCopy({clientLastUpdated: '2026-03-03T00:00:00.000Z'});
const communityDoc = serverDoc({map_type: 'community'});

const cases: Case[] = [
  {
    name: 'metadata failure with no local copy is an error',
    remote: notFound(),
    expected: {ok: false, error: 'Document not found'},
  },
  {
    name: 'metadata failure with no detail gets a default message',
    remote: notFound({}),
    expected: {ok: false, error: 'Failed to fetch document'},
  },
  {
    name: 'metadata failure loads a clean local copy',
    remote: notFound(),
    local: localCopy(),
    expected: {
      ok: true,
      response: {
        document: localCopy().document_metadata,
        assignments: localAssignments,
        updateLocal: false,
        hasLocalEdits: false,
      },
    },
  },
  {
    name: 'metadata failure loads an edited local copy as edited',
    source: 'local',
    remote: notFound(),
    local: editedLocal,
    expected: {
      ok: true,
      response: {
        document: editedLocal.document_metadata,
        assignments: localAssignments,
        updateLocal: false,
        hasLocalEdits: true,
      },
    },
  },
  {
    name: "metadata failure on source 'remote' is an error, local copy or not",
    source: 'remote',
    remote: notFound(),
    local: localCopy(),
    expected: {ok: false, error: 'Document not found'},
  },
  {
    name: 'a public id that is not found is an error',
    id: PUBLIC_ID,
    remote: notFound(),
    expected: {ok: false, error: 'Document not found'},
  },
  {
    name: 'a public district document loads without its assignments',
    id: PUBLIC_ID,
    remote: found(),
    assignments: fetched,
    expected: {ok: true, response: {document: serverDoc(), assignments: [], updateLocal: false}},
  },
  {
    name: 'a public community document loads with its assignments',
    id: PUBLIC_ID,
    remote: found(communityDoc),
    assignments: fetched,
    expected: {
      ok: true,
      response: {document: communityDoc, assignments: serverAssignments, updateLocal: false},
    },
    fetchesAssignments: true,
  },
  {
    name: 'a public community document whose assignments fail loads with none',
    id: PUBLIC_ID,
    remote: found(communityDoc),
    assignments: {ok: false, error: {detail: 'Assignments not found'}},
    expected: {ok: true, response: {document: communityDoc, assignments: [], updateLocal: false}},
    fetchesAssignments: true,
  },
  {
    name: 'no local copy loads the server copy',
    remote: found(),
    assignments: fetched,
    expected: fromServer(),
    fetchesAssignments: true,
  },
  {
    name: "source 'remote' loads the server copy over an edited local one",
    source: 'remote',
    remote: found(),
    local: editedLocal,
    assignments: fetched,
    expected: fromServer(),
    fetchesAssignments: true,
  },
  {
    name: 'a local copy marked shouldFetchAssignments loads the server copy',
    remote: found(),
    local: localCopy({shouldFetchAssignments: true}),
    assignments: fetched,
    expected: fromServer(),
    fetchesAssignments: true,
  },
  {
    name: 'a failed assignments fetch is an error',
    remote: found(),
    assignments: {ok: false, error: {detail: 'Assignments not found'}},
    expected: {ok: false, error: 'Assignments not found'},
    fetchesAssignments: true,
  },
  {
    name: 'a failed assignments fetch with no detail gets a default message',
    remote: found(),
    assignments: {ok: false, error: {}},
    expected: {ok: false, error: 'Failed to fetch assignments'},
    fetchesAssignments: true,
  },
  {
    name: 'copies saved at different times are a conflict',
    remote: found(),
    local: olderLocal,
    expected: {
      ok: false,
      error: `Cloud Save Conflict: This document was updated at ${new Date(SAVED)} and your last updates are from ${new Date(EARLIER)}.`,
      response: {
        localDocument: olderLocal.document_metadata,
        localLastUpdated: '2026-01-01T00:00:00.000Z',
        serverDocument: serverDoc(),
        serverLastUpdated: SAVED,
      },
    },
  },
  {
    name: 'a local copy newer than the server copy is a conflict too',
    remote: found(serverDoc({updated_at: EARLIER})),
    local: localCopy(),
    expected: {
      ok: false,
      error: `Cloud Save Conflict: This document was updated at ${new Date(EARLIER)} and your last updates are from ${new Date(SAVED)}.`,
      response: {
        localDocument: localCopy().document_metadata,
        localLastUpdated: SAVED,
        serverDocument: serverDoc({updated_at: EARLIER}),
        serverLastUpdated: '2026-01-01T00:00:00.000Z',
      },
    },
  },
  {
    name: 'a clean local copy merges with the server document winning',
    remote: found(),
    local: localCopy(),
    expected: {
      ok: true,
      response: {
        document: {
          document_id: PRIVATE_ID,
          updated_at: SAVED,
          map_type: 'default',
          num_districts: 4,
          local_only: 'kept',
          overlays: ['server overlay'],
          statefps: ['08'],
        },
        assignments: localAssignments,
        hasLocalEdits: false,
      },
    },
  },
  {
    name: 'an edited local copy merges with the local document winning',
    remote: found(),
    local: editedLocal,
    expected: {
      ok: true,
      response: {
        document: {
          document_id: PRIVATE_ID,
          updated_at: SAVED_NO_MS,
          map_type: 'default',
          num_districts: 9,
          local_only: 'kept',
          // Server-owned, whichever document wins.
          overlays: ['server overlay'],
          statefps: ['08'],
        },
        assignments: localAssignments,
        hasLocalEdits: true,
      },
    },
  },
];

let localRead: ReturnType<typeof spyOn>;

beforeEach(() => {
  getDocumentMock.mockReset();
  getAssignmentsMock.mockReset();
  localRead = spyOn(idb, 'getDocument');
});
afterEach(() => mock.restore());

describe('fetchDocument', () => {
  test.each(cases.map(c => [c.name, c] as const))('%s', async (_name, c) => {
    const id = c.id ?? PRIVATE_ID;
    getDocumentMock.mockImplementation(async () => c.remote);
    getAssignmentsMock.mockImplementation(async () => c.assignments);
    localRead.mockImplementation(async () => c.local as any);

    const result = c.source ? await fetchDocument(id, c.source) : await fetchDocument(id);

    expect(result).toStrictEqual(c.expected as any);
    expect(getDocumentMock).toHaveBeenCalledWith(id);
    // A public document has no local copy to read.
    expect(localRead).toHaveBeenCalledTimes(id === PUBLIC_ID ? 0 : 1);
    expect(getAssignmentsMock).toHaveBeenCalledTimes(c.fetchesAssignments ? 1 : 0);
    if (c.fetchesAssignments) {
      expect(getAssignmentsMock).toHaveBeenCalledWith((c.remote as any).response);
    }
  });
});
