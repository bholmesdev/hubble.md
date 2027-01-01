import { join } from "node:path";
import { Arch } from "electron-builder";
import { buildDesktop } from "../../../sync/scripts/native.mjs";

// Electron Builder can target a different architecture from the Vite build.
export default function packSync({ electronPlatformName, arch, appOutDir }) {
	if (electronPlatformName !== "linux") return;
	buildDesktop(
		join(appOutDir, "resources/native/hubble"),
		true,
		"linux",
		Arch[arch],
	);
}
