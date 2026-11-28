import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { Toaster } from "./components/Toaster";
import { preloadDiagrams } from "./editor/lazyDiagram";
import { initThemePreference } from "./store/actions";
import { refreshChatConnection } from "./store/chatConnection";
import { startDesktopRuntime } from "./store/desktopRuntime";
import "./components/toast.css";
import "./index.css";

initThemePreference();
const stopDesktopRuntime = startDesktopRuntime();
import.meta.hot?.dispose(stopDesktopRuntime);
void refreshChatConnection();

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
	<React.StrictMode>
		<App />
		<Toaster />
	</React.StrictMode>,
);

preloadDiagrams();
