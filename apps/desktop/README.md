# Desktop App

Desktop app for Hubble.md (TypeScript + Electron).

## Prerequisites

Install:

- [Node.js](https://nodejs.org/en/download)
- [pnpm](https://pnpm.io/installation)
- On macOS, install Xcode Command Line Tools with `xcode-select --install` and [stable Rust](https://rustup.rs/). Desktop development and integration tests compile Hubble Sync for your Mac. For `pnpm build:desktop` and packaging, install both targets with `rustup target add aarch64-apple-darwin x86_64-apple-darwin`.
- On Linux x64 and arm64, install [stable Rust](https://rustup.rs/) and a C compiler for bundled SQLite (for example, `build-essential` on Ubuntu). Use a glibc system.
- On Windows x64, install [stable Rust](https://rustup.rs/) and the MSVC C++ build tools. Desktop development and packaging compile Hubble Sync. Windows ARM64 keeps native file watching.

## Development

From repo root:

```sh
pnpm install
pnpm dev:desktop
```

For Chrome DevTools MCP access:

```sh
pnpm dev:desktop:debug
```

The debug command exposes the Electron renderer over Chrome DevTools Protocol at `http://127.0.0.1:${HUBBLE_DESKTOP_DEBUG_PORT:-9222}`.

## Workspace observation

On macOS, Linux, and Windows x64, the Electron main process shares one Hubble Sync subscription across the sidebar, active document and embeds in the workspace. Standalone files and files opened through directory aliases keep native file watchers. A directory watcher covers sidebar aliases because Sync skips symlinks. During incomplete scans Hubble uses native watching until the index recovers. If the daemon exits, Hubble switches to native watching until the workspace reopens. Hubble keeps sidebar filtering and edit-conflict handling. Hubble Sync indexes the full folder locally, including ignored files. On macOS, it records metadata for cloud-only files and waits for local content before hashing. Search and note previews skip cloud-only files even when Hubble Sync is unavailable. Explicitly opening a note can download it. The macOS build compiles a universal Node-API module with Apple Clang. It disables cloud downloads on the worker thread for each background text read, then restores the previous policy. Hubble uses `openFolder(root, { persistent: false })`. Closing or switching workspaces releases the subscription. The last disconnect stops background observation and keeps the SQLite index, stable IDs and replay history. The next subscription scans for offline changes before delivering a snapshot.

To ship a native-only release, set the GitHub Actions repository variable `HUBBLE_SYNC_DISABLED` to `1` before building. Remove it for the next enabled build. The same flag works locally at build time or when launching an enabled app. Fully quit Hubble before relaunching. A disabled build never contacts or starts the daemon. The packaged binary and existing indexes remain in place, and other clients can keep observing folders.

When Hubble starts the bundled daemon, it exits after 60 seconds without requests, subscriptions or persistent observers. Quitting Hubble skips that grace period for helpers it started. Hubble waits up to three seconds for them to exit. Active subscriptions and persistent folders keep the daemon running. Reopening a workspace starts it again if needed. A daemon already running keeps its own shutdown policy.

Explicit registrations and registrations created before alpha.4 remain persistent. The daemon cannot tell which app made an older registration. Use `hubble list` to check the `persistent` flag. A temporary subscription never turns off a persistent observer.

The SDK connects over `ss.sock` on Unix or the named pipe named in `ss.pipe` on Windows, under `HUBBLE_SYNC_STATE` (default `~/.hubble-sync`). Use a separate private state directory for testing. A missing daemon starts from the bundled binary. A running daemon must speak protocol 1 and report schema 2 and a stable Hubble version. Older alpha daemons can download cloud-only files on macOS. On incompatibility Hubble warns and uses native watching for the session. Stop or upgrade the old daemon and reopen the workspace to retry. Windows ARM64, non-NTFS volumes, network shares, and cloud placeholder files keep native watching.

Desktop bundles the [workspace SDK](../../sync/sdk/) into the Electron main process. Development builds compile a host daemon. Production builds use a universal macOS binary, a Linux binary for the package architecture, or a Windows x64 binary. Electron Builder puts the executable in the app’s `native/` resources directory outside ASAR. For Linux, build on the target architecture as CI does, or install the matching Rust target, C cross-compiler and linker before cross-compiling. Restart the dev build after changing Rust code. An already running compatible daemon continues serving its clients until stopped.

If another folder replaces the workspace, Hubble pauses updates and retains the index. Restore the original folder at the same path and choose **Resume watching**. A different folder cannot take over the registration.

## Build

From repo root:

```sh
pnpm build:desktop
pnpm bundle:desktop:mac    # macOS (.dmg, .zip)
pnpm bundle:desktop:win    # Windows (NSIS .exe installer)
pnpm bundle:desktop:linux  # Linux (.AppImage, .deb)
```

Each `bundle:desktop:*` command creates release artifacts under `apps/desktop/release/`.
Build a given platform's artifacts on that platform.

## Distribution

Production updates use GitHub Releases on `bholmesdev/hubble.md`, built by the
`Hubble Release` workflow when a `desktop-v*` tag is pushed. Artifacts per platform:

- **macOS** — `latest-mac.yml`, the `.zip`, the `.dmg`, and the universal `hubble` CLI archive
- **Windows** — the NSIS `.exe` installer
- **Linux** — the `.AppImage`, `.deb`, `.rpm`, and a `hubble` CLI archive per architecture

In-app auto-updates are currently macOS-only; Windows and Linux users update by
installing the latest release.

