import type {
	ChatAccount,
	ChatDelta,
	ChatRequest,
	ChatResult,
} from "@hubble.md/chat";
import { afterEach, expect, it, vi } from "vitest";
import type { ChatFileRequest } from "../desktopApi/chat";
import { createDesktopApi, loadStoreActions } from "./testUtils";

let cleanup: (() => void) | undefined;
afterEach(() => {
	cleanup?.();
	cleanup = undefined;
	vi.unstubAllGlobals();
});

async function setup() {
	let delta: (event: ChatDelta) => void = () => {};
	let file: (event: ChatFileRequest) => void = () => {};
	let finish: (value: ChatResult) => void = () => {};
	const api = Object.assign(createDesktopApi(), {
		chatCheckBudget: vi.fn(async () => true),
		chatAccount: vi.fn(
			async (): Promise<ChatAccount> => ({
				connected: false,
				sharing: false,
				label: null,
				expiresAt: null,
			}),
		),
		chatModels: vi.fn(async () => []),
		chatSend: vi.fn(
			(_request: ChatRequest) =>
				new Promise<ChatResult>((resolve) => {
					finish = resolve;
				}),
		),
		chatStop: vi.fn(async () => {}),
		chatFileReply: vi.fn(async () => {}),
		onChatDelta: vi.fn((callback: typeof delta) => {
			delta = callback;
			return () => {};
		}),
		onChatFileRequest: vi.fn((callback: typeof file) => {
			file = callback;
			return () => {};
		}),
	});
	const app = await loadStoreActions(api);
	await app.loadPath("/notes/a.md");
	const tabId = app.tabsStore.get().activeTabId ?? "";
	const { updateTabChat } = await import("./tabChat");
	const { openSidebar } = await import("../lib/layout");
	openSidebar("right");
	updateTabChat(tabId, (chat) => ({ ...chat, draft: "Improve this note" }));
	const { chatConnection } = await import("./chatConnection");
	chatConnection.set({
		...chatConnection.get(),
		account: {
			connected: true,
			sharing: true,
			label: "user",
			expiresAt: Date.now() + 3600000,
		},
		models: [{ slug: "model", name: "Model" }],
	});
	const session = await import("./chatSession");
	cleanup = session.initializeChatSession();
	const current = () => app.tabsStore.get().byId[tabId].chat;
	return {
		...app,
		...session,
		api,
		tabId,
		updateTabChat,
		current,
		delta: (event: ChatDelta) => delta(event),
		finish: (result: ChatResult) => finish(result),
	};
}

it("keeps streamed text and tool activity in the owning tab and retains immutable file snapshots", async () => {
	const s = await setup();
	const pending = s.sendChat(s.tabId, "model");
	await vi.waitFor(() => expect(s.api.chatSend).toHaveBeenCalledOnce());
	const request = s.api.chatSend.mock.calls[0]?.[0] as unknown as {
		id: string;
		messages: { file: { text: string } }[];
	};
	expect(request.messages[0].file.text).toBe("before");
	s.delta({ id: request.id, text: "Reading. ", activity: "Reading files" });
	s.delta({
		id: request.id,
		text: "",
		context: [{ type: "function_call_output", call_id: "read", output: "{}" }],
	});
	expect(s.chatSession.get().activity).toBe("Reading files");
	s.finish({ status: "complete", text: "Done." });
	await pending;
	expect(s.current()?.messages.slice(-1)[0]).toMatchObject({
		text: "Done.",
		status: "complete",
	});
	s.viewerStore.set((doc) => ({ ...doc, content: "Human edit" }));
	expect(s.current()?.messages[0].file?.text).toBe("before");
});

it("interrupts the reply and sends one follow-up after the service releases it", async () => {
	const s = await setup();
	const first = s.sendChat(s.tabId, "model");
	await vi.waitFor(() => expect(s.api.chatSend).toHaveBeenCalledOnce());
	const id = s.api.chatSend.mock.calls[0][0].id;
	s.updateTabChat(s.tabId, (chat) => ({
		...chat,
		draft: "Actually, summarize it",
	}));
	const next = s.sendChat(s.tabId, "model");
	const duplicate = s.sendChat(s.tabId, "model");
	expect(s.api.chatStop).toHaveBeenCalledExactlyOnceWith(id);
	expect(s.current()?.messages.slice(-1)[0]?.status).toBe("stopped");
	expect(s.api.chatSend).toHaveBeenCalledOnce();

	const context = [
		{
			type: "function_call" as const,
			name: "read_file",
			call_id: "call",
			arguments: "{}",
		},
		{ type: "function_call_output" as const, call_id: "call", output: "{}" },
	];
	s.finish({ status: "stopped", text: "Partial reply", context });
	await first;
	await vi.waitFor(() => expect(s.api.chatSend).toHaveBeenCalledTimes(2));
	expect(s.api.chatSend.mock.calls[1][0].messages.slice(-2)).toMatchObject([
		{ status: "stopped", context },
		{ role: "user", text: "Actually, summarize it" },
	]);
	s.finish({ status: "complete", text: "Summary" });
	await Promise.all([next, duplicate]);
	expect(s.current()?.messages.slice(-1)[0]?.text).toBe("Summary");
});

it("keeps the follow-up draft when the user switches tabs during interruption", async () => {
	const s = await setup();
	const first = s.sendChat(s.tabId, "model");
	await vi.waitFor(() => expect(s.api.chatSend).toHaveBeenCalledOnce());
	s.updateTabChat(s.tabId, (chat) => ({ ...chat, draft: "Follow-up" }));
	const next = s.sendChat(s.tabId, "model");
	await s.openTabForPath("/notes/b.md");
	s.finish({ status: "stopped", text: "" });
	await Promise.all([first, next]);
	expect(s.api.chatSend).toHaveBeenCalledOnce();
	expect(s.current()?.draft).toBe("Follow-up");
});

it("offers a new chat at the message cap without calling the token checker", async () => {
	const s = await setup();
	s.updateTabChat(s.tabId, (chat) => ({
		...chat,
		messages: Array.from({ length: 100 }, (_, index) => ({
			id: String(index),
			role: index % 2 === 0 ? "user" : "assistant",
			text: "Short message.",
			status: "complete",
		})),
	}));
	s.api.chatCheckBudget.mockRejectedValue(new Error("Too many messages"));

	await s.sendChat(s.tabId, "model");

	expect(s.chatSession.get().error).toBe(
		"This chat has reached its length limit.",
	);
	expect(s.api.chatCheckBudget).not.toHaveBeenCalled();
	expect(s.api.chatSend).not.toHaveBeenCalled();
	expect(s.current()?.draft).toBe("Improve this note");
});

it("preserves a revised draft when token counting completes after the user edits it", async () => {
	const s = await setup();
	let complete: (fits: boolean) => void = () => {};
	s.api.chatCheckBudget.mockImplementation(
		() =>
			new Promise((resolve) => {
				complete = resolve;
			}),
	);
	s.api.chatSend.mockResolvedValue({ status: "complete", text: "Unexpected" });
	const pending = s.sendChat(s.tabId, "model");
	s.updateTabChat(s.tabId, (chat) => ({ ...chat, draft: "Revised request" }));
	complete(true);
	await pending;
	expect(s.api.chatSend).not.toHaveBeenCalled();
	expect(s.current()?.draft).toBe("Revised request");
});

it("stops when switching tabs and ignores late streamed output", async () => {
	const s = await setup();
	const pending = s.sendChat(s.tabId, "model");
	await vi.waitFor(() => expect(s.api.chatSend).toHaveBeenCalledOnce());
	const id = s.chatSession.get().request?.id ?? "";
	await s.openTabForPath("/notes/b.md");
	expect(s.api.chatStop).toHaveBeenCalledWith(id);
	s.delta({ id, text: "Late words" });
	s.finish({ status: "stopped", text: "Late words" });
	await pending;
	expect(s.current()?.messages.slice(-1)[0]?.status).toBe("stopped");
	expect(
		s.tabsStore.get().byId[s.tabsStore.get().activeTabId ?? ""].chat,
	).toBeUndefined();
});

it("starts a conversation from a new tab without attaching a file", async () => {
	const s = await setup();
	await s.openNewTabPage();
	const id = s.tabsStore.get().activeTabId ?? "";
	s.updateTabChat(id, (chat) => ({ ...chat, draft: "Help me plan a note" }));
	const pending = s.sendChat(id, "model");
	await vi.waitFor(() => expect(s.api.chatSend).toHaveBeenCalledOnce());
	expect(s.api.chatSend.mock.calls[0]?.[0].messages[0]).toMatchObject({
		text: "Help me plan a note",
		file: null,
	});
	s.finish({ status: "complete", text: "Let's start." });
	await pending;
	expect(s.tabsStore.get().byId[id].chat?.messages).toHaveLength(2);
});

it("keeps working when the panel collapses without switching its tab", async () => {
	const s = await setup();
	const pending = s.sendChat(s.tabId, "model");
	await vi.waitFor(() => expect(s.api.chatSend).toHaveBeenCalledOnce());
	const id = s.chatSession.get().request?.id ?? "";
	const { closeSidebar } = await import("../lib/layout");
	closeSidebar("right");
	s.delta({ id, text: "Still working" });
	expect(s.api.chatStop).not.toHaveBeenCalled();
	s.finish({ status: "complete", text: "Done while collapsed." });
	await pending;
	expect(s.current()?.messages.slice(-1)[0]).toMatchObject({
		text: "Done while collapsed.",
		status: "complete",
	});
});

it.each([
	undefined,
	"refresh-unavailable",
] as const)("updates connection recovery after a send fails (%s)", async (issue) => {
	const s = await setup();
	s.api.chatAccount.mockResolvedValue({
		connected: false,
		sharing: false,
		label: "user",
		expiresAt: null,
		...(issue ? { issue } : {}),
	});
	const pending = s.sendChat(s.tabId, "model");
	await vi.waitFor(() => expect(s.api.chatSend).toHaveBeenCalledOnce());
	s.finish({ status: "failed", text: "", error: "Please sign in again." });
	await pending;
	const { chatConnection } = await import("./chatConnection");
	const { getChatConnectionState } = await import("./chatConnectionState");
	expect(getChatConnectionState(chatConnection.get())).toMatchObject({
		kind: issue ? "retry" : "signed-out",
		ready: false,
		primary: { action: issue ? "retry" : "sign-in" },
	});
});

it("does not refresh a newer account after an old send fails", async () => {
	const s = await setup();
	const pending = s.sendChat(s.tabId, "model");
	await vi.waitFor(() => expect(s.api.chatSend).toHaveBeenCalledOnce());
	const { chatConnection } = await import("./chatConnection");
	const account = {
		connected: true,
		sharing: true,
		label: "new account",
		expiresAt: Date.now() + 3600000,
	};
	chatConnection.set({
		...chatConnection.get(),
		revision: chatConnection.get().revision + 1,
		account,
	});
	s.finish({ status: "failed", text: "", error: "Old session expired." });
	await pending;
	expect(s.api.chatAccount).not.toHaveBeenCalled();
	expect(chatConnection.get().account).toBe(account);
});

it("sends immutable attachment snapshots and clears only the sent draft", async () => {
	const s = await setup();
	const { updateTabChat, attachToChat } = await import("./tabChat");
	attachToChat({
		kind: "selection",
		path: "/notes/a.md",
		text: "Original quote",
		source: { from: 1, to: 15, text: "Original quote" },
	});
	const snapshots = s.current()?.attachments;
	const pending = s.sendChat(s.tabId, "model");
	await vi.waitFor(() => expect(s.api.chatSend).toHaveBeenCalledOnce());
	expect(s.api.chatSend.mock.calls[0]?.[0].messages[0].attachments).toEqual(
		snapshots,
	);
	expect(s.current()?.attachments).toEqual([]);
	updateTabChat(s.tabId, (chat) => ({ ...chat, draft: "Next turn" }));
	attachToChat({ kind: "selection", path: "/notes/a.md", text: "New quote" });
	s.finish({ status: "complete", text: "Done" });
	await pending;
	expect(s.current()?.messages[0].attachments).toEqual(snapshots);
	expect(s.current()?.attachments?.[0].text).toBe("New quote");
});
