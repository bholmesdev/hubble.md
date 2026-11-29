import type { ChatAttachment } from "./index.js";

export function transcriptParts(
	text: string,
	attachments: ChatAttachment[] = [],
) {
	const parts: { text: string; attachment?: ChatAttachment; start: number }[] =
		[];
	let start = 0;
	for (const attachment of attachments
		.filter((item) => item.offset !== undefined)
		.sort((a, b) => (a.offset ?? 0) - (b.offset ?? 0))) {
		const end = Math.max(start, Math.min(text.length, attachment.offset ?? 0));
		parts.push({ text: text.slice(start, end), attachment, start });
		start = end;
	}
	parts.push({ text: text.slice(start), start });
	return parts;
}
