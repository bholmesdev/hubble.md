# Hubble Sync

Observe local folders from a terminal or an application. The Rust CLI keeps a SQLite index outside the working tree and emits replayable JSON batches for changes it observes. The shared daemon runs one observer per active Folder for multiple CLI and [TypeScript SDK](sdk/README.md) clients. This release covers **local observation only**. Vaults, encryption and network transfer are outside this milestone.

## Install the Hubble CLI

Desktop bundles the `hubble` executable on macOS, Linux, and Windows x64. To run it without Desktop, download the archive for your platform from [Hubble releases](https://github.com/bholmesdev/hubble.md/releases), extract it, and place `hubble` on your PATH.

| Platform | Archive |
| --- | --- |
| macOS, Apple silicon and Intel | `hubble-darwin-universal.tar.gz` |
| Linux, glibc x64 | `hubble-linux-x64.tar.gz` |
| Linux, glibc arm64 | `hubble-linux-arm64.tar.gz` |

Run `hubble --version` to check the installation. For a Node or Electron integration, use the [TypeScript SDK](sdk/README.md) to connect to a running daemon or pass the path to the executable.

## Build from source

Run the commands below from `sync/`. The CLI needs only Rust and a C compiler. Building the TypeScript SDK and connecting to a running daemon require no Rust toolchain. The SDK integration tests compile the daemon and require Rust and a C compiler. For standalone SDK development, use Node 22+ and npm in `sdk/`. In a pnpm checkout, use `pnpm --filter @hubble-sync/client test` instead of replacing the workspace dependencies with `npm ci`.

## Upgrading and releasing

Update shell commands from `hubble-sync` to `hubble`. The state directory, `HUBBLE_SYNC_STATE`, and `ss.sock` stay the same. The CLI and SDK still recognize `SIMPLE_SYNC_STATE` and an existing `~/.simple-sync` when no newer location is set. Stop any old alpha daemon before connecting the current SDK. Unix protocol v1 still uses `ss.sock`. Windows writes the per-user named pipe in `ss.pipe`.

Run `pnpm release:desktop` from the repository root to release Hubble. The [release workflow](../.github/workflows/desktop-release.yml) publishes the CLI from each packaged app alongside Desktop under the same `desktop-v*` tag. Desktop, the Rust crate and the SDK share a version. IPC and SQLite schema versions remain independent.

## Try it

Build on macOS, Linux, or Windows x64 with a recent stable Rust toolchain and a C compiler for bundled SQLite. Tested on macOS with Rust 1.93. SQLite state defaults to `~/.hubble-sync` (`%USERPROFILE%\.hubble-sync` on Windows). Set `HUBBLE_SYNC_STATE` or pass `--state` to choose a private directory outside all watched Folders.

```sh
cargo build --release --locked
export PATH="$PWD/target/release:$PATH"
demo=$(mktemp -d)
export HUBBLE_SYNC_STATE="$demo/state"
mkdir "$demo/notes"
printf 'hello\n' > "$demo/notes/draft.md"
hubble add "$demo/notes"
hubble snapshot "$demo/notes"
mv "$demo/notes/draft.md" "$demo/notes/published.md"
hubble scan "$demo/notes"
hubble events "$demo/notes" --after 1
hubble watch "$demo/notes"
```

The rename preserves the node ID. The last command prints status and follows new changes until Ctrl-C. Edit the file in another terminal to see a batch. No network account or editor plugin is required.

## Share observers between apps

An SDK-launched daemon exits after 60 idle seconds. An SDK owner can release the idle daemon sooner when its app quits. A manually launched daemon stays running by default. Set `HUBBLE_SYNC_IDLE_TIMEOUT_SECS` before launch to override either default (1–86400 seconds, or 0 to disable). Each request, including `daemon-status`, resets the timer. Active requests, subscriptions and persistent observers prevent shutdown. Idle exit removes the local endpoint and retains the index.

Run `hubble daemon` in a dedicated terminal. Use the same state directory across terminals. Run `hubble daemon-status` to check its PID, protocol version and observer count. The daemon restarts persistent observers at startup. Temporary SDK subscriptions share an observer until the last disconnect. Dormant folders keep their SQLite index and replay history. The next subscription rescans the folder. CLI `add` and older registrations are persistent. Use Ctrl-C in its terminal to stop it. An app may also launch the binary in the background as described in the [SDK guide](sdk/README.md). For a detached daemon use SIGTERM with the PID from daemon-status. A new instance replaces a leftover socket after acquiring the process lock.

On Unix the state directory must be owned by the current user and private (0700). The socket is local to this Unix account. On Windows the daemon restricts the state directory and named pipe to the current user and rejects remote pipe clients. The directory owner may be Administrators when the DACL grants only the current user. Any process with access to the local endpoint can use the entire API, including forgetting a registration. Do not expose it to untrusted web content.

## Commands

Use the registered path or Folder ID from `list`. Prefer IDs when the directory is unavailable.

| Command | Behavior |
| --- | --- |
| `daemon [--interval 60]` | Run one shared service per state directory. Set the periodic scan interval in seconds. |
| `daemon-status` | Report the running process and worker count. |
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

- The observer batches notifications for 250 ms of quiet, up to two seconds. For up to 64 distinct in-place file edits it validates the indexed ancestors and file identities, hashes those files and rechecks them before committing one batch. An SQLite index on parent ID and name supports targeted lookups. The first open of an existing database builds this index once.
- Startup, explicit scans, periodic sweeps (60 seconds by default), creates, moves, atomic replacements, deletes, errors and ambiguous or oversized hints use full reconciliation. Targeted edits never postpone a periodic sweep. Full scans reuse unchanged file digests based on native identity, size, modification and change timestamps. Large files are hashed incrementally. Timestamp or native ID reuse can fool this heuristic.
- On macOS the observer indexes cloud-only regular files by metadata, with a null digest. The scanning thread disables automatic downloads. When a file becomes local the next observation hashes it, even if its size and timestamps stayed the same. A directory whose children cannot be enumerated leaves the last good index intact. Opening a file in another app may still download it.
- The Unix adapter skips symlinks and special entries. The Windows scanner supports local NTFS folders, uses volume and file IDs, skips junctions and symlinks, and treats locked entries as incomplete. Windows ARM64, non-NTFS volumes, network shares, and cloud placeholders are unsupported; Hubble Desktop falls back to native watching there. A scan stops if two paths inside one Folder refer to the same file, a subtree is unreadable, or a name is not UTF-8. The SQLite index includes plaintext filenames and digests. Keep the state directory private.
- A deletion needs two agreeing observations. This reduces false deletions without guaranteeing an atomic view of a changing disk. A missed rename with no native continuity can still appear as a delete and create.
- When started without a daemon, `watch` runs a standalone observer for its lifetime. Start the daemon before subscribers to share observers. The daemon sets the interval for attached watches. Concurrent scans use generation checks.

## Verification

```sh
cargo test --locked
./check --rust
(cd sdk && npm ci && npm test)
```

The second command requires Java 21, curl and shasum. It downloads the pinned TLA+ tools 1.8.0 jar, verifies its checksum and caches it outside the checkout. Set `TLA_JAR` to use an existing jar. Run `./check` for models alone or `./check --traces` to inspect the two expected counterexamples.

- [Identity](spec/identity.md) covers IDs and tree structure. [Examples.tla](spec/Examples.tla) generates before/after cases for the actual Rust resolver.
- [Observation](spec/observation.md) covers scans, concurrent changes, lost notifications and eventual convergence.
- [Publication and registry](spec/publication.md) cover deletion evidence, atomic replay, stale workers and overlapping roots.
- [Subscriptions](spec/Subscriptions.tla) checks independent readers, gap-free replay and eventual catch-up after reconnection. See [IPC v1](spec/ipc.md) for the wire format.
