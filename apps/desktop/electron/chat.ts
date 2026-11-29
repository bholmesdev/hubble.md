import path from "node:path";
import { ChatGPTAuth, ChatService, WorkspaceTools } from "@hubble.md/chat/node";
import { app, ipcMain, safeStorage, shell, type WebContents } from "electron";
import { z } from "zod/v4";
import type { ChatFileReply, ChatFileRequest } from "../src/desktopApi/chat";
import { isEditableFile } from "../src/lib/filePath";
import { chatAuthPage } from "./chatAuthPage";
import { listSidebarFiles, matchesGlob } from "./workspaceSidebar";

export function setupChatIpc(
	getContents: () => WebContents | undefined,
	getWorkspace: () => string | undefined = () => undefined,
) {
	const auth = new ChatGPTAuth({
		renderCallback: chatAuthPage,
		storagePath: path.join(
			app.getPath("userData"),
			"chatgpt",
			"connection.enc",
		),
		encrypt: (text) => {
			assertEncryption();
			return safeStorage.encryptString(text);
		},
		decrypt: (bytes) => {
			assertEncryption();
			return safeStorage.decryptString(bytes);
		},
		openBrowser: async (url) => {
			await shell.openExternal(url);
		},
	});
	const service = new ChatService(auth, getWorkspace);
	const pendingFiles = new Map<
		string,
		{ requestId: string; resolve: (reply: ChatFileReply) => void }
	>();
	function handle<T>(
		channel: string,
		handler: (input: T, sender: WebContents) => unknown,
	) {
		ipcMain.handle(channel, (event, input) => {
			if (
				event.sender !== getContents() ||
				event.senderFrame !== event.sender.mainFrame
			) {
				throw new Error("Chat is only available in the Hubble window.");
			}
			return handler(input, event.sender);
		});
	}
	handle("desktop:chat-file-reply", (input: ChatFileReply) => {
		const reply = z
			.object({
				requestId: z.string(),
				callId: z.string(),
				open: z.boolean(),
				text: z.string().max(256_000).optional(),
				diskContent: z.string().max(256_000).optional(),
				error: z.string().max(2000).optional(),
			})
			.parse(input);
		const pending = pendingFiles.get(reply.callId);
		if (pending?.requestId === reply.requestId) pending.resolve(reply);
	});

	handle("desktop:chat-check-budget", (input) => service.checkBudget(input));
	handle("desktop:chat-account", () => service.account());
	handle("desktop:chat-sign-in", () => service.signIn());
	handle("desktop:chat-cancel-sign-in", () => service.cancelSignIn());
	handle("desktop:chat-reset", () => service.reset());
	handle("desktop:chat-disconnect", () => service.disconnect());
	handle("desktop:chat-models", () => service.models());
	handle("desktop:chat-stop", (id) => {
		if (typeof id === "string") service.stop(id);
	});
	handle("desktop:chat-send", async (input, sender) => {
		// Navigation invalidates the editor bridge as well as the streamed reply.
		const destroyed = () => service.stop();
		sender.once("destroyed", destroyed);
		sender.once("did-start-loading", destroyed);
		try {
			return await service.send(input, {
				onPayload:
					import.meta.env.DEV && process.env.ELECTRON_RENDERER_URL
						? (id, round, direction, body) => {
								if (sender.isDestroyed() || body === undefined) return;
								const json = JSON.stringify(body, null, 2);
								const limit = 512_000;
								sender.send("desktop:chat-delta", {
									id,
									text: "",
									payload: {
										round,
										direction,
										json:
											json.length > limit
												? `${json.slice(0, limit)}\n… Payload truncated`
												: json,
									},
								});
							}
						: undefined,
				onDelta: ({ tool, ...delta }) => {
					if (!sender.isDestroyed())
						sender.send("desktop:chat-delta", {
							...delta,
							...(tool ? { activity: toolActivity(tool) } : {}),
						});
				},
				onWorkspaceChanged: () => {
					if (!sender.isDestroyed())
						sender.send("desktop:workspace-changed", { kind: "refresh" });
				},
				createTools: (workspace, signal, checkScope) => {
					const request = input as { id: string };
					const editor = async (
						operation: "read" | "write" | "delete",
						filePath: string,
						before?: string,
						after?: string,
					): Promise<ChatFileReply> => {
						checkScope();
						const callId = crypto.randomUUID();
						return new Promise((resolve, reject) => {
							const cleanup = () => {
								clearTimeout(timer);
								pendingFiles.delete(callId);
								signal.removeEventListener("abort", abort);
							};
							const abort = () => {
								cleanup();
								reject(new Error("Request stopped."));
							};
							const timer = setTimeout(() => {
								cleanup();
								reject(new Error("Editor did not respond. Try again."));
							}, 30_000);
							pendingFiles.set(callId, {
								requestId: request.id,
								resolve: (reply) => {
									cleanup();
									if (reply.error) reject(new Error(reply.error));
									else resolve(reply);
								},
							});
							signal.addEventListener("abort", abort, { once: true });
							sender.send("desktop:chat-file-request", {
								requestId: request.id,
								callId,
								workspacePath: workspace,
								path: filePath.split(path.sep).join("/"),
								operation,
								before,
								after,
							} satisfies ChatFileRequest);
						});
					};
					return workspace
						? new WorkspaceTools(
								workspace,
								{
									read: async (filePath) => {
										const reply = await editor("read", filePath);
										return reply.open
											? {
													text: reply.text ?? "",
													diskContent: reply.diskContent ?? "",
												}
											: null;
									},
									delete: async (filePath, before) => {
										if (!(await editor("delete", filePath, before)).open)
											throw new Error("File was not deleted.");
									},
									write: async (filePath, before, after) =>
										(await editor("write", filePath, before, after)).open,
								},
								signal,
								{
									isEditableFile,
									matchesGlob,
									listFiles: async (root) =>
										(await listSidebarFiles(root)).files.map((file) =>
											path.relative(root, file.path).split(path.sep).join("/"),
										),
								},
								checkScope,
							)
						: null;
				},
			});
		} finally {
			sender.removeListener("destroyed", destroyed);
			sender.removeListener("did-start-loading", destroyed);
		}
	});
	app.on("before-quit", () => {
		service.stop();
		service.cancelSignIn();
	});
}

function assertEncryption() {
	if (
		!safeStorage.isEncryptionAvailable() ||
		(process.platform === "linux" &&
			safeStorage.getSelectedStorageBackend() === "basic_text")
	) {
		throw new Error(
			"Chat sign-in needs an OS keychain. Unlock or configure your keychain and restart Hubble.",
		);
	}
}

function toolActivity(tool: { name: string; arguments: string }) {
	return (
		{
			list_files: "Finding files",
			search_content: "Searching files",
			read_file: "Reading files",
			apply_patch: tool.arguments.includes("*** Add File:")
				? "Creating files"
				: tool.arguments.includes("*** Delete File:")
					? "Deleting files"
					: "Updating files",
		}[tool.name] ?? "Thinking"
	);
}
