import { execFileSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

process.chdir(fileURLToPath(new URL("../", import.meta.url)));
const platforms = {
  "darwin-arm64": "aarch64-apple-darwin",
  "darwin-x64": "x86_64-apple-darwin",
  "linux-arm64": "aarch64-unknown-linux-gnu",
  "linux-x64": "x86_64-unknown-linux-gnu",
};
const target = `${process.platform}-${process.arch}`;
const triple = platforms[target];
const host = execFileSync("rustc", ["-vV"], { encoding: "utf8" });
if (!triple || !host.includes(`host: ${triple}\n`))
  throw new Error(
    "Build on a supported host with matching Rust and Node architectures",
  );

const sdk = JSON.parse(readFileSync("sdk/package.json", "utf8"));
const { version, engines } = sdk;
const run = (cmd, args) => execFileSync(cmd, args, { stdio: "inherit" });
run("npm", ["--prefix", "sdk", "run", "build"]);
run("cargo", ["build", "--locked", "--release", "--target", triple]);
const binary = resolve(
  process.env.CARGO_TARGET_DIR || "target",
  triple,
  "release/simple-sync",
);
if (
  execFileSync(binary, ["--version"], { encoding: "utf8" }).trim() !==
  `simple-sync ${version}`
)
  throw new Error("Rust and SDK versions must match");

const native = {
  os: [process.platform],
  cpu: [process.arch],
  ...(process.platform === "linux" && { libc: ["glibc"] }),
};
const main = {
  name: "simple-sync",
  description:
    "Simple Sync folder subscriptions with an on-demand native daemon",
  type: "module",
  engines,
  types: "./dist/bundled.d.ts",
  exports: {
    ".": { types: "./dist/bundled.d.ts", import: "./dist/bundled.js" },
  },
};
const optionalDependencies = Object.fromEntries(
  Object.keys(platforms).map((key) => [`@simple-sync/${key}`, version]),
);

function pack(channel, pkg, executable = binary) {
  const out = resolve("target/npm", channel);
  mkdirSync(out, { recursive: true });
  const stage = mkdtempSync(join(out, "stage-"));
  try {
    writeFileSync(
      join(stage, "package.json"),
      JSON.stringify({ ...pkg, version }, null, 2),
    );
    if (pkg.os || pkg.bundledTargets) {
      mkdirSync(join(stage, "bin"));
      const dest = join(stage, "bin/simple-sync");
      copyFileSync(executable, dest);
      chmodSync(dest, 0o755);
    }
    if (pkg.name === main.name) {
      copyFileSync("npm/README.md", join(stage, "README.md"));
      mkdirSync(join(stage, "dist"));
      for (const mod of ["index", "view", "bundled"])
        for (const ext of ["js", "d.ts"]) {
          const file = `dist/${mod}.${ext}`;
          copyFileSync(join("sdk", file), join(stage, file));
        }
    }
    execFileSync(
      "npm",
      ["pack", "--ignore-scripts", "--pack-destination", out],
      {
        cwd: stage,
        stdio: "inherit",
      },
    );
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

pack("registry", { name: `@simple-sync/${target}`, ...native });
pack("registry", { ...main, optionalDependencies });
pack(`local/${target}`, { ...main, ...native, private: true });

if (process.argv.includes("--universal-mac")) {
  if (process.platform !== "darwin") throw new Error("Build on macOS");
  const targets = ["darwin-arm64", "darwin-x64"];
  const slices = targets.map((key) => {
    const arch = platforms[key];
    run("cargo", ["build", "--locked", "--release", "--target", arch]);
    return resolve(
      process.env.CARGO_TARGET_DIR || "target",
      arch,
      "release/simple-sync",
    );
  });
  const universal = resolve("target/npm/simple-sync");
  run("lipo", ["-create", ...slices, "-output", universal]);
  run("codesign", ["--force", "--sign", "-", universal]);
  // Keep the JS import usable for cross-platform typechecks and external daemons.
  pack(
    "local/darwin-universal",
    { ...main, bundledTargets: targets, private: true },
    universal,
  );
}
