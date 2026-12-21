# LemmaScript integration plan

Status: proposal, with the Phase 0 spike done. See "Spike results" for what it found.
Written 2026-12-21 against `dev` at `54146d52`, LemmaScript 0.6.24 and Dafny 4.11.0.

## Recommendation

LemmaScript fits one part of this codebase well: the plan-state rules in `assignmentsStore.ts` (break, heal, repair, renumber). Comments state those rules today, and a load-time check with a repair modal enforces two of them. Proving them needs one refactor first, which is to separate the pure state changes from the MapLibre, IndexedDB and worker calls they are interleaved with.

It also fits a few existing pure helpers with little or no change, mainly the district-order functions in `utils/zoneLabels.ts`.

It does not fit the API types, the async save path, the undo history, or the Unicode and floating-point helpers. A cheaper tool covers each of those, listed under "Where it does not fit".

Start with a one-day spike on two existing functions. The spike tells us whether the toolchain works in this repo before anyone refactors the store.

## What LemmaScript is

[LemmaScript](https://github.com/midspiral/LemmaScript) (MIT, labelled "Tech Preview") verifies TypeScript functions against contracts written as `//@` comments inside the function body. The `lsc` CLI translates each marked function to Dafny, and Dafny proves that the body meets the contract, that loops terminate, and that array indexing and division are safe. Dafny is the primary backend and Lean 4 the secondary one. The TypeScript runs unchanged, so the build does not change, and removing the tool means deleting comments and a proofs directory.

```ts
export function clamp(x: number, lo: number, hi: number): number {
  //@ verify
  //@ requires lo <= hi
  //@ ensures lo <= \result && \result <= hi
  if (x < lo) return lo;
  if (x > hi) return hi;
  return x;
}
```

These limits shape the plan:

- There is no `await`. An async function is out unless its decision logic moves into a sync function.
- `number` is an unbounded integer or an exact real. There is no IEEE-754 model, and no model for `Intl`, `toFixed`, regular expressions, `Date`, `btoa` or Unicode normalization.
- `Map`, `Set` and arrays are immutable values compared by structure. The model has no reference identity and no Map iteration order, and it rejects mutation through a live alias.
- The supported array methods are `map`, `filter`, `some`, `every`, `find` and `findIndex` with inline arrows. The docs do not list `forEach`, `flatMap`, `splice` or `Object.entries`, and they exclude destructuring in arrow parameters. This codebase uses all of those, so expect small rewrites to `for..of` loops.
- A file opts in one function at a time. Once a function carries `//@ verify`, `lsc` checks only marked functions, and calls into unmarked code become assumptions.
- A passing check certifies the `.dfy` proof file, which is the generated Dafny plus the lines added by hand. It trusts the translator and every `extern` or `assume`.
- The project expects agents to write the proofs. It ships agent instructions and a skills package. Proof additions live in a `.dfy` file beside a regenerable `.dfy.gen`. `lsc check` regenerates the `.dfy.gen` and checks that the `.dfy` only adds lines to it. It does not check that the added lines are proof, which the spike results cover.

LemmaScript's published case studies match this plan's main target. Two of them (talktimer and collab-todo) keep a verified `domain.ts` reducer that React imports, and prove that every action preserves an invariant. In collab-todo that is 16 conjuncts over 28 actions, in 123 Dafny lemmas.

## What the frontend has

### State

Every store is Zustand, under `app/src/app/store/`. Three hold domain rules. The rest are under 300 lines each and hold mostly UI state.

| Store | Lines | Domain rules |
|---|---|---|
| `assignmentsStore.ts` | 1199 | Unit-to-district assignments, broken-up units and their blocks, heal, repair, renumber, save and conflict handling |
| `coiAssignmentsStore.ts` | 1765 | The same shape for communities, where a unit can be in several |
| `mapStore.ts` | 1702 | The document, district count, labels, colors, reorder |

The district plan state is five collections: `zoneAssignments`, `shatterIds.parents`, `shatterIds.children`, `parentToChild` and `childToParent`. Comments and the repair flow imply seven rules about them.

1. `shatterIds.parents` is the key set of `parentToChild`, and no entry is empty.
2. `shatterIds.children` is the key set of `childToParent`.
3. `childToParent` and `parentToChild` are inverses of each other.
4. A broken-up unit has no assignment of its own (`assignmentsStore.ts:463`, and the `parentAssignments` issue in `assignmentIntegrity.ts`).
5. Every block of a broken-up unit has an entry, which may be unassigned (`assignmentsStore.ts:928`, "the server refuses a unit saved with only some of its blocks").
6. Every assigned district number is between 1 and `num_districts`. This rule spans `mapStore` and `assignmentsStore`.
7. Breaking or healing a unit moves no population between districts (`touchedZones.ts:10`).

Nothing checks these rules as a set. `findAssignmentIssues` checks rule 4 and part of rule 5 at load and before save. PR #792 added that check after maps turned up that saved a unit both whole and as blocks. Rules 1 to 3 hold by convention across six actions that each rebuild the collections by hand.

Each of those actions mixes the state change with side effects. `healParentsIfAllChildrenInSameZone` (`assignmentsStore.ts:556`) calls `mapRef.setFeatureState` and `GeometryWorker.removeGeometries` inside the loop that edits the maps. That is the main obstacle to verifying them. It is also why `healParents.test.ts`, `paintAfterHeal.test.ts` and `blockViewSession.test.ts` each build a fake map.

### Contracts

The frontend has three kinds of contract.

Wire types. `utils/api/apiHandlers/types.ts` is hand-written against the backend's Pydantic models. The `run-api-contract-audit` skill diffs field names, and issue #756 proposes generating the types from OpenAPI.

Twins. Four pieces of logic exist once in TypeScript and once in Python, and the two copies must agree.

| Frontend | Backend | What must agree |
|---|---|---|
| `hashAssignments` | `assignments_count_and_hash` | The canonical string and its SHA-256 |
| `sanitizeCommunityName` | `sanitize_community_name` | The Unicode cleaning and the length cap |
| `findLabelConflict`, `aliasesWithin` | `check_zone_labels_for_plan` | The uniqueness and range rules for labels |
| `checkIfSameZone` and heal | `_heal_or_fill` | When a broken-up unit becomes whole again |

Preconditions stated in comments. Some pure helpers are correct only for some inputs and say so in prose. `swapsToDropLastRows` needs "a full panel order". `findLabelConflict` needs a label that is "already cleaned". `getBreakTarget` needs features "already filtered the way picking a unit is". The types do not carry any of these.

## Where LemmaScript fits

### Tier 1, existing pure functions

These functions have no store access and no `await`, and they already have tests.

| Function | What to prove |
|---|---|
| `normalizeZoneOrder` (`zoneLabels.ts:129`) | The result is a permutation of 1..n. Applying it twice changes nothing. |
| `moveZoneInOrder` (`:159`) | The result is a permutation of the input. |
| `renumberingForOrder` (`:96`) | For a permutation input, the mapping extended by identity is a bijection on 1..n. |
| `swapsToDropLastRows` (`:175`) | Given a full order, the result is its own inverse, and it maps the kept rows numbered above `count` onto the dropped rows numbered within it. The "full panel order" comment becomes a `requires`. |
| `colorsInZoneOrder` (`:152`) | Every index is in range. For a permutation order, the result is a permutation of the colors. |
| `checkIfSameZone` | The returned district is the district of every block that has an entry. |
| `formatAssignmentsFromDocument` (`formatAssignments.ts:58`) | For rows with unique `geo_id`, the output satisfies rules 1 to 3. |
| `getBreakTarget`, `touchedZones` | Both are small. `touchedZones` needs its `mark` closure inlined first. |

The label functions (`uniqueZoneLabel`, `aliasesForCount`, `renumberedAliases`) are worth proving, because their `for (n = 2; ; n++)` and `while` loops terminate only by a counting argument. They depend on `toLowerCase`, `trimEnd` and code-point slicing, so leave them until the spike shows how LemmaScript models strings.

### Tier 2, the plan-state core

This target is the reason to adopt the tool. Extract a pure module, for example `utils/map/planState.ts`, that holds the state changes. Each store action calls it and then performs the side effects from what it returns.

| Extracted function | From | Returns |
|---|---|---|
| `fromRows`, `toRows` | `formatAssignments.ts`, already pure | Plan state, assignment rows |
| `applyPaint(state, painted)` | `ingestAccumulatedAssignments` (`:672`) | New state, and the parents to check for heal |
| `healParents(state, parentIds)` | `healParentsIfAllChildrenInSameZone` (`:556`) | New state, and the healed units with their blocks |
| `applyShatter(state, edges)` | The callers of `setShatterState` (`mapStore.ts:1522`) | New state |
| `applyRepair(state, plan)` | `applyAssignmentRepair` (`:844`) | New state, and the removed blocks |
| `renumberZones(state, max, renumber)` | `removeAssignmentsForZonesAbove` (`:906`) | New state, and the units to clear on the map |

The theorems, in the order I would attempt them:

1. Load. The output of `fromRows` satisfies rules 1 to 3, and it satisfies rule 4 exactly when `findAssignmentIssues` reports no parent assignments. This connects the proofs' starting assumption to the check that already runs at load.
2. Heal and break move nothing. `touchedZones(s, healParents(s))` is empty, and so is the same expression for `applyShatter`. This is rule 7.
3. Repair works. After `applyRepair`, `findAssignmentIssues` reports no parent assignments, and no missing blocks for the parents it had block lists for.
4. Renumber keeps every unit. Given a bijection on 1..n and `max = n`, no entry is dropped and each unit ends in its renumbered district.
5. Every function preserves rules 1 to 5.
6. Round trip. `fromRows(toRows(s))` equals `s` when the rules hold.

The mousemove paint path (`mutateZoneAssignments`) stays out of scope. It writes feature-state synchronously by design and only buffers into `accumulatedAssignments`. The extraction touches the code that runs at gesture end.

The extraction pays for itself without LemmaScript. It lets tests cover the state rules without a fake map, and it gives the community store a module to share.

### Tier 3, decisions inside async code

`fetchDocument` chooses between seven outcomes from about seven inputs. The outcomes are an offline local copy, an error, a public remote document, a remote fetch, a conflict, a merge where the server wins, and a merge where the local copy wins. Moving that choice into a sync `decideLoad` function that returns a tagged union would let LemmaScript prove three things: an explicit remote fetch never returns the local copy, equal timestamps never produce a conflict, and `hasLocalEdits` equals `clientLastUpdated !== updated_at`. Do this only if the first two tiers go well. A table-driven unit test gets most of the same value.

### Where it does not fit

| Area | Why not | Use instead |
|---|---|---|
| Wire types (`types.ts` against Pydantic) | LemmaScript sees one side. An `extern` contract on a response is an assumption, and nothing checks it. | OpenAPI codegen, issue #756 |
| `hashAssignments`, `sanitizeCommunityName` | The model has no async WebCrypto, Unicode normalization or `\p{Cf}`. The Python half is outside any proof. | One shared file of inputs and expected outputs that both `bun test` and `pytest` read. I found tests on each side and no shared fixture. |
| `editUrl.ts` (`shortenUUID`, `expandUUID`) | Regex, `btoa`, `atob` | A round-trip test over random UUIDs |
| `numbers.ts`, the EvalPanel math, `demographyService.ts` | Floats, `Intl`, `toFixed`, arquero tables | The existing unit tests |
| `putUpdateAssignmentsAndVerify`, `serializeMapSaves`, `idleSaveTimer`, `idb.ts` | `await`, timers, Dexie transactions | The existing tests. The "superseded" decision is three booleans, and a truth-table test covers every case. |
| Undo history (zundo, ADR 0048), `temporalDiff` | It depends on middleware order and on reference equality of replaced Maps, and the model has neither. | The existing tests |
| `mapRenderSubs.ts`, `mapEvents.ts` | They are all side effects. | Playwright |

`safeNextPath` is a possible small extra. It guards against open redirects, its property is short to state, and LemmaScript has a similar published case (`validateRedirectUrl` in rallly). Its one regex would need rewriting as a character loop.

## Phases

Phase 0 is a spike of about a day. On a scratch branch, install Dafny and `lemmascript` locally, then verify `normalizeZoneOrder` and `moveZoneInOrder`. Neither Dafny nor `lsc` is installed on this machine today. Record these answers:

- which constructs needed rewriting, and whether the existing tests still pass afterwards;
- whether `lsc` resolves the `@constants/...` path aliases from `tsconfig.json`;
- whether `lsc` runs under Bun, since the repo rule is Bun-only and `lsc` ships as a Node CLI on npm;
- how long a check takes, and how readable the `.dfy` diff is in review;
- whether prettier and eslint leave the `//@` lines where they are.

Continue if both functions verify, the rewrites stay readable, and a check takes under about a minute. Otherwise stop. The seven rules are still useful as plain test cases.

Phase 1 is the extraction. One refactor PR adds `planState.ts` with behaviour unchanged, covered by the existing store tests. This PR contains no LemmaScript.

Phase 2 is the proofs. Annotate Tier 1 and the Phase 1 module, and land the theorems one PR at a time in the order above. Proofs go under `app/proofs/` (the `proof-dir` setting in `lemmascript.json`), so `src/` gains only comments.

Phase 3 is CI and docs. Add a job that runs `lsc check` and then fails if any `.dfy.gen` changed. Run it only when `planState.ts`, the Tier 1 files or `app/proofs/**` change. Pin the Dafny and LemmaScript versions, and pin LemmaScript's reusable workflow to a commit if we use it. Keep the job advisory until it has stayed quiet for a few weeks. Add it to the `run-quality-gate` skill and record the decision as an ADR.

Phase 4 is optional: `decideLoad`, the community store, the label functions and `safeNextPath`.

I have no estimate for Phase 2 until the spike runs. The size of the job is about seven rules over six functions, against collab-todo's 16 conjuncts over 28 actions.

## Spike results

### Spike 1, the toolchain and two zone-order helpers

Both Phase 0 functions verify. `bun run verify` in `app/` checks every file listed in `app/LemmaScript-files.txt` and reports 8 Dafny checks with 0 errors.

What is proven, for every input:

- `normalizeZoneOrder` returns only numbers in 1..`numDistricts`, returns none of them twice, and returns every one of them.
- `normalizeZoneOrder` returns an order unchanged when that order already lists each of 1..`numDistricts` once. Its own output is such an order, so applying it twice changes nothing.
- `moveZoneInOrder` returns the same districts it was given, each as many times as before.
- `moveZoneInOrder` puts `zone` at the index `target` had, when both are in the order.

Answers to the Phase 0 questions:

| Question | Answer |
|---|---|
| Which constructs needed rewriting | Two. `moveZoneInOrder` used `splice`, which `lsc` rejects, so it now builds the result from slices. `Number.isInteger` has no model, so `zoneLabels.ts` declares it with `//@ extern` and a body-less `declare function`. The proofs hold for any answer it gives. |
| Do the existing tests still pass | Yes. `bun run test` passes 290 of 290, the same count as `dev`. |
| Does `lsc` resolve the `@constants/...` aliases | An import through `@constants/map/zone` and the same import by relative path generate identical Dafny. In both, `NullableZone` comes out as an opaque type. That is unsound, not only imprecise. `if (z === null) return 1; return 2;` on a `NullableZone` generates `if false then 1 else 2`, and the false contract `\result !== 1` then verifies. A verified module must spell `number \| null` itself. Written inline, it is modelled correctly. |
| Does `lsc` run under Bun | Yes. `bunx lsc` runs it on Node through its shebang, and `bunx --bun lsc` runs it on Bun. Both verify. |
| How long does a check take | About 2.5 seconds for this file, generation included. |
| How readable is the `.dfy` diff | The generated half is a line-for-line copy of the function. The hand-written half is 46 added lines: 12 loop invariants and one predicate for `normalizeZoneOrder`, and 10 assertions for `moveZoneInOrder`. |
| Do prettier and eslint leave `//@` lines alone | Yes. Prettier reports the file clean and eslint reports nothing. `bun run build` passes with the `declare function` in place. |

Other things the spike found:

- A contract cannot wrap. The "already full" premise of `normalizeZoneOrder` is one 400-character `//@ ensures` line.
- `lsc regen` merged a contract change into the proof file once and conflicted once. The conflict came from a hand-written predicate that sat where `lsc` inserted a new function. `lsc` restored the proof file and wrote a `.dfy.merged` file to resolve by hand. Hand-written declarations now go at the end of the proof file.
- Dafny needed the multiset steps of the permutation proof spelled out one at a time. It did not find them from the two sequence equalities.
- `lsc` could not translate `touchedZones` as written. It rejects `new Set(map.values())`.
- `lsc check` stays green when a line is deleted from a verified function. With `seen.add(zone);` removed from `normalizeZoneOrder`, the function keeps repeats and four unit tests fail, and `lsc check` still reports 8 verified. It regenerates the `.dfy.gen` without the line, the line stays in the `.dfy`, and the additions-only rule accepts it there. `lsc regen` run in place of `lsc check` does remove it, and verification then fails as it should. A CI job has to fail when `lsc check` leaves the `.dfy.gen` changed, and that alone does not help if someone commits the new `.dfy.gen` without running `lsc regen`.
- The `lemmascript` dev dependency adds 141 entries to `bun.lock`. About 110 of them are the Anthropic, AWS and Google SDKs and what they depend on, about 72 MB against about 16 MB for `lsc` and `ts-morph`. They come through `lemmascript-claimcheck`, a hard dependency of `lemmascript`, and `bun run verify` never loads them. They now install in CI (`test-app.yml`) and in the build stage of the production image (`app/Dockerfile`, `bun install --include=dev`). They do not ship, because the final image uses Next's standalone output.
- Homebrew's Dafny 4.11.0 formula is marked deprecated because it needs .NET 8, with a disable date of 2027-11-10. CI should install Dafny from its release archive.

The Phase 0 test was that both functions verify, the rewrites stay readable, and a check takes under a minute. All three hold.

### Spike 2, the heal core

The state change of heal now lives in `utils/map/planState.ts` as `healParents`, and it verifies. `healParentsIfAllChildrenInSameZone` in the store builds its working copies as before, passes them to `healParents`, and then makes the `setFeatureState` and `GeometryWorker.removeGeometries` calls from the list of healed units it gets back. The same-zone check moved there too, as `sameZone`. `checkIfSameZone` keeps its signature and calls it.

`bun run verify` now checks both files. `planState.ts` reports 53 Dafny checks with 0 errors.

What is proven, for every plan that follows rules 1 to 5 and has no district numbered 0:

- The plan `healParents` returns follows rules 1 to 5 and has no district numbered 0. This is theorem 5 of the plan for heal.
- Every block the plan lists for a healed unit had an entry, and that entry was the district the unit now has. This is rule 7 for heal, for the blocks the plan lists.
- A healed unit is no longer broken up, and its blocks have no entry.
- No other entry changed, every unit that did not heal keeps its blocks, and no unit is newly broken up.
- Each healed unit was one of the ids asked for, and is returned with the blocks it had.
- `sameZone` answers "heal" only when every id that has an entry has the same one, and it returns that entry.

What the proof requires of the caller, as `//@ requires` lines:

- Rules 1 to 5. Rule 5 here says that every block the plan lists has an entry. It is needed for the second result above. On this branch `sameZone` skips a block with no entry, so the blocks `[missing, 1]` heal into district 1 and the claim is false for them. PR #907 makes a missing entry count as unassigned. After it lands, this precondition can go if the claim is reworded to read a missing entry as unassigned.
- No district numbered 0. `sameZone` returns `zone || null`, which turns district 0 into unassigned. This is the lower half of rule 6.

What the proof does not cover:

- Which units heal. It says what holds of a unit that healed, and does not say that every unit whose blocks agree does heal.
- A plan that breaks the rules going in, such as a loaded plan with a unit saved both whole and as blocks. Heal runs on it as before, and nothing here is proven about the result.
- Whether a unit's block list is complete. A plan that lists only some of a unit's blocks meets every `//@ requires` line. If the listed blocks share a district, heal makes the unit whole in that district, which moves the unlisted blocks' population there. The server's `_heal_or_fill` heals a unit only when every block in its graph is present. The load check fetches block lists only after its cheap local pass finds something, so such a plan usually loads unflagged.
- The store action around `healParents`: the copies it makes, the map and worker calls, and `set()`.
- That the caller stops using the plan it passed in. `healParents` edits the collections it is given and returns them, so at runtime the returned plan is the same object. `lsc` models the edits as a private copy. In the contract, `plan` means the plan as passed in, before the edits, and `===` between two Sets compares their members. Read as JavaScript, some of the `//@ ensures` lines contradict each other. Read as the model, they do not.
- The order of the healed list. `lsc` models a loop over a Set as a loop over its members in an unknown order.

What needed rewriting:

- `forEach` became `for..of`, as expected.
- The five collections are passed as one object, so that the function can return them.
- `sameZone` takes a Set only. For a parameter typed `Set<string> | string[]`, `lsc` generates Dafny that does not type-check.
- The store action dropped two Sets it filled and never read.

Behaviour is unchanged. `bun run test` passes 291 of 291: the 290 from before, with the store's heal tests untouched, and one new test of `healParents` that needs no fake map. The store makes the same copies as before and no new pass over the plan.

Other things this spike found:

- The contract is 8 `//@ requires` lines and 16 `//@ ensures` lines on a 20-line function. The rules appear twice, once for the plan going in and once for the plan coming out, because the annotation language has no way to name a condition.
- The proof is 147 hand-written lines of Dafny: 9 loop invariants, 7 definitions and 3 lemmas. One lemma timed out as a single query. It passes in 2 seconds when Dafny checks each part separately, which one attribute on that lemma asks for.
- `bun run verify` now takes about 11 seconds for both files, most of it on `healParents`. Dafny's limit is 30 seconds per function. The proofs also passed under 10 other solver seeds.
- `Map.get` on `Map<string, number | null>` came out with three cases (missing, null, a number), which is what the same-zone check needs. Spike 1 found that the `NullableZone` alias loses this.

### Spike 3, the load decision

`fetchDocument` now gathers its inputs, asks a sync `decideLoad` which copy to load, and runs a `switch` on the answer. `decideLoad` lives in `utils/api/apiHandlers/decideLoad.ts`. It takes the `source` argument, whether the id is public, the server copy's `updated_at` in milliseconds (or `null` when the metadata fetch failed), and four fields of the browser's copy (or `null` when there is none). It returns one of six outcomes: `error`, `local`, `public`, `remote`, `conflict` and `merge`. The plan counted seven because `merge` carries `hasLocalEdits`, which says whether the local document or the server's wins.

What is proven, for every input:

- An explicit remote fetch (`source === 'remote'`) never returns `local` or `merge`, the two outcomes that load the browser's assignments.
- Two copies with equal `updated_at` never produce `conflict`.
- In `local` and `merge`, `hasLocalEdits` equals `clientLastUpdated !== updated_at`.
- `conflict` and `merge` only happen when both copies exist, `local` only when the browser's copy exists, and `public` and `remote` only when the server's copy exists. `fetchDocument` relies on these for its non-null assertions.

These are five `//@ ensures` lines, and Dafny proves all of them from the function body. The lemma body is empty, so the proof file has no hand-written lines.

What is assumed or required:

- Nothing inside the module. It has no `//@ requires`, no `//@ extern` and no `//@ assume`.
- The proof stops at `decideLoad`'s inputs. `fetchDocument` still parses the dates, computes the milliseconds and acts on the outcome, and no proof covers that code.
- An `updated_at` that does not parse is `NaN` in JavaScript, and the model has no `NaN`. In JavaScript `NaN` differs from itself, so the decision is `conflict`, and `fetchDocument` then throws a `RangeError` from `toISOString`. `dev` throws the same error from its timestamp comparison.

What needed rewriting:

- `fetchDocument` compared the two timestamps as `toISOString()` strings. `decideLoad` compares them as `getTime()` numbers, because `Date` is outside the model. The two comparisons agree for every date that parses.
- `fetchDocument` was a chain of early returns. It is now one `switch` with six cases, and its commented-out `console.log` lines are gone.
- The `isPublic && remoteIsNewer` condition did not move into `decideLoad`. It could never be true, and PR #907 removes it from `dev`, so this file will conflict with that PR.

`lsc` modelled everything in the module as written: a string-literal union, two record types, a tagged union, and narrowing on `=== null` across early returns. Generation and checking take about 2.6 seconds for this file. `bun run verify` takes about 12 seconds for all three files, and `planState.ts` accounts for most of it.

Did the proofs add anything the table test did not? Not much, for a function this small. `decideLoad.test.ts` has 14 rows and covers every outcome. I broke the function two ways (dropping the `source !== 'remote'` guard, and flipping the timestamp comparison), and both the table test and `lsc check` failed each time. The proofs add two things. The claims hold for every input and not only the 14 listed. The contracts about which copies exist back the non-null assertions in `fetchDocument`, which the table test does not check.

Review found two bugs that the first 12 rows missed. Changing the conflict test from `!==` to `<` passed every test and still verified, because no contract says a merge needs equal timestamps and no row had a local copy newer than the server's. Moving the public check above the missing-server check passed every test, though the proof caught it. Two rows in each test file now cover both. No CI job runs the proofs yet, so the tests are the only guard a PR gets.

Neither the proofs nor the table test show that the rewrite kept `fetchDocument`'s behaviour, and `fetchDocument` had no test file. This spike adds `fetchDocument.test.ts`. Its 18 cases pin the whole returned value for each outcome, and they pass against `dev`'s `fetchDocument` as well as the rewritten one. I also ran a throwaway test of both versions over 5,952 combinations of inputs, including dates that do not parse and failed assignment fetches. Every result matched, and so did the number of assignment fetches. The throwaway test is not in the PR.

## Risks

- LemmaScript is a 0.6 tech preview, and one author wrote every commit on the first page of its history. Its own guide says to expect unsupported methods and generated Dafny that fails to typecheck. The exit cost is low because the annotations are comments.
- Every edit to a verified function needs `lsc regen` and sometimes a proof repair. A contributor without Dafny depends on CI or on an agent. Keeping the verified set small and slow to change limits this cost.
- A proof is only as good as its contract. Reviewers have to read the `requires` and `ensures` lines as carefully as code.
- A passing check does not show that the `.dfy` matches the TypeScript. A line deleted from a verified function stays in the `.dfy` as an addition, and the check stays green (see "Spike results"). Reviewers have to confirm that every line the `.dfy` adds is proof only (`invariant`, `assert`, `ghost`, `lemma`, `decreases` or a comment), and that a line removed from the `.dfy.gen` is also gone from the `.dfy`. A script that rejects any other addition inside a generated body would close this gap, and Phase 3 should add one.
- `lsc` 0.6.24 proves false contracts for a value typed with an alias of `number | null` (see "Spike results"). This is a soundness bug in the tool. The district assignments are typed `NullableZone`, so every Tier 2 function has to spell `number | null` itself, and a reviewer has to check that it does.
- The model differs from JavaScript in number range, equality and iteration order. None of the Tier 1 or Tier 2 targets depend on those three, which is part of why I chose them.
- Phase 1 edits `assignmentsStore.ts` near the paint path. The `map-rendering` skill requires painting to feel synchronous under mouse movement, so the extraction must not add copies or passes at gesture end on a 50,000-unit plan.

## Decisions needed

1. Whether to run the Phase 0 spike.
2. Whether the Phase 1 extraction is acceptable as a standalone refactor, whatever the spike says.
3. Whether the CI job starts advisory, as proposed, or required.
4. Whether `lemmascript` stays in `app/package.json`. The alternative is a small `package.json` and lockfile of its own that only the verify step installs, which keeps the SDKs out of CI and the image build.

## Noticed while reading

Each of these is a place where writing the contract forced a decision. PR #907 fixes the first three.

- `checkIfSameZone` ignores a block with no entry, so the blocks `[missing, 1]` heal their unit into district 1. `touchedZones` treats a missing entry as unassigned, and so does the server. One action breaks rule 5 and so reaches this case: `applyAssignmentRepair` deletes an unmatched block's entry and leaves the block listed under its unit.
- `fetchDocument.ts:116` tests `isPublic && remoteIsNewer` after the `isPublic` branch has returned at line 86, so that condition is never true.
- `mutateZoneAssignments` (`assignmentsStore.ts:477`) calls `zonesLastUpdated.set(prevAssignment, timestamp)` when `prevAssignment` is `false`. That adds a `false` key to a map keyed by district number. The one reader outside the stores looks up by district number, so the stray key is harmless.
- `swapsToDropLastRows` builds entries with `undefined` in them when its input is not a full order. Its one caller passes the output of `normalizeZoneOrder`, which is always full, so this is not a bug today. The comment states the requirement and the type does not.
