import {describe, expect, test} from 'bun:test';
import {decideLoad, type LoadDecision, type LoadSource, type LocalCopy} from './decideLoad';

const remote = {updatedMs: 2000};
// Saved at the same time as the server's copy, with nothing edited since.
const clean: LocalCopy = {
  updatedMs: 2000,
  updatedAt: 'T2',
  clientLastUpdated: 'T2',
  shouldFetchAssignments: false,
};
const edited = {...clean, clientLastUpdated: 'T3'};
const older = {...clean, updatedMs: 1000};
const newer = {...clean, updatedMs: 3000};
const unfetched = {...clean, shouldFetchAssignments: true};

type Row = [
  name: string,
  source: LoadSource,
  isPublic: boolean,
  remote: typeof remote | null,
  local: LocalCopy | null,
  expected: LoadDecision,
];

const rows: Row[] = [
  ['no server copy, no local copy', 'auto', false, null, null, {kind: 'error'}],
  [
    'no server copy, a clean local copy',
    'auto',
    false,
    null,
    clean,
    {kind: 'local', hasLocalEdits: false},
  ],
  [
    'no server copy, an edited local copy',
    'local',
    false,
    null,
    edited,
    {kind: 'local', hasLocalEdits: true},
  ],
  ['no server copy, on an explicit remote fetch', 'remote', false, null, clean, {kind: 'error'}],
  ['a public document the server does not have', 'auto', true, null, null, {kind: 'error'}],
  ['a public document', 'auto', true, remote, null, {kind: 'public'}],
  [
    'a public document, on an explicit remote fetch',
    'remote',
    true,
    remote,
    null,
    {kind: 'public'},
  ],
  ['no local copy', 'auto', false, remote, null, {kind: 'remote'}],
  [
    'an explicit remote fetch over an edited local copy',
    'remote',
    false,
    remote,
    edited,
    {kind: 'remote'},
  ],
  ['a local copy without its assignments', 'auto', false, remote, unfetched, {kind: 'remote'}],
  ['a local copy older than the server copy', 'auto', false, remote, older, {kind: 'conflict'}],
  // The server's copy can move back (a restore). Merging here would let local edits win silently.
  ['a local copy newer than the server copy', 'auto', false, remote, newer, {kind: 'conflict'}],
  [
    'a clean local copy from the same save',
    'auto',
    false,
    remote,
    clean,
    {kind: 'merge', hasLocalEdits: false},
  ],
  [
    'an edited local copy from the same save',
    'local',
    false,
    remote,
    edited,
    {kind: 'merge', hasLocalEdits: true},
  ],
];

describe('decideLoad', () => {
  test.each(rows)('%s', (_name, source, isPublic, remoteCopy, local, expected) => {
    expect(decideLoad(source, isPublic, remoteCopy, local)).toEqual(expected);
  });
});
