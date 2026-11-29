import { expect, it, vi } from "vitest";
import { createReadResource } from "../src/resources";

it("ignores a read that settles after its last subscriber leaves", async () => {
	const first = Promise.withResolvers<string>();
	const second = Promise.withResolvers<string>();
	const load = vi
		.fn()
		.mockReturnValueOnce(first.promise)
		.mockReturnValueOnce(second.promise);
	const resource = createReadResource<string>(load);
	const oldSubscriber = vi.fn();
	const newSubscriber = vi.fn();

	const stop = resource.subscribe("image", oldSubscriber);
	stop();
	const stopWatching = resource.subscribe("image", newSubscriber);

	first.resolve("old URL");
	await first.promise;
	expect(resource.getSnapshot("image")).toEqual({ status: "pending" });
	expect(oldSubscriber).not.toHaveBeenCalled();
	expect(newSubscriber).not.toHaveBeenCalled();

	second.resolve("new URL");
	await second.promise;
	expect(newSubscriber).toHaveBeenCalledOnce();
	expect(resource.getSnapshot("image")).toEqual({
		status: "ready",
		value: "new URL",
	});

	stopWatching();
	expect(resource.getSnapshot("image")).toEqual({ status: "pending" });
});
