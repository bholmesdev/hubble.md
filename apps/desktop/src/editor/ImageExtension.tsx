import { withImageUploads } from "@hubble.md/editor";
import Image from "@tiptap/extension-image";
import { ReactNodeViewRenderer } from "@tiptap/react";
import { toast } from "sonner";
import { persistPastedImage } from "./handleImagePaste";
import { ImageNodeView } from "./ImageNodeView";
export function createImageExtension(getFilePath: () => string) {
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
			return withImageUploads(
				ReactNodeViewRenderer((props) => (
					<ImageNodeView {...props} filePath={getFilePath()} />
				)),
				{
					getPath: getFilePath,
					upload: (filePath, imageFile) =>
						persistPastedImage({ filePath, imageFile }),
					onError(error) {
						const description =
							error instanceof Error ? error.message : String(error);
						toast.error("Failed to paste image", { description });
					},
				},
			);
		},
	}).configure({
		inline: false,
		allowBase64: true,
	});
}
