/**
 * Runs a task for every item, at most `limit` at a time. After a failure no further one is started, and it throws only
 * once the running ones have ended, so the caller can clean up without anything still going on.
 */
export async function forEachLimited<T>(
	items: readonly T[],
	limit: number,
	task: (item: T) => Promise<void>
): Promise<void> {
	const queue = [...items];
	const errors: unknown[] = [];
	const work = async () => {
		while (queue.length > 0 && errors.length === 0) {
			await task(queue.shift()!).catch((error: unknown) => errors.push(error));
		}
	};
	await Promise.all(Array.from({ length: limit }, work));
	if (errors.length > 0) throw errors[0];
}
