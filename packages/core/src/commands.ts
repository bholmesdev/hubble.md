import { type CommandId, getCommandBinding } from "@hubble.md/editor";
import { keymatch } from "keymatch";
import { useEventListener } from "./events.js";

type KeyCommand = (
	| { command: CommandId }
	| { shortcut: string }
	| { key: string }
) & {
	enabled: () => boolean;
	run: (event: KeyboardEvent) => void;
};

export function useWindowCommands(
	commands: readonly KeyCommand[],
	{
		capture = false,
		enabled = true,
	}: { capture?: boolean; enabled?: boolean } = {},
) {
	useEventListener(
		enabled ? "window" : null,
		"keydown",
		(event) => {
			if (event.defaultPrevented) return;
			for (const command of commands) {
				if (!matches(event, command) || !command.enabled()) continue;
				event.preventDefault();
				command.run(event);
				break;
			}
		},
		{ capture },
	);
}

function matches(event: KeyboardEvent, command: KeyCommand) {
	if ("key" in command) return event.key === command.key;
	const binding =
		"command" in command
			? getCommandBinding(command.command)
			: command.shortcut;
	return binding != null && keymatch(event, binding);
}
