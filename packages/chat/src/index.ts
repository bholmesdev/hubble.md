import type { ResponseInputItem } from "openai/resources/responses/responses";
import { z } from "zod";
import { transcriptParts } from "./transcript.js";

export type ChatAccount = {
	issue?: "unreadable-credentials" | "refresh-unavailable";
	signingIn?: boolean;
	busy?: boolean;
	connected: boolean;
	sharing: boolean;
	label: string | null;
	expiresAt: number | null;
};

export type ChatModel = { slug: string; name: string };
export const CHAT_MESSAGE_LIMIT = 100;
// Bound stored text separately from the model's input token budget.
export const CHAT_TEXT_LIMIT = 4_000_000;
export const CHAT_LIMIT_ERROR = "This chat has reached its length limit.";

export const chatContextSchema = z
	.array(z.record(z.string(), z.unknown()))
	.max(200);

export const chatAttachmentSchema = z.object({
	id: z.string().min(1).max(100),
	kind: z.enum(["selection", "thread"]),
	path: z.string().min(1).max(4096),
	text: z.string().max(CHAT_TEXT_LIMIT),
	offset: z.number().int().nonnegative().max(CHAT_TEXT_LIMIT).optional(),
	source: z
		.object({
			from: z.number().int().nonnegative(),
			to: z.number().int().nonnegative(),
			text: z.string().max(CHAT_TEXT_LIMIT),
		})
		.optional(),
	threadId: z.string().max(100).optional(),
	comments: z
		.array(
			z.object({
				author: z.enum(["human", "agent"]),
				body: z.string().max(CHAT_TEXT_LIMIT),
			}),
		)
		.max(200)
		.optional(),
});
export type ChatAttachment = z.infer<typeof chatAttachmentSchema>;

export const chatMessageSchema = z.object({
	id: z.string().max(100),
	role: z.enum(["user", "assistant"]),
	text: z.string().max(CHAT_TEXT_LIMIT),
	status: z.enum(["complete", "streaming", "stopped", "failed"]),
	context: chatContextSchema.optional(),
	startedAt: z.number().finite().nonnegative().optional(),
	finishedAt: z.number().finite().nonnegative().optional(),
	attachments: z.array(chatAttachmentSchema).max(20).optional(),
	file: z
		.object({
			path: z.string().min(1).max(4096),
			version: z.string().min(1).max(100),
			text: z.string().max(CHAT_TEXT_LIMIT).optional(),
		})
		.nullable()
		.optional(),
});

export type ChatMessage = z.infer<typeof chatMessageSchema>;

// Keep snapshots in their original turns so follow-ups preserve the cacheable prefix.
export function chatFile(
	messages: ChatMessage[],
	path: string,
	text: string,
): NonNullable<ChatMessage["file"]> {
	const snapshot = messages.find(
		(message) =>
			message.role === "user" &&
			message.status === "complete" &&
			message.file?.text === text,
	)?.file;
	return snapshot
		? { path, version: snapshot.version }
		: { path, version: crypto.randomUUID(), text };
}

export type ChatConversation = {
	messages: ChatMessage[];
	draft: string;
	model: string;
	attachments?: ChatAttachment[];
};

export type ChatRequest = {
	id: string;
	model: string;
	messages: ChatMessage[];
};

export type ChatResult = {
	status: "complete" | "stopped" | "failed";
	text: string;
	error?: string;
	context?: z.infer<typeof chatContextSchema>;
};

export type ChatPayload = {
	round: number;
	direction: "request" | "response";
	json: string;
};

export type ChatDelta = {
	id: string;
	text: string;
	context?: z.infer<typeof chatContextSchema>;
	activity?: string;
	payload?: ChatPayload;
};

// Replay original tool calls, results, and reasoning instead of rewriting them as chat text.
export function chatResponseInput(
	messages: ChatMessage[],
	workspacePath?: string,
): ResponseInputItem[] {
	return messages.flatMap((message) =>
		message.role === "assistant" && message.context?.length
			? (message.context as unknown as ResponseInputItem[])
			: chatInput([message], workspacePath),
	);
}
export function chatInput(messages: ChatMessage[], workspacePath?: string) {
	return messages
		.filter((message) => message.status === "complete")
		.map((message) => ({
			role: message.role,
			content:
				message.role === "user"
					? userInput(message, workspacePath)
					: message.text,
		}));
}

function userInput(
	{ file, text, attachments }: ChatMessage,
	workspacePath?: string,
) {
	const fileContext = file
		? `${currentFile(file, workspacePath)}\n\n`
		: file === null
			? "No current file attached.\n\n"
			: "";
	const prompt = transcriptParts(text, attachments)
		.map(({ text, attachment }) =>
			attachment ? text + attachmentXml(attachment, workspacePath) : text,
		)
		.join("");
	const appended = (attachments ?? [])
		.filter((attachment) => attachment.offset === undefined)
		.map((attachment) => attachmentXml(attachment, workspacePath));
	return fileContext + [prompt, ...appended].join("\n\n");
}

function currentFile(
	{ path, version, text }: NonNullable<ChatMessage["file"]>,
	workspacePath?: string,
) {
	const tag = `<current-file path="${escapeAttribute(attachmentPath(path, workspacePath))}" version="${escapeAttribute(version)}"`;
	if (text === undefined) return `${tag} />`;
	if (text === "") return `${tag}></current-file>`;
	const end = text.endsWith("\n") ? "" : "\n";
	return `${tag}>\n${escapeXml(text)}${end}</current-file>`;
}

function attachmentXml(
	{ kind, path, text, comments }: ChatAttachment,
	workspacePath?: string,
) {
	const source = escapeAttribute(attachmentPath(path, workspacePath));
	if (kind === "selection")
		return `<quote path="${source}">${escapeXml(text)}</quote>`;
	return [
		`<comment-thread path="${source}">`,
		`<anchor>${escapeXml(text)}</anchor>`,
		...(comments ?? []).map(
			({ author, body }) =>
				`<comment author="${author}">${escapeXml(body)}</comment>`,
		),
		"</comment-thread>",
	].join("\n");
}

function escapeAttribute(text: string) {
	return escapeXml(text).replaceAll('"', "&quot;");
}

function escapeXml(text: string) {
	return text
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;");
}

function attachmentPath(path: string, workspacePath?: string) {
	const root = workspacePath?.replaceAll("\\", "/").replace(/\/$/, "");
	const file = path.replaceAll("\\", "/");
	return root && file.startsWith(`${root}/`)
		? file.slice(root.length + 1)
		: path;
}

export { type ConnectionAction, chatConnectionStatus } from "./connection.js";
export { editChatDraft, transcriptParts } from "./transcript.js";
