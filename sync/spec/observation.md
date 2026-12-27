# Observing a changing Folder

A watcher notification marks the Folder dirty. A single observer reads paths into a temporary sample, checks that each native object occurs at most once, then rechecks each path. A disagreement or interrupted read discards the sample. A completed scan can replace the local index in one commit. Only a new scan consumes the dirty flag, so hints received during a scan survive the commit.

The watcher can lose every notification. A periodic scan can start even when the dirty flag is clear. The model abstracts away time, batch size and scan cost.

## Checks

[Observation.tla](Observation.tla) uses two paths, two native objects and two possible revisions of one object. The environment can replace the entire tree between any two observer steps. Both reading orders are possible. Unlike the [identity model](identity.md), this model has a finite state space with cycles and no step limit.

| Property | What TLC checks |
| --- | --- |
| IndexValid | Committed paths never alias one native object. Two hard links to the same object within one Folder abort the scan. Links outside the Folder do not affect uniqueness inside it. |
| CompleteBatch | Only a completed validation can change the index. Interruptions leave it intact. |
| ProtectRoot | Missing and unrelated roots cannot change the index. An observed identity mismatch blocks automatic resumption. |
| KeepHints | A hint received mid-scan stays pending through completion or interruption. |
| Convergence | After the environment settles, eventually the index agrees with disk and stays equal. |

The environment may declare itself settled at any point when the original root is accessible and the registration is unpaused. From that point, it stops mutations, interruptions and root changes. Watcher hints can still arrive. The observer cannot read this promise. Weak fairness of the worker means continuously enabled work eventually runs. A stale scan already underway may finish before convergence. There is no deadline or progress guarantee under endless disruption.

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
