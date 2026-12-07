import { createReadResource, useReadResource } from "@hubble.md/core/resources";
import { type NodeViewProps, NodeViewWrapper } from "@tiptap/react";
import type { CSSProperties } from "react";
import MingcuteLoading3Line from "~icons/mingcute/loading-3-line";
import { desktopApi } from "../desktopApi";

const imagePaths = createReadResource(async (path: string) =>
	desktopApi.toAssetUrl(await desktopApi.resolvePath(path)),
);

export function ImageNodeView({
	node,
	filePath,
	selected,
}: NodeViewProps & { filePath: string }) {
	const rawSrc = String(node.attrs.src ?? "");
	const uploadId =
		typeof node.attrs.uploadId === "string" ? node.attrs.uploadId : null;
	const width = typeof node.attrs.width === "number" ? node.attrs.width : 640;
	const height =
		typeof node.attrs.height === "number" ? node.attrs.height : 360;
	const localPath =
		rawSrc.trim().length > 0 && isResolvableLocalPath(rawSrc)
			? joinPath(dirname(filePath), rawSrc)
			: null;
	const resolved = useReadResource(imagePaths, localPath);
	const resolvedSrc = resolved.status === "ready" ? resolved.value : "";
	const imageSrc = localPath ? resolvedSrc : rawSrc;
	const hasMeasuredFrame =
		typeof node.attrs.width === "number" &&
		typeof node.attrs.height === "number";
	const frameStyle = hasMeasuredFrame
		? ({
				inlineSize: `${width}px`,
				aspectRatio: `${width} / ${height}`,
			} satisfies CSSProperties)
		: undefined;

	return (
		<NodeViewWrapper as="div" data-drag-handle>
			<div
				className={
					hasMeasuredFrame
						? "pm-image-frame pm-image-frame-measured"
						: "pm-image-frame"
				}
				style={frameStyle}
			>
				{uploadId && rawSrc.length === 0 ? (
					<UploadPlaceholder />
				) : localPath &&
					resolved.status === "pending" ? null : imageSrc.length > 0 ? (
					<img
						src={imageSrc}
						alt={node.attrs.alt || ""}
						title={node.attrs.title || ""}
						className={selected ? "outline-2 outline-blue-400" : ""}
					/>
				) : (
					<div className="pm-image-missing">Image unavailable</div>
				)}
			</div>
		</NodeViewWrapper>
	);
}

function UploadPlaceholder() {
	return (
		<div className="pm-image-upload-placeholder">
			<div className="pm-image-upload-placeholder-shimmer" />
			<MingcuteLoading3Line
				aria-label="Uploading image"
				className="pm-image-upload-spinner"
			/>
		</div>
	);
}

function dirname(filePath: string): string {
	const normalized = filePath.split("\\").join("/");
	const idx = normalized.lastIndexOf("/");
	if (idx <= 0) return normalized;
	return normalized.slice(0, idx);
}

function normalizePosixPath(path: string): string {
	const parts = path.split("/");
	const stack: string[] = [];
	for (const part of parts) {
		if (part === "" || part === ".") continue;
		if (part === "..") {
			stack.pop();
			continue;
		}
		stack.push(part);
	}
	return `/${stack.join("/")}`;
}

function joinPath(baseDir: string, relativePath: string): string {
	const rel = safeDecodeUriComponent(relativePath).split("\\").join("/");
	if (rel === "~" || rel.startsWith("~/")) return rel;
	if (rel.startsWith("/")) return normalizePosixPath(rel);
	return normalizePosixPath(`${baseDir}/${rel}`);
}

function isResolvableLocalPath(src: string): boolean {
	return !/^(data:|https?:|file:|asset:|hubble-asset:)/i.test(src);
}

function safeDecodeUriComponent(value: string): string {
	try {
		return decodeURIComponent(value);
	} catch {
		return value;
	}
}
