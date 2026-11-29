import type { ChatPayload } from "@hubble.md/chat";
import { store } from "@simplestack/store";

type Packet = ChatPayload & { id: string };

const MAX_PACKETS = 48;
const MAX_CHARACTERS = 4_000_000;
const STORE = "captures";

export const chatPayloads = store<Packet[]>([]);

function keepRecent(packets: Packet[]) {
	let size = 0;
	let first = packets.length;
	for (
		let i = packets.length - 1;
		i >= Math.max(0, packets.length - MAX_PACKETS);
		i--
	) {
		size += packets[i].json.length;
		if (size > MAX_CHARACTERS) break;
		first = i;
	}
	return packets.slice(first);
}

const cache = import.meta.env.DEV ? openCache() : undefined;

function openCache() {
	if (typeof indexedDB === "undefined") return;
	return new Promise<IDBDatabase | undefined>((resolve) => {
		const request = indexedDB.open("hubble-chat-debug", 1);
		request.onupgradeneeded = () => {
			request.result.createObjectStore(STORE);
		};
		request.onerror = () => resolve(undefined);
		request.onsuccess = () => {
			const db = request.result;
			const read = db.transaction(STORE).objectStore(STORE).get("recent");
			read.onsuccess = () => {
				const saved = Array.isArray(read.result) ? read.result : [];
				// A capture can arrive while IndexedDB is opening after a reload.
				chatPayloads.set(keepRecent([...saved, ...chatPayloads.get()]));
				resolve(db);
			};
			read.onerror = () => resolve(db);
		};
	});
}

export function recordChatPayload(id: string, payload: ChatPayload) {
	chatPayloads.set(keepRecent([...chatPayloads.get(), { id, ...payload }]));
	void cache?.then((db) => {
		db?.transaction(STORE, "readwrite")
			.objectStore(STORE)
			.put(chatPayloads.get(), "recent");
	});
}
