import type { ChatPayload } from "@hubble.md/chat";
import { Button } from "@hubble.md/ui";
import { useStoreValue } from "@simplestack/store/react";
import { useState } from "react";
import MingcuteCopy2Line from "~icons/mingcute/copy-2-line";
import MingcuteRightLine from "~icons/mingcute/right-line";
import { copyText } from "../lib/clipboard";
import { chatPayloads } from "../store/chatDebug";

export function ChatPayloads({
	requestId,
	request,
}: {
	requestId: string;
	request: boolean;
}) {
	const packets = useStoreValue(chatPayloads);
	const [expanded, setExpanded] = useState(false);
	const entries = packets.filter((packet) => {
		const firstRequest = packet.direction === "request" && packet.round === 1;
		return packet.id === requestId && firstRequest === request;
	});
	return (
		<details
			className="group/payload text-xs text-muted-foreground"
			onToggle={(event) => setExpanded(event.currentTarget.open)}
		>
			<summary className="flex w-fit cursor-pointer list-none items-center gap-2 rounded-xs py-1 outline-hidden hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring">
				<MingcuteRightLine
					aria-hidden="true"
					className="size-3 shrink-0 transition-transform group-open/payload:rotate-90 motion-reduce:transition-none"
				/>
				{request ? "Request payload" : "API payloads"}
			</summary>
			{expanded ? (
				entries.length ? (
					<div className="mt-2 space-y-3">
						{entries.map((entry) => (
							<Payload key={`${entry.round}-${entry.direction}`} {...entry} />
						))}
					</div>
				) : (
					<p className="mt-2">No payload captured for this turn.</p>
				)
			) : null}
		</details>
	);
}

const pre =
	"max-h-80 overflow-auto whitespace-pre-wrap wrap-anywhere rounded-md bg-muted/50 p-3 font-mono text-[11px] text-foreground select-text";

function Payload({ direction, round, json }: ChatPayload) {
	const request = direction === "request";
	const input = request ? requestInput(json) : null;
	return (
		<div>
			<div className="mb-1 flex items-center justify-between gap-2">
				<p>
					{request ? "Request" : "Response"} {round}
				</p>
				{request ? (
					<Button
						variant="ghost"
						size="icon-sm"
						aria-label="Copy request content"
						title="Copy request content"
						onClick={() => void copyText(input ?? json, "Request content")}
					>
						<MingcuteCopy2Line aria-hidden="true" />
					</Button>
				) : null}
			</div>
			<pre className={pre}>{input ?? json}</pre>
			{input !== null ? (
				<details className="mt-2">
					<summary className="w-fit cursor-pointer hover:text-foreground">
						Raw JSON
					</summary>
					<pre className={`mt-2 ${pre}`}>{json}</pre>
				</details>
			) : null}
		</div>
	);
}

function requestInput(json: string) {
	try {
		const { input } = JSON.parse(json) as { input?: unknown };
		if (typeof input === "string") return input;
		if (Array.isArray(input)) return input.map(formatInputItem).join("\n\n");
	} catch {
		// Oversized captures can be truncated in the middle of a JSON value.
	}
	return null;
}

function formatInputItem(item: unknown) {
	if (
		!item ||
		typeof item !== "object" ||
		!("role" in item) ||
		!("content" in item)
	)
		return JSON.stringify(item, null, 2);
	const { role, content } = item;
	if (typeof content === "string") return `${role}\n${content}`;
	if (Array.isArray(content)) {
		const parts = content.map((part) =>
			part && typeof part.text === "string"
				? part.text
				: JSON.stringify(part, null, 2),
		);
		return `${role}\n${parts.join("\n")}`;
	}
	return JSON.stringify(item, null, 2);
}
