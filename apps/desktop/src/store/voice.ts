import { CHAT_TEXT_LIMIT, editChatDraft } from "@hubble.md/chat";
import { store } from "@simplestack/store";
import { desktopApi } from "../desktopApi";
import type { VoiceEvent } from "../desktopApi/voice";
import { rightSidebarOpen } from "../lib/sidebarMachine";
import { chatConnection } from "./chatConnection";
import { chatSession, sendChat } from "./chatSession";
import { appStore, sidebarsStore, workspacePathStore } from "./state";
import { updateTabChat } from "./tabChat";
import { tabsStore } from "./tabStore";
import type { TabId } from "./tabs";

type Recording = VoiceEvent & {
	tabId: TabId;
	workspace: string | undefined;
	revision: number;
};
export const voice = store<Recording | null>(null);
export const voiceLevel = store(0);
export function isRecording(recording: Recording | null) {
	const status = recording?.status;
	return (
		status === "starting" || status === "listening" || status === "stopping"
	);
}
let cleanup: (() => void) | undefined;
let sendAfterStop: { id: string; model: string } | undefined;
function ownsDraft(recording: Recording) {
	return (
		!!tabsStore.get().byId[recording.tabId] &&
		workspacePathStore.get() === recording.workspace &&
		chatConnection.get().revision === recording.revision
	);
}
function active(recording: Recording) {
	return (
		ownsDraft(recording) &&
		tabsStore.get().activeTabId === recording.tabId &&
		rightSidebarOpen(sidebarsStore.get()) &&
		!!chatConnection.get().account?.connected &&
		!!chatConnection.get().account?.sharing
	);
}
export async function startVoice(tabId: TabId) {
	const connection = chatConnection.get();
	const tab = tabsStore.get().byId[tabId];
	if (
		isRecording(voice.get()) ||
		!tab ||
		desktopApi.platform !== "darwin" ||
		connection.busy ||
		chatSession.get().checking
	)
		return;
	const recording: Recording = {
		id: crypto.randomUUID(),
		tabId,
		workspace: workspacePathStore.get(),
		revision: connection.revision,
		status: "starting",
	};
	if (!active(recording)) return;
	const base = tab.chat?.draft ?? "";
	cleanup?.();
	sendAfterStop = undefined;
	voiceLevel.set(0);
	voice.set(recording);
	const finish = (event: VoiceEvent) => {
		const current = voice.get();
		if (current?.id !== event.id || !isRecording(current)) return;
		// Audio ticks only update the meter, keeping editor and transcript renders quiet.
		if (event.level !== undefined) {
			voiceLevel.set(current.status === "listening" ? event.level : 0);
			if (event.text === undefined && event.error === undefined) return;
		}
		if (event.status !== "listening") voiceLevel.set(0);
		if (event.text !== undefined && ownsDraft(current)) {
			const draft = [base, event.text].filter(Boolean).join("\n");
			updateTabChat(tabId, (chat) =>
				editChatDraft(chat, draft.slice(0, CHAT_TEXT_LIMIT)),
			);
			if (draft.length > CHAT_TEXT_LIMIT) stopVoice();
		}
		const status =
			voice.get()?.status === "stopping" && event.status === "listening"
				? "stopping"
				: event.status;
		// Final words enter the draft before observers can send the completed recording.
		voice.set({ ...recording, ...event, status });
		if (status === "stopped" || status === "error") {
			const pending = sendAfterStop;
			sendAfterStop = undefined;
			cleanup?.();
			cleanup = undefined;
			if (
				status === "stopped" &&
				pending?.id === recording.id &&
				active(recording)
			)
				void sendChat(tabId, pending.model);
		}
	};
	const unsubscribe = desktopApi.onVoice(finish);
	const check = () => {
		if (!active(recording)) {
			sendAfterStop = undefined;
			stopVoice();
		}
	};
	const state = appStore.subscribe(check);
	const account = chatConnection.subscribe(check);
	cleanup = () => {
		unsubscribe();
		state();
		account();
	};
	try {
		await desktopApi.voiceStart(recording.id);
	} catch {
		finish({
			id: recording.id,
			status: "error",
			error: "Could not start recording. Please try again.",
		});
	}
}
export function stopVoice() {
	const current = voice.get();
	if (!current || !isRecording(current) || current.status === "stopping")
		return;
	voiceLevel.set(0);
	voice.set({ ...current, status: "stopping" });
	void desktopApi.voiceStop(current.id).catch(() => {
		if (voice.get()?.id !== current.id) return;
		sendAfterStop = undefined;
		cleanup?.();
		cleanup = undefined;
		voice.set({
			...current,
			status: "error",
			error: "Could not finish recording. Please try again.",
		});
	});
}
export function sendVoice(model: string) {
	const current = voice.get();
	if (
		!current ||
		!isRecording(current) ||
		!active(current) ||
		chatConnection.get().sending
	)
		return;
	sendAfterStop = { id: current.id, model };
	stopVoice();
}
if (import.meta.hot)
	import.meta.hot.dispose(() => {
		stopVoice();
		cleanup?.();
	});
