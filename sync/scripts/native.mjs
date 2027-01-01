import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, renameSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const run = (cmd, args) =>
  execFileSync(cmd, args, { cwd: root, stdio: "inherit" });

const platforms = {
  "darwin-arm64": "aarch64-apple-darwin",
  "darwin-x64": "x86_64-apple-darwin",
  "linux-arm64": "aarch64-unknown-linux-gnu",
  "linux-x64": "x86_64-unknown-linux-gnu",
  "win32-x64": "x86_64-pc-windows-msvc",
};

const target = resolve(root, process.env.CARGO_TARGET_DIR || "target");

function binaryName(platform = process.platform) {
  return platform === "win32" ? "hubble.exe" : "hubble";
}

function buildRelease(triple) {
  run("cargo", ["build", "--locked", "--release", "--target", triple]);
  const exe = triple.includes("windows") ? ".exe" : "";
  return resolve(target, triple, `release/hubble${exe}`);
}

// A Linux dev daemon can outlive Vite. Replacing its directory entry lets
// the running process keep its executable until it exits.
function install(source, output) {
  const next = `${output}.${process.pid}.tmp`;
  copyFileSync(source, next);
  renameSync(next, output);
}

export function buildDesktop(
  output,
  release,
  platform = process.platform,
  arch = process.arch,
) {
  mkdirSync(dirname(output), { recursive: true });
  if (!release) {
    run("cargo", ["build", "--locked"]);
    install(resolve(target, "debug", binaryName(platform)), output);
    return;
  }
  if (platform === "linux") {
    const triple = platforms[`linux-${arch}`];
    if (!triple)
      throw new Error(`Unsupported Hubble Sync Linux architecture: ${arch}`);
    install(buildRelease(triple), output);
    return;
  }
  if (platform === "win32") {
    const triple = platforms[`win32-${arch}`];
    if (!triple)
      throw new Error(`Unsupported Hubble Sync Windows architecture: ${arch}`);
    install(buildRelease(triple), output);
    return;
  }
  if (platform !== "darwin")
    throw new Error(`Unsupported Hubble Sync platform: ${platform}`);
  const slices = [platforms["darwin-arm64"], platforms["darwin-x64"]].map(
    buildRelease,
  );
  run("lipo", ["-create", ...slices, "-output", output]);
  run("codesign", ["--force", "--sign", "-", output]);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  buildDesktop(resolve(process.argv[2]), process.argv.includes("--release"));
}
