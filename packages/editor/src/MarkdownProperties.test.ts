import type { JSONContent } from "@tiptap/core";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { markdownToTiptapDoc } from "./markdownToProsemirror.js";
import { tiptapDocToMarkdown } from "./prosemirrorToMarkdown.js";

type Mark = NonNullable<JSONContent["marks"]>[number];

const word = fc.string({
	unit: fc.constantFrom("a", "b", "é", "日", "📝"),
	minLength: 1,
	maxLength: 8,
});
const literal = fc.string({
	unit: fc.constantFrom(
		"a",
		"b",
		" ",
		"é",
		"日",
		"📝",
		"*",
		"_",
		"~",
		"`",
		"[",
		"]",
		"(",
		")",
		"\\",
		"<",
		">",
		"&",
		"#",
		"!",
		"|",
	),
	minLength: 1,
	maxLength: 40,
});
const whitespace = fc.string({
	unit: fc.constantFrom(" ", "\t"),
	maxLength: 2,
});
const emphasis = fc.subarray(["bold", "italic", "strike"]);
const runs = fc.array(
	fc.record({
		word,
		before: whitespace,
		after: whitespace,
		marks: emphasis,
		linked: fc.boolean(),
	}),
	{ minLength: 1, maxLength: 8 },
);
const settings = { numRuns: 5_000, seed: 20261128 };
const href = "https://example.com/notes";

describe("Markdown serialization properties", () => {
	it("round-trips unformatted words and Unicode", () => {
		fc.assert(
			fc.property(word, (value) => {
				expectInlineRoundTrip([text(value)]);
			}),
			settings,
		);
	});

	it("preserves literal punctuation as text", () => {
		fc.assert(
			fc.property(
				literal.map((value) => value.trim()).filter(Boolean),
				(value) => {
					expectInlineRoundTrip([text(value)]);
				},
			),
			settings,
		);
	});

	it("preserves independently overlapping emphasis runs", () => {
		fc.assert(
			fc.property(runs, (runs) => {
				expectInlineRoundTrip(
					runs.map((run, index) =>
						text(
							`${index === 0 ? "" : run.before}${run.word}${index === runs.length - 1 ? "" : run.after}`,
							run.marks.map((type) => ({ type })),
						),
					),
				);
			}),
			settings,
		);
	});

	it("preserves links across independently overlapping emphasis runs", () => {
		fc.assert(
			fc.property(runs, (runs) => {
				expectInlineRoundTrip(
					runs.map((run, index) =>
						text(
							`${index === 0 ? "" : run.before}${run.word}${index === runs.length - 1 ? "" : run.after}`,
							[
								...run.marks.map((type) => ({ type })),
								...(run.linked
									? [
											{
												type: "link",
												attrs: { href, kind: "url", target: null },
											},
										]
									: []),
							],
						),
					),
				);
			}),
			settings,
		);
	});

	it("preserves punctuation in link labels", () => {
		fc.assert(
			fc.property(word, literal, word, (start, middle, end) => {
				expectInlineRoundTrip([
					text(`${start}${middle}${end}`, [{ type: "link", attrs: { href } }]),
				]);
			}),
			settings,
		);
	});

	it("preserves valid URL destinations containing parentheses and suffixes", () => {
		fc.assert(
			fc.property(
				word,
				fc.constantFrom("", "(", ")", "(draft)", "?q=a&b=c", "#heading"),
				(label, suffix) => {
					const destination = new URL(
						`${encodeURIComponent(label)}${suffix}`,
						"https://example.com/",
					).href;
					expectInlineRoundTrip([
						text(label, [{ type: "link", attrs: { href: destination } }]),
					]);
				},
			),
			settings,
		);
	});

	it("preserves literal backticks inside inline code", () => {
		const code = fc.string({
			unit: fc.constantFrom("a", " ", "`"),
			maxLength: 20,
		});
		fc.assert(
			fc.property(code, (value) => {
				expectInlineRoundTrip([text(`a${value}b`, [{ type: "code" }])]);
			}),
			settings,
		);
	});

	it("preserves code blocks containing fence-like lines", () => {
		const lines = fc.array(
			fc.constantFrom("a", "```", "````", "~~~", "<tag>", "日本語"),
			{ minLength: 1, maxLength: 6 },
		);
		fc.assert(
			fc.property(lines, (lines) => {
				const value = lines.join("\n");
				const doc: JSONContent = {
					type: "doc",
					content: [
						{
							type: "codeBlock",
							attrs: { language: "ts" },
							content: [text(value)],
						},
					],
				};
				const markdown = tiptapDocToMarkdown(doc);
				const parsed = markdownToTiptapDoc(markdown);
				expect(parsed.content, markdown).toHaveLength(1);
				expect(parsed.content?.[0]?.type, markdown).toBe("codeBlock");
				expect(parsed.content?.[0]?.attrs?.language, markdown).toBe("ts");
				expect(
					parsed.content?.[0]?.content?.map((node) => node.text ?? "").join(""),
					markdown,
				).toBe(value);
			}),
			settings,
		);
	});
});

function text(value: string, marks: Mark[] = []): JSONContent {
	return { type: "text", text: value, marks };
}

function expectInlineRoundTrip(content: JSONContent[]) {
	const markdown = tiptapDocToMarkdown({
		type: "doc",
		content: [{ type: "paragraph", content }],
	});
	const parsed = markdownToTiptapDoc(markdown);
	expect(parsed.content, markdown).toHaveLength(1);
	expect(parsed.content?.[0]?.type, markdown).toBe("paragraph");
	expect(characters(parsed.content?.[0]?.content ?? []), markdown).toEqual(
		characters(content),
	);
}

function characters(nodes: JSONContent[]) {
	return nodes.flatMap((node) =>
		Array.from(node.text ?? "", (character) => ({
			character,
			// Markdown moves boundary whitespace outside emphasis and links. Check marks on visible characters.
			marks: /\s/u.test(character)
				? []
				: (node.marks ?? [])
						.map((mark) =>
							mark.type === "link" ? `link:${mark.attrs?.href}` : mark.type,
						)
						.sort(),
		})),
	);
}
