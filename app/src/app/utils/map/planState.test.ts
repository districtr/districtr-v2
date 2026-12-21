import {expect, test} from 'bun:test';
import {healParents, type PlanState} from './planState';

// vtd:A's blocks sit in one district, vtd:B's in two, and w was never broken up.
const plan = (): PlanState => ({
  zoneAssignments: new Map([
    ['a1', 1],
    ['a2', 1],
    ['b1', 2],
    ['b2', 3],
    ['w', 4],
  ]),
  shatterIds: {parents: new Set(['vtd:A', 'vtd:B']), children: new Set(['a1', 'a2', 'b1', 'b2'])},
  parentToChild: new Map([
    ['vtd:A', new Set(['a1', 'a2'])],
    ['vtd:B', new Set(['b1', 'b2'])],
  ]),
  childToParent: new Map([
    ['a1', 'vtd:A'],
    ['a2', 'vtd:A'],
    ['b1', 'vtd:B'],
    ['b2', 'vtd:B'],
  ]),
});

test('healParents makes a unit whole when its blocks share a district, and only then', () => {
  const {plan: after, healed} = healParents(plan(), new Set(['vtd:A', 'vtd:B']));
  expect(healed).toEqual([{parentId: 'vtd:A', zone: 1, children: new Set(['a1', 'a2'])}]);
  expect(after.zoneAssignments).toEqual(
    new Map([
      ['b1', 2],
      ['b2', 3],
      ['w', 4],
      ['vtd:A', 1],
    ])
  );
  expect(after.shatterIds).toEqual({parents: new Set(['vtd:B']), children: new Set(['b1', 'b2'])});
  expect(after.parentToChild).toEqual(new Map([['vtd:B', new Set(['b1', 'b2'])]]));
  expect(after.childToParent).toEqual(
    new Map([
      ['b1', 'vtd:B'],
      ['b2', 'vtd:B'],
    ])
  );
});
