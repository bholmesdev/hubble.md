// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { createDesktopApi, loadStoreActions } from "../store/testUtils";

it("returns the composer to editable review when dictation stops", async () => {
	Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
	const browser = window;
	const api = Object.assign(createDesktopApi(), { platform: "darwin" });
	const app = await loadStoreActions(api);
	vi.stubGlobal("window", browser);
	Object.defineProperty(window, "desktopApi", {
		value: api,
		configurable: true,
	});
	await app.loadPath("/notes/a.md");
	const tabId = app.tabsStore.get().activeTabId ?? "";
	const { openSidebar } = await import("../lib/layout");
	const { chatConnection } = await import("../store/chatConnection");
	const { voice } = await import("../store/voice");
	const { ChatPanel } = await import("./ChatPanel");
	chatConnection.set({
		...chatConnection.get(),
		account: { connected: true, sharing: true, label: "Test", expiresAt: null },
		models: [{ slug: "model", name: "Model" }],
	});
	openSidebar("right");
	const recording = {
		id: "recording",
		tabId,
		workspace: app.workspacePathStore.get(),
		revision: chatConnection.get().revision,
		status: "listening" as const,
	};
	voice.set(recording);
	const host = document.createElement("div");
	document.body.append(host);
	const root = createRoot(host);
	try {
		await act(async () =>
			root.render(<ChatPanel fullHeight={false} onOpenSettings={() => {}} />),
		);
		expect(host.querySelector('[aria-label="Stop recording"]')).not.toBeNull();
		expect(
			host.querySelector('[role="textbox"]')?.getAttribute("contenteditable"),
		).toBe("false");
		await act(async () => {
			voice.set({ ...recording, status: "stopped", text: "A final sentence." });
		});
		expect(host.querySelector('[aria-label="Record message"]')).not.toBeNull();
		expect(host.querySelector('[aria-label="Stop recording"]')).toBeNull();
		expect(
			host.querySelector('[role="textbox"]')?.getAttribute("contenteditable"),
		).toBe("true");
	} finally {
		await act(async () => root.unmount());
		host.remove();
		vi.unstubAllGlobals();
	}
});
