import { type ComponentPropsWithoutRef, type ReactNode, useState } from "react";
import { cn } from "../lib/utils";
import styles from "./SidebarVisibility.module.css";

/** Keep overlay controls outside the moving content so their hit targets stay put. */
export function SidebarVisibility({
	open,
	overlay,
	side,
	fixedContent,
	onExited,
	contentClassName,
	children,
	className,
	...props
}: ComponentPropsWithoutRef<"div"> & {
	open: boolean;
	overlay: boolean;
	side: "left" | "right";
	fixedContent?: ReactNode;
	onExited?: () => void;
	contentClassName?: string;
}) {
	const [visible, setVisible] = useState(open);
	if (!open && visible) setVisible(false);
	const attachContent = (content: HTMLDivElement | null) => {
		if (!content) return;
		if (open && !visible) {
			// Let the container query place the closed panel before starting its entry slide.
			let frame = requestAnimationFrame(() => {
				frame = requestAnimationFrame(() => setVisible(true));
			});
			return () => cancelAnimationFrame(frame);
		}
		if (!open && overlay && onExited) {
			let current = true;
			// CSS owns timing and reduced motion. Finished promises also settle on cancellation.
			const animations = content.getAnimations?.() ?? [];
			void Promise.allSettled(
				animations.map((animation) => animation.finished),
			).then(() => {
				if (current) onExited();
			});
			return () => {
				current = false;
			};
		}
	};

	return (
		<div
			{...props}
			className={cn(styles.root, className)}
			data-open={open}
			data-overlay={overlay}
			data-side={side}
			inert={!open}
			aria-hidden={!open}
		>
			<div
				ref={attachContent}
				data-visible={visible}
				inert={!visible}
				aria-hidden={!visible}
				className={cn(styles.content, contentClassName)}
			>
				{children}
			</div>
			{open ? fixedContent : null}
		</div>
	);
}
