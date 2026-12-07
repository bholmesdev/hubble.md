import { mkdtempSync, readFileSync, statSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createNodeFileSystem } from "./fs-node.js";

describe("createNodeFileSystem mtimes", () => {
	it("reads and restores markdown file mtimes", async () => {
		const root = mkdtempSync(join(tmpdir(), "hubble-sync-mtime-"));
		const notePath = join(root, "note.md");
		const sourceMtime = Date.parse("2024-05-01T08:15:00.000Z");
		const fs = createNodeFileSystem();

		await fs.writeFile(notePath, "# Note\n");
		utimesSync(notePath, sourceMtime / 1000, sourceMtime / 1000);

		const listed = await fs.listMarkdownFiles(root);
		expect(listed).toHaveLength(1);
		expect(listed[0]?.mtimeMs).toBe(sourceMtime);

		const pulledPath = join(root, "pulled.md");
		await fs.writeFile(pulledPath, "# Pulled\n", { mtimeMs: sourceMtime });
		expect(readFileSync(pulledPath, "utf-8")).toBe("# Pulled\n");
		expect(statSync(pulledPath).mtimeMs).toBe(sourceMtime);
	});
});
