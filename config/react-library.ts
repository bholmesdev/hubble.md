import { isAbsolute } from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { reactCompilerPlugin } from "./react-compiler-audit";

export function reactLibraryConfig(
	scope: string,
	entry: Record<string, string>,
) {
	return defineConfig({
		plugins: [react({ babel: { plugins: [reactCompilerPlugin(scope)] } })],
		build: {
			lib: {
				entry,
				formats: ["es"],
				fileName: (_format, name) => `${name}.js`,
			},
			rollupOptions: {
				external: (id) =>
					!id.startsWith(".") && !id.startsWith("\0") && !isAbsolute(id),
			},
			target: "es2020",
			minify: false,
			sourcemap: true,
		},
	});
}
