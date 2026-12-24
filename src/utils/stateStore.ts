import { dispatchAppEvent, onAppEvent, type AppEventMap, type StateChangedDetail } from "../events";

/** The events whose detail says which keys of S changed. */
type StateEventName<S> = {
	[K in keyof AppEventMap]: AppEventMap[K] extends StateChangedDetail<S> ? K : never;
}[keyof AppEventMap];

export interface StateStore<S> {
	get(): Readonly<S>;
	set(changes: Partial<S>): void;
	/** Calls back after any of the keys changes. Returns a function that stops it. */
	onChange(keys: ReadonlyArray<keyof S>, listener: (state: Readonly<S>) => void): () => void;
}

/** Holds one area's state and announces its changes as a typed app event. */
export function createStateStore<S extends object>(eventName: StateEventName<S>, initial: S): StateStore<S> {
	let state: Readonly<S> = initial;

	return {
		get: () => state,
		set(changes) {
			const changed = (Object.keys(changes) as Array<keyof S>).filter(
				(key) => !Object.is(state[key], changes[key])
			);
			if (changed.length === 0) return;
			state = { ...state, ...changes };
			dispatchAppEvent(eventName, { changed } as unknown as AppEventMap[typeof eventName]);
		},
		onChange(keys, listener) {
			return onAppEvent(eventName, (event) => {
				const { changed } = event.detail as unknown as StateChangedDetail<S>;
				// The current state, not the one announced: an earlier listener may have changed it again.
				if (keys.some((key) => changed.includes(key))) listener(state);
			});
		}
	};
}
