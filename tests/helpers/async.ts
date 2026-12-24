export async function waitForCondition(
	condition: () => Promise<boolean> | boolean,
	message: string,
	options: { attempts?: number; delayMs?: number } = {}
): Promise<void> {
	// High enough that a busy machine only makes a test slower; a condition that holds returns at once.
	const attempts = options.attempts ?? 1000;
	const delayMs = options.delayMs ?? 0;

	for (let attempt = 0; attempt < attempts; attempt += 1) {
		if (await condition()) {
			return;
		}

		await new Promise((resolve) => window.setTimeout(resolve, delayMs));
	}

	throw new Error(message);
}
