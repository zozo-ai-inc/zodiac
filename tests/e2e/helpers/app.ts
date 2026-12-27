import type { Page, Route } from "@playwright/test";

import { BUNDLED_MODEL_CATALOG } from "../../../src/backend-contract/bundled-model-catalog";
import type { ChatMessage } from "../../../src/types/ChatMessage";

declare global {
	interface Window {
		importModule<T = unknown>(path: string): Promise<T>;
		/** A stored message with the given text. They are in the order they were made. */
		makeMessage(role: "user" | "assistant", text: string, fields?: Partial<ChatMessage>): ChatMessage;
	}
}

const MODEL_CATALOG_PATH = "/functions/v1/get-model-catalog";

type MockOpenRouterResponse = {
	text: string;
};

function buildOpenRouterPayload(response: MockOpenRouterResponse): string {
	return JSON.stringify({
		choices: [
			{
				finish_reason: "stop",
				message: {
					content: response.text
				}
			}
		]
	});
}

async function fulfillStaticExternal(route: Route): Promise<void> {
	const resourceType = route.request().resourceType();

	if (resourceType === "stylesheet") {
		await route.fulfill({
			status: 200,
			contentType: "text/css",
			body: ""
		});
		return;
	}

	if (resourceType === "script") {
		await route.fulfill({
			status: 200,
			contentType: "application/javascript",
			body: ""
		});
		return;
	}

	await route.fulfill({
		status: 204,
		body: ""
	});
}

export async function stubExternalTraffic(page: Page, openRouterResponses: MockOpenRouterResponse[]): Promise<void> {
	await page.route("https://**/*", async (route) => {
		const url = new URL(route.request().url());

		if (url.hostname === "openrouter.ai" && url.pathname === "/api/v1/chat/completions") {
			const nextResponse = openRouterResponses.shift();
			if (!nextResponse) {
				throw new Error(`Unexpected OpenRouter request: ${route.request().method()} ${url.pathname}`);
			}

			await route.fulfill({
				status: 200,
				contentType: "application/json",
				headers: {
					"access-control-allow-origin": "*"
				},
				body: buildOpenRouterPayload(nextResponse)
			});
			return;
		}

		// Unavailable, so tests run on the bundled catalog and never on what the live backend offers today.
		if (url.pathname === MODEL_CATALOG_PATH) {
			await route.fulfill({ status: 503, headers: { "access-control-allow-origin": "*" }, body: "" });
			return;
		}

		if (["www.googletagmanager.com", "cdn.jsdelivr.net", "cdnjs.cloudflare.com"].includes(url.hostname)) {
			await fulfillStaticExternal(route);
			return;
		}

		// Not continue(), which would skip the answers and the check in test.ts.
		await route.fallback();
	});
}

type JsonCatalog = Record<string, any>;

/** Answers the catalog request with the bundled catalog as changed by the test. Call it after stubExternalTraffic. */
export async function serveModelCatalog(page: Page, change: (catalog: JsonCatalog) => void): Promise<void> {
	const catalog = JSON.parse(JSON.stringify(BUNDLED_MODEL_CATALOG)) as JsonCatalog;
	change(catalog);
	await page.route(`**${MODEL_CATALOG_PATH}`, (route) =>
		route.fulfill({
			status: 200,
			contentType: "application/json",
			headers: { "access-control-allow-origin": "*" },
			body: JSON.stringify(catalog)
		})
	);
}

export async function takeModelCatalogDown(page: Page): Promise<void> {
	await page.unroute(`**${MODEL_CATALOG_PATH}`);
}

export async function seedLocalSettings(page: Page): Promise<void> {
	await installBrowserImport(page);
	await page.addInitScript(() => {
		localStorage.setItem("onboardingCompleted", "true");
		localStorage.setItem("OPENROUTER_API_KEY", "test-openrouter-key");
		localStorage.setItem("model", "openai/gpt-5.4");
		localStorage.setItem("maxTokens", "256");
		localStorage.setItem("TEMPERATURE", "50");
		localStorage.setItem("streamResponses", "false");
		localStorage.setItem("enableThinking", "false");
		localStorage.setItem("autoscroll", "true");
	});
}

// Lets page.evaluate callbacks load the app's own modules, which only exist in the browser.
export async function installBrowserImport(page: Page): Promise<void> {
	await page.addInitScript(() => {
		window.importModule = (path) => import(path);
		let position = 0;
		window.makeMessage = (role, text, fields) => ({
			id: crypto.randomUUID(),
			position: ++position,
			role,
			content: [{ type: "text", text }],
			...fields
		});
	});
}
