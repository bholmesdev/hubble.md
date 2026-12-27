import { join } from "node:path";
import tsParser from "@typescript-eslint/parser";
import { includeIgnoreFile } from "eslint/config";
import reactHooks from "eslint-plugin-react-hooks";
import noManualReactMemoization from "./config/no-manual-react-memoization.mjs";
import noReactEffects from "./config/no-react-effects.mjs";

export default [
	...includeIgnoreFile(
		[".gitignore", "apps/desktop/.gitignore", "apps/web/.gitignore"].map(
			(path) => join(import.meta.dirname, path),
		),
		{ gitignoreResolution: true },
	),
	{ ignores: ["**/_generated/", "**/vendor/", "sync/target/"] },
	{
		files: [
			"apps/**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}",
			"packages/**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}",
		],
		ignores: ["packages/core/**"],
		languageOptions: { parser: tsParser },
		linterOptions: { noInlineConfig: true },
		plugins: {
			hubble: {
				rules: {
					"no-manual-react-memoization": noManualReactMemoization,
					"no-react-effects": noReactEffects,
				},
			},
		},
		rules: { "hubble/no-react-effects": "error" },
	},
	{
		files: [
			"apps/*/src/**/*.{js,jsx,ts,tsx}",
			"packages/*/src/**/*.{js,jsx,ts,tsx}",
		],
		languageOptions: { parser: tsParser },
		linterOptions: { noInlineConfig: true },
		plugins: { "react-hooks": reactHooks },
		rules: { "react-hooks/set-state-in-effect": "error" },
	},
	{
		files: [
			"apps/*/src/**/*.{js,jsx,ts,tsx}",
			"packages/ui/src/**/*.{js,jsx,ts,tsx}",
		],
		rules: { "hubble/no-manual-react-memoization": "error" },
	},
];
