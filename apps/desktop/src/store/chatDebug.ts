import type { ChatPayload } from "@hubble.md/chat";
import { store } from "@simplestack/store";

type Packet = ChatPayload & { id: string };

const MAX_PACKETS = 48;
const MAX_CHARACTERS = 4_000_000;

export const chatPayloads = store<Packet[]>([]);

export function recordChatPayload(id: string, payload: ChatPayload) {
	const packets = [
		...chatPayloads.get().slice(-(MAX_PACKETS - 1)),
		{ id, ...payload },
	];
	let size = 0;
	let first = packets.length;
	for (let i = packets.length - 1; i >= 0; i--) {
		size += packets[i].json.length;
		if (size > MAX_CHARACTERS) break;
		first = i;
	}
	chatPayloads.set(packets.slice(first));
}
