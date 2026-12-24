import { describe, expect, it, vi } from "vitest";

import type { SettingsState } from "../../src/types/Settings";
import { createStateStore } from "../../src/utils/stateStore";

function createSettingsStore() {
	return createStateStore<SettingsState>("settings-changed", {
		autoscroll: true,
		fullWidthChat: false,
		maxTokens: "1000"
	} as SettingsState);
}

describe("state store", () => {
	it("calls back only the listeners of the keys that changed", () => {
		const store = createSettingsStore();
		const onAutoscroll = vi.fn();
		const onMaxTokens = vi.fn();
		store.onChange(["autoscroll", "fullWidthChat"], onAutoscroll);
		store.onChange(["maxTokens"], onMaxTokens);

		store.set({ autoscroll: false, maxTokens: "1000" });

		expect(onAutoscroll).toHaveBeenCalledTimes(1);
		expect(onAutoscroll).toHaveBeenCalledWith(store.get());
		expect(onMaxTokens).not.toHaveBeenCalled();
		expect(store.get()).toEqual({ autoscroll: false, fullWidthChat: false, maxTokens: "1000" });
	});

	it("announces nothing when no value changed", () => {
		const store = createSettingsStore();
		const announced = vi.fn();
		window.addEventListener("settings-changed", announced);

		store.set({ autoscroll: true });

		expect(announced).not.toHaveBeenCalled();
		window.removeEventListener("settings-changed", announced);
	});

	it("gives later listeners the latest state when an earlier one changes it again", () => {
		const store = createSettingsStore();
		const seen: string[] = [];
		store.onChange(["autoscroll"], () => store.set({ maxTokens: "2000" }));
		store.onChange(["autoscroll"], (state) => seen.push(state.maxTokens));

		store.set({ autoscroll: false });

		expect(seen).toEqual(["2000"]);
	});

	it("stops calling back once a listener is removed", () => {
		const store = createSettingsStore();
		const listener = vi.fn();
		const stop = store.onChange(["autoscroll"], listener);

		stop();
		store.set({ autoscroll: false });

		expect(listener).not.toHaveBeenCalled();
	});
});
