import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const { version } = JSON.parse(readFileSync(join(root, "sdk/package.json")));
const target = `${process.platform}-${process.arch}`;
const archive = `simple-sync-${version}.tgz`;
const registry = join(root, "target/npm/registry");
const main = join(registry, archive);
const native = join(registry, `simple-sync-${target}-${version}.tgz`);
const local = join(root, "target/npm/local", target, archive);

function temp(t) {
  const dir = mkdtempSync("/tmp/ss-pack-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function install(t, ...packages) {
  const cwd = temp(t);
  writeFileSync(join(cwd, "package.json"), '{"private":true,"type":"module"}');
  execFileSync(
    "npm",
    [
      "install",
      "--offline",
      "--no-audit",
      "--no-fund",
      "--ignore-scripts",
      ...packages,
    ],
    { cwd },
  );
  writeFileSync(join(cwd, "app.mjs"), 'export * from "simple-sync";');
  writeFileSync(
    join(cwd, "check.mts"),
    `
    import { SimpleSync, type Update } from "simple-sync";
    const c: SimpleSync = await SimpleSync.connect();
    const events: AsyncGenerator<Update> = (await c.openFolder(".")).subscribe();
  `,
  );
  execFileSync(
    join(root, "sdk/node_modules/.bin/tsc"),
    [
      "--strict",
      "--skipLibCheck",
      "--noEmit",
      "--module",
      "NodeNext",
      "--target",
      "ES2022",
      "check.mts",
    ],
    { cwd, stdio: "inherit" },
  );
  return import(pathToFileURL(join(cwd, "app.mjs")));
}

test("packed clients share one daemon and receive real filesystem changes", async (t) => {
  const localApp = await install(t, local);
  const registryApp = await install(t, main, native);
  const thin = await install(t, main, "--omit=optional");
  const dir = temp(t);
  const stateDir = join(dir, "state");
  await assert.rejects(
    thin.SimpleSync.connect({ stateDir }),
    /optional dependencies/,
  );
  for (const app of [localApp, registryApp]) {
    assert.equal(
      execFileSync(app.binaryPath(), ["--version"], {
        encoding: "utf8",
      }).trim(),
      `simple-sync ${version}`,
    );
  }
  const client = await localApp.SimpleSync.connect({ stateDir });
  const { pid } = await client.status();
  try {
    for (const app of [registryApp, thin]) {
      const other = await app.SimpleSync.connect({ stateDir });
      assert.equal((await other.status()).pid, pid);
      other.close();
    }
    const path = join(dir, "folder");
    mkdirSync(path);
    const folder = await client.openFolder(path);
    const stream = folder.subscribe({ signal: AbortSignal.timeout(5000) });
    assert.equal((await stream.next()).value.type, "snapshot");
    writeFileSync(join(path, "day-4.md"), "hello");
    await folder.scan();
    let next;
    do {
      next = await stream.next();
    } while (next.value?.type === "status");
    assert.equal(next.value?.type, "batch");
    await stream.return();
  } finally {
    client.close();
    process.kill(pid);
  }
});

test("incompatible IPC fails before resolving a fallback binary", async (t) => {
  const app = await install(t, main, "--omit=optional");
  const stateDir = temp(t);
  const server = createServer((socket) =>
    socket.once("data", () => socket.end('{"version":999}\n')),
  );
  await new Promise((resolve) =>
    server.listen(join(stateDir, "ss.sock"), resolve),
  );
  try {
    await assert.rejects(
      app.SimpleSync.connect({ stateDir }),
      /Incompatible Simple Sync daemon/,
    );
  } finally {
    server.close();
  }
});
