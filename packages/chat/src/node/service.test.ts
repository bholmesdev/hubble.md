import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ChatRequest } from "../index.js";
import { ChatGPTAuth } from "./auth.js";
import { ChatService } from "./service.js";

const mocks = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock("openai", async (original) => {
	const { default: OpenAI } = await original<typeof import("openai")>();
	return {
		default: class extends OpenAI {
			constructor(options: ConstructorParameters<typeof OpenAI>[0]) {
				super(options);
				this.responses.create = mocks.create;
			}
		},
	};
});

let folder: string;
let service: ChatService;
const delta = vi.fn();
const host = {
	createTools: () => null,
	onDelta: delta,
	onWorkspaceChanged: vi.fn(),
};
const send = (input: ChatRequest) => service.send(input, host);
beforeEach(async () => {
	folder = await fs.mkdtemp(path.join(os.tmpdir(), "hubble-chat-service-"));
	const storagePath = path.join(folder, "connection.enc");
	await fs.writeFile(
		storagePath,
		JSON.stringify({
			hostId: "host",
			clientId: "client",
			subject: "user",
			tokens: {
				access: "test-oauth-token",
				id: "id",
				expiresAt: Date.now() + 3600000,
				scopes: ["chatgpt.tokens.use.direct"],
			},
		}),
	);
	vi.clearAllMocks();
	const auth = new ChatGPTAuth({
		storagePath,
		encrypt: (s) => Buffer.from(s),
		decrypt: (b) => b.toString(),
		openBrowser: async () => {},
		renderCallback: () => "",
	});
	service = new ChatService(auth, () => undefined);
});
afterEach(async () => {
	service.stop();
	vi.restoreAllMocks();
	await fs.rm(folder, { recursive: true, force: true });
});
function request(): ChatRequest {
	return {
		id: crypto.randomUUID(),
		model: "account-model",
		messages: [
			{
				id: "u1",
				role: "user",
				text: "Explain this",
				status: "complete",
			},
		],
	};
}
function stream(events: object[]) {
	return (async function* () {
		for (const event of events) yield event;
	})();
}

it("sends explicit message history with storage off and streams reply deltas", async () => {
	mocks.create.mockResolvedValue(
		stream([
			{ type: "response.output_text.delta", delta: "Hello" },
			{ type: "response.completed" },
		]),
	);
	const input = request();
	expect(await send(input)).toEqual({
		status: "complete",
		text: "Hello",
	});
	const [body] = mocks.create.mock.calls[0];
	expect(body).toMatchObject({
		model: "account-model",
		store: false,
		stream: true,
	});
	expect(body.input).toEqual([
		{
			role: "user",
			content: "Explain this",
		},
	]);
	expect(body).not.toHaveProperty("previous_response_id");
	expect(body).not.toHaveProperty("tools");
	expect(delta).toHaveBeenCalledWith({
		id: input.id,
		text: "Hello",
	});
});

it("accepts more than 100 messages when they fit the token budget", async () => {
	const input = request();
	input.messages = Array.from({ length: 101 }, (_, index) => ({
		id: String(index),
		role: index % 2 === 0 ? "user" : "assistant",
		text: "Short message.",
		status: "complete",
	}));
	mocks.create.mockResolvedValue(stream([{ type: "response.completed" }]));

	expect(await service.checkBudget(input.messages)).toBe(true);
	expect(await send(input)).toMatchObject({ status: "complete" });
	expect(mocks.create.mock.calls[0][0].input).toHaveLength(101);
});

it("reports the exact Responses request and terminal response to the payload observer", async () => {
	const response = { id: "resp_1", output: [], status: "completed" };
	mocks.create.mockResolvedValue(
		stream([{ type: "response.completed", response }]),
	);
	const input = request();
	const onPayload = vi.fn();
	await service.send(input, { ...host, onPayload });
	expect(onPayload.mock.calls).toEqual([
		[input.id, 1, "request", mocks.create.mock.calls[0][0]],
		[input.id, 1, "response", response],
	]);
});

it("does not treat partial output as success or include failed assistant turns later", async () => {
	mocks.create.mockResolvedValue(
		stream([
			{ type: "response.output_text.delta", delta: "Partial" },
			{
				type: "response.failed",
				response: {
					error: { code: "subscription_sharing_usage_limit_exceeded" },
				},
			},
		]),
	);
	expect(await send(request())).toMatchObject({
		status: "failed",
		text: "Partial",
		error: expect.stringContaining("Manage usage"),
	});
	const input = request();
	input.messages.unshift({
		id: "failed",
		role: "assistant",
		status: "failed",
		text: "Do not send this",
	});
	mocks.create.mockResolvedValue(stream([{ type: "response.completed" }]));
	await send(input);
	expect(JSON.stringify(mocks.create.mock.calls[1][0].input)).not.toContain(
		"Do not send this",
	);
});

it("reports a truncated stream as failed", async () => {
	mocks.create.mockResolvedValue(
		stream([{ type: "response.output_text.delta", delta: "Partial" }]),
	);
	expect(await send(request())).toMatchObject({
		status: "failed",
		text: "Partial",
	});
});

it("rejects oversized context before authentication or inference", async () => {
	const input = request();
	input.messages[0].text = " word".repeat(210_000);
	input.messages.push({
		id: "u2",
		role: "user",
		text: "One more character",
		status: "complete",
	});
	await expect(send(input)).resolves.toMatchObject({
		status: "failed",
		error: "This chat has reached its length limit.",
	});

	expect(mocks.create).not.toHaveBeenCalled();
});

it("sends attached file text without changing earlier request prefixes", async () => {
	mocks.create.mockImplementation(() =>
		Promise.resolve(stream([{ type: "response.completed" }])),
	);
	const input = request();
	Object.assign(input.messages[0], {
		file: {
			path: "notes/a.md",
			version: "snapshot-a",
			text: "Original note contents",
		},
	});
	await send(input);
	const first = mocks.create.mock.calls[0][0].input;
	expect(first[0].content).toContain("Original note contents");
	input.messages.push({
		id: "a1",
		role: "assistant",
		text: "Read it",
		status: "complete",
	});
	input.messages.push({
		id: "u2",
		role: "user",
		text: "Continue",
		status: "complete",
		...{ file: { path: "notes/a.md", version: "snapshot-a" } },
	});
	await send(input);
	const second = mocks.create.mock.calls[1][0].input;
	expect(second.slice(0, 1)).toEqual(first);
	expect(second.at(-1).content).toContain("snapshot-a");
	expect(JSON.stringify(second).match(/Original note contents/g)).toHaveLength(
		1,
	);
});

it("accepts file context above the old character cap when it fits the token budget", async () => {
	const input = request();
	Object.assign(input.messages[0], {
		file: {
			path: "notes/a.md",
			version: "snapshot-a",
			text: "A note about trees.\n".repeat(8_000),
		},
	});
	mocks.create.mockResolvedValue(stream([{ type: "response.completed" }]));
	expect(await send(input)).toMatchObject({ status: "complete" });
	expect(mocks.create).toHaveBeenCalledOnce();
});
