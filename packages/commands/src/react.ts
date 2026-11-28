import { keymatch } from "keymatch";
import { useEffect, useEffectEvent, useSyncExternalStore } from "react";
import {
	type CommandId,
	commandRegistry,
	getCommandBinding,
	getCommandBindings,
	resolveCommandBinding,
	subscribeCommandBindings,
} from "./registry.js";

type KeyCommand = (
	| { command: CommandId }
	| { shortcut: string }
	| { key: string }
) & {
	enabled?: (event: KeyboardEvent) => boolean;
	run: (event: KeyboardEvent) => void;
};

// Native capture runs before bubble. Within each phase, closer scopes get the first match.
const scopeOrder = ["dialog", "editor", "app"] as const;
type Scope = (typeof scopeOrder)[number];
type Registration = (event: KeyboardEvent) => boolean;

export function useCommandBindings() {
	return useSyncExternalStore(
		subscribeCommandBindings,
		getCommandBindings,
		getCommandBindings,
	);
}

export function useWindowCommands(
	commands: readonly KeyCommand[],
	{
		scope,
		capture = false,
		enabled = true,
	}: { scope: Scope; capture?: boolean; enabled?: boolean },
) {
	const dispatch = useEffectEvent((event: KeyboardEvent) => {
		for (const command of commands) {
			if (!matches(event, command) || command.enabled?.(event) === false)
				continue;
			event.preventDefault();
			command.run(event);
			return true;
		}
		return false;
	});

	useEffect(() => {
		if (!enabled) return;
		return subscribe(scope, capture, (event) => dispatch(event));
	}, [scope, capture, enabled]);
}

export function matchesCommandShortcut(
	event: KeyboardEvent,
	command: CommandId,
) {
	const binding = getCommandBinding(command);
	return binding != null && keymatch(event, binding);
}

export function isAssignedShortcut(event: KeyboardEvent) {
	const bindings = getCommandBindings();
	return (Object.keys(commandRegistry) as CommandId[]).some((command) => {
		const binding = resolveCommandBinding(command, bindings);
		return binding != null && keymatch(event, binding);
	});
}

function matches(event: KeyboardEvent, command: KeyCommand) {
	if ("key" in command) return event.key === command.key;
	if ("command" in command)
		return matchesCommandShortcut(event, command.command);
	return keymatch(event, command.shortcut);
}

function subscribe(scope: Scope, capture: boolean, run: Registration) {
	const registrations = capture ? captureCommands : bubbleCommands;
	const size = registrations.size;
	const listener = capture ? dispatchCapture : dispatchBubble;
	registrations.set(run, scope);
	if (size === 0) window.addEventListener("keydown", listener, capture);
	return () => {
		registrations.delete(run);
		if (registrations.size === 0)
			window.removeEventListener("keydown", listener, capture);
	};
}

const captureCommands = new Map<Registration, Scope>();
const bubbleCommands = new Map<Registration, Scope>();

function dispatchCapture(event: KeyboardEvent) {
	dispatchCommands(event, captureCommands);
}

function dispatchBubble(event: KeyboardEvent) {
	dispatchCommands(event, bubbleCommands);
}

function dispatchCommands(
	event: KeyboardEvent,
	registrations: Map<Registration, Scope>,
) {
	if (event.defaultPrevented) return;
	const entries = [...registrations];
	for (const scope of scopeOrder) {
		for (const [run, registeredScope] of entries) {
			if (registeredScope !== scope || !registrations.has(run)) continue;
			if (run(event) || event.defaultPrevented) return;
		}
	}
}
