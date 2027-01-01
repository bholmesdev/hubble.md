import fs from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";

type LocalReader = {
	read(path: string, limit: number, whole: boolean): Promise<string | null>;
};

function macReader(): LocalReader | null {
	const packaged =
		process.versions.electron &&
		!process.defaultApp &&
		process.env.HUBBLE_DESKTOP_FORCE_DEV !== "1";
	const root = packaged
		? process.resourcesPath
		: path.resolve(
				import.meta.dirname,
				process.versions.electron ? ".." : "../out",
			);
	try {
		return createRequire(import.meta.url)(
			path.join(root, "native/local-text.node"),
		);
	} catch (error) {
		console.error("Could not load local-only file reader", error);
		return null;
	}
}

// Only for speculative reads. An explicit open may ask the provider for bytes.
// Do not fall back to ordinary file reads if the Mac download guard fails.
const reader = process.platform === "darwin" ? macReader() : null;
export async function readLocalText(
	file: string,
	limit: number,
	mode: "head" | "whole",
) {
	if (process.platform === "darwin")
		return reader ? reader.read(file, limit, mode === "whole") : null;
	if (mode === "whole") {
		const stat = await fs.stat(file);
		if (!stat.isFile() || stat.size > limit) return null;
		return fs.readFile(file, "utf8");
	}
	const handle = await fs.open(file, "r");
	try {
		const buffer = Buffer.alloc(limit);
		const { bytesRead } = await handle.read(buffer, 0, limit, 0);
		return buffer.toString("utf8", 0, bytesRead);
	} finally {
		await handle.close();
	}
}
