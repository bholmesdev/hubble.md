import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { HubbleSync } from "@hubble-sync/client";

// Keep temporary workspaces out of the user's index. The test run owns
// the daemon so closing one Electron worker cannot affect the others.
export default async function setupSync() {
	if (process.platform !== "darwin" && process.platform !== "linux") return;
	const stateDir = await mkdtemp("/tmp/hubble-e2e-sync-");
	process.env.HUBBLE_SYNC_STATE = stateDir;
	process.env.HUBBLE_SYNC_IDLE_TIMEOUT_SECS = "0";
	const client = await HubbleSync.connect({
		stateDir,
		binary: path.resolve(import.meta.dirname, "../out/native/hubble-sync"),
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
