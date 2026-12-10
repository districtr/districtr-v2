/**
 * Which stamp changes end the autosave cycle: a save does, an edit or an undo
 * back to the saved state does not. Run with `bun test`.
 */
import {afterEach, beforeEach, describe, expect, test} from 'bun:test';
import {useAssignmentsStore} from '@/app/store/assignmentsStore';
import {useMapStore} from '@/app/store/mapStore';
import {endsSaveCycle} from './saveCycle';

const doc = {document_id: 'd1', updated_at: 'T1', access: 'edit', map_metadata: {}} as any;

describe('endsSaveCycle', () => {
  // What the autosave hook sees on each stamp change, judged a microtask later.
  let decisions: Promise<boolean>[];
  let unsubscribe = () => {};

  beforeEach(() => {
    decisions = [];
    useMapStore.setState({mapDocument: doc});
    useAssignmentsStore.setState({zoneAssignments: new Map([['a', 1]]), clientLastUpdated: 'T1'});
    useAssignmentsStore.temporal.getState().resume();
    useAssignmentsStore.temporal.getState().clear();
    unsubscribe = useAssignmentsStore.subscribe((state, prev) => {
      if (state.clientLastUpdated === prev.clientLastUpdated) return;
      const updatedAtWhenSet = useMapStore.getState().mapDocument?.updated_at;
      decisions.push(
        Promise.resolve().then(() =>
          endsSaveCycle(
            state.clientLastUpdated,
            updatedAtWhenSet,
            useMapStore.getState().mapDocument?.updated_at
          )
        )
      );
    });
  });
  afterEach(() => unsubscribe());

  const paint = (zone: number, stamp: string) =>
    useAssignmentsStore.setState({
      zoneAssignments: new Map([['a', zone]]),
      clientLastUpdated: stamp,
    });
  // As a save ends: the stamp first, outside undo history, then updated_at.
  const save = (updatedAt: string) => {
    useAssignmentsStore.temporal.getState().pause();
    useAssignmentsStore.setState({clientLastUpdated: updatedAt});
    useAssignmentsStore.temporal.getState().resume();
    useMapStore.getState().mutateMapDocument({updated_at: updatedAt});
  };

  test('a save ends it', async () => {
    paint(2, 'P');
    save('T2');
    expect(await Promise.all(decisions)).toEqual([false, true]);
  });

  test('an undo back to the saved state keeps it running', async () => {
    paint(2, 'P');
    useAssignmentsStore.temporal.getState().undo();
    const {clientLastUpdated, zoneAssignments} = useAssignmentsStore.getState();
    // The undo restores the saved snapshot's stamp, equal to the current updated_at.
    expect(clientLastUpdated).toBe('T1');
    expect(zoneAssignments.get('a')).toBe(1);
    expect(await Promise.all(decisions)).toEqual([false, false]);
  });

  test('an undo past the last save, and the redo back to it, keep it running', async () => {
    paint(2, 'P');
    save('T2');
    useAssignmentsStore.temporal.getState().undo();
    expect(useAssignmentsStore.getState().clientLastUpdated).toBe('T1');
    useAssignmentsStore.temporal.getState().redo();
    expect(useAssignmentsStore.getState().clientLastUpdated).toBe('T2');
    expect(useAssignmentsStore.getState().zoneAssignments.get('a')).toBe(2);
    expect(await Promise.all(decisions)).toEqual([false, true, false, false]);
  });
});
