import { type ChatRequest, chatInput } from "@hubble.md/chat";
import { afterEach, expect, it, vi } from "vitest";
import type { VoiceEvent } from "../desktopApi/voice";
import { createDesktopApi, loadStoreActions } from "./testUtils";

let teardown: (() => void) | undefined;
afterEach(() => {
	teardown?.();
	teardown = undefined;
	vi.unstubAllGlobals();
});
async function setup() {
	let emit: (event: VoiceEvent) => void = () => {};
	const api = Object.assign(createDesktopApi(), {
		platform: "darwin",
		voiceStart: vi.fn(async (_id: string) => {}),
		voiceStop: vi.fn(async (_id: string) => {}),
		onVoice: vi.fn((callback: typeof emit) => {
			emit = callback;
			return vi.fn();
		}),
		chatCheckBudget: vi.fn(async () => true),
		chatSend: vi.fn((_request: ChatRequest) => new Promise<never>(() => {})),
	});
	const app = await loadStoreActions(api);
	await app.loadPath("/notes/a.md");
	const tabId = app.tabsStore.get().activeTabId ?? "";
	const { openSidebar, closeSidebar } = await import("../lib/layout");
	openSidebar("right");
	const { chatConnection } = await import("./chatConnection");
	chatConnection.set({
		...chatConnection.get(),
		account: { connected: true, sharing: true, label: "Test", expiresAt: null },
	});
	const recording = await import("./voice");
	const { updateTabChat, attachToChat } = await import("./tabChat");
	teardown = () => {
		recording.stopVoice();
		const current = recording.voice.get();
		if (current) emit({ id: current.id, status: "stopped" });
	};
	return {
		...app,
		...recording,
		api,
		tabId,
		chatConnection,
		updateTabChat,
		attachToChat,
		closeSidebar,
		emit: (event: Omit<VoiceEvent, "id"> & { id?: string }) =>
			emit({ id: recording.voice.get()?.id ?? "", ...event }),
		current: () => app.tabsStore.get().byId[tabId].chat,
	};
}
it("preserves the draft and interleaves highlights through recognition revisions", async () => {
	const app = await setup();
	app.chatConnection.set({ ...app.chatConnection.get(), sending: true });
	app.updateTabChat(app.tabId, (chat) => ({
		...chat,
		draft: "Existing draft.",
	}));
	await app.startVoice(app.tabId);
	app.emit({ status: "listening", text: "read this" });
	app.attachToChat(
		{ kind: "selection", path: "/notes/a.md", text: "First quote" },
		true,
	);
	app.emit({ status: "listening", text: "Read this. Then compare" });
	app.attachToChat(
		{ kind: "selection", path: "/notes/a.md", text: "Second quote" },
		true,
	);
	app.emit({
		status: "stopped",
		text: "Read this. Then compare both sections.",
	});
	const chat = app.current();
	expect(chat?.draft).toBe(
		"Existing draft.\nRead this. Then compare both sections.",
	);
	expect(chat?.attachments?.map((item) => item.offset)).toEqual([26, 39]);
	const content = chatInput([
		{
			id: "turn",
			role: "user",
			status: "complete",
			text: chat?.draft ?? "",
			attachments: chat?.attachments,
		},
	])[0].content;
	expect(content.indexOf("Read this.")).toBeLessThan(
		content.indexOf("First quote"),
	);
	expect(content.indexOf("First quote")).toBeLessThan(
		content.indexOf("Then compare"),
	);
	expect(content.indexOf("Then compare")).toBeLessThan(
		content.indexOf("Second quote"),
	);
	expect(content.indexOf("Second quote")).toBeLessThan(
		content.indexOf("both sections."),
	);
});
it("waits for final words before stop-and-send and keeps meter ticks out of draft state", async () => {
	const app = await setup();
	await app.startVoice(app.tabId);
	app.emit({ status: "listening", text: "Last" });
	const recording = app.voice.get();
	const tabs = app.tabsStore.get();
	app.emit({ status: "listening", level: 0.7 });
	expect(app.voice.get()).toBe(recording);
	expect(app.tabsStore.get()).toBe(tabs);
	expect(app.voiceLevel.get()).toBe(0.7);
	app.sendVoice("model");
	expect(app.api.voiceStop).toHaveBeenCalledTimes(1);
	expect(app.api.chatSend).not.toHaveBeenCalled();
	app.emit({ status: "listening", text: "Last words" });
	await vi.waitFor(() => expect(app.voice.get()?.status).toBe("stopping"));
	app.emit({ status: "stopped", text: "Last words." });
	await vi.waitFor(() => expect(app.api.chatSend).toHaveBeenCalledTimes(1));
	expect(app.api.chatSend.mock.calls[0][0].messages[0].text).toBe(
		"Last words.",
	);
});
it("stops on tab changes, saves final words to the original tab, and cancels queued send", async () => {
	const app = await setup();
	await app.startVoice(app.tabId);
	app.emit({ status: "listening", text: "Keep" });
	app.sendVoice("model");
	await app.loadPath("/notes/b.md", { tab: "new" });
	app.emit({ status: "stopped", text: "Keep this." });
	expect(app.current()?.draft).toBe("Keep this.");
	expect(app.api.chatSend).not.toHaveBeenCalled();
	expect(app.api.voiceStop).toHaveBeenCalledTimes(1);
});
it("retains partial speech on error and rejects output after account ownership changes", async () => {
	const app = await setup();
	await app.startVoice(app.tabId);
	app.emit({ status: "listening", text: "Keep this" });
	app.sendVoice("model");
	app.emit({ status: "error", error: "Please try again." });
	expect(app.current()?.draft).toBe("Keep this");
	expect(app.api.chatSend).not.toHaveBeenCalled();
	await app.startVoice(app.tabId);
	const id = app.voice.get()?.id;
	app.chatConnection.set({
		...app.chatConnection.get(),
		revision: app.chatConnection.get().revision + 1,
	});
	await vi.waitFor(() => expect(app.voice.get()?.status).toBe("stopping"));
	app.emit({ status: "stopped", text: "Wrong account words" });
	expect(app.current()?.draft).toBe("Keep this");
	await app.startVoice(app.tabId);
	app.emit({ id, status: "stopped", text: "Old recording" });
	expect(app.current()?.draft).toBe("Keep this");
	app.closeSidebar("right");
	await vi.waitFor(() => expect(app.voice.get()?.status).toBe("stopping"));
});
