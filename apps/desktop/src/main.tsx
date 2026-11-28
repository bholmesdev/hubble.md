import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { ChatPanel } from "./components/ChatPanel";
import { ChatSidebarToggle } from "./components/ChatSidebarToggle";
import { Toaster } from "./components/Toaster";
import { preloadDiagrams } from "./editor/lazyDiagram";
import { initThemePreference } from "./store/actions";
import { refreshChatConnection } from "./store/chatConnection";
import { initializeChatSession } from "./store/chatSession";
import "./components/toast.css";
import "./index.css";

initializeChatSession();
initThemePreference();
void refreshChatConnection();

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
	<React.StrictMode>
		<App
			rightSidebar={ChatPanel}
			rightSidebarToggle={<ChatSidebarToggle className="me-2 shrink-0" />}
		/>
		<Toaster />
	</React.StrictMode>,
);

preloadDiagrams();
