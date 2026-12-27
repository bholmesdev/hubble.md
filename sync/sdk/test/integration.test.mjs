import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import {
  DaemonOwner,
  FolderView,
  HubbleSync,
  ProtocolError,
} from "../dist/index.js";

const binary = fileURLToPath(
  new URL(
    `../../target/debug/hubble${process.platform === "win32" ? ".exe" : ""}`,
    import.meta.url,
  ),
);

async function endpoint(stateDir) {
  return process.platform === "win32"
    ? (await readFile(join(stateDir, "ss.pipe"), "utf8")).trim()
    : join(stateDir, "ss.sock");
}
const options = { timeout: 20000 };

test("the Hubble CLI, Desktop and SDK ship the same version", async () => {
  const version = async (path) =>
    JSON.parse(await readFile(new URL(path, import.meta.url), "utf8")).version;
  const desktop = await version("../../../apps/desktop/package.json");
  assert.equal(await version("../package.json"), desktop);
  assert.equal(
    execFileSync(binary, ["--version"], { encoding: "utf8" }).trim(),
    `hubble ${desktop}`,
  );
});

async function setup(t, owner) {
  const dir = await mkdtemp(join(tmpdir(), "ss-"));
  const stateDir = join(dir, "db");
  const path = join(dir, "notes");
  await mkdir(path);
  const start = () => HubbleSync.connect({ stateDir, binary, owner });
  const cli = (...args) =>
    JSON.parse(
      execFileSync(binary, ["--state", stateDir, ...args], {
        encoding: "utf8",
        stdio: "pipe",
      }),
    );
  const client = await start();
  const pid = (await client.status()).pid;
  t.after(async () => {
    client.close();
    try {
      process.kill(cli("daemon-status").pid);
    } catch {}
    await rm(dir, { force: true, recursive: true });
  });
  return { client, path, cli, pid, start, stateDir };
}

test(
  "two SDK clients and the CLI share a worker and receive the same rename",
  options,
  async (t) => {
    const { client, path, cli, start, stateDir, pid } = await setup(t);
    const second = await start();
    t.after(() => second.close());
    await writeFile(join(path, "draft.md"), "note");
    const [a, b] = await Promise.all([
      client.openFolder(path),
      second.openFolder(path),
    ]);
    assert.equal(a.id, b.id);
    assert.deepEqual(cli("daemon-status"), {
      pid,
      observers: 1,
      version: 1,
      schema: 2,
      release: (await client.status()).release,
    });
    if (process.platform === "win32") {
      assert.match(await endpoint(stateDir), /^\\\\\.\\pipe\\hubble-sync-/);
    } else {
      assert.equal((await stat(join(stateDir, "ss.sock"))).mode & 0o777, 0o600);
    }
    assert.throws(
      () =>
        execFileSync(binary, ["--state", stateDir, "daemon"], {
          stdio: "pipe",
          timeout: 1500,
        }),
      (e) => e.status === 1,
    );
    const stream = a.subscribe();
    const snapshot = (await stream.next()).value;
    const view = new FolderView(snapshot);
    const abort = new AbortController();
    const other = b.subscribe({ after: view.sequence, signal: abort.signal });
    assert.equal((await other.next()).value.type, "status");
    // Commit while the first subscriber is paused at its snapshot.
    await rename(join(path, "draft.md"), join(path, "final.md"));
    const batch = (await other.next()).value;
    assert.equal((await stream.next()).value.type, "status");
    assert.deepEqual((await stream.next()).value, batch);
    assert.equal(batch.sequence, 2);
    const [change] = view.apply(batch);
    assert.equal(change.previousPath, join(snapshot.folder.path, "draft.md"));
    assert.equal(change.path, join(snapshot.folder.path, "final.md"));
    const idle = other.next();
    abort.abort();
    assert.equal((await idle).done, true);
    second.close();
    await writeFile(join(path, "more"), "hello");
    cli("scan", path);
    assert.equal((await stream.next()).value.sequence, 3);
    await stream.return();
    assert.equal((await client.status()).pid, pid);
  },
);

test(
  "a daemon restart resumes from the last consumed batch",
  options,
  async (t) => {
    const { client, path, pid, start } = await setup(t);
    const folder = await client.openFolder(path);
    const stream = folder.subscribe({ after: 0 });
    assert.equal((await stream.next()).value.type, "status");
    const waiting = stream.next();
    process.kill(pid, "SIGKILL");
    await sleep(150);
    await writeFile(join(path, "offline.md"), "offline");
    const next = await start();
    t.after(() => next.close());
    assert.notEqual((await next.status()).pid, pid);
    assert.equal((await waiting).value.type, "status");
    const batch = (await stream.next()).value;
    assert.equal(batch.sequence, 1);
    assert.equal(batch.changes[0].node.name, "offline.md");
    await stream.return();
  },
);

test(
  "expired cursor replaces the view with a fresh snapshot; unknown Folder errors are terminal",
  options,
  async (t) => {
    const { client, path, cli } = await setup(t);
    const f = await client.openFolder(path);
    for (let i = 1; i <= 129; i++) {
      await writeFile(join(path, "file"), "a".repeat(i));
      await f.scan();
    }
    assert.equal((await f.events(0)).type, "resyncRequired");
    const stream = f.subscribe({ after: 0 });
    assert.equal((await stream.next()).value.type, "status");
    const snapshot = (await stream.next()).value;
    assert.equal(snapshot.type, "snapshot");
    assert.equal(snapshot.nodes[0].size, 129);
    assert.equal(snapshot.folder.sequence, 129);
    await stream.return();
    cli("forget", path);
    await assert.rejects(f.snapshot(), ProtocolError);
    assert.equal((await client.status()).observers, 0);
  },
);

test(
  "cancel while the daemon is offline and retry is pending",
  options,
  async (t) => {
    const { client, path, pid } = await setup(t);
    const f = await client.openFolder(path);
    const abort = new AbortController();
    const stream = f.subscribe({ signal: abort.signal, after: 0 });
    assert.equal((await stream.next()).value.type, "status");
    const waiting = stream.next();
    process.kill(pid, "SIGKILL");
    await sleep(250);
    abort.abort();
    assert.equal((await waiting).done, true);
  },
);

test("a whole tree changes atomically, even if children arrive before parents", () => {
  const dir = { id: "dir", parentId: null, name: "notes", kind: "directory" };
  const file = { id: "note", parentId: "dir", name: "old.md", kind: "file" };
  const view = new FolderView({
    folder: { path: "/root", sequence: 1 },
    nodes: [dir, file],
  });
  const [change] = view.apply({
    sequence: 2,
    changes: [
      { type: "renamed", node: { ...file, name: "new.md" } },
      { type: "renamed", node: { ...dir, name: "drafts" } },
    ],
  });
  assert.equal(change.previousPath, join("/root", "notes", "old.md"));
  assert.equal(change.path, join("/root", "drafts", "new.md"));
  assert.throws(() => view.apply({ sequence: 4, changes: [] }), /Refresh/);
});

test(
  "state directory permissions and protocol version are enforced",
  options,
  async (t) => {
    const { stateDir } = await setup(t);
    const { createConnection } = await import("node:net");
    const socket = createConnection(await endpoint(stateDir));
    socket.write(
      `${JSON.stringify({ version: 2, command: { op: "list" } })}\n`,
    );
    let text = "";
    for await (const data of socket) text += data;
    assert.match(JSON.parse(text).error, /unsupported protocol/);
    if (process.platform !== "win32") {
      const { chmod } = await import("node:fs/promises");
      await chmod(stateDir, 0o755);
      try {
        await assert.rejects(HubbleSync.connect({ stateDir }), ProtocolError);
      } finally {
        await chmod(stateDir, 0o700);
      }
    }
  },
);

test("rejects old releases, unversioned daemons and incompatible schemas before opening folders", async (t) => {
  const { createServer } = await import("node:net");
  const dir = await mkdtemp(join(tmpdir(), "ss-"));
  const responses = [
    {},
    { release: "0.0.1-alpha.2", schema: 1 },
    { release: "0.0.1-alpha.4", schema: 1 },
    { release: "0.0.1-alpha.5", schema: 2 },
    { release: "0.4.1", schema: 1 },
    { release: "0.4.1", schema: 2 },
  ];
  const server = createServer((socket) =>
    socket.once("data", () => {
      const info = { version: 1, ...responses.shift() };
      socket.end(`${JSON.stringify({ ...info, result: info })}\n`);
    }),
  );
  const pipe =
    process.platform === "win32"
      ? `\\\\.\\pipe\\hubble-sync-test-${process.pid}`
      : join(dir, "ss.sock");
  if (process.platform === "win32") await writeFile(join(dir, "ss.pipe"), pipe);
  await new Promise((resolve) => server.listen(pipe, resolve));
  t.after(async () => {
    server.close();
    await rm(dir, { recursive: true, force: true });
  });
  while (responses.length > 1) {
    await assert.rejects(
      HubbleSync.connect({ stateDir: dir, binary }),
      ProtocolError,
    );
  }
  const client = await HubbleSync.connect({ stateDir: dir });
  client.close();
});

async function waitForObservers(client, count) {
  for (let i = 0; i < 60; i++) {
    if ((await client.status()).observers === count) return;
    await sleep(100);
  }
  assert.equal((await client.status()).observers, count);
}

test(
  "temporary streams share one observer, retain identity and catch up after dormancy",
  options,
  async (t) => {
    const { client, path, start, pid } = await setup(t);
    const second = await start();
    t.after(() => second.close());
    await writeFile(join(path, "note.md"), "original");
    const f = await client.openFolder(path, { persistent: false });
    assert.equal((await client.status()).observers, 0);
    const a = f.subscribe();
    const snapshot = (await a.next()).value;
    assert.equal(snapshot.type, "snapshot");
    assert.equal((await client.status()).observers, 1);
    const other = await second.openFolder(path, { persistent: false });
    assert.equal(other.id, f.id);
    const b = other.subscribe();
    await b.next();
    await a.return();
    await sleep(1500);
    assert.equal((await client.status()).observers, 1);
    second.close();
    await waitForObservers(client, 0);
    await writeFile(join(path, "note.md"), "edited");
    await sleep(500);
    assert.equal(
      (await f.snapshot()).folder.sequence,
      snapshot.folder.sequence,
    );
    process.kill(pid, "SIGKILL");
    await sleep(150);
    const restarted = await start();
    t.after(() => restarted.close());
    assert.equal((await restarted.status()).observers, 0);
    const restored = restarted.folder(f.id);
    const stream = restored.subscribe();
    const fresh = (await stream.next()).value;
    assert.equal(fresh.nodes[0].id, snapshot.nodes[0].id);
    assert.equal(fresh.nodes[0].size, 6);
    await stream.return();
    await waitForObservers(restarted, 0);
    await restored.scan();
    assert.equal((await restarted.status()).observers, 0);
  },
);

test("persistent registration wins in either order", options, async (t) => {
  const { client, path } = await setup(t);
  const f = await client.openFolder(path, { persistent: false });
  const stream = f.subscribe();
  await stream.next();
  assert.equal((await client.openFolder(path)).id, f.id);
  await stream.return();
  await client.openFolder(path, { persistent: false });
  await sleep(1500);
  assert.equal((await client.status()).observers, 1);
  assert.equal((await client.listFolders())[0].persistent, true);
});

test(
  "a crashed process releases its stream and later replay includes dormant edits",
  options,
  async (t) => {
    const { client, path, stateDir } = await setup(t);
    const f = await client.openFolder(path, { persistent: false });
    const child = spawn(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
   import {HubbleSync} from "./dist/index.js";
   const c=await HubbleSync.connect({stateDir:process.argv[1]});
   for await (const update of c.folder(process.argv[2]).subscribe()) console.log(update.type);
 `,
        stateDir,
        f.id,
      ],
      { cwd: new URL("../", import.meta.url) },
    );
    t.after(() => {
      if (!child.killed) child.kill();
    });
    await new Promise((resolve, reject) => {
      child.stdout.once("data", resolve);
      child.once("error", reject);
      child.once("exit", () =>
        reject(new Error("subscriber exited before its snapshot")),
      );
    });
    assert.equal((await client.status()).observers, 1);
    child.kill("SIGKILL");
    await waitForObservers(client, 0);
    await writeFile(join(path, "dormant.md"), "offline");
    const abort = new AbortController();
    const stream = f.subscribe({ after: 0, signal: abort.signal });
    assert.equal((await stream.next()).value.type, "status");
    assert.equal(
      (await stream.next()).value.changes[0].node.name,
      "dormant.md",
    );
    abort.abort();
    await waitForObservers(client, 0);
  },
);

test(
  "CLI and SDK select the same state before and after the rename",
  options,
  async (t) => {
    const home = await mkdtemp(join(tmpdir(), "hubble-home-"));
    t.after(() => rm(home, { recursive: true, force: true }));
    const env = { ...process.env, HOME: home, USERPROFILE: home };
    delete env.SIMPLE_SYNC_STATE;
    delete env.HUBBLE_SYNC_STATE;
    const current = join(home, ".hubble-sync");
    const legacy = join(home, ".simple-sync");
    const root = join(home, "notes");
    await mkdir(root);
    const cli = (...args) =>
      JSON.parse(execFileSync(binary, args, { env, encoding: "utf8" }));
    const sdk = () =>
      JSON.parse(
        execFileSync(
          process.execPath,
          [
            "--input-type=module",
            "-e",
            `
    import { HubbleSync } from "./dist/index.js";
    const client = await HubbleSync.connect({binary:process.argv[1]});
    const {pid} = await client.status();
    try {
      console.log(JSON.stringify([client.stateDir,await client.listFolders()]));
    } finally {
      client.close();
      process.kill(pid);
    }
  `,
            binary,
          ],
          { cwd: new URL("../", import.meta.url), env, encoding: "utf8" },
        ),
      );
    await mkdir(legacy, { recursive: true, mode: 0o700 });
    const folder = cli("add", root);
    const [chosen, folders] = sdk();
    assert.equal(chosen, legacy);
    assert.equal(folders[0].id, folder.id);
    await mkdir(current, { recursive: true, mode: 0o700 });
    assert.deepEqual(cli("list"), []);
    assert.deepEqual(sdk(), [current, []]);
    env.SIMPLE_SYNC_STATE = legacy;
    env.HUBBLE_SYNC_STATE = join(home, "custom");
    assert.deepEqual(cli("list"), []);
    assert.deepEqual(sdk(), [env.HUBBLE_SYNC_STATE, []]);
  },
);

async function waitForExit(pid) {
  for (let i = 0; i < 80; i++) {
    try {
      process.kill(pid, 0);
    } catch (error) {
      if (error.code === "ESRCH") return;
      throw error;
    }
    await sleep(100);
  }
  assert.fail("Daemon did not exit after the idle timeout");
}

test(
  "idle exit preserves the cache and a retained handle can resubscribe",
  options,
  async (t) => {
    const previous = process.env.HUBBLE_SYNC_IDLE_TIMEOUT_SECS;
    process.env.HUBBLE_SYNC_IDLE_TIMEOUT_SECS = "1";
    t.after(() => {
      if (previous === undefined)
        delete process.env.HUBBLE_SYNC_IDLE_TIMEOUT_SECS;
      else process.env.HUBBLE_SYNC_IDLE_TIMEOUT_SECS = previous;
    });
    const { client, path, pid, stateDir, cli } = await setup(t);
    const note = join(path, "note.md");
    await writeFile(note, "original");
    const folder = await client.openFolder(path, { persistent: false });
    const stream = folder.subscribe();
    const original = (await stream.next()).value;
    await sleep(1300);
    assert.equal(cli("daemon-status").pid, pid);
    await stream.return();
    await waitForObservers(client, 0);

    // Reconnect within the grace period and reset the deadline.
    await sleep(650);
    assert.equal(cli("daemon-status").pid, pid);
    await sleep(650);
    assert.equal(cli("daemon-status").pid, pid);
    await waitForExit(pid);
    await assert.rejects(
      stat(
        join(stateDir, process.platform === "win32" ? "ss.pipe" : "ss.sock"),
      ),
      { code: "ENOENT" },
    );

    await writeFile(note, "new");
    const resumed = folder.subscribe({ reconnect: false });
    const fresh = (await resumed.next()).value;
    assert.equal(fresh.nodes[0].id, original.nodes[0].id);
    assert.equal(fresh.nodes[0].size, 3);
    const restarted = cli("daemon-status").pid;
    assert.notEqual(restarted, pid);
    await client.openFolder(path);
    await resumed.return();
    await sleep(1500);
    assert.equal(cli("daemon-status").pid, restarted);
    cli("forget", folder.id);
    await waitForExit(restarted);
  },
);

test(
  "release waits for the owned daemon to exit after the workspace closes",
  options,
  async (t) => {
    const owner = new DaemonOwner();
    const { client, path, pid, start } = await setup(t, owner);
    const folder = await client.openFolder(path, { persistent: false });
    const stream = folder.subscribe();
    await stream.next();
    client.close();
    await owner.release();
    assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
    await assert.rejects(start(), /owner has been released/);
  },
);

test(
  "release preserves another app's stream until it disconnects",
  options,
  async (t) => {
    const owner = new DaemonOwner();
    const { client, path, pid, stateDir } = await setup(t, owner);
    const other = await HubbleSync.connect({ stateDir });
    t.after(() => other.close());
    const folder = await other.openFolder(path, { persistent: false });
    const stream = folder.subscribe({ reconnect: false });
    await stream.next();
    client.close();
    await owner.release();
    assert.equal((await other.status()).pid, pid);
    await writeFile(join(path, "still-here.md"), "ok");
    while ((await stream.next()).value.type !== "batch") {}
    await stream.return();
    await waitForExit(pid);
  },
);

test(
  "release leaves persistent folders and external daemons running",
  options,
  async (t) => {
    const owner = new DaemonOwner();
    const { client, path, stateDir, cli, pid } = await setup(t, owner);
    const guest = new DaemonOwner();
    const second = await HubbleSync.connect({ stateDir, owner: guest, binary });
    second.close();
    assert.equal(guest.release(), undefined);
    await client.openFolder(path);
    client.close();
    await owner.release();
    assert.equal(cli("daemon-status").pid, pid);
  },
);
