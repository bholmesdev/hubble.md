# Can a stale Cloud Sync delete hide a newer edit?

Both devices last synced revision 1. A has one edit to push, and B has already deleted its local copy. The model tracks only the server revision and the status of B's delete. Since B makes one delete attempt, its expected revision stays at 1 throughout.

- `BQueuesDelete` queues B's delete if its snapshot still shows revision 1.
- `APushesEdit` changes the server revision to 2 while the note is live.
- `ServerHandlesDelete` applies the pending delete. With the revision check enabled, it rejects the delete if the server is already at revision 2.

The invariant `DeleteOnlyItsExpectedRevision` says that if the delete was applied, the server revision must match the revision B acted on. In the model, a prime marks a value after the action, so `serverRevision' = 2` sets the next revision to 2.

## Run both configurations

Use Java 11 or later and an absolute path to [`tla2tools.jar`](https://github.com/tlaplus/tlaplus/releases/tag/v1.7.4). From this directory, run each command separately. The first run is expected to exit with status 12.

```sh
java -jar /path/to/tla2tools.jar -metadir "$(mktemp -d)" -config unchecked.cfg CloudSyncDelete.tla
java -jar /path/to/tla2tools.jar -metadir "$(mktemp -d)" -config checked.cfg CloudSyncDelete.tla
```

Both configurations check the same invariant. Deadlock checking is disabled because a finished attempt can have no actions left to take.

## Read the counterexample

With `unchecked.cfg`, TLC printed `Error: Invariant DeleteOnlyItsExpectedRevision is violated.` It then listed the action and variable values at each step.

| State | Action | Server revision | Delete status |
| --- | --- | --- | --- |
| 1 | Initial state | 1 | Not sent |
| 2 | B reads revision 1 and queues the delete | 1 | Pending |
| 3 | A pushes revision 2 | 2 | Pending |
| 4 | Server handles B's delete | 2 | Applied |

With `checked.cfg`, the server compares the expected revision with the current revision as part of handling the delete. State 4 becomes a rejection and revision 2 stays live. A delete against an unchanged revision 1 still applies. TLC exits with status 0 and prints:

```text
Model checking completed. No error has been found.
…
6 states generated, 6 distinct states found, 0 states left on queue.
```

TLC finds the race because B's snapshot read and the server's handling of the delete are separate actions.
