// Electron main process. Pass a path already granted by the host application.
import {
  type FolderInfo,
  FolderView,
  type HubbleSync,
  type Snapshot,
} from "@hubble-sync/client";

export async function observeWorkspace(
  client: HubbleSync,
  root: string,
  signal: AbortSignal,
  hooks: {
    reset(snapshot: Snapshot): void;
    status(folder: FolderInfo): void;
    invalidate(paths: string[]): void;
  },
) {
  const folder = await client.openFolder(root, { persistent: false });
  let view: FolderView | undefined;
  for await (const update of folder.subscribe({ signal })) {
    switch (update.type) {
      case "snapshot":
        view = new FolderView(update);
        hooks.reset(update);
        break;
      case "status":
        hooks.status(update.folder);
        break;
      case "batch": {
        if (!view)
          throw new Error("Expected a snapshot before the first batch");
        const paths = new Set<string>();
        for (const { previousPath, path } of view.apply(update)) {
          if (previousPath) paths.add(previousPath);
          if (path) paths.add(path);
        }
        // Directory changes invalidate the subtree. Keep host ignore rules
        // and unsaved editor-buffer handling on the application side.
        hooks.invalidate([...paths]);
        break;
      }
    }
  }
}
