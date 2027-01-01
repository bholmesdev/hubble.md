# @hubble-sync/client

A TypeScript client for Hubble Sync's local daemon. Unix uses `ss.sock`; Windows reads the named pipe from `ss.pipe`. It runs in Node 22+ or the Electron main process. It has no runtime dependencies and does not bundle the Rust executable.

## Install from a checkout

You can build and package the SDK or connect to an existing daemon without installing Rust. The integration tests compile a real daemon and require stable Rust and a C compiler on macOS, Linux, or Windows x64.

From the monorepo root after `pnpm install`, run `pnpm --filter @hubble-sync/client build` to build the SDK or `pnpm --filter @hubble-sync/client test` to run integration tests.

For a standalone npm archive, run `cd sync/sdk && npm ci && npm pack` in a fresh checkout. In the consuming app, run `npm install /absolute/path/to/hubble-sync-client-<version>.tgz` (or use the app's package manager). This package is unpublished.

Install the [Hubble CLI](../README.md#install-the-hubble-cli) and run `hubble daemon`. To build it yourself, run `cargo build --release --locked` from `sync/`. Start `target/release/hubble daemon` separately or pass `binary` with an absolute path to a trusted executable. Connection always tries the existing daemon first. On a missing local endpoint, the optional fallback launches a detached instance. A lock handles racing launches. Incompatible versions and permission errors fail explicitly.

```ts
import { HubbleSync, FolderView } from "@hubble-sync/client";

const client = await HubbleSync.connect();
const folder = await client.openFolder("/Users/me/Notes");
const stop = new AbortController();
let view: FolderView | undefined;

try {
  for await (const update of folder.subscribe({ signal: stop.signal })) {
    switch (update.type) {
      case "snapshot":
        view = new FolderView(update);
        console.log(update.nodes.length, "indexed nodes");
        break;
      case "status":
        console.log(update.folder.status);
        break;
      case "batch":
        console.log(view!.apply(update));
        break;
    }
  }
} finally {
  client.close();
}
```

## Lifecycle

- To skip the idle grace period on app quit, share one `new DaemonOwner()` as the `owner` option across connections. Close your clients, then `await owner.release()` once at shutdown. This waits up to three seconds for helpers launched by that owner. Active requests, subscriptions and persistent observers still keep them alive.
- A daemon started with `binary` exits after 60 seconds without requests, subscriptions or persistent observers. The next request from a client with `binary` can launch it again, including through an existing Folder handle. A client without `binary` requires an externally managed daemon. Existing daemons keep their launch settings. Set `HUBBLE_SYNC_IDLE_TIMEOUT_SECS` before launch to change the timeout (1–86400 seconds, or 0 to disable).

- Share one client across windows. Use `client.listFolders()` and `client.folder(id)` to attach to a known registration. `openFolder(path)` registers the root persistently and requests a scan. Use `openFolder(path, { persistent: false })` for temporary observation. This prepares a cache without starting a worker. The first read from `subscribe()` starts observation and reconciles changes before delivering a snapshot or replay. Calling `snapshot()` alone reads the cached state, which can be stale or initially empty.
- Stop the stream by breaking the loop, aborting its signal or closing the client. The last disconnect stops a temporary observer after the socket closes and pending scans finish. Idle temporary streams check for disconnects every second. The daemon retains the Folder ID, index and replay history across restarts.
- `listFolders()` includes dormant caches. Its `persistent` flag distinguishes background observation from temporary observation. A default open or CLI `add` promotes a cache. Temporary opens never downgrade existing registrations, including those created before alpha.4. Use `forget` only to discard the cache and its history.
- Pass an AbortSignal per subscription. Call `stop.abort()` when closing a workspace. Calling `client.close()` cancels this client's streams without stopping the daemon or removing registrations.
- A new subscription yields a snapshot by default. Replace the entire local view on every snapshot. For an existing view, `subscribe({ after: savedSequence })` skips the initial snapshot. An expired cursor triggers automatic snapshot replacement.
- Process each batch atomically. Save `batch.sequence` after applying it. The Folder's advertised head may be ahead of the current batch. The iterator advances when you ask for the next item. Status messages can repeat after a reconnect.
- Subscriptions retry transport errors with backoff unless `reconnect: false`. They resume when the daemon is available again. Startup fallback applies only to `connect`. Requests such as `scan()` and `resume()` are never automatically replayed. Use `folder.events(after)` to inspect retained history directly.
- Use the same `stateDir` as the daemon. Defaults to `HUBBLE_SYNC_STATE` or `~/.hubble-sync`. Keep it private: Unix mode 0700 with a short path to fit socket limits, or a Windows directory restricted to the current user.

## Hubble integration

See [the main-process adapter](examples/hubble.ts) in the source checkout. Only pass user-granted roots. Keep the connection and binary path in the trusted main process. Forward filtered changes to the appropriate window and invalidate both sides of a move. One directory rename implies new paths for its descendants. Apply Hubble's Markdown and ignore rules, refresh the tree on snapshot resets, and handle unsaved editor buffers before reloading files.

A Hubble Sync Folder covers the full local tree. Editor filters affect what Hubble consumes. They do not limit what the daemon indexes. Unix account access is the current trust boundary. There are no application-specific capabilities yet.
