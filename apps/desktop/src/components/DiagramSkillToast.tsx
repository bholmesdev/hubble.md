import { useState } from "react";
import { toast } from "sonner";
import MingcuteCloseLine from "~icons/mingcute/close-line";
import { dirname } from "../lib/filePath";
import {
	installHubbleSkills,
	readHubbleSkills,
	subscribeHubbleSkills,
} from "../lib/hubbleSkills";
import { skillToastDismissedStore, workspacePathStore } from "../store/state";
import { ManualInstallModal } from "./ManualInstallModal";

const TOAST_ID = "hubble-skills";

/** Offer skills while the owning diagram session is active. */
export function offerDiagramSkills(path: string, onOpenSettings: () => void) {
	let workspace: string | undefined;
	let stopSkills: (() => void) | undefined;
	let visible = false;
	const sync = () => {
		const show =
			readHubbleSkills(workspace) === false && !skillToastDismissedStore.get();
		if (visible === show) return;
		visible = show;
		if (show) {
			toast.custom(() => <SkillToast onOpenSettings={onOpenSettings} />, {
				id: TOAST_ID,
				duration: Number.POSITIVE_INFINITY,
			});
		} else {
			toast.dismiss(TOAST_ID);
		}
	};
	const stopWorkspace = workspacePathStore.subscribe((workspacePath) => {
		stopSkills?.();
		workspace = workspacePath ?? dirname(path) ?? path;
		stopSkills = subscribeHubbleSkills(workspace, sync);
		sync();
	});
	const stopDismissed = skillToastDismissedStore.subscribe(sync);
	return () => {
		stopWorkspace();
		stopSkills?.();
		stopDismissed();
		if (visible) toast.dismiss(TOAST_ID);
	};
}

function SkillToast({ onOpenSettings }: { onOpenSettings: () => void }) {
	const [installing, setInstalling] = useState(false);
	const [manualOpen, setManualOpen] = useState(false);

	const install = async () => {
		setInstalling(true);
		await installHubbleSkills();
		toast.dismiss(TOAST_ID);
	};

	return (
		<div className="hubble-toast relative flex w-[var(--width)] flex-col gap-2 p-4">
			<button
				type="button"
				aria-label="Dismiss"
				// Closing it keeps it away for good, so point to Settings, which
				// can still install them.
				onClick={() => {
					skillToastDismissedStore.set(true);
					toast.custom(
						(hint) => (
							<div className="hubble-toast relative w-[var(--width)] p-4 pe-9">
								<button
									type="button"
									aria-label="Dismiss"
									onClick={() => toast.dismiss(hint)}
									className="absolute top-3 right-3 text-muted-foreground hover:text-foreground"
								>
									<MingcuteCloseLine className="size-3.5" />
								</button>
								<span className="hubble-toast-title">
									Install skills anytime from{" "}
									<button
										type="button"
										className="cursor-pointer underline underline-offset-2 focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
										onClick={() => {
											toast.dismiss(hint);
											onOpenSettings();
										}}
									>
										Settings
									</button>
									.
								</span>
							</div>
						),
						{ duration: 4000 },
					);
				}}
				className="absolute top-3 right-3 text-muted-foreground hover:text-foreground"
			>
				<MingcuteCloseLine className="size-3.5" />
			</button>
			<div className="flex flex-col gap-0.5 pe-5">
				<span className="hubble-toast-title">Let your agent edit diagrams</span>
				<span className="hubble-toast-description">
					Install the Hubble skills for your coding agents.
				</span>
			</div>
			<div className="flex gap-1.5">
				<button
					type="button"
					className="hubble-toast-cancel"
					disabled={installing}
					onClick={() => void install()}
				>
					{installing ? "Installing..." : "Install"}
				</button>
				<button
					type="button"
					className="hubble-toast-action"
					onClick={() => setManualOpen(true)}
				>
					Install manually
				</button>
			</div>
			<ManualInstallModal open={manualOpen} onOpenChange={setManualOpen} />
		</div>
	);
}
