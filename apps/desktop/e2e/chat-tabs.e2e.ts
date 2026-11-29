import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
	type ElectronApplication,
	_electron as electron,
	expect,
	type Page,
	test,
} from "@playwright/test";

const appDir = path.resolve(import.meta.dirname, "..");
const chat = (page: Page) => page.getByRole("complementary", { name: "Chat" });
const composer = (page: Page) =>
	chat(page).getByRole("textbox", { name: "Message Chat", exact: true });

// Keep real preload, rendering, and persistence without account credentials or network requests.
async function fakeChat(app: ElectronApplication) {
	await app.evaluate(({ ipcMain }) => {
		for (const name of ["account", "models", "send"])
			ipcMain.removeHandler(`desktop:chat-${name}`);
		ipcMain.handle("desktop:chat-account", () => ({
			connected: true,
			sharing: true,
			label: "E2E account",
			expiresAt: Date.now() + 3600000,
		}));
		ipcMain.handle("desktop:chat-models", () => [
			{ slug: "test-model", name: "Test model" },
			{ slug: "other-model", name: "Other model" },
		]);
		ipcMain.handle("desktop:chat-send", () => ({
			status: "complete",
			text: "Remembered reply",
		}));
	});
}

async function launchWorkspace(
	workspace: string,
	profile: string,
	connected = false,
) {
	const app = await electron.launch({
		args: [appDir],
		env: {
			...process.env,
			ELECTRON_RENDERER_URL: "",
			HUBBLE_DESKTOP_DEV_USER_DATA: profile,
			HUBBLE_DESKTOP_DEV_WORKSPACE: workspace,
		},
	});
	const page = await app.firstWindow();
	if (connected) {
		await fakeChat(app);
		await page.reload();
	}
	await page.getByRole("button", { name: "Folders", exact: true }).click();
	return { app, page };
}

test("restores a tab’s conversation and draft after restarting Electron", async () => {
	const root = await fs.mkdtemp(path.join(os.tmpdir(), "hubble-chat-restart-"));
	const workspace = path.join(root, "workspace");
	await fs.mkdir(workspace);
	await fs.writeFile(path.join(workspace, "note.md"), "# Note\n\nTest note.\n");
	let app: ElectronApplication | undefined;
	async function launch() {
		const launched = await launchWorkspace(
			workspace,
			path.join(root, "user-data"),
			true,
		);
		app = launched.app;
		const page = launched.page;
		return page;
	}
	try {
		let page = await launch();
		await expect(composer(page)).toBeVisible();
		await composer(page).fill("Remember this conversation");
		await composer(page).press("Enter");
		await expect(chat(page).getByRole("log")).toContainText("Remembered reply");
		await page
			.getByRole("tree")
			.getByRole("button", { name: "note.md", exact: true })
			.click();
		await composer(page).fill("Unsent draft");
		await app?.close();
		page = await launch();
		await expect(composer(page)).toHaveText("Unsent draft");
		await expect(chat(page).getByRole("log")).toContainText(
			"Remember this conversation",
		);
		await expect(chat(page).getByRole("log")).toContainText("Remembered reply");
	} finally {
		await app?.close();
		await fs.rm(root, { recursive: true, force: true });
	}
});

test("owns Chat model popups and dismisses overlays with Escape", async () => {
	// Hidden Linux windows pace UI interactions slowly across this menu lifecycle.
	test.setTimeout(60_000);
	const root = await fs.mkdtemp(path.join(os.tmpdir(), "hubble-chat-menu-"));
	const workspace = path.join(root, "workspace");
	await fs.mkdir(workspace);
	let app: ElectronApplication | undefined;
	try {
		const launched = await launchWorkspace(
			workspace,
			path.join(root, "user-data"),
			true,
		);
		app = launched.app;
		const page = launched.page;
		await page.locator("main").evaluate((main) => {
			main.style.width = "600px";
		});
		await expect(chat(page)).not.toBeVisible();
		await page.keyboard.press("ControlOrMeta+Alt+b");
		await expect(chat(page)).toBeVisible();
		const model = page.getByRole("combobox", { name: "Chat model" });
		await model.click();
		await page
			.getByRole("option", { name: "Other model", exact: true })
			.click();
		await expect(chat(page)).toBeVisible();
		await expect(model).toHaveText("Other model");
		await expect(page.getByRole("listbox")).not.toBeVisible();
		await model.click();
		await expect(model).toHaveAttribute("aria-expanded", "true");
		await expect(page.getByRole("listbox")).toBeVisible();
		await expect(chat(page)).toBeVisible();
		await page.keyboard.press("Escape");
		await expect(page.getByRole("listbox")).not.toBeVisible();
		await expect(chat(page)).toBeVisible();
		await page
			.getByRole("button", { name: "Close Chat", exact: true })
			.press("Escape");
		await expect(chat(page)).not.toBeVisible();
		await page.locator("main").evaluate((main) => {
			main.style.width = "1200px";
		});
		await page.getByRole("button", { name: "Open Chat", exact: true }).click();
		await expect(model).toHaveText("Other model");
		await expect(page.getByRole("listbox")).not.toBeVisible();
		await model.click();
		await expect(page.getByRole("listbox")).toBeVisible();
		await page.locator("main").evaluate((main) => {
			main.style.width = "600px";
		});
		await expect(chat(page)).not.toBeVisible();
		await expect(page.getByRole("listbox")).not.toBeVisible();
	} finally {
		await app?.close();
		await fs.rm(root, { recursive: true, force: true });
	}
});
