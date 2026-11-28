import { useSubscription } from "@hubble.md/core/events";
import type { Editor, EditorEvents } from "@tiptap/core";

type TransactionListener = (event: EditorEvents["transaction"]) => void;

export function useEditorTransaction(
	editor: Editor | null,
	handle: TransactionListener,
) {
	const subscribe =
		editor &&
		((listener: TransactionListener) => {
			editor.on("transaction", listener);
			return () => {
				editor.off("transaction", listener);
			};
		});
	useSubscription(subscribe, handle);
}
