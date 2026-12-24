const queues = new Map<string, Promise<unknown>>();

/** Runs tasks with the same name one after another, also across the user's open tabs. Tasks must not nest one name. */
export async function runExclusively<T>(name: string, task: () => Promise<T>): Promise<T> {
	if (navigator.locks) return (await navigator.locks.request(name, task)) as T;
	const run = (queues.get(name) ?? Promise.resolve()).then(task);
	queues.set(
		name,
		run.catch(() => undefined)
	);
	return await run;
}
