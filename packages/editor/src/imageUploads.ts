import type { NodeViewRenderer } from "@tiptap/core";
import type { Node } from "@tiptap/pm/model";

type UploadOptions = {
	getPath: () => string;
	upload: (path: string, file: File) => Promise<string>;
	onError: (error: unknown) => void;
};

export function withImageUploads(
	render: NodeViewRenderer,
	{ getPath, upload, onError }: UploadOptions,
): NodeViewRenderer {
	const uploads = new Map<string, Promise<string>>();

	async function startUpload(path: string, file: File) {
		try {
			return await upload(path, file);
		} catch (error) {
			onError(error);
			throw error;
		}
	}

	return (props) => {
		const view = render(props);
		const update = view.update?.bind(view);
		const destroy = view.destroy?.bind(view);
		let uploadId: string | null = null;

		function updateUpload(node: Node) {
			const { id, file } = pendingUpload(node);
			if (id === uploadId) return;
			uploadId = id;
			if (!id || !file) return;
			const path = getPath();
			const key = JSON.stringify([path, id]);
			let request = uploads.get(key);
			if (!request) {
				request = startUpload(path, file).finally(() => uploads.delete(key));
				uploads.set(key, request);
			}

			function finish(src: string | null) {
				if (uploadId !== id || getPath() !== path || props.editor.isDestroyed)
					return;
				const pos = props.getPos();
				if (pos === undefined) return;
				const state = props.view.state;
				const current = state.doc.nodeAt(pos);
				if (current?.type !== node.type || pendingUpload(current).id !== id)
					return;

				props.view.dispatch(
					state.tr.setNodeMarkup(pos, undefined, {
						...current.attrs,
						...(src === null ? {} : { src }),
						uploadId: null,
						uploadStatus: src === null ? "error" : null,
						uploadFile: null,
					}),
				);
			}

			void request.then(
				(src) => finish(src),
				() => finish(null),
			);
		}

		if (update) {
			view.update = (...args) => {
				const accepted = update(...args);
				if (accepted) updateUpload(args[0]);
				return accepted;
			};
		}
		view.destroy = () => {
			uploadId = null;
			destroy?.();
		};
		updateUpload(props.node);
		return view;
	};
}

function pendingUpload(node: Node) {
	const { src, uploadId, uploadFile } = node.attrs;
	return !src && typeof uploadId === "string" && uploadFile instanceof File
		? { id: uploadId, file: uploadFile }
		: { id: null, file: null };
}
