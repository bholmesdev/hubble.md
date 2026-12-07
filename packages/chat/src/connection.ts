import type { ChatAccount } from "./index.js";

export type ConnectionAction = "cancel" | "reset" | "retry" | "sign-in";

export function chatConnectionStatus(
	account: ChatAccount | null,
	signingIn: boolean,
) {
	const needsAccess = !!account?.connected && !account.sharing;
	const retry = account?.issue === "refresh-unavailable";
	const kind = signingIn
		? "signing-in"
		: needsAccess
			? "needs-access"
			: retry
				? "retry"
				: account?.connected
					? "connected"
					: "signed-out";
	const action: ConnectionAction | null = signingIn
		? "cancel"
		: !account?.connected || needsAccess
			? account?.issue === "unreadable-credentials"
				? "reset"
				: retry
					? "retry"
					: "sign-in"
			: null;
	return { kind, action };
}
