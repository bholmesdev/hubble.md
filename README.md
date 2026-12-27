# Simple Sync

Observe local folders from a terminal or an application. The Rust CLI keeps a SQLite index outside the working tree and emits replayable JSON batches for changes it observes. Run one foreground watcher per Folder. This first milestone covers **local observation only**. There is no Vault, network transfer, encryption, desktop UI or installed background service yet.

## Try it

Build on macOS or Linux with a recent stable Rust toolchain and a C compiler for bundled SQLite. Tested on macOS with Rust 1.93. SQLite state defaults to `~/.simple-sync`. Set `SIMPLE_SYNC_STATE` or pass `--state` to choose a private directory outside all watched Folders.

```sh
cargo build --release --locked
export PATH="$PWD/target/release:$PATH"
demo=$(mktemp -d)
export SIMPLE_SYNC_STATE="$demo/state"
mkdir "$demo/notes"
printf 'hello\n' > "$demo/notes/draft.md"
simple-sync add "$demo/notes"
simple-sync snapshot "$demo/notes"
mv "$demo/notes/draft.md" "$demo/notes/published.md"
simple-sync scan "$demo/notes"
simple-sync events "$demo/notes" --after 1
simple-sync watch "$demo/notes"
```

The rename preserves the node ID. The last command prints status and follows new changes until Ctrl-C. Edit the file in another terminal to see a batch. No network account or editor plugin is required.

## Commands

Use the registered path or Folder ID from `list`. Prefer IDs when the directory is unavailable.

| Command | Behavior |
| --- | --- |
| `add PATH` | Register an existing directory and scan. Reopening the same canonical root reuses its registration. Overlapping roots have independent indexes. |
| `list` | Show registration IDs, paths, latest status and sequences. |
| `scan FOLDER` | Reconcile once. Inspect the returned status. Failed reads preserve the previous index. |
| `snapshot FOLDER` | Read the last committed tree and sequence together, without scanning. |
| `events FOLDER --after N` | Return committed changes after N, or report that a new snapshot is required. |
| `watch FOLDER [--after N] [--interval 60]` | Scan on startup, coalesce native notifications, and scan periodically even with no hints. Interval is in seconds. |
| `resume FOLDER` | Explicitly release a mismatch pause after the original directory returns. |
| `forget FOLDER` | Remove this registration, its index and replay history. Working files remain untouched. |

### Subscribing from an app

1. Read `snapshot`. Index the nodes by `id`. A null `parentId` means the registered root.
2. Start `watch --after N` with the snapshot's `folder.sequence`. Read one JSON object per line. Diagnostics go to stderr.
3. Apply each batch atomically, then checkpoint its sequence. A `deleted` change removes an ID. All other changes carry the complete replacement node. A move or rename can include a simultaneous content edit. Derive paths from parent IDs, including after a directory move.
4. Resume from the last applied sequence after disconnect. A `status` message alone never advances the subscriber cursor. If the last 128 batches no longer cover the cursor, `watch` emits `resyncRequired` and exits. Fetch another snapshot and subscribe again.

A missing root reports `unavailable`. An unrelated root at the same path reports `mismatch` and stays paused. Restore the original and use `resume`, or deliberately forget and register the replacement as a new Folder. Relocation is unsupported. An interrupted scan can report `incomplete` and retry later. Snapshot data can be stale in these states.

## Limits

- The observer scans the entire tree on each coalesced wakeup. Unchanged file digests are reused based on native identity, size, modification and change timestamps. Large files are hashed incrementally. Timestamp or native ID reuse can fool this heuristic.
- The Unix adapter skips symlinks and special entries. A hard-linked regular file, unreadable subtree or non-UTF-8 name stops that scan. The SQLite index includes plaintext filenames and digests. Keep the state directory private.
- A deletion needs two agreeing observations. This reduces false deletions without guaranteeing an atomic view of a changing disk. A missed rename with no native continuity can still appear as a delete and create.
- Each `watch` process owns its watcher. Concurrent scans use generation checks. There is no shared IPC daemon yet.

## Verification

```sh
cargo test --locked
./check --rust
```

The second command requires Java 21, curl and shasum. It downloads the pinned TLA+ tools 1.8.0 jar, verifies its checksum and caches it outside the checkout. Set `TLA_JAR` to use an existing jar. Run `./check` for models alone or `./check --traces` to inspect the two expected counterexamples.

- [Identity](spec/identity.md) covers IDs and tree structure. [Examples.tla](spec/Examples.tla) generates before/after cases for the actual Rust resolver.
- [Observation](spec/observation.md) covers scans, concurrent changes, lost notifications and eventual convergence.
- [Publication and registry](spec/publication.md) cover deletion evidence, atomic replay, stale workers and overlapping roots.
