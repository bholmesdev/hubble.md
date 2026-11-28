import {
	type ComponentPropsWithoutRef,
	type ReactNode,
	useEffect,
	useRef,
	useState,
} from "react";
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
	const content = useRef<HTMLDivElement>(null);
	const [visible, setVisible] = useState(open);
	if (!open && visible) setVisible(false);
	useEffect(() => {
		if (!open || visible) return;
		// Let the container query place the closed panel before starting its entry slide.
		let frame = requestAnimationFrame(() => {
			frame = requestAnimationFrame(() => setVisible(true));
		});
		return () => cancelAnimationFrame(frame);
	}, [open, visible]);
	useEffect(() => {
		if (open || !overlay || !onExited) return;
		let current = true;
		// CSS owns timing and reduced motion; waiting on its animations also handles cancellation.
		const animations = content.current?.getAnimations?.() ?? [];
		void Promise.allSettled(
			animations.map((animation) => animation.finished),
		).then(() => {
			if (current) onExited();
		});
		return () => {
			current = false;
		};
	}, [open, overlay, onExited]);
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
				ref={content}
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
