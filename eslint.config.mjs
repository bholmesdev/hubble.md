import tsParser from "@typescript-eslint/parser";
import reactHooks from "eslint-plugin-react-hooks";
import noManualReactMemoization from "./config/no-manual-react-memoization.mjs";

export default [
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
		plugins: {
			hubble: {
				rules: { "no-manual-react-memoization": noManualReactMemoization },
			},
		},
		rules: { "hubble/no-manual-react-memoization": "error" },
	},
];
