# Observing a changing Folder

A watcher hint adds paths to a pending set. Starting work takes that set as its scope and clears it for the next batch. Hints during a scan survive the commit. The model uses both paths together for a full sweep and a singleton for a targeted edit.

A targeted observation starts from the committed index and replaces only the hinted value. It may publish a content revision only if the path was already occupied and its native identity survives. The observer rechecks the sample before commit. Missing objects, changed identities, interrupted reads and conflicting observations discard the candidate and request a full sweep. Only full sweeps can infer changes to the tree structure.

The watcher can lose every notification. A separate fair timer requests a full sweep even under a stream of targeted hints. Further hints cannot shrink a pending sweep. The model abstracts away time, batch size and scan cost.

In Rust a patch can include several files. The scanner checks each ancestor and leaf against the index with no-follow opens, then reopens the paths to verify the whole batch. SQLite reads only these chains and commits the changed rows and replay batch under the same generation guard used by sweeps. The two-path model checks the rule for a single edited path with an unrelated neighbor. Rust tests exercise nested paths and multi-file commits. The model does not prove the implementation or the filesystem identity heuristic.

## Checks

[Observation.tla](Observation.tla) uses two paths, two native objects and two possible revisions of one object. The environment can replace the entire tree between any two observer steps. Both reading orders are possible. Unlike the [identity model](identity.md), this model has a finite state space with cycles and no step limit.

| Property | What TLC checks |
| --- | --- |
| IndexValid | Committed paths never alias one native object. Two hard links to the same object within one Folder abort the scan. Links outside the Folder do not affect uniqueness inside it. |
| CompleteBatch | Only a completed validation can change the index. Interruptions leave it intact. |
| ProtectRoot | Missing and unrelated roots cannot change the index. An observed identity mismatch blocks automatic resumption. |
| KeepHints | A hint received mid-scan stays pending through completion or interruption. |
| PatchSafety | Targeted commits preserve native identity and leave every path outside the scope unchanged. |
| Escalate | A targeted sample with an absent or replaced object cannot advance to validation. It must reset with a full sweep pending. |
| Convergence | After the environment settles, eventually the index agrees with disk and stays equal. |

The environment may declare itself settled at any point when the original root is accessible and the registration is unpaused. From that point, it stops mutations, interruptions and root changes. Watcher hints can still arrive. The observer cannot read this promise. Weak fairness of both the worker and the timer means continuously enabled work eventually runs. A stale scan already underway may finish before convergence. There is no deadline or progress guarantee under endless disruption.

## Two counterexamples

Run `./check --traces` to inspect both traces. The runner checks for these specific failures before running the ordinary passing configurations.

1. **No periodic scan** ([NoSweep.cfg](NoSweep.cfg)). One dropped notification can leave the worker idle forever with an outdated index. Eventual convergence fails even after all writes stop.
2. **A moving file disappears from the index** ([MovesOnly.cfg](MovesOnly.cfg)). A single file moves between two paths. The stronger claim that the index can never become empty fails even with two passes.

One possible read order for the second case is below.

| Step | File location | Observer |
| --- | --- | --- |
| 1 | a | Reads b as absent |
| 2 | b | Reads a as absent |
| 3 | b | Rechecks a as absent |
| 4 | a | Rechecks b as absent |
| 5 | a | Commits an empty sample |

No file was deleted. A later scan repairs the current view after the moves stop. That repair cannot retroactively restore an ID already retired or undo a deletion already sent elsewhere.

## Boundary with identity and synchronization

A completed scan is weaker than the atomic snapshot assumed by Identity. These checks cover two separate models. They do not establish identity continuity across torn scans. Treat disappearance in the observed index as a candidate deletion when designing the next stage. The evidence required to retire an ID or publish a deletion remains an open policy decision.

The model assumes each read and the root check at commit are atomic steps. It does not cover OS races between that check and SQLite commit, native key reuse, partial file reads, daemon restart, subscriber delivery or Vault operations.

## Observer lifetime

[Lifetime.tla](Lifetime.tla) models two subscribers sharing one cached Folder. A disconnected stream can remain attached until a heartbeat detects the loss. Under fair cleanup, a temporary Folder with no more subscribers eventually has zero workers. A persistent open pins the worker across restarts. Disconnects, cleanup and restart leave the cached revision intact. The model abstracts away scan duration, one-shot requests, explicit forget and transport timing.
