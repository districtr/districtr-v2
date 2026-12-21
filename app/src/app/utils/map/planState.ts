/**
 * The pure state changes of a district plan, checked by LemmaScript
 * (docs/lemmascript-integration-plan.md). The store calls these and then does
 * the map, worker and IndexedDB work from what they return.
 *
 * The types spell `number | null` instead of NullableZone: LemmaScript cannot
 * see through that alias.
 */

/** A district plan's units, and which of them are broken up into which blocks. */
export type PlanState = {
  zoneAssignments: Map<string, number | null>;
  shatterIds: {parents: Set<string>; children: Set<string>};
  parentToChild: Map<string, Set<string>>;
  childToParent: Map<string, string>;
};

/** A unit made whole again: its district, and the blocks it was broken into. */
export type HealedUnit = {parentId: string; zone: number | null; children: Set<string>};

/**
 * Whether every id is in the same district, and which. An id with no entry is
 * skipped. `zone` is null when the ids are unassigned or none has an entry.
 */
export function sameZone(ids: Set<string>, zoneAssignments: Map<string, number | null>) {
  //@ verify
  //@ requires forall(id: string, zoneAssignments.has(id) ==> zoneAssignments.get(id) !== 0)
  //@ ensures \result.shouldHeal ==> forall(id: string, ids.has(id) && zoneAssignments.has(id) ==> zoneAssignments.get(id) === \result.zone)
  let zone: number | null | undefined = undefined;
  let shouldHeal = true;
  for (const id of ids) {
    const assigment = zoneAssignments.get(id);
    if (zone === undefined) {
      zone = assigment;
    }
    if (assigment !== undefined && assigment !== zone) {
      shouldHeal = false;
      break;
    }
  }
  return {
    shouldHeal,
    zone: zone || null,
  };
}

/**
 * Makes whole again each unit in `parentIds` whose blocks all sit in one
 * district: the unit takes that district and its blocks leave the plan.
 *
 * Edits `plan`'s collections in place and returns them, so the caller must use
 * the returned plan and pass collections it owns.
 */
export function healParents(plan: PlanState, parentIds: Set<string>) {
  //@ verify
  // The plan follows the rules going in.
  // No district is numbered 0.
  //@ requires forall(id: string, plan.zoneAssignments.has(id) ==> plan.zoneAssignments.get(id) !== 0)
  // Rule 1: the broken-up units are the keys of parentToChild, each with a block.
  //@ requires forall(p: string, plan.shatterIds.parents.has(p) <==> plan.parentToChild.has(p))
  //@ requires forall(p: string, plan.parentToChild.has(p) ==> plan.parentToChild.get(p).size > 0)
  // Rule 2: the blocks are the keys of childToParent.
  //@ requires forall(c: string, plan.shatterIds.children.has(c) <==> plan.childToParent.has(c))
  // Rule 3: childToParent and parentToChild are inverses.
  //@ requires forall(c: string, plan.childToParent.has(c) ==> plan.parentToChild.has(plan.childToParent.get(c)) && plan.parentToChild.get(plan.childToParent.get(c)).has(c))
  //@ requires forall(p: string, c: string, plan.parentToChild.has(p) && plan.parentToChild.get(p).has(c) ==> plan.childToParent.has(c) && plan.childToParent.get(c) === p)
  // Rule 4: a broken-up unit has no entry of its own.
  //@ requires forall(p: string, plan.shatterIds.parents.has(p) ==> !plan.zoneAssignments.has(p))
  // Rule 5: every block the plan lists has an entry. A block of the unit that
  // the plan does not list is outside these lines.
  //@ requires forall(c: string, plan.shatterIds.children.has(c) ==> plan.zoneAssignments.has(c))
  // In the lines below, `plan` is the plan as passed in, before the edits, though
  // at runtime the returned plan is the same object. `===` between two Sets
  // compares their members.
  // It follows them coming out.
  // No district is numbered 0.
  //@ ensures forall(id: string, \result.plan.zoneAssignments.has(id) ==> \result.plan.zoneAssignments.get(id) !== 0)
  // Rule 1: the broken-up units are the keys of parentToChild, each with a block.
  //@ ensures forall(p: string, \result.plan.shatterIds.parents.has(p) <==> \result.plan.parentToChild.has(p))
  //@ ensures forall(p: string, \result.plan.parentToChild.has(p) ==> \result.plan.parentToChild.get(p).size > 0)
  // Rule 2: the blocks are the keys of childToParent.
  //@ ensures forall(c: string, \result.plan.shatterIds.children.has(c) <==> \result.plan.childToParent.has(c))
  // Rule 3: childToParent and parentToChild are inverses.
  //@ ensures forall(c: string, \result.plan.childToParent.has(c) ==> \result.plan.parentToChild.has(\result.plan.childToParent.get(c)) && \result.plan.parentToChild.get(\result.plan.childToParent.get(c)).has(c))
  //@ ensures forall(p: string, c: string, \result.plan.parentToChild.has(p) && \result.plan.parentToChild.get(p).has(c) ==> \result.plan.childToParent.has(c) && \result.plan.childToParent.get(c) === p)
  // Rule 4: a broken-up unit has no entry of its own.
  //@ ensures forall(p: string, \result.plan.shatterIds.parents.has(p) ==> !\result.plan.zoneAssignments.has(p))
  // Rule 5: every block the plan lists has an entry.
  //@ ensures forall(c: string, \result.plan.shatterIds.children.has(c) ==> \result.plan.zoneAssignments.has(c))
  // Each healed unit was asked for, was broken up, and is listed with its blocks.
  //@ ensures forall(i: nat, i < \result.healed.length ==> parentIds.has(\result.healed[i].parentId) && plan.parentToChild.has(\result.healed[i].parentId) && \result.healed[i].children === plan.parentToChild.get(\result.healed[i].parentId))
  // Heal moves none of the listed blocks: every block the plan lists for a healed
  // unit was in the district the unit now has,
  //@ ensures forall(i: nat, c: string, i < \result.healed.length && \result.healed[i].children.has(c) ==> plan.zoneAssignments.has(c) && plan.zoneAssignments.get(c) === \result.healed[i].zone)
  //@ ensures forall(i: nat, i < \result.healed.length ==> \result.plan.zoneAssignments.has(\result.healed[i].parentId) && \result.plan.zoneAssignments.get(\result.healed[i].parentId) === \result.healed[i].zone)
  // its blocks have left the plan,
  //@ ensures forall(i: nat, c: string, i < \result.healed.length && \result.healed[i].children.has(c) ==> !\result.plan.zoneAssignments.has(c))
  //@ ensures forall(i: nat, i < \result.healed.length ==> !\result.plan.parentToChild.has(\result.healed[i].parentId))
  // and nothing else changed: not another unit's entry, nor another broken-up unit's blocks.
  //@ ensures forall(id: string, forall(i: nat, i < \result.healed.length ==> \result.healed[i].parentId !== id && !\result.healed[i].children.has(id)) ==> (\result.plan.zoneAssignments.has(id) <==> plan.zoneAssignments.has(id)) && (plan.zoneAssignments.has(id) ==> \result.plan.zoneAssignments.get(id) === plan.zoneAssignments.get(id)))
  //@ ensures forall(p: string, plan.parentToChild.has(p) && forall(i: nat, i < \result.healed.length ==> \result.healed[i].parentId !== p) ==> \result.plan.parentToChild.has(p) && \result.plan.parentToChild.get(p) === plan.parentToChild.get(p))
  // Nor is any unit newly broken up.
  //@ ensures forall(p: string, \result.plan.parentToChild.has(p) ==> plan.parentToChild.has(p))
  const healed: HealedUnit[] = [];
  for (const parentId of parentIds) {
    const children = plan.parentToChild.get(parentId);
    if (!children || !children.size) continue;
    const {shouldHeal, zone} = sameZone(children, plan.zoneAssignments);
    if (shouldHeal) {
      healed.push({parentId, zone, children: new Set(children)});
    }
  }
  for (const unit of healed) {
    for (const childId of unit.children) {
      plan.zoneAssignments.delete(childId);
      plan.shatterIds.children.delete(childId);
      plan.childToParent.delete(childId);
    }
    plan.parentToChild.delete(unit.parentId);
    plan.shatterIds.parents.delete(unit.parentId);
    plan.zoneAssignments.set(unit.parentId, unit.zone);
  }
  return {plan, healed};
}
