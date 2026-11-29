import { describe, expect, it } from "vitest";
import { type ChatAttachment, chatInput, transcriptParts } from "./index.js";

const quote: ChatAttachment = {
	id: "quote",
	kind: "selection",
	path: "/notes/a.md",
	text: "**Snapshot**",
	offset: 6,
	source: { from: 1, to: 9, text: "Snapshot" },
};

describe("attachment transcript", () => {
	it("embeds quote snapshots at their text offsets and appends comment threads", () => {
		const thread: ChatAttachment = {
			id: "thread",
			kind: "thread",
			path: "/notes/b.md",
			text: "Anchor",
			threadId: "c1",
			comments: [{ author: "human", body: "Please explain" }],
		};
		const [input] = chatInput(
			[
				{
					id: "turn",
					role: "user",
					status: "complete",
					text: "Before after",
					attachments: [thread, quote],
				},
			],
			"/notes",
		);
		expect(
			input.content.startsWith(
				'Before<quote path="a.md">**Snapshot**</quote> after\n\n',
			),
		).toBe(true);
		expect(input.content.indexOf(" after")).toBeLessThan(
			input.content.indexOf("Please explain"),
		);
		expect(input.content).toContain('"path":"b.md"');
		expect(input.content).not.toContain('"offset"');
		expect(input.content).not.toContain('"source"');
		expect(input.content).not.toContain('"id":"quote"');
	});
	it("escapes quote text and paths while preserving the surrounding prose", () => {
		const [input] = chatInput(
			[
				{
					id: "turn",
					role: "user",
					status: "complete",
					text: "Compare  these.\nNext paragraph.",
					attachments: [
						{
							...quote,
							offset: 8,
							path: '/notes/A & "B".md',
							text: "A & B </quote>",
						},
					],
				},
			],
			"/notes",
		);
		expect(input.content).toBe(
			'Compare <quote path="A &amp; &quot;B&quot;.md">A &amp; B &lt;/quote&gt;</quote> these.\nNext paragraph.',
		);
	});
	it("preserves the order of same-offset quotes without changing their stored anchors", () => {
		const attachments = [
			{ ...quote, offset: 100 },
			{ ...quote, id: "second", offset: 100 },
		];
		expect(
			transcriptParts("Hi", attachments).map((part) => [
				part.text,
				part.attachment?.id,
			]),
		).toEqual([
			["Hi", "quote"],
			["", "second"],
			["", undefined],
		]);
		expect(attachments.map((item) => item.offset)).toEqual([100, 100]);
	});
});
