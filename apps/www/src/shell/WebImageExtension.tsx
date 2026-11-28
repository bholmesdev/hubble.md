import { createReadResource, useReadResource } from "@hubble.md/core/resources";
import { withImageUploads } from "@hubble.md/editor";
import { useStoreValue } from "@simplestack/store/react";
import Image from "@tiptap/extension-image";
import {
	type NodeViewProps,
	NodeViewWrapper,
	ReactNodeViewRenderer,
} from "@tiptap/react";
import type { CSSProperties } from "react";
import MingcuteLoading3Line from "~icons/mingcute/loading-3-line";
import { resolveAssetDownloadUrl, uploadAssetFile } from "../store/actions";
import { assetsStore, currentPathStore, workspaceStore } from "../store/state";

const imageUrls = createReadResource((key: string) => {
	const [path, rawSrc] = JSON.parse(key) as [string, string];
	return resolveAssetDownloadUrl(path, rawSrc);
});

export function createWebImageExtension() {
	return Image.extend({
		group: "block tableCellContent",
		addAttributes() {
			return {
				...this.parent?.(),
				uploadId: {
					default: null,
					renderHTML: () => ({}),
				},
				uploadStatus: {
					default: null,
					renderHTML: () => ({}),
				},
				uploadFile: {
					default: null,
					renderHTML: () => ({}),
				},
				width: {
					default: null,
					renderHTML: () => ({}),
				},
				height: {
					default: null,
					renderHTML: () => ({}),
				},
			};
		},
		addNodeView() {
			return withImageUploads(ReactNodeViewRenderer(WebImageNodeView), {
				getPath: () => currentPathStore.get() ?? "",
				upload: (path, file) => uploadAssetFile({ path, file }),
				onError: (error) => console.error("image upload failed:", error),
			});
		},
	}).configure({
		inline: false,
		allowBase64: true,
	});
}

function WebImageNodeView({ node, selected }: NodeViewProps) {
	const rawSrc = String(node.attrs.src ?? "");
	const uploadId =
		typeof node.attrs.uploadId === "string" ? node.attrs.uploadId : null;
	const width = typeof node.attrs.width === "number" ? node.attrs.width : 640;
	const height =
		typeof node.attrs.height === "number" ? node.attrs.height : 360;
	const assets = useStoreValue(assetsStore);
	const path = useStoreValue(currentPathStore) ?? "";
	const assetKey = assets
		.map((asset) => `${asset.path}:${asset.storageId}:${asset.deleted}`)
		.join("|");
	const relative = rawSrc.trim().length > 0 && isRelativeAssetPath(rawSrc);
	const workspaceId = useStoreValue(
		workspaceStore,
		(workspace) => workspace.snapshot?.id,
	);
	const resolution = useReadResource(
		imageUrls,
		relative ? JSON.stringify([path, rawSrc, assetKey, workspaceId]) : null,
	);
	const resolvedSrc = relative
		? resolution.status === "ready"
			? (resolution.value ?? "")
			: ""
		: rawSrc;
	const resolveFailed =
		resolution.status === "error" ||
		(resolution.status === "ready" && resolution.value === null);
	const hasMeasuredFrame =
		typeof node.attrs.width === "number" &&
		typeof node.attrs.height === "number";
	const frameStyle = hasMeasuredFrame
		? ({
				inlineSize: `${width}px`,
				aspectRatio: `${width} / ${height}`,
			} satisfies CSSProperties)
		: undefined;

	const isWaitingForResolvedSrc =
		rawSrc.trim().length > 0 && resolvedSrc.length === 0 && !resolveFailed;

	return (
		<NodeViewWrapper as="div" data-drag-handle data-hubble-image-src={rawSrc}>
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
				) : resolvedSrc.length > 0 ? (
					<img
						src={resolvedSrc}
						alt={node.attrs.alt || ""}
						title={node.attrs.title || ""}
						className={selected ? "outline-2 outline-blue-400" : ""}
					/>
				) : isWaitingForResolvedSrc ? (
					<UploadPlaceholder />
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

function isRelativeAssetPath(src: string): boolean {
	return !/^(data:|https?:|file:|blob:)/i.test(src);
}
