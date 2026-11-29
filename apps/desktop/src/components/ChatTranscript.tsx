import { Button as BaseButton } from "@base-ui/react/button";
import type { ChatAttachment } from "@hubble.md/chat";
import { transcriptParts } from "@hubble.md/chat";
import type { ReactNode } from "react";
import MingcuteCloseLine from "~icons/mingcute/close-line";
import MingcuteQuoteLeftFill from "~icons/mingcute/quote-left-fill";
import { quotePreview, shortQuote } from "../lib/quotePreview";

export function ChatTranscript({
	text,
	attachments,
	onReveal,
}: {
	text: string;
	attachments: ChatAttachment[];
	onReveal: (attachment: ChatAttachment) => void;
}) {
	return (
		<div className="whitespace-pre-wrap break-words leading-relaxed select-text">
			{transcriptParts(text, attachments).map((part, index) => {
				let display = part.text;
				if (index > 0) display = display.replace(/^[\p{Zs}\t]+/u, "");
				if (part.attachment) display = display.replace(/[\p{Zs}\t]+$/u, "");
				return (
					<span key={part.attachment?.id ?? "tail"}>
						{display}
						{part.attachment ? (
							<>
								<span className="whitespace-normal"> </span>
								<QuotePill
									attachment={part.attachment}
									onReveal={onReveal}
									inBubble
								/>
								<span className="whitespace-normal"> </span>
							</>
						) : null}
					</span>
				);
			})}
		</div>
	);
}

export function QuotePill({
	attachment,
	onReveal,
	onRemove,
	inBubble = false,
}: {
	attachment: ChatAttachment;
	onReveal: (attachment: ChatAttachment) => void;
	onRemove?: (id: string) => void;
	inBubble?: boolean;
}) {
	const preview = quotePreview(attachment.text);
	const label = shortQuote(preview);
	// Keep Remove with the last word while letting the rest of the quote wrap.
	const split = onRemove ? label.lastIndexOf(" ") : -1;
	const leading = split > 0 ? label.slice(0, split) : "";
	const trailing = split > 0 ? label.slice(split + 1) : label;
	const reveal = (children: ReactNode, tabIndex?: number) => (
		<BaseButton
			nativeButton={false}
			render={<span />}
			tabIndex={tabIndex}
			className="inline cursor-pointer whitespace-normal text-start leading-[inherit] hover:opacity-80 focus-visible:outline-2 focus-visible:outline-ring"
			title={preview}
			aria-label={`Reveal selection: ${attachment.text}`}
			onClick={() => onReveal(attachment)}
		>
			{children}
		</BaseButton>
	);
	return (
		<span
			className={`my-1 inline rounded-md box-decoration-clone whitespace-normal px-2 py-1 align-baseline text-xs leading-[inherit] ${inBubble ? "bg-white/15 text-primary-foreground" : "bg-[color-mix(in_srgb,var(--brand)_12%,var(--background))] text-foreground"}`}
		>
			{leading ? <>{reveal(<QuoteLabel text={leading} />)} </> : null}
			<span
				className={
					onRemove ? "inline-block whitespace-nowrap align-baseline" : undefined
				}
			>
				{reveal(
					leading ? trailing : <QuoteLabel text={trailing} />,
					leading ? -1 : undefined,
				)}
				{onRemove ? (
					<button
						type="button"
						className="ms-1 inline-flex size-4 items-center justify-center rounded-sm align-[-0.125em] hover:opacity-80 focus-visible:outline-2 focus-visible:outline-ring"
						aria-label={`Remove attachment: ${attachment.text}`}
						onClick={() => onRemove(attachment.id)}
					>
						<MingcuteCloseLine aria-hidden="true" className="size-3" />
					</button>
				) : null}
			</span>
		</span>
	);
}

function QuoteLabel({ text }: { text: string }) {
	const space = text.indexOf(" ");
	return (
		<>
			<span className={space < 0 ? undefined : "whitespace-nowrap"}>
				<MingcuteQuoteLeftFill
					aria-hidden="true"
					className="me-1.5 inline-block size-3 align-[-0.1em]"
				/>
				{space < 0 ? text : text.slice(0, space)}
			</span>
			{space < 0 ? "" : text.slice(space)}
		</>
	);
}
