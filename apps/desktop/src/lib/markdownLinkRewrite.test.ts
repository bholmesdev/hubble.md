import { posix as path } from "node:path";
import { markdownToTiptapDoc } from "@hubble.md/editor";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
	indexMovedFiles,
	pathAfterMove,
	rewriteMovedLinks,
} from "./markdownLinkRewrite";
import { resolveRelativeLinkPath } from "./relativeLinkPath";

describe("pathAfterMove", () => {
	it("matches descendants when moved paths use Windows separators", () => {
		const movedByOldPath = indexMovedFiles([
			{
				fromPath: "C:\\workspace\\note.assets",
				toPath: "C:\\workspace\\renamed.assets",
			},
		]);

		expect(
			pathAfterMove("C:/workspace/note.assets/image.png", movedByOldPath),
		).toBe("C:/workspace/renamed.assets/image.png");
	});
});

describe("rewriteMovedLinks destination preservation", () => {
	const folder = fc.array(
		fc.string({
			unit: fc.constantFrom("a", "b", "c"),
			minLength: 1,
			maxLength: 8,
		}),
		{ maxLength: 5 },
	);
	const locations = fc.record({
		source: folder,
		target: folder,
		newSource: folder,
		newTarget: folder,
		suffix: fc.constantFrom("", "#heading", "?view=full#heading"),
	});

	it.each([
		"source",
		"target",
		"both",
	] as const)("keeps reaching the intended target when moving %s", (move) => {
		fc.assert(
			fc.property(locations, (locations) => {
				const workspacePath = "/workspace";
				const source = path.join(
					workspacePath,
					...locations.source,
					"source.md",
				);
				const target = path.join(
					workspacePath,
					...locations.target,
					"target.md",
				);
				const newSource =
					move === "target"
						? source
						: path.join(workspacePath, ...locations.newSource, "source.md");
				const newTarget =
					move === "source"
						? target
						: path.join(workspacePath, ...locations.newTarget, "target.md");
				const movedFiles = [];
				if (source !== newSource) {
					movedFiles.push({ fromPath: source, toPath: newSource });
				}
				if (target !== newTarget) {
					movedFiles.push({ fromPath: target, toPath: newTarget });
				}
				const destination = path.relative(path.dirname(source), target);
				const markdown = rewriteMovedLinks({
					content: `[target](${destination}${locations.suffix})`,
					filePath: source,
					nextPath: newSource,
					workspacePath,
					movedByOldPath: indexMovedFiles(movedFiles),
				});
				const match = /^\[target\]\(([^?#]+)(.*)\)$/.exec(markdown);
				expect(match, markdown).not.toBeNull();
				if (!match) return;
				expect(match[2]).toBe(locations.suffix);
				expect(path.resolve(path.dirname(newSource), match[1])).toBe(newTarget);
			}),
			{ numRuns: 10_000, seed: 20261128 },
		);
	});
});

describe("rewriteMovedLinks realistic filenames", () => {
	const word = fc.string({
		unit: fc.constantFrom("a", "b", "c"),
		minLength: 1,
		maxLength: 8,
	});
	const spaces = fc.tuple(word, word).map(([a, b]) => `${a} ${b}`);
	const unicode = fc
		.tuple(word, fc.constantFrom("café", "日本語", "📝", "e\u0301"))
		.map(([word, name]) => `${word}${name}`);
	const punctuation = fc
		.tuple(
			word,
			fc.constantFrom("(", ")", "[", "]", "#", "?", "%", "&", "+", "'", "!"),
			word,
		)
		.map(([a, character, b]) => `${a}${character}${b}`);
	const cases = [
		{ name: "spaces, percent-encoded", segment: spaces, encoding: "percent" },
		{ name: "spaces, angle-bracketed", segment: spaces, encoding: "angle" },
		{ name: "Unicode, percent-encoded", segment: unicode, encoding: "percent" },
		{ name: "Unicode, literal", segment: unicode, encoding: "literal" },
		{
			name: "punctuation, percent-encoded",
			segment: punctuation,
			encoding: "percent",
		},
		{
			name: "punctuation, angle-bracketed",
			segment: punctuation,
			encoding: "angle",
		},
	] as const;

	describe.each(cases)("$name", ({ segment, encoding }) => {
		const folder = fc.array(fc.oneof(word, segment), { maxLength: 5 });
		const locations = fc.record({
			source: folder,
			target: folder,
			newSource: folder,
			newTarget: folder,
			sourceName: segment,
			targetName: segment,
			newSourceName: segment,
			newTargetName: segment,
			suffix: fc.constantFrom("", "#heading", "?view=full#heading"),
		});

		it.each([
			"source",
			"target",
			"both",
		])("keeps reaching the intended target when moving %s", (move) => {
			fc.assert(
				fc.property(locations, (locations) => {
					const workspacePath = "/workspace";
					const source = path.join(
						workspacePath,
						...locations.source,
						`source-${locations.sourceName}.md`,
					);
					const target = path.join(
						workspacePath,
						...locations.target,
						`target-${locations.targetName}.md`,
					);
					const newSource =
						move === "target"
							? source
							: path.join(
									workspacePath,
									...locations.newSource,
									`source-${locations.newSourceName}.md`,
								);
					const newTarget =
						move === "source"
							? target
							: path.join(
									workspacePath,
									...locations.newTarget,
									`target-${locations.newTargetName}.md`,
								);
					const movedFiles = [];
					if (source !== newSource)
						movedFiles.push({ fromPath: source, toPath: newSource });
					if (target !== newTarget)
						movedFiles.push({ fromPath: target, toPath: newTarget });
					const relative = path.relative(path.dirname(source), target);
					const destination =
						encoding === "percent"
							? relative.split("/").map(encodeSegment).join("/")
							: relative.replace(/[%#?]/g, encodeURIComponent);
					const href = `${destination}${locations.suffix}`;
					const content = `[target](${encoding === "angle" ? `<${href}>` : href})`;
					// Invalid generated Markdown must fail before it can look like a rewrite bug.
					expectMarkdownTarget(content, source, target, locations.suffix);
					const rewritten = rewriteMovedLinks({
						content,
						filePath: source,
						nextPath: newSource,
						workspacePath,
						movedByOldPath: indexMovedFiles(movedFiles),
					});
					expectMarkdownTarget(
						rewritten,
						newSource,
						newTarget,
						locations.suffix,
					);
				}),
				{ numRuns: 1_000, seed: 20261128 },
			);
		});
	});
});

describe("rewriteMovedLinks Markdown syntax", () => {
	it.each([
		[
			"[**Target**](<target (old).md> 'a title')",
			"[**Target**](<archive/target%20%28new%29.md> 'a title')",
		],
		[
			'[Target][ref]\n\n[ref]: <target (old).md> "caption"',
			'[Target][ref]\n\n[ref]: <archive/target%20%28new%29.md> "caption"',
		],
		[
			"![Target](target%20\\(old\\).md)",
			"![Target](archive/target%20%28new%29.md)",
		],
	])("preserves labels, wrappers, and titles in %s", (content, expected) => {
		expect(
			rewriteMovedLinks({
				content,
				filePath: "/workspace/source.md",
				nextPath: "/workspace/source.md",
				workspacePath: "/workspace",
				movedByOldPath: indexMovedFiles([
					{
						fromPath: "/workspace/target (old).md",
						toPath: "/workspace/archive/target (new).md",
					},
				]),
			}),
		).toBe(expected);
	});

	it("rewrites HTML attributes once when both source and target move", () => {
		expect(
			rewriteMovedLinks({
				content:
					'<img src="target%20old.md"><a href="target%20old.md#heading">Target</a>',
				filePath: "/workspace/source.md",
				nextPath: "/workspace/archive/deep/source.md",
				workspacePath: "/workspace",
				movedByOldPath: indexMovedFiles([
					{
						fromPath: "/workspace/source.md",
						toPath: "/workspace/archive/deep/source.md",
					},
					{
						fromPath: "/workspace/target old.md",
						toPath: "/workspace/new/target new.md",
					},
				]),
			}),
		).toBe(
			'<img src="../../new/target%20new.md"><a href="../../new/target%20new.md#heading">Target</a>',
		);
	});

	it("leaves examples in code, external URLs, and malformed URI escapes unchanged", () => {
		const content = [
			"`[Target](target.md)`",
			'```md\n[Target](target.md)\n<img src="target.md">\n```',
			"[External](https://example.com/target.md)",
			"[Malformed](target%ZZ.md)",
		].join("\n\n");
		expect(
			rewriteMovedLinks({
				content,
				filePath: "/workspace/source.md",
				nextPath: "/workspace/archive/source.md",
				workspacePath: "/workspace",
				movedByOldPath: indexMovedFiles([
					{
						fromPath: "/workspace/source.md",
						toPath: "/workspace/archive/source.md",
					},
					{ fromPath: "/workspace/target.md", toPath: "/workspace/renamed.md" },
				]),
			}),
		).toBe(content);
	});

	it("decodes literal percent sequences only once", () => {
		expect(
			rewriteMovedLinks({
				content: "[Target](target%2520old.md)",
				filePath: "/workspace/source.md",
				nextPath: "/workspace/source.md",
				workspacePath: "/workspace",
				movedByOldPath: indexMovedFiles([
					{
						fromPath: "/workspace/target%20old.md",
						toPath: "/workspace/target%20new.md",
					},
				]),
			}),
		).toBe("[Target](target%2520new.md)");
	});
});

function encodeSegment(segment: string) {
	// Escape punctuation so arbitrary filenames cannot change Markdown syntax.
	return encodeURIComponent(segment).replace(
		/[!'()*]/g,
		(character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
	);
}

function expectMarkdownTarget(
	markdown: string,
	source: string,
	target: string,
	suffix: string,
) {
	const doc = markdownToTiptapDoc(markdown);
	expect(doc.content, markdown).toHaveLength(1);
	const inline = doc.content?.[0]?.content;
	expect(inline, markdown).toHaveLength(1);
	expect(inline?.[0]?.text, markdown).toBe("target");
	const links = inline?.[0]?.marks?.filter((mark) => mark.type === "link");
	expect(links, markdown).toHaveLength(1);
	const href: unknown = links?.[0]?.attrs?.href;
	if (typeof href !== "string") throw new Error(`Missing link in ${markdown}`);
	const boundary = href.search(/[?#]/);
	const destination = boundary < 0 ? href : href.slice(0, boundary);
	expect(boundary < 0 ? "" : href.slice(boundary), markdown).toBe(suffix);
	expect(
		path.resolve(path.dirname(source), decodeURIComponent(destination)),
		markdown,
	).toBe(target);
	expect(
		resolveRelativeLinkPath({
			href,
			currentFilePath: source,
			workspacePath: "/workspace",
		}),
		markdown,
	).toBe(target);
}
