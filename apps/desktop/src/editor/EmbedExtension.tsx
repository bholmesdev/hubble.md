import { createReadResource, useReadResource } from "@hubble.md/core/resources";
import { Node } from "@tiptap/core";
import { NodeViewWrapper, ReactNodeViewRenderer } from "@tiptap/react";
import { useState } from "react";
import { desktopApi } from "../desktopApi";
import { IframeView, MIN_IFRAME_HEIGHT, toAssetUrl } from "./IframeView";
import "./EmbedExtension.css";

const embedPaths = createReadResource(async (key: string) => {
	const [htmlPath, rootPath] = JSON.parse(key) as [string, string];
	const [absolutePath, absoluteRootPath] = await Promise.all([
		desktopApi.resolvePath(htmlPath),
		desktopApi.resolvePath(rootPath),
	]);
	if (!isPathWithin(absoluteRootPath, absolutePath)) {
		throw new Error("Iframe embed src must stay inside the workspace.");
	}
	return absolutePath;
});

type EmbedAttrs = {
	kind?: "iframe";
	src?: string;
};

type EmbedExtensionOptions = {
	workspacePath: string | null;
	getFilePath: () => string;
};

export function createEmbedExtension(options: EmbedExtensionOptions) {
	return Node.create({
		name: "embed",
		group: "block",
		atom: true,
		selectable: true,
		draggable: true,

		addAttributes() {
			return {
				kind: { default: "iframe" },
				src: { default: "" },
			};
		},

		renderHTML({ node }) {
			const attrs = node.attrs as EmbedAttrs;
			return ["iframe", { src: attrs.src ?? "" }];
		},

		addNodeView() {
			return ReactNodeViewRenderer((props) => (
				<IframeEmbedNodeView
					attrs={props.node.attrs as EmbedAttrs}
					filePath={options.getFilePath()}
					workspacePath={options.workspacePath}
				/>
			));
		},
	});
}

function IframeEmbedNodeView({
	attrs,
	filePath,
	workspacePath,
}: {
	attrs: EmbedAttrs;
	filePath: string;
	workspacePath: string | null;
}) {
	return (
		<IframeEmbed
			key={JSON.stringify([filePath, attrs.src, workspacePath])}
			attrs={attrs}
			filePath={filePath}
			workspacePath={workspacePath}
		/>
	);
}

function IframeEmbed({
	attrs,
	filePath,
	workspacePath,
}: {
	attrs: EmbedAttrs;
	filePath: string;
	workspacePath: string | null;
}) {
	const src = attrs.src ?? "";
	const [runtimeError, setError] = useState<string | null>(null);
	const [height, setHeight] = useState(MIN_IFRAME_HEIGHT);
	const [reloadKey, setReloadKey] = useState(0);
	const valid = isValidIframeSrc(src);
	const { path, suffix } = splitIframeSrc(src);
	const directory = dirname(filePath);
	const resolution = useReadResource(
		embedPaths,
		valid
			? JSON.stringify([joinPath(directory, path), workspacePath ?? directory])
			: null,
	);
	const resolvedPath = resolution.status === "ready" ? resolution.value : null;
	const error = !valid
		? "Iframe embed src must be a local .html path."
		: resolution.status === "error"
			? resolution.error instanceof Error
				? resolution.error.message
				: String(resolution.error)
			: runtimeError;

	const watchEmbed = (node: HTMLElement | null) => {
		if (!node || !resolvedPath) return;
		let disposed = false;
		let stop: (() => void) | undefined;
		void desktopApi
			.watchPath(resolvedPath, { recursive: false }, (paths) => {
				if (!disposed && paths.includes(resolvedPath)) {
					setReloadKey((current) => current + 1);
				}
			})
			.then((unsubscribe) => {
				if (disposed) unsubscribe();
				else stop = unsubscribe;
			})
			.catch((error) => {
				if (!disposed) console.error("Failed to watch embedded app:", error);
			});
		return () => {
			disposed = true;
			stop?.();
		};
	};

	return (
		<NodeViewWrapper ref={watchEmbed} className="hubble-embed">
			{error ? (
				<p className="hubble-embed-error">{error}</p>
			) : (
				<IframeView
					className="hubble-iframe-embed"
					htmlAppPath={resolvedPath ?? ""}
					onError={setError}
					onHeightChange={(nextHeight) =>
						setHeight((current) =>
							current === nextHeight ? current : nextHeight,
						)
					}
					src={
						resolvedPath ? embedAssetUrl(resolvedPath, suffix, reloadKey) : ""
					}
					style={{ blockSize: `${height}px` }}
					title={src || "Hubble iframe embed"}
					workspacePath={workspacePath}
				/>
			)}
		</NodeViewWrapper>
	);
}

function joinPath(root: string, ...parts: string[]) {
	const normalizedRoot = root.replace(/[\\/]+$/, "");
	return [normalizedRoot, ...parts].join("/");
}

function dirname(filePath: string): string {
	const normalized = filePath.split("\\").join("/");
	const idx = normalized.lastIndexOf("/");
	if (idx <= 0) return normalized;
	return normalized.slice(0, idx);
}

const BLOCKED_IFRAME_SCHEME = /^(file:|data:|javascript:|hubble-asset:)/i;
const LOCAL_IFRAME_SRC = /^(\.{1,2}\/|[^:/\\]+(?:\/|$)).*\.html(?:[?#].*)?$/i;

/**
 * Iframe embeds may point to workspace-local .html files only. Paths resolve
 * relative to the Markdown file; remote URLs, app-internal schemes, inline code,
 * and local absolute paths are rejected.
 */
function isValidIframeSrc(src: string): boolean {
	if (!src.trim()) return false;
	if (BLOCKED_IFRAME_SCHEME.test(src)) {
		return false;
	}
	if (src.startsWith("/") || src.startsWith("\\") || src.startsWith("//")) {
		return false;
	}
	return LOCAL_IFRAME_SRC.test(src);
}

function embedAssetUrl(path: string, suffix: string, reloadKey: number) {
	if (reloadKey === 0) return `${toAssetUrl(path)}${suffix}`;

	const hashIndex = suffix.indexOf("#");
	const query = hashIndex === -1 ? suffix : suffix.slice(0, hashIndex);
	const hash = hashIndex === -1 ? "" : suffix.slice(hashIndex);
	const separator = query.includes("?") ? "&" : "?";
	return `${toAssetUrl(path)}${query}${separator}hubble-reload=${reloadKey}${hash}`;
}

function splitIframeSrc(src: string): { path: string; suffix: string } {
	const suffixIndex = src.search(/[?#]/);
	if (suffixIndex === -1) return { path: src, suffix: "" };
	return {
		path: src.slice(0, suffixIndex),
		suffix: src.slice(suffixIndex),
	};
}

function isPathWithin(rootPath: string, path: string): boolean {
	const root = normalizePath(rootPath);
	const candidate = normalizePath(path);
	return candidate === root || candidate.startsWith(`${root}/`);
}

function normalizePath(path: string): string {
	const normalized = path.split("\\").join("/").replace(/\/+$/, "");
	return normalized || "/";
}
