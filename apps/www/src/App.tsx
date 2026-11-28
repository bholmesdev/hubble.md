import { store } from "@simplestack/store";
import { useStoreValue } from "@simplestack/store/react";
import {
	createBrowserRouter,
	Navigate,
	Outlet,
	useLocation,
	useNavigate,
	useOutletContext,
	useParams,
} from "react-router";
import {
	disconnect,
	readConnection,
	saveWorkspace,
} from "./connection/connection";
import { useWorkspaceList } from "./connection/workspaces";
import { ConnectScreen } from "./screens/ConnectScreen";
import { OpenWorkspaceScreen } from "./screens/OpenWorkspaceScreen";
import { AppShell } from "./shell/AppShell";
import { workspaceStore } from "./store/state";
import { watchWorkspaceRoute } from "./store/workspaceRoute";

type Connection = {
	url: string;
	workspaceId: string | null;
};

function initialConnection(): Connection | null {
	const testConnection = readTestBootstrap();
	if (testConnection) return testConnection;
	return readConnection();
}

// Agent test bootstrap: navigating to /?test=1 skips the connect + workspace
// screens by reading VITE_TEST_CONVEX_URL / VITE_TEST_WORKSPACE_ID from
// apps/www/.env.local. Without the query param the env vars are inert, so
// human dev sessions are unaffected.
function readTestBootstrap(): Connection | null {
	const params = new URLSearchParams(window.location.search);
	if (params.get("test") !== "1") return null;
	const url = import.meta.env.VITE_TEST_CONVEX_URL;
	const workspaceId = import.meta.env.VITE_TEST_WORKSPACE_ID;
	if (!url || !workspaceId) {
		console.warn(
			"?test=1 set but VITE_TEST_CONVEX_URL / VITE_TEST_WORKSPACE_ID are missing — falling back to normal routing.",
		);
		return null;
	}
	return { url, workspaceId };
}

const connectionStore = store<Connection | null>(initialConnection());

function createAppRouter() {
	const router = createBrowserRouter([
		{
			element: <AppRoutes />,
			children: [
				{ index: true, element: <HomeRoute /> },
				{
					id: "workspace",
					path: "/w/:workspaceId",
					element: <WorkspaceRoute />,
				},
				{
					id: "workspace-file",
					path: "/w/:workspaceId/f/*",
					element: <WorkspaceRoute />,
				},
				{ path: "*", element: <Navigate to="/" replace /> },
			],
		},
	]);
	const route = watchWorkspaceRoute((workspaceId) => {
		saveWorkspace(workspaceId);
		setSelectedWorkspace(workspaceId);
	});

	function syncWorkspaceRoute() {
		const { workspaceId, "*": filePath } =
			router.state.matches.at(-1)?.params ?? {};
		route.update(connectionStore.get()?.url, workspaceId, filePath ?? null);
	}

	const unsubscribeRouter = router.subscribe(syncWorkspaceRoute);
	let active = true;
	const unsubscribeUrl = connectionStore.subscribe(() => {
		queueMicrotask(() => {
			if (active) syncWorkspaceRoute();
		});
	});
	syncWorkspaceRoute();
	import.meta.hot?.dispose(() => {
		active = false;
		unsubscribeRouter();
		unsubscribeUrl();
		route.dispose();
		router.dispose();
	});
	return { router, reloadWorkspace: route.reload };
}

type RouteContext = {
	connection: Connection | null;
	onConnected: (url: string) => void;
	onDisconnect: () => void;
	onReloadWorkspace: () => void;
};

function setSelectedWorkspace(workspaceId: string) {
	connectionStore.set((current) =>
		current && current.workspaceId !== workspaceId
			? { ...current, workspaceId }
			: current,
	);
}

function AppRoutes() {
	const connection = useStoreValue(connectionStore);
	const navigate = useNavigate();
	const location = useLocation();

	const context: RouteContext = {
		connection,
		onConnected: (url) => {
			connectionStore.set({
				url,
				workspaceId: getWorkspaceIdFromPath(location.pathname),
			});
		},
		onDisconnect: () => {
			disconnect();
			connectionStore.set(null);
			void navigate("/", { replace: true });
		},
		onReloadWorkspace: appRouter.reloadWorkspace,
	};

	return <Outlet context={context} />;
}

function HomeRoute() {
	const { connection, onConnected, onDisconnect } =
		useOutletContext<RouteContext>();
	const navigate = useNavigate();
	const workspaces = useWorkspaceList(
		connection && !connection.workspaceId ? connection.url : null,
	);

	if (!connection) {
		return <ConnectScreen onConnected={onConnected} />;
	}

	if (connection.workspaceId) {
		const lastOpenedPath =
			workspaceStore.get().lastOpenedPaths[connection.workspaceId];
		return (
			<Navigate
				to={
					lastOpenedPath
						? workspaceFileRoute(connection.workspaceId, lastOpenedPath)
						: workspaceRoute(connection.workspaceId)
				}
				replace
			/>
		);
	}

	if (workspaces.status === "ready" && workspaces.value.length === 1) {
		return <Navigate to={workspaceRoute(workspaces.value[0]._id)} />;
	}

	return (
		<OpenWorkspaceScreen
			url={connection.url}
			workspaces={workspaces.status === "ready" ? workspaces.value : null}
			loadError={workspaces.status === "error" ? workspaces.error : undefined}
			onSelected={(workspaceId) => {
				setSelectedWorkspace(workspaceId);
				void navigate(workspaceRoute(workspaceId));
			}}
			onDisconnect={onDisconnect}
		/>
	);
}

function WorkspaceRoute() {
	const { connection, onConnected, onDisconnect, onReloadWorkspace } =
		useOutletContext<RouteContext>();
	const { workspaceId } = useParams();
	const navigate = useNavigate();

	if (!workspaceId) return <Navigate to="/" replace />;

	if (!connection) {
		return <ConnectScreen onConnected={onConnected} />;
	}

	return (
		<AppShell
			url={connection.url}
			workspaceId={workspaceId}
			onSelectFile={(path) => {
				navigate(workspaceFileRoute(workspaceId, path));
			}}
			onSwitch={(id) => {
				navigate(workspaceRoute(id));
			}}
			onReloadWorkspace={onReloadWorkspace}
			onDisconnect={onDisconnect}
		/>
	);
}

function workspaceRoute(workspaceId: string): string {
	return `/w/${encodeURIComponent(workspaceId)}`;
}

function workspaceFileRoute(workspaceId: string, path: string): string {
	return `${workspaceRoute(workspaceId)}/f/${path
		.split("/")
		.map(encodeURIComponent)
		.join("/")}`;
}

function getWorkspaceIdFromPath(pathname: string): string | null {
	const match = /^\/w\/([^/]+)/.exec(pathname);
	return match ? decodeURIComponent(match[1]) : null;
}

export const appRouter = createAppRouter();
