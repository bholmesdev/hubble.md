import { Modal, WorkspaceSwitcherMenu } from "@hubble.md/ui";
import { ConvexHttpClient } from "convex/browser";
import { useState } from "react";
import { categorizeError, describeError } from "../connection/convex-error";
import { useWorkspaceList } from "../connection/workspaces";
import { CreateWorkspaceForm } from "./CreateWorkspaceForm";

type Props = {
	url: string;
	currentWorkspaceId: string;
	currentWorkspaceName: string;
	onSelect: (id: string) => void;
	onDisconnect: () => void;
};

export function WorkspaceSwitcher({
	url,
	currentWorkspaceId,
	currentWorkspaceName,
	onSelect,
	onDisconnect,
}: Props) {
	const [open, setOpen] = useState(false);
	const [createOpen, setCreateOpen] = useState(false);
	const [client] = useState(() => new ConvexHttpClient(url));
	const result = useWorkspaceList(url);
	const workspaces = result.status === "ready" ? result.value : [];
	const error =
		result.status === "error"
			? describeError(categorizeError(result.error))
			: null;

	return (
		<>
			<WorkspaceSwitcherMenu
				label={currentWorkspaceName}
				title={currentWorkspaceName}
				open={open}
				onOpenChange={setOpen}
			>
				{error && (
					<div className="px-2 py-1 text-[11px] text-destructive">{error}</div>
				)}
				{workspaces.map((workspace) => (
					<WorkspaceSwitcherMenu.Item
						key={workspace._id}
						selected={workspace._id === currentWorkspaceId}
						onClick={() => {
							setOpen(false);
							if (workspace._id !== currentWorkspaceId) {
								onSelect(workspace._id);
							}
						}}
					>
						<span className="truncate">{workspace.name}</span>
					</WorkspaceSwitcherMenu.Item>
				))}
				<WorkspaceSwitcherMenu.Separator />
				<WorkspaceSwitcherMenu.Item
					onClick={() => {
						setOpen(false);
						setCreateOpen(true);
					}}
				>
					Create workspace
				</WorkspaceSwitcherMenu.Item>
				<WorkspaceSwitcherMenu.Item
					onClick={() => {
						setOpen(false);
						onDisconnect();
					}}
				>
					Disconnect
				</WorkspaceSwitcherMenu.Item>
			</WorkspaceSwitcherMenu>
			<Modal
				open={createOpen}
				onOpenChange={setCreateOpen}
				title="Create workspace"
			>
				<CreateWorkspaceForm
					client={client}
					onCreated={(id) => {
						setCreateOpen(false);
						onSelect(id);
					}}
				/>
			</Modal>
		</>
	);
}
