import { existsSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const PUBLIC = join(__dirname, "../../src/public");

// Only covers the files. Cloudflare Pages turns them into responses, which is checked on a deployment.
describe("Cloudflare Pages not-found pages", () => {
	it("answers a missing asset with a 404 instead of the app page", () => {
		expect(existsSync(join(PUBLIC, "assets/404.html")), "src/public/assets/404.html is missing").toBe(true);
	});

	it("keeps opening the app on paths outside /assets/", () => {
		expect(existsSync(join(PUBLIC, "404.html")), "a top-level 404.html would break links to other app paths").toBe(
			false
		);
	});
});
