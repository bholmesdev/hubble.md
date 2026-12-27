# Folder identity

How do we recognize the same file after several unobserved writes, moves or replacements? The observer compares two complete trees. It can see the resulting tree even when it missed every intermediate operation.

## A case that needs two passes

Suppose the index assigns logical ID 2 to `a/a`. Before the next scan someone moves that file to `b` and saves a new file at `a/a`.

| Location | Previous native key | Current native key | Logical ID after observation |
| --- | --- | --- | --- |
| a/a | 2 | 4 | Fresh |
| b | — | 2 | 2 |

A path-first scan could give both files ID 2. Match surviving physical objects across the whole tree first. Then consider same-location replacements among the unmatched files. In the model, removing the guard `y.key ∉ Keys(disk)` in `Predecessor` lets TLC find this class of failure.

A slot means a surviving parent directory and a normalized filename. Renaming the parent preserves the slot. A new directory at the same path has a different identity.

## Laws checked by TLC

| Law | Predicate | Guarantee |
| --- | --- | --- |
| F01 | UniqueIds | Exactly one positive logical ID per indexed object, distinct among live objects. |
| F02–F06 | ValidTree | Unique slots, valid kinds, parent integrity, acyclic ancestry and root reachability. |
| F07–F10 | Continuity | A surviving native key keeps its ID through edits, moves, renames, swaps and ancestor moves. |
| F11 | CopyIsNew | Copying a surviving file into a previously empty slot allocates a fresh ID even with identical contents. |
| F12 | SlotContinuity | Different keys share a logical ID across observations exactly when an unmatched file replaces another unmatched file in its slot. |
| F13 | NoResurrection | An ID absent from the committed index cannot return after retirement. |
| F16 | Idempotence | Reobserving the same tree changes neither IDs nor the allocator. |
| F19, F36 | RootProtection | A missing or unrelated root cannot change the index. Once observed, a mismatch blocks automatic resumption. |

A confirmed deletion requires a committed observation of absence. A delete and recreation between scans at the same file slot look like an atomic save and preserve the ID. If a scan confirms absence in between, recreation gets a fresh ID.

**Provisional policy.** A changed name and changed native key receive a fresh ID even if the bytes match uniquely. Content alone cannot distinguish a move from a copy followed by deletion. Directory replacement never inherits by path. Root relocation and manual acceptance of an unrelated root are outside this model.

## Reading the model

- `disk` is the original tree, which can keep changing while inaccessible. `root` describes what currently occupies the registered path. `status` is the observer's last assessment.
- `base` is the last accepted local observation. `ids` maps its physical keys to logical IDs. `high` is a monotonic allocator. Fresh keys are ranked in numeric order so set enumeration order cannot influence assignment. These integers stand in for unique IDs.
- `Next` interleaves physical changes with observations. `Write` can keep or replace the native key. `Move` can change the parent, the name or both. `Observe` commits one complete scan. `RejectRoot` records unavailability or a mismatch while preserving the index.

## Verification boundary

The default configuration starts with one directory and a file inside it. TLC explores up to six transitions, three live objects besides the root, two names per directory and two abstract content values. Increase `MaxSteps` or `MaxLive` in the configuration to widen the search. One observation consumes one step.

These are bounded safety checks. A trusted native key denotes the same object throughout its lifetime and is never recycled in the model. Real inode reuse, missing identity evidence, hard links, symlinks, partial scans, root changes during a scan, crash recovery, watcher delivery and eventual convergence remain outside these checks. The model assumes atomic snapshots. It cannot infer intent or certify an OS adapter.
