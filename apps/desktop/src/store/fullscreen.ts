import { store } from "@simplestack/store";
import { desktopApi } from "../desktopApi";

export const fullScreenStore = store(false);

export function trackFullscreen(signal: AbortSignal) {
	let receivedChange = false;
	const stop = desktopApi.onFullScreenChange((isFullScreen) => {
		receivedChange = true;
		fullScreenStore.set(isFullScreen);
	});
	void desktopApi.getFullScreen().then((isFullScreen) => {
		if (!signal.aborted && !receivedChange) fullScreenStore.set(isFullScreen);
	});
	return stop;
}
