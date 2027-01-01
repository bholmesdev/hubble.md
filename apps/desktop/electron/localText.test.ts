import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { readLocalText } from "./localText";

it("allows preview prefixes but never searches a truncated note", async () => {
	const folder = await fs.mkdtemp(path.join(os.tmpdir(), "local-text-"));
	onTestFinished(() => fs.rm(folder, { recursive: true, force: true }));
	const file = path.join(folder, "résumé.md");
	await fs.writeFile(file, "café!");
	expect(await readLocalText(file, 5, "head")).toBe("café");
	expect(await readLocalText(file, 5, "whole")).toBeNull();
	expect(await readLocalText(file, 6, "whole")).toBe("café!");
	await fs.writeFile(file, "");
	expect(await readLocalText(file, 6, "whole")).toBe("");
});
