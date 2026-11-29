import {
	CHAT_LIMIT_ERROR,
	CHAT_MESSAGE_LIMIT,
	type ChatMessage,
	chatFile,
} from "@hubble.md/chat";
import { store } from "@simplestack/store";
import { desktopApi } from "../desktopApi";
import { isEditableFile } from "../lib/filePath";
import { isVirtualPath } from "../lib/newTabPage";
import { rightSidebarOpen } from "../lib/sidebarMachine";
import { sidebarsStore } from "../store/state";
import {
	attempt,
	chatConnection,
	refreshChatConnection,
} from "./chatConnection";
import { recordChatPayload } from "./chatDebug";
import { handleChatFileRequest } from "./chatFiles";
import { appStore, viewerStore, workspacePathStore } from "./state";
import { EMPTY_CHAT, updateTabChat } from "./tabChat";
import { tabsStore } from "./tabStore";

export const chatSession = store({
	request: null as {
		id: string;
		tabId: string;
		workspace: string | undefined;
		revision: number;
	} | null,
	activity: "Thinking",
	error: null as string | null,
	checking: false,
});

export function initializeChatSession() {
	const unsubscribe = desktopApi.onChatDelta(
		({ id, text, context, activity, payload }) => {
			if (import.meta.env.DEV && payload) {
				// The final IPC packet can arrive after the send promise resolves.
				const tabs = tabsStore.get();
				const messages = tabs.byId[tabs.activeTabId ?? ""]?.chat?.messages;
				if (messages?.some((message) => message.id === id))
					recordChatPayload(id, payload);
				return;
			}
			const request = chatSession.get().request;
			if (!request || request.id !== id || !isCurrent(request)) return;
			if (activity) chatSession.set({ ...chatSession.get(), activity });
			updateTabChat(request.tabId, (chat) => ({
				...chat,
				messages: chat.messages.map((message) =>
					message.id === id
						? {
								...message,
								text: message.text + text,
								...(context ? { context } : {}),
							}
						: message,
				),
			}));
		},
	);
	const files = desktopApi.onChatFileRequest((request) => {
		if (chatSession.get().request?.id !== request.requestId) return;
		void handleChatFileRequest(
			request,
			() => {
				const current = chatSession.get().request;
				return (
					!!current && current.id === request.requestId && isCurrent(current)
				);
			},
			chatSession.get().request?.tabId,
		)
			.then((reply) => desktopApi.chatFileReply(reply))
			.catch(() => {
				if (chatSession.get().request?.id !== request.requestId) return;
				stopChat();
				chatSession.set({
					...chatSession.get(),
					error: "Something went wrong. Please try again.",
				});
			});
	});
	const state = appStore.subscribe(() => {
		const request = chatSession.get().request;
		if (request && !isCurrent(request)) stopChat();
	});
	return () => {
		unsubscribe();
		files();
		state();
		stopChat();
	};
}

function isCurrent(
	request: NonNullable<ReturnType<typeof chatSession.get>["request"]>,
) {
	return (
		tabsStore.get().activeTabId === request.tabId &&
		!!tabsStore.get().byId[request.tabId] &&
		workspacePathStore.get() === request.workspace &&
		chatConnection.get().revision === request.revision
	);
}

export function stopChat() {
	const request = chatSession.get().request;
	if (!request) return;
	// Stop accepting editor operations immediately, before the IPC round trip finishes.
	chatSession.set({ ...chatSession.get(), request: null });
	updateTabChat(request.tabId, (chat) => ({
		...chat,
		messages: chat.messages.map((message) =>
			message.id === request.id
				? { ...message, status: "stopped", finishedAt: Date.now() }
				: message,
		),
	}));
	void desktopApi.chatStop(request.id).catch(() => {});
}

let activeSend: Promise<void> | undefined;

export async function sendChat(tabId: string, model: string) {
	const { sending, revision, busy, account } = chatConnection.get();
	if (sending) {
		const tabs = tabsStore.get();
		const tab = tabs.byId[tabId];
		const draft = tab?.chat?.draft;
		const attachments = tab?.chat?.attachments;
		const workspace = workspacePathStore.get();
		const previous = activeSend;
		if (
			!previous ||
			busy ||
			tabs.activeTabId !== tabId ||
			!account?.connected ||
			!account.sharing ||
			!draft?.trim() ||
			!model
		)
			return;

		stopChat();
		// A Stop acknowledgement only signals cancellation. Wait for the old reply
		// to release the service and save any completed tool calls into history.
		await previous;
		const current = tabsStore.get().byId[tabId];
		if (
			current?.path !== tab?.path ||
			current?.chat?.draft !== draft ||
			current?.chat?.attachments !== attachments ||
			workspacePathStore.get() !== workspace ||
			chatConnection.get().revision !== revision ||
			chatConnection.get().sending ||
			!rightSidebarOpen(sidebarsStore.get())
		)
			return;
	}

	if (chatSession.get().checking) return;
	const send = sendReply(tabId, model);
	activeSend = send;
	try {
		await send;
	} finally {
		if (activeSend === send) activeSend = undefined;
	}
}

async function sendReply(tabId: string, model: string) {
	const connection = chatConnection.get();
	const tabs = tabsStore.get();
	const chat = tabs.byId[tabId]?.chat ?? EMPTY_CHAT;
	const doc = viewerStore.get();
	const workspace = workspacePathStore.get();
	if (
		chatSession.get().checking ||
		connection.sending ||
		connection.busy ||
		!connection.account?.sharing ||
		!connection.account.connected ||
		tabs.activeTabId !== tabId ||
		!chat.draft.trim() ||
		!model
	)
		return;
	// Reserve a slot for both the outgoing message and its reply.
	if (chat.messages.length + 2 > CHAT_MESSAGE_LIMIT) {
		chatSession.set({ ...chatSession.get(), error: CHAT_LIMIT_ERROR });
		return;
	}
	const path = tabs.byId[tabId]?.path;
	const editable = path && !isVirtualPath(path) && isEditableFile(path);
	if (editable && (doc.currentPath !== path || doc.status !== "ready")) return;
	const file = editable
		? chatFile(
				chat.messages,
				workspace && path.startsWith(`${workspace}/`)
					? path.slice(workspace.length + 1)
					: path,
				doc.content,
			)
		: null;
	const user: ChatMessage = {
		id: crypto.randomUUID(),
		role: "user",
		text: chat.attachments?.some((item) => item.offset !== undefined)
			? chat.draft
			: chat.draft.trim(),
		...(chat.attachments?.length ? { attachments: chat.attachments } : {}),
		file,
		status: "complete",
	};
	const history = [...chat.messages, user];
	chatSession.set({ ...chatSession.get(), checking: true, error: null });
	const budget = await attempt(() => desktopApi.chatCheckBudget(history));
	chatSession.set({ ...chatSession.get(), checking: false });
	// Counting runs in a worker. Keep a changed draft, file, tab, or account intact.
	if (
		tabsStore.get().activeTabId !== tabId ||
		(tabsStore.get().byId[tabId]?.chat ?? EMPTY_CHAT) !== chat ||
		workspacePathStore.get() !== workspace ||
		viewerStore.get() !== doc ||
		chatConnection.get() !== connection ||
		!rightSidebarOpen(sidebarsStore.get())
	)
		return;
	if (!budget.ok || !budget.value) {
		chatSession.set({
			...chatSession.get(),
			error: budget.ok ? CHAT_LIMIT_ERROR : budget.error,
		});
		return;
	}
	const id = crypto.randomUUID();
	const request = { id, tabId, workspace, revision: connection.revision };
	chatSession.set({
		request,
		activity: "Thinking",
		error: null,
		checking: false,
	});
	chatConnection.set({ ...connection, sending: true });
	updateTabChat(tabId, (current) => ({
		...current,
		model,
		draft: "",
		attachments: [],
		messages: [
			...history,
			{
				id,
				role: "assistant",
				text: "",
				status: "streaming",
				startedAt: Date.now(),
			},
		],
	}));
	const result = await attempt(() =>
		desktopApi.chatSend({ id, model, messages: history }),
	);
	// A stopped request can still contain completed tool edits. Retain its balanced
	// calls/results in the original conversation, even after switching tabs.
	if (
		workspacePathStore.get() === workspace &&
		chatConnection.get().revision === request.revision
	) {
		updateTabChat(tabId, (current) => ({
			...current,
			messages: current.messages.map((message) =>
				message.id === id
					? {
							...message,
							...(result.ok ? result.value : { status: "failed" as const }),
							finishedAt: Date.now(),
						}
					: message,
			),
		}));
		if (chatSession.get().request?.id === id)
			chatSession.set({
				...chatSession.get(),
				request: null,
				error: result.ok ? (result.value.error ?? null) : result.error,
			});
	}
	chatConnection.set({ ...chatConnection.get(), sending: false });
	// Renewal can change account state during a send; refresh recovery controls
	// only if this request still belongs to the same signed-in session.
	if (
		(!result.ok || result.value.status === "failed") &&
		chatConnection.get().revision === request.revision
	)
		await refreshChatConnection();
}
