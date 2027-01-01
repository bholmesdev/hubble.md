import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { HubbleSync } from "@hubble-sync/client";
import chokidar from "chokidar";
import { expect, it, onTestFinished, vi } from "vitest";
import { WorkspaceSession } from "./workspaceSession";

const syncTest = it.runIf(
	process.platform === "darwin" ||
		process.platform === "linux" ||
		(process.platform === "win32" && process.arch === "x64"),
);
const daemonName = process.platform === "win32" ? "hubble.exe" : "hubble";

async function setupDaemon() {
	const dir = await fs.mkdtemp(path.join(tmpdir(), "hubble-sync-"));
	const root = path.join(dir, "notes");
	const stateDir = path.join(dir, "state");
	await fs.mkdir(root);
	vi.stubEnv("HUBBLE_SYNC_STATE", stateDir);
	const notify = vi.fn();
	const session = new WorkspaceSession(notify);
	const client = await HubbleSync.connect({
		stateDir,
		binary: () => {
			const cwd = path.resolve(import.meta.dirname, "../../../sync");
			execFileSync("cargo", ["build", "--locked", "--target-dir", "target"], {
				cwd,
			});
			return path.join(cwd, "target/debug", daemonName);
		},
	});
	const { pid } = await client.status();
	let running = true;
	function stopDaemon() {
		if (running) process.kill(pid);
		running = false;
	}
	onTestFinished(async () => {
		session.close();
		client.close();
		stopDaemon();
		vi.unstubAllEnvs();
		await fs.rm(dir, { recursive: true, force: true });
	});
	return { root, notify, session, client, pid, stopDaemon };
}

syncTest(
	"native-only mode skips daemon discovery and still watches files",
	async () => {
		const dir = await fs.mkdtemp(path.join(tmpdir(), "hubble-native-"));
		const connect = vi.spyOn(HubbleSync, "connect");
		const notify = vi.fn();
		const session = new WorkspaceSession(notify);
		vi.stubEnv("HUBBLE_SYNC_DISABLED", "1");
		try {
			session.start(dir);
			const note = path.join(dir, "new.md");
			await fs.writeFile(note, "first");
			await vi.waitFor(
				() =>
					expect(notify).toHaveBeenCalledWith({ kind: "paths", paths: [note] }),
				{ timeout: 3000 },
			);
			expect(connect).not.toHaveBeenCalled();
			expect(notify).not.toHaveBeenCalledWith(
				expect.objectContaining({ kind: "warning" }),
			);
		} finally {
			session.close();
			connect.mockRestore();
			vi.unstubAllEnvs();
			await fs.rm(dir, { recursive: true, force: true });
		}
	},
);

syncTest(
	"reuses a compatible daemon and translates workspace changes to granted paths",
	async () => {
		const { root, notify, session, client, pid } = await setupDaemon();
		const old = path.join(root, "old.md");
		const next = path.join(root, "next.md");
		const ignore = path.join(root, ".gitignore");
		await fs.writeFile(old, "Hello");
		await fs.writeFile(ignore, "");
		const generation = session.start(root);
		await vi.waitFor(
			() => expect(notify).toHaveBeenCalledWith({ kind: "refresh" }),
			{ timeout: 5000 },
		);
		expect(await client.status()).toMatchObject({
			pid,
			observers: 1,
			schema: 2,
			version: 1,
		});
		const folder = client.folder((await client.listFolders())[0].id);
		const active = vi.fn();
		const embed = vi.fn();
		session.files.add("active", old, active);
		session.files.add("embed", old, embed);
		notify.mockClear();
		await fs.writeFile(old, "External edit");
		await folder.scan();
		await vi.waitFor(() => expect(active).toHaveBeenCalledOnce());
		expect(embed).toHaveBeenCalledOnce();
		expect(notify).not.toHaveBeenCalled();
		session.files.remove("embed");
		await fs.rename(old, next);
		await folder.scan();
		await vi.waitFor(() =>
			expect(notify).toHaveBeenCalledWith({
				kind: "paths",
				paths: [old, next],
			}),
		);
		expect(active).toHaveBeenCalledTimes(2);
		expect(embed).toHaveBeenCalledOnce();
		session.files.remove("active");
		await fs.writeFile(ignore, "*.md");
		await folder.scan();
		await vi.waitFor(() =>
			expect(notify).toHaveBeenCalledWith({ kind: "paths", paths: [ignore] }),
		);
		session.stop(generation);
		notify.mockClear();
		await vi.waitFor(
			async () => {
				expect(await client.status()).toMatchObject({ pid, observers: 0 });
			},
			{ timeout: 4000 },
		);
		const cached = await folder.snapshot();
		expect(cached.folder).toMatchObject({ id: folder.id, persistent: false });
		await fs.writeFile(old, "new");
		expect(notify).not.toHaveBeenCalled();
		const reopened = session.start(root);
		await vi.waitFor(() =>
			expect(notify).toHaveBeenCalledWith({ kind: "refresh" }),
		);
		expect((await client.listFolders()).map((f) => f.id)).toEqual([folder.id]);
		expect(
			(await folder.snapshot()).nodes.some((n) => n.name === "old.md"),
		).toBe(true);
		session.stop(reopened);
	},
	180000,
);

syncTest(
	"warns and keeps native watching when an older daemon owns the socket",
	async () => {
		const dir = await fs.mkdtemp(path.join(tmpdir(), "hubble-sync-"));
		const root = path.join(dir, "notes");
		await fs.mkdir(root);
		vi.stubEnv("HUBBLE_SYNC_STATE", dir);
		const requests: string[] = [];
		const server = createServer((socket) =>
			socket.once("data", (chunk) => {
				requests.push(JSON.parse(chunk.toString()).command.op);
				socket.end('{"version":1,"result":{"version":1,"observers":0}}\n');
			}),
		);
		const endpoint =
			process.platform === "win32"
				? `\\\\.\\pipe\\hubble-sync-test-${process.pid}`
				: path.join(dir, "ss.sock");
		if (process.platform === "win32")
			await fs.writeFile(path.join(dir, "ss.pipe"), endpoint);
		await new Promise<void>((resolve) => server.listen(endpoint, resolve));
		const notify = vi.fn();
		const session = new WorkspaceSession(notify);
		try {
			session.start(root);
			await vi.waitFor(() =>
				expect(notify).toHaveBeenCalledWith({
					kind: "warning",
					reason: "fallback",
				}),
			);
			expect(requests).toEqual(["daemonStatus"]);
			const note = path.join(root, "new.md");
			await fs.writeFile(note, "hi");
			await vi.waitFor(
				() =>
					expect(notify).toHaveBeenCalledWith({ kind: "paths", paths: [note] }),
				{ timeout: 3000 },
			);
		} finally {
			session.close();
			server.close();
			vi.unstubAllEnvs();
			await fs.rm(dir, { recursive: true, force: true });
		}
	},
);

syncTest.each(["exit", "incomplete", "alias"])(
	"continues delivering document edits after %s",
	async (scenario) => {
		if (scenario === "alias" && process.platform === "win32") return;
		const { root, notify, session, stopDaemon, client } = await setupDaemon();
		const notes = path.join(root, "notes");
		const file = path.join(notes, "note.md");
		await fs.mkdir(notes);
		await fs.writeFile(file, "initial");
		const alias = path.join(root, "alias");
		if (scenario === "alias") await fs.symlink(notes, alias);
		session.start(root);
		await vi.waitFor(
			() => expect(notify).toHaveBeenCalledWith({ kind: "refresh" }),
			{ timeout: 5000 },
		);
		const changed = vi.fn();
		session.files.add(
			"active",
			scenario === "alias" ? path.join(alias, "note.md") : file,
			changed,
		);
		if (scenario === "exit") {
			stopDaemon();
			await fs.appendFile(file, "before handoff");
		}
		const link = path.join(root, "link");
		if (scenario === "incomplete") {
			const original = path.join(root, "original");
			await fs.writeFile(original, "other");
			await fs.link(original, link);
			await fs.appendFile(file, "before scan");
			await expect(
				client.folder((await client.listFolders())[0].id).scan(),
			).rejects.toThrow("duplicate filesystem identity");
		}
		if (scenario !== "alias")
			await vi.waitFor(
				() =>
					expect(notify).toHaveBeenCalledWith(
						expect.objectContaining({ kind: "warning" }),
					),
				{ timeout: 3000 },
			);
		if (scenario === "alias") {
			await vi.waitFor(
				async () => {
					await fs.appendFile(file, "!");
					await vi.waitFor(() => expect(changed).toHaveBeenCalled(), {
						timeout: 250,
					});
				},
				{ timeout: 2500 },
			);
		} else {
			await vi.waitFor(() => expect(changed).toHaveBeenCalled());
		}
		if (scenario === "incomplete") {
			expect(notify).toHaveBeenCalledWith({
				kind: "warning",
				reason: "incomplete",
			});
			notify.mockClear();
			await fs.unlink(link);
			await client.folder((await client.listFolders())[0].id).scan();
			await vi.waitFor(
				() => expect(notify).toHaveBeenCalledWith({ kind: "refresh" }),
				{ timeout: 4000 },
			);
			expect(notify).toHaveBeenCalledWith({ kind: "recovered" });
		}
	},
	180000,
);

syncTest(
	"reports directory alias creation and removal to the sidebar",
	async () => {
		const { root, notify, session } = await setupDaemon();
		const watch = vi.spyOn(chokidar, "watch");
		onTestFinished(() => {
			watch.mockRestore();
		});
		const notes = path.join(root, "target");
		const alias = path.join(root, "alias");
		if (process.platform === "win32") return;
		await fs.mkdir(notes);
		session.start(root);
		await vi.waitFor(
			() => expect(notify).toHaveBeenCalledWith({ kind: "refresh" }),
			{ timeout: 5000 },
		);
		if (process.platform === "darwin") expect(watch).not.toHaveBeenCalled();
		for (const action of [
			() => fs.symlink(notes, alias),
			() => fs.unlink(alias),
		]) {
			notify.mockClear();
			await action();
			await vi.waitFor(
				() =>
					expect(notify).toHaveBeenCalledWith({
						kind: "paths",
						paths: [alias],
					}),
				{ timeout: 2500 },
			);
		}
	},
	180000,
);

syncTest(
	"only the active workspace can resume the original root and receive new edits",
	async () => {
		const { root, session, notify, client } = await setupDaemon();
		const file = path.join(root, "day-4.md");
		await fs.writeFile(file, "original");
		const stale = session.start(root);
		await vi.waitFor(
			() => expect(notify).toHaveBeenCalledWith({ kind: "refresh" }),
			{ timeout: 5000 },
		);
		const folder = client.folder((await client.listFolders())[0].id);
		const before = await folder.snapshot();
		const saved = `${root}-saved`;
		await fs.rename(root, saved);
		await fs.mkdir(root);
		await fs.writeFile(file, "unrelated");
		await folder.scan();
		await vi.waitFor(
			() =>
				expect(notify).toHaveBeenCalledWith({
					kind: "warning",
					reason: "mismatch",
				}),
			{ timeout: 5000 },
		);
		expect(await session.resume(stale)).toBe(false);
		expect((await folder.snapshot()).nodes).toEqual(before.nodes);
		await fs.rename(root, `${root}-replacement`);
		await fs.rename(saved, root);
		notify.mockClear();
		const current = session.start(root);
		await vi.waitFor(
			() =>
				expect(notify).toHaveBeenCalledWith({
					kind: "warning",
					reason: "mismatch",
				}),
			{ timeout: 5000 },
		);
		expect(await session.resume(stale)).toBe(false);
		expect((await folder.snapshot()).folder.status).toBe("mismatch");
		expect(await session.resume(current)).toBe(true);
		await vi.waitFor(
			() => expect(notify).toHaveBeenCalledWith({ kind: "recovered" }),
			{ timeout: 5000 },
		);
		expect(await folder.snapshot()).toEqual(before);
		const changed = vi.fn();
		session.files.add("doc", file, changed);
		await fs.appendFile(file, " after recovery");
		await vi.waitFor(() => expect(changed).toHaveBeenCalled(), {
			timeout: 5000,
		});
	},
	180000,
);
