import { dirname, joinPath, normalizePath } from "./filePath";

export function stripLinkAnchor(href: string): string {
	return href.split("#", 1)[0] ?? href;
}

export function resolveRelativeLinkPath({
	href,
	currentFilePath,
	workspacePath,
}: {
	href: string;
	currentFilePath: string;
	workspacePath: string | null;
}) {
	// Split URL suffixes before decoding: %23 and %3F can belong to the filename.
	let path = stripLinkAnchor(href).split("?", 1)[0];
	try {
		path = decodeURIComponent(path);
	} catch {
		// Keep malformed percent escapes usable as literal filesystem names.
	}
	if (path.startsWith("/")) {
		const root = workspacePath ?? "/";
		return normalizePath(joinPath(root, path.slice(1)));
	}
	const currentDir = dirname(currentFilePath) ?? workspacePath ?? "";
	return normalizePath(joinPath(currentDir, path));
}
