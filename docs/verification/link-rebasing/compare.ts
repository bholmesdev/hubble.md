import assert from "node:assert/strict";
import { posix as path } from "node:path";
import { pathToFileURL } from "node:url";
import {
	indexMovedFiles,
	rewriteMovedLinks,
} from "../../../apps/desktop/src/lib/markdownLinkRewrite.ts";

type ModelPath =
	| { $: "Root" }
	| {
			$: "Child";
			parent: ModelPath;
			name: number;
	  };
type ModelLink = { $: "Relative"; up: number; down: ModelPath };
type Model = {
	rebase: (source: ModelPath, target: ModelPath) => ModelLink;
	resolve: (source: ModelPath, link: ModelLink) => ModelPath;
};

const compiled = process.argv[2];
assert(compiled, "Pass the .mjs file compiled from paths.bend.");
const model: Model = (await import(pathToFileURL(path.resolve(compiled)).href))
	.default;
const root = "/workspace";
const names = new Map<string, number>();
const suffix = "?view=full#section";

function modelPath(parts: string[]): ModelPath {
	let result: ModelPath = { $: "Root" };
	for (const name of parts) {
		if (!names.has(name)) names.set(name, names.size);
		result = { $: "Child", parent: result, name: names.get(name) as number };
	}
	return result;
}

function parts(absolute: string) {
	return path.relative(root, absolute).split("/").filter(Boolean);
}

function checkModel(source: string, target: string) {
	const sourceParts = parts(path.dirname(source));
	const targetParts = parts(target);
	const from = modelPath(sourceParts);
	const to = modelPath(targetParts);
	assert.deepEqual(model.resolve(from, model.rebase(from, to)), to);

	let shared = 0;
	while (
		shared < sourceParts.length &&
		shared < targetParts.length &&
		sourceParts[shared] === targetParts[shared]
	) {
		shared += 1;
	}
	// Exercise the same common-prefix subtraction used by Hubble.
	const link = model.rebase(
		modelPath(sourceParts.slice(shared)),
		modelPath(targetParts.slice(shared)),
	);
	assert.deepEqual(model.resolve(from, link), to);
}

function checkProduction(
	source: string,
	target: string,
	newSource: string,
	newTarget: string,
) {
	const moved = [];
	if (source !== newSource) moved.push({ fromPath: source, toPath: newSource });
	if (target !== newTarget) moved.push({ fromPath: target, toPath: newTarget });
	const original = path.relative(path.dirname(source), target);
	const markdown = rewriteMovedLinks({
		content: `[target](${original}${suffix})`,
		filePath: source,
		nextPath: newSource,
		workspacePath: root,
		movedByOldPath: indexMovedFiles(moved),
	});
	const match = /^\[target\]\((.*)\)$/.exec(markdown);
	assert(match, `Unexpected Markdown: ${markdown}`);
	assert(match[1].endsWith(suffix), `Lost query or fragment: ${markdown}`);
	const destination = match[1].slice(0, -suffix.length);
	assert.equal(
		path.resolve(path.dirname(newSource), destination),
		newTarget,
		JSON.stringify({ source, target, newSource, newTarget, markdown }),
	);
}

function folders(depth: number): string[] {
	if (depth === 0) return [root];
	return [
		root,
		...folders(depth - 1).flatMap((folder) => [
			path.join(folder, "a"),
			path.join(folder, "b"),
		]),
	];
}

const dirs = folders(3);
let count = 0;
for (const sourceDir of dirs) {
	for (const targetDir of dirs) {
		const source = path.join(sourceDir, "source.md");
		const target = path.join(targetDir, "target.md");
		checkModel(source, target);
		for (const movedDir of dirs) {
			const newSource = path.join(movedDir, "source.md");
			const newTarget = path.join(movedDir, "target.md");
			checkProduction(source, target, newSource, target);
			checkProduction(source, target, source, newTarget);
			count += 2;
		}
	}
}
console.log(
	`PASS: 225 compiled-model cases and ${count} source/target move cases.`,
);

if (process.argv.includes("--both")) {
	// Exercise simultaneous moves across different folder depths.
	checkProduction(
		"/workspace/a/source.md",
		"/workspace/a/target.md",
		"/workspace/b/deep/source.md",
		"/workspace/c/target.md",
	);
}
