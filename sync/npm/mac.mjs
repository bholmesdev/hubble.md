import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const run = (cmd, args) =>
  execFileSync(cmd, args, { cwd: root, stdio: "inherit" });

export function buildMac(output, universal) {
  if (process.platform !== "darwin") throw new Error("Build on macOS");
  mkdirSync(dirname(output), { recursive: true });
  const target = resolve(root, process.env.CARGO_TARGET_DIR || "target");
  if (!universal) {
    run("cargo", ["build", "--locked"]);
    copyFileSync(resolve(target, "debug/hubble-sync"), output);
    return;
  }
  const slices = ["aarch64-apple-darwin", "x86_64-apple-darwin"].map((arch) => {
    run("cargo", ["build", "--locked", "--release", "--target", arch]);
    return resolve(target, arch, "release/hubble-sync");
  });
  run("lipo", ["-create", ...slices, "-output", output]);
  run("codesign", ["--force", "--sign", "-", output]);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  buildMac(resolve(process.argv[2]), process.argv.includes("--universal"));
}
