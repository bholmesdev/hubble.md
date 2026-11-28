import { Button, useCommandShortcutLabel } from "@hubble.md/ui";
import type { CSSProperties } from "react";
import MingcuteSidebarRightCollapseLine from "~icons/mingcute/sidebar-right-collapse-line";
import { openChatPanel } from "../store/tabChat";

export function ChatSidebarToggle({ className }: { className?: string }) {
	const title = useCommandShortcutLabel("Open Chat", "app.toggle-chat");
	return (
		<Button
			variant="ghost"
			size="icon-sm"
			aria-label="Open Chat"
			title={title}
			aria-expanded={false}
			aria-controls="chat-sidebar"
			onClick={openChatPanel}
			className={className}
			style={{ WebkitAppRegion: "no-drag" } as CSSProperties}
		>
			<MingcuteSidebarRightCollapseLine aria-hidden="true" className="size-4" />
		</Button>
	);
}
