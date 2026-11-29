import type { ChatMessage } from "@hubble.md/chat";

export function chatActivities(context: ChatMessage["context"]) {
	return (context ?? [])
		.filter((item) => item.type === "function_call_output")
		.map((item) => {
			const call = context?.find(
				(call) =>
					call.type === "function_call" && call.call_id === item.call_id,
			);
			let result: { path?: string; error?: string; status?: string } = {};
			try {
				const parsed = JSON.parse(String(item.output));
				if (parsed && typeof parsed === "object") result = parsed;
			} catch {
				// Malformed saved activity must not prevent the conversation from opening.
			}
			const labels: Record<string, string> = {
				list_files: "Listed workspace files",
				search_content: "Searched workspace",
				read_file: "Read",
				apply_patch: "Edited",
			};
			const action =
				result.status === "created"
					? "Created"
					: result.status === "deleted"
						? "Deleted"
						: (labels[String(call?.name)] ?? "Workspace operation");
			return {
				id: String(item.call_id),
				text: result.error
					? `Could not complete operation: ${result.error}`
					: `${action}${result.path ? ` ${result.path}` : ""}`,
			};
		});
}
