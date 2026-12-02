# Cloud Sync models

[CloudSync.tla](CloudSync.tla) models the CLI's per-path rules for Markdown notes and binary assets. Two devices can start with a shared file or an empty path. Each can save one distinct version, delete its local copy, and sync repeatedly. A device can edit before it starts a sync pass, which captures the offline-edit case. A pass scans the disk, reads the remote snapshot, applies a decision, and saves its checkpoint. Each is a separate action so TLC can put another edit, delete, or sync pass in between.

The rules in `Plan` follow the [Markdown and asset branches](../../../packages/sync/src/sync.ts:103) of the sync engine. `Apply` represents the effects on disk and the [Convex push and soft-delete mutations](../../../packages/sync-backend/convex/sync.ts:107). `LoseCheckpoint` represents an interruption after the file operation succeeded and before the new last-synced hash was saved.

[AssetCleanup.tla](AssetCleanup.tla) models a separate server workflow. Two notes can reference one blob. The cleaner marks an orphan, waits for the grace period, and rechecks references before deleting it. See the [mark and sweep mutations](../../../packages/sync-backend/convex/sync.ts:292).

## What TLC checked

| Config | Rule | Result |
| --- | --- | --- |
| `markdown.cfg` | If the snapshot shows divergent edits, keep the remote version at the original path and save a local conflict copy. | Pass |
| `markdown.cfg`, `assets.cfg` | If a device observes a remote tombstone and has edited a tracked file, the device pushes its edit and revives the file. | Pass |
| `cleanup.cfg` | Cleanup only sweeps an asset with zero current references. | Pass |

TLC explored 46,826 distinct Markdown states, 44,082 asset states, and 20 cleanup states.

### Candidate rules that current behavior violates

| Property | What TLC found |
| --- | --- |
| `PushDoesNotOverwriteUnseenEdit` | Both devices read the same server version before either pushes. The second push overwrites the first without creating a conflict copy. |
| `DeleteDoesNotHideUnseenEdit` | An edit lands after the deleting device reads the server. The server applies the stale delete anyway. |
| `SyncDoesNotDiscardEditAfterScan` | A device scans its unchanged local file, the user saves, and the sync pass overwrites that save with a remote edit. |
| `PulledEditDoesNotReviveDeletedFile` | A device writes a remote edit to disk but loses its checkpoint. After a remote delete, the device mistakes the downloaded version for a local edit and revives the note. |
| `UntrackedFileSurvivesTombstone` | If a fresh local file uses a tombstoned path and the device has no checkpoint for that path, the tombstone wins and the local file is removed. |
| `ObservedDivergenceKeepsBoth` with the asset config | Divergent binary assets pull the cloud version over the local version. Markdown saves a conflict copy in this case. |
| `ReferencedAssetIsAvailable` with the cleanup model | An edit can restore a reference after the grace period and sweep, leaving a note that points at a missing blob. |

I replayed the save-after-scan and lost-checkpoint cases against the TypeScript sync engine with real temporary files and an in-memory Convex stand-in. Both reproduced. The same setup confirmed that a tracked offline edit revives a remotely deleted note after reconnect.

## Run the models

Use Java 11 or later and an absolute path to [`tla2tools.jar`](https://github.com/tlaplus/tlaplus/releases/tag/v1.7.4). From this directory, run:

```sh
TLC_JAR=/path/to/tla2tools.jar
scratch=$(mktemp -d)

java -jar "$TLC_JAR" -metadir "$scratch/markdown" -config markdown.cfg CloudSync.tla
java -jar "$TLC_JAR" -metadir "$scratch/assets" -config assets.cfg CloudSync.tla
java -jar "$TLC_JAR" -metadir "$scratch/cleanup" -config cleanup.cfg AssetCleanup.tla
```

For a counterexample, append one candidate property from the table to the matching config in a temporary file. Run each candidate on its own so TLC prints its trace.

```sh
cp markdown.cfg "$scratch/race.cfg"
printf '\nPROPERTY PulledEditDoesNotReviveDeletedFile\n' >> "$scratch/race.cfg"
java -jar "$TLC_JAR" -metadir "$scratch/race" -config "$scratch/race.cfg" CloudSync.tla
```

Use `assets.cfg` for the binary divergence example. For `ReferencedAssetIsAvailable`, append `INVARIANT ReferencedAssetIsAvailable` to a copy of `cleanup.cfg` and run `AssetCleanup.tla`.

## Model bounds

The file model has two devices, one path, one distinct local edit per device, and one active pass per device. The same path can be synced multiple times. Conflict copies are tracked as surviving contents rather than as separate paths that themselves sync. Hashes stand for contents. For assets, a download from a changed row can fail because the old blob was removed. The model combines asset transfer and application into one step and abstracts away upload IDs and failures during an individual write.

The cleanup model covers one blob with two possible references. The grace period is a state change rather than a wall clock. These models check safety within those bounds. Workspace-wide convergence, rename ordering across paths, conflict-copy filename collisions, watcher scheduling, and transport retry behavior are outside the state space. The [one-note stale-delete tutorial](../../tutorials/cloud-sync-tla/README.md) shows the proposed revision guard in isolation.
