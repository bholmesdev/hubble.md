import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { HubbleSync } from "@hubble-sync/client";

const resources = process.argv[2];
if (!resources)
	throw new Error("usage: sync-packaged-smoke.mjs <resources-dir>");

const binary = path.join(
	resources,
	"native",
	process.platform === "win32" ? "hubble.exe" : "hubble",
);
const dir = await mkdtemp(path.join(tmpdir(), "hubble-packaged-sync-"));
const stateDir = path.join(dir, "state");
const root = path.join(dir, "notes");
await mkdir(root);

const client = await HubbleSync.connect({ stateDir, binary });
try {
	const folder = await client.openFolder(root, { persistent: false });
	const stream = folder.subscribe({ signal: AbortSignal.timeout(15000) });
	const snapshot = (await stream.next()).value;
	if (snapshot?.type !== "snapshot")
		throw new Error("packaged daemon did not deliver a snapshot");
	await writeFile(path.join(root, "smoke.md"), "packaged");
	await folder.scan();
	let next;
	do {
		next = await stream.next();
	} while (next.value?.type === "status");
	if (next.value?.type !== "batch")
		throw new Error(
			"packaged subscription did not receive the filesystem change",
		);
	const names = next.value.changes.map((change) =>
		change.type === "deleted" ? change.id : change.node.name,
	);
	if (!names.includes("smoke.md"))
		throw new Error(`unexpected packaged batch: ${JSON.stringify(next.value)}`);
	await stream.return();
	console.log("packaged Hubble Sync subscription received smoke.md");
} finally {
	const { pid } = await client.status().catch(() => ({ pid: 0 }));
	client.close();
	if (pid) {
		try {
			process.kill(pid);
		} catch {}
	}
	await rm(dir, { recursive: true, force: true });
}
