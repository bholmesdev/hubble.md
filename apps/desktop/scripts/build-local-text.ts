import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";

export function buildLocalText(root: string) {
	if (process.platform !== "darwin") return;
	const out = path.join(root, "out/native");
	mkdirSync(out, { recursive: true });
	execFileSync(
		"xcrun",
		[
			"clang++",
			"-std=c++17",
			"-O2",
			"-bundle",
			"-undefined",
			"dynamic_lookup",
			"-arch",
			"arm64",
			"-arch",
			"x86_64",
			"-mmacosx-version-min=12.0",
			"-DNAPI_VERSION=8",
			"-I",
			path.join(root, "node_modules/node-addon-api"),
			"-I",
			path.join(root, "node_modules/node-api-headers/include"),
			path.join(root, "native/LocalText.cc"),
			"-o",
			path.join(out, "local-text.node"),
		],
		{ stdio: "inherit" },
	);
}
