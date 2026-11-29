import { store } from "@simplestack/store";
import { useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { desktopApi } from "../desktopApi";

// No -g, so the skills CLI asks which agents and folder to install into.
export const INSTALL_COMMAND = "npx skills add bholmesdev/hubble.md";
const POLL_INTERVAL_MS = 2000;

/** Skill folders the last install skipped, shown by SkippedSkillsDialog. */
export const skippedSkillsStore = store<string[]>([]);

/**
 * Installs the bundled skills. The empty state's Install button and the Help
 * menu both call this, so they report skipped skills the same way.
 */
export async function installHubbleSkills(): Promise<void> {
	try {
		const skipped = await desktopApi.installHubbleSkills();
		if (skipped.length > 0) skippedSkillsStore.set(skipped);
	} catch (error) {
		toast.error("Failed to install skills", {
			description: error instanceof Error ? error.message : String(error),
		});
	}
}

/**
 * Checks whether every Hubble skill is installed for a workspace. Detection runs
 * in the main process so it can read agent skill folders both inside the
 * workspace and in the user's home dir, which sit outside the renderer's granted
 * file scope. It matches known skill directory names; see the
 * desktop:detect-hubble-skills handler for the exact locations checked.
 */
export async function hasHubbleSkillsInstalled(
	workspacePath?: string,
): Promise<boolean> {
	try {
		return await desktopApi.detectHubbleSkills(workspacePath);
	} catch {
		return false;
	}
}

type SkillsStatus = {
	installed: boolean | null;
	listeners: Set<() => void>;
	check: () => Promise<void>;
	stop: () => void;
};

const statuses = new Map<string | undefined, SkillsStatus>();

/** Poll only while a consumer displays this workspace's skill status. */
export function subscribeHubbleSkills(
	workspacePath: string | undefined,
	notify: () => void,
) {
	let status = statuses.get(workspacePath);
	if (!status) {
		status = watchSkills(workspacePath);
		statuses.set(workspacePath, status);
	}
	status.listeners.add(notify);
	return () => {
		status.listeners.delete(notify);
		if (status.listeners.size === 0) {
			statuses.delete(workspacePath);
			status.stop();
		}
	};
}

export function readHubbleSkills(workspacePath?: string) {
	return statuses.get(workspacePath)?.installed ?? null;
}

function watchSkills(workspacePath?: string): SkillsStatus {
	let active = true;
	let request = 0;
	let timer: ReturnType<typeof setTimeout> | undefined;
	const status: SkillsStatus = {
		installed: null,
		listeners: new Set(),
		check: async () => {
			clearTimeout(timer);
			const current = ++request;
			const installed = await hasHubbleSkillsInstalled(workspacePath);
			if (!active || current !== request) return;
			if (status.installed !== installed) {
				status.installed = installed;
				for (const listener of status.listeners) listener();
			}
			if (!installed && active) timer = setTimeout(check, POLL_INTERVAL_MS);
		},
		stop: () => {
			active = false;
			clearTimeout(timer);
			window.removeEventListener("focus", check);
		},
	};
	const check = () => {
		void status.check();
	};
	window.addEventListener("focus", check);
	check();
	return status;
}

export function useHubbleSkills(workspacePath?: string) {
	const [installing, setInstalling] = useState(false);
	const installed = useSyncExternalStore(
		(notify) => subscribeHubbleSkills(workspacePath, notify),
		() => readHubbleSkills(workspacePath),
		() => null,
	);

	const install = async () => {
		setInstalling(true);
		await installHubbleSkills();
		await statuses.get(workspacePath)?.check();
		setInstalling(false);
	};

	return { installed, installing, install };
}
