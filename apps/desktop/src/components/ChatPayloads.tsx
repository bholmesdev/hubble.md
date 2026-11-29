import { useStoreValue } from "@simplestack/store/react";
import { useState } from "react";
import MingcuteRightLine from "~icons/mingcute/right-line";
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
							<div key={`${entry.round}-${entry.direction}`}>
								<p className="mb-1">
									{entry.direction === "request" ? "Request" : "Response"}{" "}
									{entry.round}
								</p>
								<pre className="max-h-80 overflow-auto whitespace-pre-wrap wrap-anywhere rounded-md bg-muted/50 p-3 font-mono text-[11px] text-foreground select-text">
									{entry.json}
								</pre>
							</div>
						))}
					</div>
				) : (
					<p className="mt-2">No payload captured for this turn.</p>
				)
			) : null}
		</details>
	);
}
