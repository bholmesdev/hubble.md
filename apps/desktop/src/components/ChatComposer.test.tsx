// @vitest-environment happy-dom

import { type ChatAttachment, chatInput } from "@hubble.md/chat";
import type { Editor } from "@tiptap/core";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { ChatComposer } from "./ChatComposer";

it.each([
	false,
	true,
])("preserves typed-text undo when a quote is attached externally (multiline: %s)", async (multiline) => {
	Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	let draft: { text: string; attachments: ChatAttachment[] } = {
		text: "",
		attachments: [],
	};
	function render() {
		root.render(
			<ChatComposer
				{...draft}
				onEdit={(text, attachments) => {
					draft = { text, attachments };
					render();
				}}
				onReveal={vi.fn()}
			/>,
		);
	}
	try {
		await act(async () => render());
		const input = host.querySelector<HTMLElement & { editor: Editor }>(
			'[role="textbox"]',
		);
		if (!input) throw new Error("Missing composer");
		const editor = input.editor;
		const typed = multiline ? "Hello\nWorld" : "Hello";
		await act(async () =>
			editor.commands.insertContent([
				{ type: "text", text: "Hello" },
				...(multiline
					? [{ type: "hardBreak" }, { type: "text", text: "World" }]
					: []),
			]),
		);
		await act(async () => {
			draft = {
				...draft,
				attachments: [
					{
						id: "quote",
						kind: "selection",
						path: "/notes/a.md",
						text: "A passage",
						offset: typed.length,
					},
				],
			};
			render();
		});
		const nodes = editor.getJSON().content?.[0].content;
		expect(nodes?.[nodes.length - 1]).toMatchObject({
			type: "quote",
			attrs: { id: "quote" },
		});
		await act(async () => editor.commands.undo());
		expect(draft.text).toBe("");
		expect(draft.attachments).toMatchObject([{ id: "quote", offset: 0 }]);
		await act(async () => editor.commands.redo());
		expect(draft.text).toBe(typed);
		expect(draft.attachments).toMatchObject([
			{ id: "quote", offset: typed.length },
		]);
	} finally {
		await act(async () => root.unmount());
		host.remove();
	}
});

it.each([
	"empty",
	"paragraph",
	"hardBreak",
])("keeps a quote in an empty paragraph when typing and preparing model input (initial: %s)", async (initial) => {
	Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	let text = "";
	let attachments: ChatAttachment[] = [];
	function render() {
		root.render(
			<ChatComposer
				text={text}
				attachments={attachments}
				onReveal={vi.fn()}
				onEdit={(nextText, nextAttachments) => {
					text = nextText;
					attachments = nextAttachments;
					render();
				}}
			/>,
		);
	}
	try {
		await act(async () => render());
		const input = host.querySelector<HTMLElement & { editor: Editor }>(
			'[role="textbox"]',
		);
		if (!input) throw new Error("Missing composer");
		if (initial !== "empty") {
			await act(async () => input.editor.commands.insertContent("Before"));
			await act(async () =>
				initial === "hardBreak"
					? input.editor.commands.setHardBreak()
					: input.editor.commands.splitBlock(),
			);
		}
		const offset = text.length;
		await act(async () => {
			attachments = [
				{
					id: "first",
					kind: "selection",
					path: "/notes/a.md",
					text: "First passage",
					offset,
				},
			];
			render();
		});
		const paragraphs = input.editor.getJSON().content;
		const nodes = paragraphs?.[paragraphs.length - 1].content;
		expect(nodes?.[nodes.length - 1]).toMatchObject({
			type: "quote",
			attrs: { id: "first" },
		});
		await act(async () =>
			input.editor.commands.insertContentAt(
				input.editor.state.doc.content.size - 1,
				"Explain this",
			),
		);
		expect(attachments).toMatchObject([{ id: "first", offset }]);
		const sent = chatInput([
			{ id: "message", role: "user", status: "complete", text, attachments },
		])[0].content;
		expect(sent).toContain("First passage");
		expect(sent).toContain("Explain this");
		expect(sent.indexOf("First passage")).toBeLessThan(
			sent.indexOf("Explain this"),
		);
	} finally {
		await act(async () => root.unmount());
		host.remove();
	}
});
