import { describe, expect, it } from "vitest";
import type { SyncBackend } from "./backend.js";
import { contentHash, type FileSystem, type LocalFile } from "./fs.js";
import { sync } from "./sync.js";
import type { RemoteAsset, RemoteFile } from "./types.js";

type MemoryFile = {
	content: string;
	mtimeMs: number;
};

function createMemoryFs(initial: Record<string, MemoryFile> = {}): {
	fs: FileSystem;
	files: Map<string, MemoryFile>;
} {
	const files = new Map(
		Object.entries(initial).map(([path, file]) => [path, { ...file }]),
	);

	const fs: FileSystem = {
		async readFile(path) {
			const file = files.get(path);
			if (!file) throw new Error(`missing file: ${path}`);
			return file.content;
		},
		async writeFile(path, content, options) {
			files.set(path, {
				content,
				mtimeMs: options?.mtimeMs ?? Date.now(),
			});
		},
		async deleteFile(path) {
			files.delete(path);
		},
		async readFileOrNull(path) {
			return files.get(path)?.content ?? null;
		},
		async ensureDir() {},
		async listMarkdownFiles(dir) {
			const prefix = `${dir}/`;
			const results: LocalFile[] = [];
			for (const [path, file] of files) {
				if (!path.startsWith(prefix)) continue;
				if (path.includes("/.hubble/")) continue;
				if (!path.endsWith(".md")) continue;
				results.push({
					relativePath: path.slice(prefix.length),
					content: file.content,
					hash: await contentHash(file.content),
					mtimeMs: file.mtimeMs,
				});
			}
			return results;
		},
		async readBinaryFile() {
			return new Uint8Array();
		},
		async writeBinaryFile() {},
		async listAssetFiles() {
			return [];
		},
	};

	return { fs, files };
}

function createMemoryBackend(seed: RemoteFile[] = []): {
	backend: SyncBackend;
	remoteFiles: Map<string, RemoteFile>;
} {
	const remoteFiles = new Map(seed.map((file) => [file.path, { ...file }]));
	let nextId = 1;

	const backend: SyncBackend = {
		async getWorkspace() {
			return "ws";
		},
		async createWorkspace() {
			return "ws";
		},
		async getFiles() {
			return [...remoteFiles.values()];
		},
		async pushFile(args) {
			const existing = remoteFiles.get(args.path);
			remoteFiles.set(args.path, {
				_id: existing?._id ?? `file-${nextId++}`,
				path: args.path,
				contentHash: args.contentHash,
				content: args.content,
				updatedAt: Date.now(),
				sourceModifiedAt: args.sourceModifiedAt,
				deviceId: args.deviceId,
				deleted: false,
			});
		},
		async softDeleteFile(args) {
			const existing = remoteFiles.get(args.path);
			if (!existing) return;
			remoteFiles.set(args.path, {
				...existing,
				deleted: true,
				updatedAt: Date.now(),
				deviceId: args.deviceId,
			});
		},
		async getAssets(): Promise<RemoteAsset[]> {
			return [];
		},
		async pushAsset() {},
		async softDeleteAsset() {},
		async generateAssetUploadUrl() {
			return "https://example.test/upload";
		},
		async getAssetDownloadUrl() {
			return null;
		},
	};

	return { backend, remoteFiles };
}

const workspacePath = "/workspace";
const deviceId = "device-a";

async function seedLinkedWorkspace(
	fs: FileSystem,
	opts?: { lastSyncedAt?: number; files?: Record<string, { hash: string }> },
) {
	await fs.ensureDir(`${workspacePath}/.hubble`);
	await fs.writeFile(
		`${workspacePath}/.hubble/config.json`,
		JSON.stringify({
			cloudSync: {
				provider: "convex",
				deploymentUrl: "https://example.convex.cloud",
				workspaceId: "ws",
				deviceId,
				backgroundSync: false,
			},
		}),
	);
	const tracked = Object.fromEntries(
		Object.entries(opts?.files ?? {}).map(([path, file]) => [
			path,
			{ hash: file.hash, lastSyncedAt: opts?.lastSyncedAt ?? 0 },
		]),
	);
	await fs.writeFile(
		`${workspacePath}/.hubble/state.json`,
		JSON.stringify({
			lastSyncedAt: opts?.lastSyncedAt ?? 0,
			files: tracked,
		}),
	);
}

describe("sync sourceModifiedAt", () => {
	it("pushes the local filesystem mtime and restores it on pull", async () => {
		const sourceMtime = Date.parse("2024-01-15T12:00:00.000Z");
		const { fs: sourceFs } = createMemoryFs({
			[`${workspacePath}/old-note.md`]: {
				content: "# Old note\n",
				mtimeMs: sourceMtime,
			},
		});
		await seedLinkedWorkspace(sourceFs);
		const { backend, remoteFiles } = createMemoryBackend();

		const pushResult = await sync(backend, sourceFs, workspacePath);
		expect(pushResult.pushed).toEqual(["old-note.md"]);
		expect(remoteFiles.get("old-note.md")?.sourceModifiedAt).toBe(sourceMtime);

		const { fs: targetFs, files: targetFiles } = createMemoryFs();
		await seedLinkedWorkspace(targetFs);

		const pullResult = await sync(backend, targetFs, workspacePath);
		expect(pullResult.pulled).toEqual(["old-note.md"]);
		expect(targetFiles.get(`${workspacePath}/old-note.md`)).toEqual({
			content: "# Old note\n",
			mtimeMs: sourceMtime,
		});
	});

	it("updates the restored mtime when a later edit is pulled", async () => {
		const firstMtime = Date.parse("2024-01-15T12:00:00.000Z");
		const secondMtime = Date.parse("2024-02-01T09:30:00.000Z");
		const firstContent = "# First\n";
		const secondContent = "# Second\n";
		const { backend, remoteFiles } = createMemoryBackend([
			{
				_id: "file-1",
				path: "note.md",
				contentHash: await contentHash(firstContent),
				content: firstContent,
				updatedAt: firstMtime,
				sourceModifiedAt: firstMtime,
				deviceId: "device-b",
				deleted: false,
			},
		]);

		const { fs: targetFs, files: targetFiles } = createMemoryFs();
		await seedLinkedWorkspace(targetFs);
		await sync(backend, targetFs, workspacePath);
		expect(targetFiles.get(`${workspacePath}/note.md`)?.mtimeMs).toBe(
			firstMtime,
		);

		remoteFiles.set("note.md", {
			_id: "file-1",
			path: "note.md",
			contentHash: await contentHash(secondContent),
			content: secondContent,
			updatedAt: secondMtime + 1_000,
			sourceModifiedAt: secondMtime,
			deviceId: "device-b",
			deleted: false,
		});

		await sync(backend, targetFs, workspacePath);
		expect(targetFiles.get(`${workspacePath}/note.md`)).toEqual({
			content: secondContent,
			mtimeMs: secondMtime,
		});
	});

	it("still pulls notes that lack sourceModifiedAt", async () => {
		const content = "# Legacy\n";
		const { backend } = createMemoryBackend([
			{
				_id: "file-legacy",
				path: "legacy.md",
				contentHash: await contentHash(content),
				content,
				updatedAt: Date.parse("2024-03-01T00:00:00.000Z"),
				deviceId: "device-b",
				deleted: false,
			},
		]);
		const { fs, files } = createMemoryFs();
		await seedLinkedWorkspace(fs);

		const before = Date.now();
		const result = await sync(backend, fs, workspacePath);
		const after = Date.now();
		expect(result.pulled).toEqual(["legacy.md"]);
		const written = files.get(`${workspacePath}/legacy.md`);
		expect(written?.content).toBe(content);
		expect(written?.mtimeMs).toBeGreaterThanOrEqual(before);
		expect(written?.mtimeMs).toBeLessThanOrEqual(after);
	});
});
