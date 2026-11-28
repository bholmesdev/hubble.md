import { useState } from "react";

/** Keep an exiting overlay in the space calculation until its slide finishes. */
export function useSidebarPresence(open: boolean, overlay: boolean) {
	const [phase, setPhase] = useState({ open, exiting: false });
	if (phase.open !== open) {
		setPhase({ open, exiting: !open && overlay });
	} else if (!overlay && phase.exiting) {
		setPhase({ open, exiting: false });
	}
	return {
		present: open || phase.exiting,
		onExited: () =>
			setPhase((current) =>
				current.exiting ? { ...current, exiting: false } : current,
			),
	};
}
