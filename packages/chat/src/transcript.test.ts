import { describe, expect, it } from "vitest";
import {
	type ChatAttachment,
	type ChatMessage,
	chatFile,
	chatInput,
	transcriptParts,
} from "./index.js";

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
			text: "Anchor\nsecond line",
			threadId: "c1",
			comments: [
				{ author: "human", body: "Please explain.\n\nThen show A & B." },
				{ author: "agent", body: "Try <this>." },
			],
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
		expect(input.content).toBe(
			[
				'Before<quote path="a.md">**Snapshot**</quote> after',
				"",
				'<comment-thread path="b.md">',
				"<anchor>Anchor",
				"second line</anchor>",
				'<comment author="human">Please explain.',
				"",
				"Then show A &amp; B.</comment>",
				'<comment author="agent">Try &lt;this&gt;.</comment>',
				"</comment-thread>",
			].join("\n"),
		);
	});
	it("keeps file text and blank lines in the original turn and sends a reference on follow-up", () => {
		const text = "# Learning\r\n\r\n  A & B\n</current-file>\n";
		const path = '/notes/A & "B".md';
		const first: ChatMessage = {
			id: "turn1",
			role: "user",
			status: "complete",
			text: "Read this.\n\nGive one example.",
			file: { path, version: "v1", text },
		};
		const followUp: ChatMessage = {
			...first,
			id: "turn2",
			text: "Now expand it.",
			file: chatFile([first], path, text),
		};
		expect(chatInput([first, followUp], "/notes")).toEqual([
			{
				role: "user",
				content:
					'<current-file path="A &amp; &quot;B&quot;.md" version="v1">\n' +
					"# Learning\r\n\r\n  A &amp; B\n&lt;/current-file&gt;\n" +
					"</current-file>\n\nRead this.\n\nGive one example.",
			},
			{
				role: "user",
				content:
					'<current-file path="A &amp; &quot;B&quot;.md" version="v1" />\n\nNow expand it.',
			},
		]);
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
