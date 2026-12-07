import { useEventListener } from "@hubble.md/core/events";
import {
	ContextMenuSpellcheckExtension,
	combineMarkdownFrontMatter,
	FakeSelectionExtension,
	FindExtension,
	HeadingExtension,
	InlineCodeExtension,
	LinkExtension,
	listExtensions,
	MarkdownRolloverExtension,
	markdownToTiptapDoc,
	parseMarkdownFrontMatter,
	ReviewMarkExtension,
	RichTextClipboardExtension,
	selectionToMarkdown,
	tiptapDocToMarkdown,
} from "@hubble.md/editor";
import type { Editor } from "@tiptap/core";
import { TaskItem } from "@tiptap/extension-list";
import { Table } from "@tiptap/extension-table";
import { TableRow } from "@tiptap/extension-table-row";
import { closeHistory } from "@tiptap/pm/history";
import {
	EditorContent,
	type EditorOptions,
	type JSONContent,
} from "@tiptap/react";
import { useRef, useState } from "react";
import { clearActiveEditor, setActiveEditor } from "./activeEditor";
import { type EditorAttachment, revealAttachment } from "./attachments";
import { createAutoAttachResource } from "./autoAttach";
import { CODE_BLOCK_COPY_EVENT, HubbleCodeBlock } from "./CodeBlockExtension";
import { EmptyBlockDirectionExtension } from "./EmptyBlockDirectionExtension";
import { LinkClickExtension } from "./LinkClickExtension";
import { LinkCreationGhostExtension } from "./LinkCreationGhostExtension";
import { LinkPopover, type WikiTarget } from "./LinkPopover";
import { replaceEditorContent } from "./replaceEditorContent";
import { SlashCommandMenu } from "./SlashCommandMenu";
import { SmartLinkExtension } from "./SmartLinkExtension";
import { TableCellSelectionExtension } from "./TableCellSelectionExtension";
import {
	MarkdownTableCell,
	MarkdownTableHeader,
} from "./TableMarkdownExtensions";
import { ToolEditHighlight } from "./ToolEditHighlight";
import { VirtualCursor } from "./VirtualCursor";
import "./EditorView.css";
import {
	EditorCommandShortcuts,
	starterKitWithRegistryShortcuts,
} from "./EditorCommandShortcuts";
import {
	FilePropertiesPanel,
	frontMatterStateFromMarkdown,
} from "./FilePropertiesPanel";
import { FindBar } from "./FindBar";
import { FormatCommandMenu } from "./FormatCommandMenu";
import {
	FormattingStatusBar,
	type SpellcheckStatus,
} from "./FormattingStatusBar";
import {
	FrontMatterHistory,
	FrontMatterStep,
	readFrontMatter,
} from "./frontMatterHistory";
import {
	type ReviewCommentHandle,
	ReviewCommentPopover,
} from "./ReviewCommentPopover";
import type { ReviewThread } from "./reviewComments";
import { SelectionFormattingToolbar } from "./SelectionFormattingToolbar";
import { useEditorDocument } from "./useEditorDocument";
import type { VirtualCursorMode } from "./virtualCursorMode";

export type { WikiTarget };

export type EditorViewProps = {
	path: string;
	/** Stable note identity; physical paths may change without replacing a note. */
	documentId?: string;
	/** Keep undo history when the same note receives rewritten Markdown. */
	preserveHistoryOnUpdate?: boolean;
	undoableUpdate?: string;
	initialMarkdown: string;
	editable?: boolean;
	wikiTargets?: WikiTarget[];
	extensions?: EditorOptions["extensions"];
	editorProps?: EditorOptions["editorProps"];
	onPaste?: (editor: Editor, event: ClipboardEvent) => boolean;
	onDrop?: (editor: Editor, event: DragEvent) => boolean;
	saveDebounceMs?: number;
	onLocalChange: (path: string, markdown: string) => void;
	onSave: (path: string, markdown: string) => void | Promise<void>;
	onScrollContainerChange?: (el: HTMLDivElement | null) => void;
	onOpenExternalLink: (href: string) => void | Promise<void>;
	onOpenWikiLink: (target: string) => void | Promise<void>;
	onMessage?: (message: string, type: "success" | "error") => void;
	/** Review threads in the open document, republished on every edit, so an
	 * app can list them in its own chrome. */
	onAttach?: (attachment: EditorAttachment) => void;
	autoAttachSession?: string;
	onAutoAttach?: (attachment: EditorAttachment) => boolean;
	attachmentToReveal?: EditorAttachment;
	onAttachmentRevealed?: (success: boolean) => void;
	onReviewThreadsChange?: (threads: ReviewThread[]) => void;
	/** Footer status for non-default spellcheck languages. Desktop-only. */
	spellcheckStatus?: SpellcheckStatus | null;
};

export function EditorView({
	path,
	documentId = path,
	preserveHistoryOnUpdate = false,
	undoableUpdate,
	initialMarkdown,
	editable = true,
	wikiTargets = [],
	extensions = [],
	editorProps,
	onPaste,
	onDrop,
	saveDebounceMs,
	onLocalChange,
	onSave,
	onScrollContainerChange,
	onOpenExternalLink,
	onOpenWikiLink,
	onMessage,
	onReviewThreadsChange,
	onAttach,
	onAutoAttach,
	autoAttachSession,
	attachmentToReveal,
	onAttachmentRevealed,
	spellcheckStatus,
}: EditorViewProps) {
	const initialFrontMatter = parseMarkdownFrontMatter(initialMarkdown);
	const initialFrontMatterRaw =
		initialFrontMatter.type === "none" ? "" : initialFrontMatter.raw;
	const partsRef = useRef({
		body: initialFrontMatter.body,
		frontMatter: initialFrontMatterRaw,
	});
	const editorViewportRef = useRef<HTMLDivElement | null>(null);
	const [editorViewportEl, setEditorViewportEl] =
		useState<HTMLDivElement | null>(null);
	const [cursorModeOverride, setCursorModeOverride] =
		useState<VirtualCursorMode | null>(null);
	const reviewCommentRef = useRef<ReviewCommentHandle | null>(null);
	const [frontMatterState, setFrontMatterState] = useState(() =>
		frontMatterStateFromMarkdown(initialMarkdown),
	);
	const frontMatterStateRef = useRef(frontMatterState);
	const editorRef = useRef<Editor | null>(null);
	const [autoAttach] = useState(createAutoAttachResource);
	const latestReveal = useRef<EditorAttachment | undefined>(undefined);

	// Only used at editor creation. Later file loads sync through setContent.
	const [initialDoc] = useState(() =>
		markdownToTiptapDoc(initialFrontMatter.body),
	);
	const [initialMetadata] = useState(() => ({
		raw: initialFrontMatterRaw,
		properties: frontMatterState,
	}));

	const { editor, publishEdit, editorRootRef, attachDocument } =
		useEditorDocument({
			editable,
			textDirection: "auto",
			extensions: [
				autoAttach.extension,
				ToolEditHighlight,
				FrontMatterHistory.configure({ initial: initialMetadata }),
				...starterKitWithRegistryShortcuts({
					code: false,
					codeBlock: false,
					listItem: false,
				}),
				InlineCodeExtension,
				HubbleCodeBlock,
				LinkExtension,
				RichTextClipboardExtension,
				SmartLinkExtension,
				LinkClickExtension.configure({
					onOpenExternalLink,
					onOpenWikiLink,
					requireModifier: editable,
				}),
				LinkCreationGhostExtension,
				ContextMenuSpellcheckExtension,
				EmptyBlockDirectionExtension,
				FakeSelectionExtension,
				FindExtension,
				HeadingExtension,
				MarkdownRolloverExtension,
				ReviewMarkExtension,
				EditorCommandShortcuts,
				...listExtensions,
				...extensions,
				TaskItem.configure({ nested: true }),
				Table.configure({ resizable: true }),
				TableRow,
				MarkdownTableHeader,
				MarkdownTableCell,
				TableCellSelectionExtension,
			],
			content: initialDoc,
			editorProps: {
				...editorProps,
				attributes: {
					...editorProps?.attributes,
					"data-editor-input": "",
				},
				handlePaste: (view, event, slice): boolean => {
					if (editorProps?.handlePaste?.(view, event, slice)) return true;
					const currentEditor = editorRef.current;
					if (!currentEditor || !onPaste) return false;
					return onPaste(currentEditor, event);
				},
				handleDrop: (view, event, slice, moved): boolean => {
					if (editorProps?.handleDrop?.(view, event, slice, moved)) return true;
					const currentEditor = editorRef.current;
					if (!currentEditor || !onDrop) return false;
					return onDrop(currentEditor, event);
				},
			},
			document: {
				path,
				documentId,
				text: initialMarkdown,
				initialLocalText: combineMarkdownFrontMatter(
					initialFrontMatterRaw,
					initialFrontMatter.body,
				),
				undoableUpdate,
				onLocalChange,
				onSave,
				saveDebounceMs,
				// Metadata steps leave the body unchanged, so TipTap skips its update event.
				readTransaction: ({ editor: current, transaction }) => {
					if (!transaction.docChanged || transaction.getMeta("preventUpdate"))
						return;
					const doc = current.getJSON() as JSONContent;
					if (hasUploadImage(doc)) return;
					const body = tiptapDocToMarkdown(doc);
					const metadata = readFrontMatter(current.state);
					const metadataChanged = transaction.steps.some(
						(step) => step instanceof FrontMatterStep,
					);
					// Body edits must retain a property-name draft that has not been committed yet.
					const frontMatter = metadataChanged
						? metadata.raw
						: partsRef.current.frontMatter;
					partsRef.current = { body, frontMatter };
					const properties = metadata.properties;
					if (metadataChanged) {
						frontMatterStateRef.current = properties;
						setFrontMatterState(properties);
					}
					return combineMarkdownFrontMatter(frontMatter, body);
				},
				applyUpdate: (editor, markdown, undoable) => {
					const parsed = parseMarkdownFrontMatter(markdown);
					const frontMatter = parsed.type === "none" ? "" : parsed.raw;
					partsRef.current = { body: parsed.body, frontMatter };
					const currentBody = tiptapDocToMarkdown(
						editor.getJSON() as JSONContent,
					);
					if (
						currentBody !== parsed.body ||
						readFrontMatter(editor.state).raw !== frontMatter
					) {
						const properties = frontMatterStateFromMarkdown(
							markdown,
							frontMatterStateRef.current,
						);
						frontMatterStateRef.current = properties;
						setFrontMatterState(properties);
						replaceEditorContent(
							editor,
							markdownToTiptapDoc(parsed.body),
							undoable,
							preserveHistoryOnUpdate,
							(tr) => {
								tr.step(
									new FrontMatterStep(readFrontMatter(editor.state), {
										raw: frontMatter,
										properties,
									}),
								);
							},
						);
					}
					return combineMarkdownFrontMatter(frontMatter, parsed.body);
				},
			},
		});
	const setEditorViewport = (node: HTMLDivElement | null) => {
		if (!node) return;
		editorViewportRef.current = node;
		setEditorViewportEl(node);
		onScrollContainerChange?.(node);
		editorRef.current = editor;
		setActiveEditor(editor);

		return () => {
			editorViewportRef.current = null;
			setEditorViewportEl(null);
			onScrollContainerChange?.(null);
			editorRef.current = null;
			clearActiveEditor(editor);
		};
	};

	useEventListener(
		!editor || !editorViewportEl ? null : editorViewportEl,
		"mousedown",
		(event: MouseEvent) => {
			if (!editor || !editorViewportEl) return;
			if (event.target !== editorViewportEl) return;
			editor.commands.focus("end");
		},
	);

	useEventListener(
		!onMessage ? null : "window",
		CODE_BLOCK_COPY_EVENT,
		(event: Event) => {
			if (!onMessage) return;
			const detail = (event as CustomEvent).detail as
				| { message?: unknown; type?: unknown }
				| undefined;
			if (typeof detail?.message !== "string") return;
			onMessage(detail.message, detail.type === "error" ? "error" : "success");
		},
	);

	const attachRoot = (node: HTMLDivElement | null) => {
		autoAttach.setTarget(
			node && onAutoAttach
				? { path, session: autoAttachSession, attach: onAutoAttach }
				: null,
		);
		const cleanup = attachDocument(node);
		const previous = latestReveal.current;
		latestReveal.current = attachmentToReveal;
		if (
			node &&
			editor &&
			attachmentToReveal &&
			previous !== attachmentToReveal
		) {
			const selection = attachmentToReveal;
			// Parent document synchronization finishes in this commit before revealing its range.
			queueMicrotask(() => {
				if (
					node.isConnected &&
					!editor.isDestroyed &&
					latestReveal.current === selection
				)
					onAttachmentRevealed?.(revealAttachment(editor, selection));
			});
		}
		return cleanup;
	};
	return (
		<div
			className="relative flex h-full min-h-0 flex-col"
			ref={attachRoot}
			data-hubble-editor
		>
			<div
				className="editorViewport relative min-h-0 flex-1 overflow-auto overscroll-contain"
				ref={setEditorViewport}
			>
				{editable && (
					<FilePropertiesPanel
						state={frontMatterState}
						committedState={
							editor
								? readFrontMatter(editor.state).properties
								: frontMatterState
						}
						onDraftChange={(nextState, frontMatter) => {
							partsRef.current = { ...partsRef.current, frontMatter };
							frontMatterStateRef.current = nextState;
							setFrontMatterState(nextState);
							// Keyboard navigation can unmount a focused field without a blur.
							// Publish its text now; commit one history step when editing ends.
							publishEdit(
								combineMarkdownFrontMatter(frontMatter, partsRef.current.body),
							);
						}}
						onChange={(nextState, frontMatter) => {
							// Row IDs and unfinished drafts must travel with history; YAML cannot retain them.
							frontMatterStateRef.current = nextState;
							setFrontMatterState(nextState);
							partsRef.current = { ...partsRef.current, frontMatter };
							if (editor) editor.view.dispatch(closeHistory(editor.state.tr));
							editor?.commands.command(({ tr, state }) => {
								tr.step(
									new FrontMatterStep(readFrontMatter(state), {
										raw: frontMatter,
										properties: nextState,
									}),
								);
								return true;
							});
							if (editor) editor.view.dispatch(closeHistory(editor.state.tr));
						}}
					/>
				)}
				<EditorContent editor={editor} />
				<VirtualCursor
					editor={editor}
					containerRef={editorRootRef}
					viewportRef={editorViewportRef}
					modeOverride={cursorModeOverride}
				/>
				{editable && (
					<>
						<LinkPopover
							editor={editor}
							containerRef={editorRootRef}
							viewportRef={editorViewportRef}
							wikiTargets={wikiTargets}
							onOpenExternalLink={onOpenExternalLink}
							onOpenWikiLink={onOpenWikiLink}
							onMessage={onMessage}
							onCursorModeChange={setCursorModeOverride}
						/>
						<SlashCommandMenu editor={editor} viewportRef={editorViewportRef} />
						<SelectionFormattingToolbar
							onAttach={
								onAttach && editor
									? () =>
											onAttach({
												kind: "selection",
												path,
												text: selectionToMarkdown(
													editor.state.selection,
												).trimEnd(),
												source: {
													from: editor.state.selection.from,
													to: editor.state.selection.to,
													text: editor.state.doc.textBetween(
														editor.state.selection.from,
														editor.state.selection.to,
														"\n",
													),
												},
											})
									: undefined
							}
							editor={editor}
							viewport={editorViewportEl}
							onComment={() => reviewCommentRef.current?.addComment()}
						/>
						<ReviewCommentPopover
							onAttach={onAttach}
							editor={editor}
							filePath={path}
							viewportRef={editorViewportRef}
							ref={reviewCommentRef}
							onMessage={onMessage}
							onThreadsChange={onReviewThreadsChange}
						/>
						<FormatCommandMenu
							editor={editor}
							viewportRef={editorViewportRef}
						/>
					</>
				)}
			</div>
			<FindBar editor={editor} />
			<FormattingStatusBar
				editor={editor}
				scrollContainer={editorViewportEl}
				spellcheckStatus={spellcheckStatus}
			/>
		</div>
	);
}

function hasUploadImage(node: JSONContent): boolean {
	if (node.type === "image" && node.attrs?.uploadId) return true;
	return node.content?.some(hasUploadImage) ?? false;
}
