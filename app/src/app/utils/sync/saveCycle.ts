/**
 * Whether a change to an assignments store's `clientLastUpdated` ends the
 * autosave cycle. Takes the map document's `updated_at` as it was when the
 * stamp was set, and as it is once the change has settled (a microtask later).
 *
 * Every save (autosave, the Save button, blur) ends by setting the stamp to the
 * server's new `updated_at` and then copying that onto the map document in the
 * same tick. So a save is a stamp that `updated_at` moves to: it ends the
 * cycle, and the next edit starts a fresh cap.
 *
 * A stamp that already equalled `updated_at` when it was set comes from an undo
 * or redo back to the saved state's snapshot, or from a load. The undo and redo
 * wrappers write the restored plan to IndexedDB as a local edit, and an edit to
 * the document's metadata stays outside undo history, so the map can still read
 * unsaved: the cycle runs on, and when it fires the save goes ahead only if the
 * map reads unsaved then.
 */
export const endsSaveCycle = (
  clientLastUpdated: string,
  updatedAtWhenSet: string | undefined,
  updatedAtNow: string | undefined
) => clientLastUpdated === updatedAtNow && clientLastUpdated !== updatedAtWhenSet;
