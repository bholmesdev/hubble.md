# hubble-sync

Observe local folders from Node 22+ or the Electron main process. The package includes a native daemon for on-demand startup. It currently supports local observation only.

```ts
import { HubbleSync } from "hubble-sync";

const client = await HubbleSync.connect();
const folder = await client.openFolder("/Users/me/Notes", { persistent: false });
const stop = new AbortController();

try {
  for await (const update of folder.subscribe({ signal: stop.signal })) {
    console.log(update.type, update.folder.id);
  }
} finally {
  client.close();
}
```

The example keeps the SQLite cache after the last subscriber leaves and stops background observation. Omit the option to register a persistent Folder. Existing persistent registrations take precedence.

Call `stop.abort()` when the workspace closes. A subscription yields a snapshot, then batches and status updates. Keep one client per app and close it when all workspaces are done. Apply editor-specific filters in the consuming app.

## Which daemon runs?

Installation starts nothing. Each `connect()` first contacts `ss.sock` inside the state directory, chosen in order from `stateDir`, `HUBBLE_SYNC_STATE`, and `~/.hubble-sync`. An existing legacy state directory or environment override is still honored on upgrade. The directory holds the index, registrations, lock and socket. Keep it private to your account.

- A compatible running daemon wins, even across package versions. No executable lookup is needed. An incompatible protocol or permission failure surfaces as an error.
- On a missing or refused socket, the client starts the installed package's binary detached. The daemon lock handles simultaneous launches. A standalone installation on PATH is left alone. Use `HubbleSync.connect({ binary: "/trusted/path/to/hubble-sync" })` to select a different fallback. Use `binaryPath()` to inspect the bundled path.
- Closing the app leaves the shared daemon running. A subscription retries a lost connection. Call `connect()` again to trigger startup if the daemon stopped.
- To require an independently managed daemon, use `@hubble-sync/client` without a binary option.

## Build and test from a Hubble Sync checkout

Use matching Rust and Node host architectures on macOS or glibc Linux (arm64 or x64). Install a C compiler for SQLite. From `sync/` in a standalone checkout run

```sh
npm --prefix sdk ci
node npm/pack.mjs
node --test npm/pack.test.mjs
```

The local archive is self-contained and specific to the build host. For example, on Apple Silicon run this in the consuming app

```sh
pnpm add --offline /path/to/hubble.md/sync/target/npm/local/darwin-arm64/hubble-sync-0.0.1-alpha.5.tgz
```

For registry distribution, each host also produces a platform package and an identical portable JS package under `target/npm/registry/`. Build on every supported host and distribute the four `@hubble-sync/<platform>-<arch>` packages before the main package. The main package pins them as optional dependencies. Keep optional dependencies enabled for automatic startup. No install script or runtime download is required. The build does not publish anything.

## Electron packaging

Install as a production dependency, keep `hubble-sync` external to the main process JS bundle and include its resolved dependencies in the app. When using pnpm, ensure the packager copies the actual modules behind the symlinks. For electron-builder include this in the build configuration

```json
{
  "asarUnpack": [
    "**/node_modules/hubble-sync/bin/hubble-sync",
    "**/node_modules/@hubble-sync/*/bin/hubble-sync"
  ]
}
```

The SDK reads the package manifest in `app.asar` and launches the corresponding file in `app.asar.unpacked`. Verify the signed app contains an executable for its target architecture. For a startup smoke test use a fresh private `stateDir` so a daemon already running on the build machine cannot mask packaging failures.

For a standalone universal macOS archive, install both macOS Rust targets with `rustup target add aarch64-apple-darwin x86_64-apple-darwin`, then run `node npm/pack.mjs --universal-mac`. The private archive in `target/npm/local/darwin-universal` includes both daemon architectures. The JS client can still connect to an existing daemon on other systems.

The SDK checks protocol 1, index schema 2 and daemon release 0.0.1-alpha.4 or newer within the 0.0.1 alpha series on every successful response. Stop older daemons before starting a new client. The daemon recognizes the original unversioned index and refuses newer schemas.
