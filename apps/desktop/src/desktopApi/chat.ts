export type ChatFileRequest = {
	requestId: string;
	callId: string;
	workspacePath: string;
	path: string;
	operation: "read" | "write" | "delete";
	before?: string;
	after?: string;
};
export type ChatFileReply = {
	requestId: string;
	callId: string;
	open: boolean;
	text?: string;
	diskContent?: string;
	error?: string;
};
