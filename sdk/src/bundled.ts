import { accessSync, constants } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { HubbleSync as Client, type ConnectOptions } from "./index.js";

export * from "./index.js";

const require = createRequire(import.meta.url);

/** Resolve the installed executable without launching a daemon. */
export function binaryPath(): string {
  const pkg = require("../package.json");
  const name = `@hubble-sync/${process.platform}-${process.arch}`;
  let root = dirname(require.resolve("../package.json"));
  if (
    pkg.bundledTargets &&
    !pkg.bundledTargets.includes(`${process.platform}-${process.arch}`)
  )
    throw new Error("This package only includes a macOS daemon");
  if (!pkg.os && !pkg.bundledTargets) {
    if (!pkg.optionalDependencies?.[name])
      throw new Error(
        `No bundled Hubble Sync executable for ${process.platform}-${process.arch}`,
      );
    let manifest: string;
    try {
      manifest = require.resolve(`${name}/package.json`);
    } catch (cause) {
      throw new Error(
        `Missing ${name}@${pkg.version}. Install with optional dependencies or pass a binary path to HubbleSync.connect().`,
        { cause },
      );
    }
    if (require(manifest).version !== pkg.version)
      throw new Error(
        `Expected ${name}@${pkg.version}. Reinstall hubble-sync.`,
      );
    root = dirname(manifest);
  }
  // Electron can read the manifest in ASAR, but spawn needs a real path.
  const executable = join(root, "bin", "hubble-sync");
  const path = process.versions.electron
    ? executable.replace("/app.asar/", "/app.asar.unpacked/")
    : executable;
  try {
    accessSync(path, constants.X_OK);
  } catch (cause) {
    throw new Error(
      `Cannot execute ${path}. Check permissions and Electron asarUnpack settings.`,
      { cause },
    );
  }
  return path;
}

export type HubbleSync = Client;
export const HubbleSync = {
  connect(options: ConnectOptions = {}): Promise<Client> {
    return Client.connect({ ...options, binary: options.binary ?? binaryPath });
  },
};
