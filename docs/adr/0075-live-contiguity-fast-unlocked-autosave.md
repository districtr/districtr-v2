# 75. While contiguity is shown, autosave runs a few seconds after each edit, without the map lock

Date: 2026-11-21 (PR #865)

## Status

Accepted. Amends [0025](0025-save-sync-model.md).

## Context

[0025](0025-save-sync-model.md) keeps server sync at safety points (tab hide, window unfocus, 30 seconds of inactivity), not continuous, because the first sync era's frequent locked autosaves produced tab-switch and lost-work bugs (PR #464). Super Draw's tuning view (PR #860) and the Stats tab's contiguity check show each district's contiguity, which the server counts only for a saved plan. Under 0025's cadence a user fine-tuning block by block waited 30 seconds to 3 minutes to learn whether an edit split a district, though the count takes 20–40 ms on the server.

Every save also took a map lock that swallows pointer input while it runs. At a few seconds' cadence that would regularly eat the start of a stroke. Since PR #831 a save copies what it sends, and an edit landing mid-save leaves the map dirty for the next one, so the lock no longer protects the save's own payload.

## Decision

While contiguity is live (`useLiveContiguity`: under the `tuningView` flag, on a district map, either the tuning view is open, meaning Super Draw, the meters' toggle and the meters on screen, or the Stats tab's contiguity check is expanded):

- Autosave fires `AUTOSAVE_LIVE_DEBOUNCE_MS` (3 s) after the last press or key; pointer moves, wheel, scroll and map moves don't reset the wait. Otherwise 0025's cadence is unchanged.
- These saves pass `SaveOptions.unlocked` and take no map lock, so the page-wide guard in `LoadingOverlay` doesn't apply to them.
- `PUT /api/assignments` takes `include_contiguity` and returns the saved plan's contiguity, which the client caches under the new `updated_at`, so no follow-up request is sent.

Saves stay single-flight, and the IndexedDB draft, derived dirtiness and `updated_at` conflict detection of 0025 are untouched.

## Consequences

Topbar actions (reset, revert, district count, color scheme) are no longer blocked during these saves. A reset confirmed while an autosave's PUT is in flight can be overwritten on the server by that save; the next autosave a few seconds later repairs it, and a tab closed in between leaves the server with the pre-reset plan and the load conflict modal on reopen. PR #865 lists the cases checked.

One user editing with contiguity shown adds roughly 3% of one backend core at this cadence (PR #865 review). The Stats tab's check reaches plain Draw users, so more editors save this often than through the tuning view alone. [0045](0045-concurrency-ceilings.md)'s stress test has not been re-run for this traffic shape; turning the `tuningView` flag off in the CMS returns everyone to 0025's cadence.

## Revisit when

Backend load from saves rises noticeably: re-run the stress test. Also when a topbar action racing a save causes real data loss: decide whether those actions should take the lock again.
