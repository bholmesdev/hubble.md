import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, writeFile, rename, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { SimpleSync, FolderView, ProtocolError } from "../dist/index.js";

const binary = fileURLToPath(
  new URL("../../target/debug/simple-sync", import.meta.url),
);
const options = { timeout: 20000 };

async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), "ss-"));
  const stateDir = join(dir, "db");
  const path = join(dir, "notes");
  await mkdir(path);
  const start = () => SimpleSync.connect({ stateDir, binary });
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
      schema: 1,
      release: (await client.status()).release,
    });
    assert.equal((await stat(join(stateDir, "ss.sock"))).mode & 0o777, 0o600);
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
    // Commit before the first subscriber has opened its stream.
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
  assert.equal(change.previousPath, "/root/notes/old.md");
  assert.equal(change.path, "/root/drafts/new.md");
  assert.throws(() => view.apply({ sequence: 4, changes: [] }), /Refresh/);
});

test(
  "state directory permissions and protocol version are enforced",
  options,
  async (t) => {
    const { stateDir } = await setup(t);
    const { createConnection } = await import("node:net");
    const socket = createConnection(join(stateDir, "ss.sock"));
    socket.write(
      JSON.stringify({ version: 2, command: { op: "list" } }) + "\n",
    );
    let text = "";
    for await (const data of socket) text += data;
    assert.match(JSON.parse(text).error, /unsupported protocol/);
    const { chmod } = await import("node:fs/promises");
    await chmod(stateDir, 0o755);
    try {
      await assert.rejects(SimpleSync.connect({ stateDir }), ProtocolError);
    } finally {
      await chmod(stateDir, 0o700);
    }
  },
);

test("rejects old releases, unversioned daemons and incompatible schemas before opening folders", async (t) => {
  const { createServer } = await import("node:net");
  const dir = await mkdtemp(join(tmpdir(), "ss-"));
  const responses = [
    {},
    { release: "0.0.1-alpha.2", schema: 1 },
    { release: "0.0.1-alpha.3", schema: 2 },
    { release: "0.0.1-alpha.10", schema: 1 },
  ];
  const server = createServer((socket) =>
    socket.once("data", () => {
      const info = { version: 1, ...responses.shift() };
      socket.end(JSON.stringify({ ...info, result: info }) + "\n");
    }),
  );
  await new Promise((resolve) => server.listen(join(dir, "ss.sock"), resolve));
  t.after(async () => {
    server.close();
    await rm(dir, { recursive: true, force: true });
  });
  for (let i = 0; i < 3; i++) {
    await assert.rejects(
      SimpleSync.connect({ stateDir: dir, binary }),
      ProtocolError,
    );
  }
  const client = await SimpleSync.connect({ stateDir: dir });
  client.close();
});
