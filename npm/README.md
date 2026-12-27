# simple-sync

Observe local folders from Node 22+ or the Electron main process. The package includes a native daemon for on-demand startup. It currently supports local observation only.

```ts
import { SimpleSync } from "simple-sync";

const client = await SimpleSync.connect();
const folder = await client.openFolder("/Users/me/Notes");
const stop = new AbortController();

try {
  for await (const update of folder.subscribe({ signal: stop.signal })) {
    console.log(update.type, update.folder.id);
  }
} finally {
  client.close();
}
```

Call `stop.abort()` when the workspace closes. A subscription yields a snapshot, then batches and status updates. Keep one client per app and close it when all workspaces are done. Apply editor-specific filters in the consuming app.

## Which daemon runs?

Installation starts nothing. Each `connect()` first contacts `ss.sock` inside the state directory, chosen in order from `stateDir`, `SIMPLE_SYNC_STATE`, and `~/.simple-sync`. The directory holds the index, registrations, lock and socket. Keep it private to your account.

- A compatible running daemon wins, even across package versions. No executable lookup is needed. An incompatible protocol or permission failure surfaces as an error.
- On a missing or refused socket, the client starts the installed package's binary detached. The daemon lock handles simultaneous launches. A standalone installation on PATH is left alone. Use `SimpleSync.connect({ binary: "/trusted/path/to/simple-sync" })` to select a different fallback. Use `binaryPath()` to inspect the bundled path.
- Closing the app leaves the shared daemon running. A subscription retries a lost connection. Call `connect()` again to trigger startup if the daemon stopped.
- To require an independently managed daemon, use `@simple-sync/client` without a binary option.

## Build and test from a Simple Sync checkout

Use matching Rust and Node host architectures on macOS or glibc Linux (arm64 or x64). Install a C compiler for SQLite. From the repository root run

```sh
npm --prefix sdk ci
node npm/pack.mjs
node --test npm/pack.test.mjs
```

The local archive is self-contained and specific to the build host. For example, on Apple Silicon run this in the consuming app

```sh
pnpm add --offline /path/to/simple-sync/target/npm/local/darwin-arm64/simple-sync-0.0.1-alpha.2.tgz
```

For registry distribution, each host also produces a platform package and an identical portable JS package under `target/npm/registry/`. Build on every supported host and distribute the four `@simple-sync/<platform>-<arch>` packages before the main package. The main package pins them as optional dependencies. Keep optional dependencies enabled for automatic startup. No install script or runtime download is required. The build does not publish anything.

## Electron packaging

Install as a production dependency, keep `simple-sync` external to the main process JS bundle and include its resolved dependencies in the app. When using pnpm, ensure the packager copies the actual modules behind the symlinks. For electron-builder include this in the build configuration

```json
{
  "asarUnpack": [
    "**/node_modules/simple-sync/bin/simple-sync",
    "**/node_modules/@simple-sync/*/bin/simple-sync"
  ]
}
```

The SDK reads the package manifest in `app.asar` and launches the corresponding file in `app.asar.unpacked`. Verify the signed app contains an executable for its target architecture. For a startup smoke test use a fresh private `stateDir` so a daemon already running on the build machine cannot mask packaging failures.
