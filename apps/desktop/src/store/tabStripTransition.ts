import { store } from "@simplestack/store";
import { flushSync } from "react-dom";
import { pathEquals } from "../lib/filePath";
import { appStore } from "./state";

function tabStripWanted() {
	const { tabs, workspace } = appStore.get();
	return tabs.order.length > 1 || workspace.workspacePath === null;
}

export const showTabStripStore = store(tabStripWanted());

/** Wait for the adjacent note to load so its title can slide into place. */
export function animateTabStrip() {
	let pending: ReturnType<typeof setTimeout> | undefined;
	let active: ViewTransition | undefined;
	const root = document.documentElement;
	const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
	let lastWanted = tabStripWanted();
	showTabStripStore.set(lastWanted);
	const switchStrip = (show: boolean) => {
		if (pending !== undefined) {
			clearTimeout(pending);
			pending = undefined;
		}
		if (!document.startViewTransition || reducedMotion.matches) {
			showTabStripStore.set(show);
			return;
		}
		root.dataset.tabStripTransition = "";
		const transition = document.startViewTransition(() => {
			if (active === transition && tabStripWanted() === show) {
				flushSync(() => showTabStripStore.set(show));
			}
		});
		active = transition;
		const clearTransition = () => {
			if (active === transition) {
				active = undefined;
				delete root.dataset.tabStripTransition;
			}
		};
		void transition.finished.then(clearTransition, clearTransition);
	};
	const stop = appStore.subscribe(({ tabs, document }) => {
		const show = tabStripWanted();
		if (show === showTabStripStore.get()) {
			if (pending !== undefined) clearTimeout(pending);
			pending = undefined;
			return;
		}
		const path = tabs.activeTabId ? tabs.byId[tabs.activeTabId]?.path : null;
		if (
			!path ||
			(document.status !== "loading" &&
				pathEquals(document.currentPath ?? "", path))
		) {
			if (lastWanted === show && active && pending === undefined) return;
			switchStrip(show);
		} else if (pending === undefined) {
			pending = setTimeout(() => switchStrip(show), 300);
		}
		lastWanted = show;
	});
	return () => {
		stop();
		clearTimeout(pending);
		active?.skipTransition();
		active = undefined;
		delete root.dataset.tabStripTransition;
	};
}
