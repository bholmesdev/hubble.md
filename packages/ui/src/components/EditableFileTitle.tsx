import { useRef, useState } from "react";
import { focusAndSelect } from "../lib/dom";
import { fileNameFromPath } from "../lib/filePath";

export function EditableFileTitle({
	currentPath,
	onRename,
	editRequested = false,
	onEditStart,
}: {
	currentPath: string | null;
	onRename?: (nextName: string) => void | Promise<void>;
	/** Opens the field without a click, such as for a just-created file. */
	editRequested?: boolean;
	onEditStart?: () => void;
}) {
	const [draft, setDraft] = useState<string | null>(null);
	const title = currentPath ? fileNameFromPath(currentPath) : "";
	const editing = draft !== null;

	const [previousRequest, setPreviousRequest] = useState(false);
	if (editRequested !== previousRequest) {
		setPreviousRequest(editRequested);
		if (editRequested && title && onRename) setDraft(title);
	}

	const focusedInput = useRef<HTMLInputElement | null>(null);
	const attachInput = (input: HTMLInputElement | null) => {
		if (!input) return;
		if (focusedInput.current !== input) {
			focusedInput.current = input;
			focusAndSelect(input);
		}
		if (editRequested) onEditStart?.();
	};

	function commit() {
		const nextTitle = draft?.trim();
		setDraft(null);
		if (nextTitle && nextTitle !== title && onRename) {
			void onRename(nextTitle);
		}
	}

	return editing ? (
		<input
			ref={attachInput}
			aria-label="File name"
			className="h-6 min-w-0 max-w-full select-text rounded-sm bg-transparent px-1 text-center text-xs text-foreground outline-none focus-visible:outline-none focus-visible:ring-0"
			value={draft}
			onBlur={commit}
			onChange={(event) => setDraft(event.target.value)}
			onKeyDown={(event) => {
				if (event.key === "Enter") {
					event.preventDefault();
					commit();
				} else if (event.key === "Escape") {
					event.preventDefault();
					setDraft(null);
				}
			}}
		/>
	) : (
		<button
			type="button"
			className="min-w-0 cursor-default truncate rounded-sm px-1 text-center text-xs text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-0"
			onClick={() => setDraft(title)}
			disabled={!title || !onRename}
			tabIndex={onRename ? undefined : -1}
		>
			{title || "\u00A0"}
		</button>
	);
}
