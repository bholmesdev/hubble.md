import { parse, postprocess, preprocess } from "micromark";
import { decodeString } from "micromark-util-decode-string";
import {
	absoluteWorkspacePath,
	dirname,
	joinPath,
	normalizePath,
	pathInFolder,
	relativeWorkspacePath,
	replacePathPrefix,
} from "./filePath";

export type MovedFile = {
	fromPath: string;
	toPath: string;
};

type MarkdownFile = {
	path: string;
};

export type MovedFileIndex = Map<string, MovedFile>;

/**
 * Rewrites Markdown and wiki links after sidebar rename/move operations.
 *
 * Links are resolved from the file's old path, then written relative to its new
 * path so folder moves and file moves share one path.
 */
export function rewriteMovedLinks({
	content,
	filePath,
	nextPath,
	workspacePath,
	movedByOldPath,
}: {
	content: string;
	filePath: string;
	nextPath: string;
	workspacePath: string;
	movedByOldPath: MovedFileIndex;
}) {
	const nextContent = rewriteLinkDestinations(content, (destination) =>
		rebaseLinkDestination(destination, filePath, nextPath, movedByOldPath),
	);
	return rewriteWikiLinks(nextContent, workspacePath, movedByOldPath);
}

/** Splits a link destination into its filesystem path and query/hash suffix. */
function splitLinkDestination(destination: string): {
	path: string;
	suffix: string;
} {
	const queryIndex = destination.indexOf("?");
	const hashIndex = destination.indexOf("#");
	const suffixIndex = [queryIndex, hashIndex]
		.filter((index) => index >= 0)
		.sort((a, b) => a - b)[0];
	if (suffixIndex === undefined) return { path: destination, suffix: "" };
	return {
		path: destination.slice(0, suffixIndex),
		suffix: destination.slice(suffixIndex),
	};
}

/** Returns true for file links whose meaning changes when their source moves. */
function isLocalRelativeDestination(destination: string): boolean {
	const { path } = splitLinkDestination(destination.trim());
	if (!path) return false;
	if (path.startsWith("/") || path.startsWith("\\") || path.startsWith("//"))
		return false;
	if (/^[a-zA-Z][a-zA-Z\d+.-]*:/.test(path)) return false;
	return !/^[a-zA-Z]:[\\/]/.test(path);
}

/** Resolves a local link destination as it was understood from its old file. */
function absoluteLinkPath(sourceFilePath: string, destinationPath: string) {
	const sourceDir = dirname(sourceFilePath);
	if (!sourceDir) return normalizePath(destinationPath);
	return normalizePath(joinPath(sourceDir, destinationPath));
}

/** Computes the local link destination from one directory to another path. */
function relativeLinkPath(fromDir: string, toPath: string): string {
	const fromParts = normalizePath(fromDir).split("/").filter(Boolean);
	const toParts = normalizePath(toPath).split("/").filter(Boolean);
	while (
		fromParts.length > 0 &&
		toParts.length > 0 &&
		fromParts[0]?.toLocaleLowerCase() === toParts[0]?.toLocaleLowerCase()
	) {
		fromParts.shift();
		toParts.shift();
	}
	const relativeParts = [...fromParts.map(() => ".."), ...toParts];
	const relative = relativeParts.join("/");
	if (!relative) return ".";
	return relative;
}

/** Indexes moved Markdown files by their old absolute path for fast link lookup. */
export function indexMovedFiles(movedFiles: MovedFile[]): MovedFileIndex {
	return new Map(
		movedFiles.map((movedFile) => [
			normalizePath(movedFile.fromPath).toLocaleLowerCase(),
			movedFile,
		]),
	);
}

/** Builds the Markdown file moves implied by either a file move or folder move. */
export function movedMarkdownFiles(
	files: MarkdownFile[],
	sourcePath: string,
	nextPath: string,
	isFolder: boolean,
): MovedFile[] {
	if (!isFolder) return [{ fromPath: sourcePath, toPath: nextPath }];
	return files
		.filter((file) => pathInFolder(file.path, sourcePath))
		.map((file) => ({
			fromPath: file.path,
			toPath: replacePathPrefix(file.path, sourcePath, nextPath),
		}));
}

/** Returns a path's new location if it is inside one of the moved paths. */
export function pathAfterMove(path: string, movedByOldPath: MovedFileIndex) {
	const normalizedPath = normalizePath(path);
	const exactMove = movedByOldPath.get(normalizedPath.toLocaleLowerCase());
	if (exactMove) return exactMove.toPath;
	for (const movedPath of movedByOldPath.values()) {
		const fromPath = normalizePath(movedPath.fromPath);
		if (!pathInFolder(normalizedPath, fromPath)) continue;
		return replacePathPrefix(
			normalizedPath,
			fromPath,
			normalizePath(movedPath.toPath),
		);
	}
	return path;
}

/** Resolve from the old source once, then write from the new source. */
function rebaseLinkDestination(
	destination: string,
	sourcePath: string,
	nextSourcePath: string,
	movedByOldPath: MovedFileIndex,
) {
	if (!isLocalRelativeDestination(destination)) return destination;
	const { path, suffix } = splitLinkDestination(destination);
	let decodedPath: string;
	try {
		decodedPath = decodeURIComponent(path);
	} catch {
		// An invalid URI must not abort a rename or corrupt the original link.
		return destination;
	}
	const linkTarget = absoluteLinkPath(sourcePath, decodedPath);
	const nextTarget = pathAfterMove(linkTarget, movedByOldPath);
	const sourceDir = dirname(nextSourcePath);
	if (!sourceDir) return destination;
	if (nextTarget === linkTarget && sourceDir === dirname(sourcePath)) {
		return destination;
	}
	const relative = relativeLinkPath(sourceDir, nextTarget);
	// Encode filesystem names only; query and fragment delimiters keep their meaning.
	const encoded = relative
		.split("/")
		.map((part) =>
			encodeURIComponent(part).replace(
				/[!'()*]/g,
				(character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
			),
		)
		.join("/");
	return `${encoded}${suffix}`;
}

/** Replace destination tokens without reformatting labels, titles, or surrounding Markdown. */
function rewriteLinkDestinations(
	content: string,
	rewrite: (destination: string) => string,
): string {
	const events = postprocess(
		parse()
			.document()
			.write(preprocess()(content, undefined, true)),
	);
	const edits: { start: number; end: number; text: string }[] = [];
	for (const [kind, token] of events) {
		if (kind !== "enter") continue;
		const start = token.start.offset;
		const end = token.end.offset;
		if (
			token.type === "resourceDestinationString" ||
			token.type === "definitionDestinationString"
		) {
			const destination = decodeString(content.slice(start, end));
			const next = rewrite(destination);
			if (next !== destination) edits.push({ start, end, text: next });
		} else if (token.type === "htmlText" || token.type === "htmlFlow") {
			const html = content.slice(start, end);
			for (const match of html.matchAll(/\b(src|href)=(["'])([^"']+)\2/gi)) {
				const next = rewrite(match[3]);
				if (next === match[3]) continue;
				const valueStart = start + (match.index ?? 0) + match[1].length + 2;
				edits.push({
					start: valueStart,
					end: valueStart + match[3].length,
					text: next,
				});
			}
		}
	}
	// All offsets refer to the original content, so edit from the end backwards.
	let result = content;
	for (const edit of edits.sort((a, b) => b.start - a.start)) {
		result = result.slice(0, edit.start) + edit.text + result.slice(edit.end);
	}
	return result;
}

/** Rewrites wiki links because their destinations are workspace-relative. */
function rewriteWikiLinks(
	content: string,
	workspacePath: string,
	movedByOldPath: MovedFileIndex,
) {
	return content.replace(
		/\[\[([^\]\n|]+)(\|[^\]\n]+)?\]\]/g,
		(match, target, title = "") => {
			const fromPath = absoluteWorkspacePath(target, workspacePath);
			const movedTarget = movedByOldPath.get(
				normalizePath(fromPath).toLocaleLowerCase(),
			);
			if (!movedTarget) return match;
			return `[[${relativeWorkspacePath(movedTarget.toPath, workspacePath)}${title}]]`;
		},
	);
}
