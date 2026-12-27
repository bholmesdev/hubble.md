import { join } from "node:path";
import type { Batch, Change, FolderNode, Snapshot } from "./index.js";

export interface PathChange {
  change: Change;
  previousPath?: string;
  path?: string;
}

/** Translate stable IDs into absolute paths in the Electron main process. */
export class FolderView {
  private nodes: Map<string, FolderNode>;
  readonly root: string;
  private cursor: number;
  get sequence() {
    return this.cursor;
  }

  constructor(snapshot: Snapshot) {
    this.root = snapshot.folder.path;
    this.cursor = snapshot.folder.sequence;
    this.nodes = new Map(snapshot.nodes.map((node) => [node.id, node]));
  }

  path(id: string): string | undefined {
    const segments: string[] = [];
    let node = this.nodes.get(id);
    if (!node) return;
    while (node) {
      if (
        segments.length >= this.nodes.size ||
        !node.name ||
        node.name.includes("/") ||
        node.name === ".." ||
        node.name === "."
      )
        throw new Error("Invalid node ancestry");
      segments.push(node.name);
      if (node.parentId === null) return join(this.root, ...segments.reverse());
      node = this.nodes.get(node.parentId);
    }
    throw new Error("Missing parent");
  }

  apply(batch: Batch): PathChange[] {
    if (batch.sequence !== this.cursor + 1)
      throw new Error("Refresh the Folder snapshot");
    // Capture all old paths before changing any parent. Likewise resolve all
    // new paths only after the entire batch, including swaps, has landed.
    const changes = batch.changes.map((change) => {
      const id = change.type === "deleted" ? change.id : change.node.id;
      return { change, id, previousPath: this.path(id) };
    });
    for (const change of batch.changes) {
      if (change.type === "deleted") this.nodes.delete(change.id);
      else this.nodes.set(change.node.id, change.node);
    }
    this.cursor = batch.sequence;
    return changes.map(({ change, previousPath, id }) => ({
      change,
      previousPath,
      path: this.path(id),
    }));
  }
}
