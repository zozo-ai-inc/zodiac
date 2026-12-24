import { vi } from "vitest";

/**
 * Components register window and document listeners when imported. Tests that re-import them after
 * vi.resetModules() call this first and run the returned cleanup afterwards, so components from an
 * earlier test cannot react to a later test's events.
 */
export function trackGlobalListeners(): () => void {
	const tracked: Array<() => void> = [];
	const spies = [window, document].map((target) => {
		const add = target.addEventListener.bind(target);
		return vi.spyOn(target, "addEventListener").mockImplementation(((
			type: string,
			listener: EventListenerOrEventListenerObject,
			options?: boolean | AddEventListenerOptions
		) => {
			tracked.push(() => target.removeEventListener(type, listener, options));
			add(type, listener, options);
		}) as typeof target.addEventListener);
	});

	return () => {
		for (const spy of spies) spy.mockRestore();
		for (const remove of tracked) remove();
	};
}
