# Chat

Headless ChatGPT connection and conversation runtime for Hubble.

- `@hubble.md/chat` is browser-safe: conversation types, validation, file snapshots,
  Responses input encoding, and connection recovery decisions.
- `@hubble.md/chat/node` owns OAuth and token renewal, the Responses stream and tool
  loop, cancellation, token counting, and workspace file tools. It has no Electron
  or React dependency.

Desktop owns the panels, composer, Markdown rendering, labels, and callback page.
It also owns tab/workspace identity, conversation persistence, IPC authentication,
OS credential encryption, browser launch, file visibility rules, and the editor
bridge for unsaved buffers, undoable edits, and deletion staging/finalization.

`ChatService` owns one account and one active run. Its host supplies workspace
identity, a tool factory, streamed-event handling, and workspace refresh handling.
`WorkspaceTools` uses the host's file listing and editable-file policy; the package
still checks path containment, symlinks, file sizes, and read versions itself.
The listing returns workspace-relative paths with forward slashes.

The package does not store tab IDs or UI state. Its conversation values can be
persisted by the host without changing the existing saved format.

Run `pnpm --filter @hubble.md/chat test` for protocol, expiry/refresh, workspace
safety, streaming, and context-budget coverage. Desktop integration tests cover
IPC ownership/navigation and the editor bridge.
