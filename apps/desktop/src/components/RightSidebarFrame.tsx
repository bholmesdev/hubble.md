import { ResizableSidebar, SidebarVisibility } from "@hubble.md/ui";
import { useStoreValue } from "@simplestack/store/react";
import type { ReactNode } from "react";
import { desktopApi } from "../desktopApi";
import { closeSidebar, workspaceLayout } from "../lib/layout";
import { fileSidebarOpen, MIN_EDITOR_WIDTH } from "../lib/sidebarMachine";
import { windowControlsInset } from "../lib/windowChrome";
import { rightSidebarWidthStore, sidebarsStore } from "../store/state";

export function RightSidebarFrame({
	onExited,
	open,
	fullHeight,
	toggle,
	children,
	id,
	label,
	resizeLabel,
	className = "",
}: {
	id: string;
	label: string;
	resizeLabel: string;
	className?: string;
	open: boolean;
	fullHeight: boolean;
	onExited?: () => void;
	toggle: ReactNode;
	children: ReactNode;
}) {
	const width = useStoreValue(rightSidebarWidthStore);
	const layout = useStoreValue(workspaceLayout);
	const overlay = layout.mode !== "wide";
	const sidebarOpen = useStoreValue(sidebarsStore, fileSidebarOpen);
	// Leave the stationary left toggle exposed, plus the macOS controls at their current zoom.
	const gutter =
		desktopApi.platform === "darwin" ? layout.trafficLightInset + 36 : 44;
	const maxWidth = overlay
		? Math.max(0, layout.width - gutter)
		: Math.max(
				280,
				layout.width -
					MIN_EDITOR_WIDTH -
					(sidebarOpen ? layout.sidebarWidth : 0),
			);
	return (
		<SidebarVisibility
			data-sidebar-panel="right"
			onExited={onExited}
			open={open}
			overlay={overlay}
			side="right"
			className={
				overlay
					? undefined
					: `col-start-2 ${fullHeight ? "row-start-1 row-span-2" : "row-start-2"}`
			}
			fixedContent={
				<div
					className="absolute top-0 end-0 z-40 flex h-9 items-center px-2 [-webkit-app-region:no-drag]"
					style={{
						paddingInlineEnd: fullHeight
							? `max(8px, ${windowControlsInset(desktopApi.platform)})`
							: undefined,
					}}
				>
					{toggle}
				</div>
			}
		>
			<ResizableSidebar
				side="right"
				width={Math.min(width, maxWidth)}
				minWidth={Math.min(280, maxWidth)}
				maxWidth={maxWidth}
				onWidthChange={(next) => rightSidebarWidthStore.set(next)}
				onCollapse={() => closeSidebar("right")}
				resizeLabel={resizeLabel}
				id={id}
				aria-label={label}
				className={`h-full min-h-0 bg-background ${className} ${overlay ? "shadow-overlay" : ""}`}
			>
				{children}
			</ResizableSidebar>
		</SidebarVisibility>
	);
}
