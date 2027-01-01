import {
	hasHtmlExtension,
	hasMarkdownExtension,
	isDiagramFile,
} from "../src/lib/filePath";
import { type NotePreview, notePreview } from "../src/lib/titleGeneration";
import { readLocalText } from "./localText";

/** Enough for front matter plus a title and first line in almost every note. */
const HEAD_BYTES = 4 * 1024;
/** Fallback when front matter runs past the first read. */
const LONG_HEAD_BYTES = 64 * 1024;
const PREVIEW_CONCURRENCY = 8;

const EMPTY: NotePreview = { title: null, description: null };

/**
 * Titles and first lines for many notes in one call, reading only the start of
 * each file. Unreadable or unauthorized paths return null, distinct from an empty note.
 */
export async function readNotePreviews(
	paths: string[],
	resolve: (path: string) => string,
): Promise<Record<string, NotePreview | null>> {
	const previews: Record<string, NotePreview | null> = {};
	let cursor = 0;
	async function worker() {
		while (cursor < paths.length) {
			const path = paths[cursor];
			cursor += 1;
			try {
				previews[path] = await readPreview(resolve(path));
			} catch {
				previews[path] = null;
			}
		}
	}
	await Promise.all(
		Array.from({ length: Math.min(PREVIEW_CONCURRENCY, paths.length) }, worker),
	);
	return previews;
}

async function readPreview(filePath: string): Promise<NotePreview | null> {
	if (hasHtmlExtension(filePath))
		return { title: null, description: "HTML App" };
	if (isDiagramFile(filePath)) return { title: null, description: "Diagram" };
	if (!hasMarkdownExtension(filePath)) return EMPTY;
	let head = await readLocalText(filePath, HEAD_BYTES, "head");
	if (
		head !== null &&
		Buffer.byteLength(head) >= HEAD_BYTES &&
		frontMatterUnclosed(head)
	) {
		head = await readLocalText(filePath, LONG_HEAD_BYTES, "head");
	}
	return head === null ? null : notePreview(head);
}

/** Front matter that opens but doesn't close within `text` hides the body. */
function frontMatterUnclosed(text: string) {
	return /^---\r?\n/.test(text) && !/\r?\n---\s*(\r?\n|$)/.test(text.slice(3));
}
