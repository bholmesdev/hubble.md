import { chatConnectionStatus } from "@hubble.md/chat";
import type { chatConnection } from "./chatConnection";

type Connection = ReturnType<typeof chatConnection.get>;

export type { ConnectionAction } from "@hubble.md/chat";

/** Both settings and Chat use the same recovery decisions and user-facing copy. */
export function getChatConnectionState(connection: Connection) {
	const { account, busy, signingIn, error, disconnectPending } = connection;
	const needsAccess = !!account?.connected && !account.sharing;
	const retry = account?.issue === "refresh-unavailable";
	const { kind, action } = chatConnectionStatus(account, signingIn);
	const primary = action
		? {
				action,
				label:
					action === "cancel"
						? "Cancel sign-in"
						: action === "retry"
							? "Try again"
							: needsAccess
								? "Enable access"
								: "Sign in with ChatGPT",
			}
		: null;
	return {
		kind,
		primary,
		ready: kind === "connected",
		disabled: busy && !signingIn,
		showAccount: !!account?.label && !!account.expiresAt,
		showUsage: !!account?.connected,
		disconnectPending,
		message:
			!busy && needsAccess
				? "Hubble doesn’t have permission to use your ChatGPT plan."
				: (error ??
					(!busy && retry ? "Something went wrong. Please try again." : null)),
	};
}
