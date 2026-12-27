import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { HubbleSync } from "@hubble-sync/client";

const syncSupported =
	process.platform === "darwin" ||
	process.platform === "linux" ||
	(process.platform === "win32" && process.arch === "x64");

// Keep temporary workspaces out of the user's index. The test run owns
// the daemon so closing one Electron worker cannot affect the others.
export default async function setupSync() {
	if (!syncSupported) return;
	const stateDir = await mkdtemp(path.join(tmpdir(), "hubble-e2e-sync-"));
	process.env.HUBBLE_SYNC_STATE = stateDir;
	process.env.HUBBLE_SYNC_IDLE_TIMEOUT_SECS = "0";
	const client = await HubbleSync.connect({
		stateDir,
		binary: path.resolve(
			import.meta.dirname,
			"../out/native",
			process.platform === "win32" ? "hubble.exe" : "hubble",
		),
	});
	const { pid } = await client.status();
	client.close();
	return async () => {
		try {
			process.kill(pid, "SIGTERM");
		} finally {
			await rm(stateDir, { recursive: true, force: true });
		}
	};
}
