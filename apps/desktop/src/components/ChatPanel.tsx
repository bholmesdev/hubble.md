import { CHAT_LIMIT_ERROR, type ChatAttachment } from "@hubble.md/chat";
import { useWindowCommands } from "@hubble.md/commands/react";
import { Button, useCommandShortcutLabel } from "@hubble.md/ui";
import { useStoreValue } from "@simplestack/store/react";
import { useRef, useState } from "react";
import MingcuteBugLine from "~icons/mingcute/bug-line";
import MingcuteEditLine from "~icons/mingcute/edit-line";
import MingcuteMicLine from "~icons/mingcute/mic-line";
import MingcuteSidebarRightLine from "~icons/mingcute/sidebar-right-line";
import MingcuteStopFill from "~icons/mingcute/stop-fill";
import { desktopApi } from "../desktopApi";
import { isEditableFile } from "../lib/filePath";
import { closeSidebar } from "../lib/layout";
import { isVirtualPath } from "../lib/newTabPage";
import { resolveRelativeLinkPath } from "../lib/relativeLinkPath";
import { rightSidebarOpen } from "../lib/sidebarMachine";
import { windowControlsInset } from "../lib/windowChrome";
import { loadPath, setTerminalOpen } from "../store/actions";
import {
	attempt,
	chatConnection,
	refreshChatConnection,
} from "../store/chatConnection";
import { getChatConnectionState } from "../store/chatConnectionState";
import { chatSession, sendChat, stopChat } from "../store/chatSession";
import { sidebarsStore, viewerStore, workspacePathStore } from "../store/state";
import {
	chatSelection,
	EMPTY_CHAT,
	toggleChatPanel,
	updateTabChat,
} from "../store/tabChat";
import { tabsStore } from "../store/tabStore";
import {
	isRecording,
	sendVoice,
	startVoice,
	stopVoice,
	voice,
} from "../store/voice";
import { ChatAttachments } from "./ChatAttachments";
import { ChatComposer } from "./ChatComposer";
import { ChatConnectionControls } from "./ChatConnectionControls";
import { ChatMark } from "./ChatMark";
import { ChatModelPicker } from "./ChatModelPicker";
import { ChatPayloads } from "./ChatPayloads";
import { ChatReply } from "./ChatReply";
import { ChatTranscript } from "./ChatTranscript";
import { RightSidebarFrame } from "./RightSidebarFrame";
import { SendArrow } from "./SendArrow";
import { VoiceMeter } from "./VoiceMeter";

export function ChatPanel({
	onExited,
	onOpenSettings,
	fullHeight,
}: {
	onOpenSettings: () => void;
	fullHeight: boolean;
	onExited?: () => void;
}) {
	const open = useStoreValue(sidebarsStore, rightSidebarOpen);
	const tabs = useStoreValue(tabsStore);
	const tabId = tabs.activeTabId;
	const tab = tabs.byId[tabId ?? ""];
	const chat = tab?.chat ?? EMPTY_CHAT;
	const attachments = chat.attachments ?? [];
	const connection = useStoreValue(chatConnection);
	const session = useStoreValue(chatSession);
	const recording = useStoreValue(voice);
	const recordingHere =
		recording?.tabId === tabId &&
		recording.workspace === workspacePathStore.get();
	const transcribing = recordingHere && isRecording(recording);
	const doc = useStoreValue(viewerStore);
	const workspace = useStoreValue(workspacePathStore);
	const transcript = useRef<{
		node: HTMLDivElement;
		open: boolean;
		messages: typeof chat.messages;
	} | null>(null);
	const [scrolled, setScrolled] = useState(false);
	const [debugOpen, setDebugOpen] = useState(false);
	const closeTitle = useCommandShortcutLabel("Close Chat", "app.toggle-chat");
	useWindowCommands([{ command: "app.toggle-chat", run: toggleChatPanel }], {
		scope: "app",
		enabled: Boolean(tabId && tab?.path),
	});
	const attachTranscript = (node: HTMLDivElement | null) => {
		if (!node) return;
		const previous = transcript.current;
		transcript.current = { node, open, messages: chat.messages };
		if (
			open &&
			chat.messages.length &&
			(previous?.node !== node ||
				previous.open !== open ||
				previous.messages !== chat.messages)
		)
			node.scrollTo({ top: node.scrollHeight });
	};
	if (!tabId || !tab?.path) return null;
	const { busy, models, error } = connection;
	const ready = getChatConnectionState(connection).ready;
	const fileReady =
		isVirtualPath(tab.path) ||
		!isEditableFile(tab.path) ||
		(doc.currentPath === tab.path && doc.status === "ready");
	const model = models.some((item) => item.slug === chat.model)
		? chat.model
		: (models[0]?.slug ?? "");
	const hasDraft = Boolean(chat.draft.trim());
	const showStopResponse = connection.sending && !hasDraft && !transcribing;
	const newChatDisabled = !ready || connection.sending || transcribing;
	const startNewChat = () => {
		updateTabChat(tabId, () => ({ ...EMPTY_CHAT, model }));
		chatSession.set({ ...chatSession.get(), error: null });
	};
	const alert = session.error || error;
	const atChatLimit = alert === CHAT_LIMIT_ERROR;
	const send = () => {
		if (transcribing) sendVoice(model);
		else void sendChat(tabId, model);
	};
	const revealSelection = (attachment: ChatAttachment) => {
		void attempt(async () => {
			if (viewerStore.get().currentPath !== attachment.path)
				await loadPath(attachment.path, { tab: tabId });
			if (tabsStore.get().activeTabId !== tabId) return;
			if (
				viewerStore.get().currentPath !== attachment.path ||
				viewerStore.get().status !== "ready"
			)
				throw new Error("Could not open the selection’s file.");
			chatSelection.set({ ...attachment, tabId });
		}).then((result) => {
			if (!result.ok)
				chatSession.set({ ...chatSession.get(), error: result.error });
		});
	};
	const removeAttachment = (id: string) => {
		updateTabChat(tabId, (chat) => ({
			...chat,
			attachments: (chat.attachments ?? []).filter((item) => item.id !== id),
		}));
	};
	function openLink(href: string) {
		void attempt(async () => {
			if (/^https?:|^mailto:/i.test(href)) {
				await desktopApi.openExternalUrl(href);
				return;
			}
			if (!workspace || href.startsWith("#")) return;
			const path = resolveRelativeLinkPath({
				href: decodeURIComponent(href),
				currentFilePath: `${workspace}/chat.md`,
				workspacePath: workspace,
			});
			const result = await desktopApi.openPathFromLink(path);
			if (result.kind === "file") await loadPath(result.path);
		});
	}
	return (
		<RightSidebarFrame
			id="chat-sidebar"
			label="Chat"
			resizeLabel="Resize chat panel"
			className="text-sm [--chat-content-width:46rem]"
			onExited={onExited}
			open={open}
			fullHeight={fullHeight}
			toggle={
				<div className="flex items-center gap-1">
					{import.meta.env.DEV && ready ? (
						<Button
							variant="ghost"
							size="icon-sm"
							aria-label="Show API payloads"
							title={debugOpen ? "Hide API payloads" : "Show API payloads"}
							aria-pressed={debugOpen}
							className={debugOpen ? "bg-muted text-foreground" : undefined}
							onClick={() => setDebugOpen(!debugOpen)}
						>
							<MingcuteBugLine aria-hidden="true" className="size-4" />
						</Button>
					) : null}
					<Button
						variant="ghost"
						size="icon-sm"
						aria-label="Close Chat"
						title={closeTitle}
						aria-expanded={true}
						aria-controls="chat-sidebar"
						className="bg-muted text-foreground"
						onClick={() => closeSidebar("right")}
					>
						<MingcuteSidebarRightLine className="size-4" />
					</Button>
				</div>
			}
		>
			<header
				style={
					fullHeight
						? {
								paddingInlineEnd: `max(8px, ${windowControlsInset(desktopApi.platform)})`,
							}
						: undefined
				}
				className={`relative flex h-9 shrink-0 items-center justify-between px-2 [&_button]:[-webkit-app-region:no-drag] ${fullHeight ? "[-webkit-app-region:drag]" : ""} after:pointer-events-none after:absolute after:inset-x-4 after:bottom-0 after:mx-auto after:max-w-[calc(var(--chat-content-width)-2rem)] after:border-b after:border-dashed ${scrolled ? "after:border-border" : "after:border-transparent"}`}
			>
				<Button
					variant="ghost"
					size="icon-sm"
					aria-label="New chat"
					title="New chat"
					disabled={newChatDisabled}
					onClick={startNewChat}
				>
					<MingcuteEditLine className="size-4" />
				</Button>
			</header>
			{!ready ? (
				<div className="flex min-h-0 flex-1 items-center justify-center overflow-y-auto p-6">
					<div className="flex w-full max-w-[250px] flex-col gap-3">
						<ChatMark />
						<h2 className="text-center text-lg font-semibold">
							Chat with your notes
						</h2>
						<p className="mb-3 text-center text-xs leading-relaxed text-muted-foreground">
							Work with your agents to draft notes, leave comments, and connect
							ideas across files
						</p>
						<ChatConnectionControls variant="panel" />
						<Button
							variant="ghost"
							className="h-auto self-center px-0 py-1 text-sm font-normal hover:bg-transparent"
							onClick={() => {
								setTerminalOpen(true);
								closeSidebar("right");
							}}
						>
							Use the terminal
						</Button>
					</div>
				</div>
			) : (
				<>
					<div
						ref={attachTranscript}
						onScroll={(event) => setScrolled(event.currentTarget.scrollTop > 0)}
						role="log"
						aria-label="Chat messages"
						aria-live="off"
						className="min-h-0 flex-1 overflow-y-auto"
					>
						<div className="mx-auto w-full max-w-(--chat-content-width) space-y-5 p-4">
							{chat.messages.map((message, index) => (
								<article
									key={message.id}
									aria-label={
										message.role === "user" ? "Your message" : "Chat reply"
									}
									className="space-y-2"
								>
									<ChatAttachments
										attachments={(message.attachments ?? []).filter(
											(item) => item.offset === undefined,
										)}
									/>
									{message.role === "user" ? (
										<div className="ms-auto w-fit max-w-[min(85%,32rem)] rounded-lg bg-brand px-4 py-3 text-primary-foreground">
											<ChatTranscript
												text={message.text}
												attachments={message.attachments ?? []}
												onReveal={revealSelection}
											/>
										</div>
									) : (
										<ChatReply
											message={message}
											activity={session.activity}
											onOpenLink={openLink}
										/>
									)}
									{message.status === "stopped" ||
									message.status === "failed" ? (
										<p className="text-xs text-muted-foreground">
											{message.status === "stopped"
												? "Stopped"
												: "Reply incomplete"}
										</p>
									) : null}
									{import.meta.env.DEV && debugOpen ? (
										<ChatPayloads
											requestId={
												message.role === "user"
													? (chat.messages[index + 1]?.id ?? message.id)
													: message.id
											}
											request={message.role === "user"}
										/>
									) : null}
								</article>
							))}
						</div>
					</div>
					<div className="shrink-0 border-t border-border">
						<div className="mx-auto w-full max-w-(--chat-content-width) space-y-2 px-4 pb-3 pt-2">
							{alert ? (
								<p
									role="alert"
									className={`text-xs ${atChatLimit ? "text-muted-foreground" : "text-destructive"}`}
								>
									{alert}
									{atChatLimit ? (
										<>
											{" "}
											<button
												type="button"
												className="cursor-pointer whitespace-nowrap underline underline-offset-2 focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-50"
												disabled={newChatDisabled}
												onClick={startNewChat}
											>
												Start new chat
											</button>
										</>
									) : null}
								</p>
							) : null}
							{recordingHere &&
							(recording.status === "error" ||
								recording.status === "starting" ||
								recording.status === "stopping") ? (
								<p
									className="text-xs text-muted-foreground"
									role={recording.status === "error" ? "alert" : "status"}
								>
									{recording.status === "starting"
										? "Starting…"
										: recording.status === "stopping"
											? "Finishing transcript…"
											: recording.error}
								</p>
							) : null}
							{!models.length && !busy ? (
								<Button
									variant="outline"
									size="sm"
									onClick={() => void refreshChatConnection()}
								>
									Try again
								</Button>
							) : null}
							{!fileReady && doc.status === "error" ? (
								<Button
									variant="ghost"
									size="sm"
									onClick={() => void loadPath(tab.path)}
								>
									Try opening file again
								</Button>
							) : null}
							<ChatAttachments
								attachments={attachments.filter(
									(item) => item.offset === undefined,
								)}
								onRemove={removeAttachment}
							/>
							<ChatComposer
								readOnly={transcribing}
								placeholder={transcribing ? "Recording..." : "Let's discuss..."}
								attachments={attachments}
								onReveal={revealSelection}
								key={tabId}
								text={chat.draft}
								onEdit={(draft, attachments) =>
									updateTabChat(tabId, (current) => ({
										...current,
										draft,
										attachments,
									}))
								}
								onSend={send}
							/>
							<div className="flex items-center gap-3">
								<ChatModelPicker
									active={open}
									models={models}
									value={model}
									disabled={
										connection.sending || busy || !models.length || transcribing
									}
									onValueChange={(model) =>
										updateTabChat(tabId, (current) => ({ ...current, model }))
									}
								/>
								{error || (!models.length && !busy) ? (
									<Button
										variant="ghost"
										size="icon-sm"
										aria-label="Chat settings"
										title="Chat settings"
										onClick={onOpenSettings}
									>
										···
									</Button>
								) : null}
								<div className="ms-auto flex items-center gap-2">
									{recordingHere && recording.status === "listening" ? (
										<VoiceMeter />
									) : null}
									{desktopApi.platform === "darwin" ? (
										<Button
											variant="ghost"
											size="icon-sm"
											aria-label={
												transcribing ? "Stop recording" : "Record message"
											}
											title={transcribing ? "Stop recording" : "Record message"}
											disabled={
												busy ||
												session.checking ||
												recording?.status === "stopping"
											}
											onClick={() =>
												transcribing ? stopVoice() : void startVoice(tabId)
											}
										>
											{transcribing ? (
												<MingcuteStopFill className="size-4 text-destructive" />
											) : (
												<MingcuteMicLine className="size-4" />
											)}
										</Button>
									) : null}
									{showStopResponse ? (
										<Button
											size="icon-sm"
											aria-label="Stop response"
											title="Stop response"
											onClick={stopChat}
										>
											<MingcuteStopFill aria-hidden="true" className="size-4" />
										</Button>
									) : (
										<Button
											size="icon-sm"
											aria-label="Send message"
											title="Send message"
											disabled={
												(!hasDraft && !transcribing) ||
												!model ||
												!fileReady ||
												busy ||
												session.checking
											}
											onClick={send}
										>
											<SendArrow />
										</Button>
									)}
								</div>
							</div>
						</div>
					</div>
				</>
			)}
		</RightSidebarFrame>
	);
}
