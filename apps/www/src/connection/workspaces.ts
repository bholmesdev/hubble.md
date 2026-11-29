import { createReadResource, useReadResource } from "@hubble.md/core/resources";
import { api } from "@hubble.md/sync-backend";
import { ConvexHttpClient } from "convex/browser";

const workspaces = createReadResource((url: string) =>
	new ConvexHttpClient(url).query(api.sync.listWorkspaces, {}),
);

export function useWorkspaceList(url: string | null) {
	return useReadResource(workspaces, url);
}
