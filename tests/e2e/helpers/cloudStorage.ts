import type { Page, Route } from "@playwright/test";

import { BUNDLED_MODEL_CATALOG } from "../../../src/backend-contract/bundled-model-catalog";
import { createFakeCloudBackend, FAKE_USER_ID, type FakeCloudBackend } from "../../helpers/fakeCloudBackend";

const PROJECT = "hglcltvwunzynnzduauy";
const USER = {
	id: FAKE_USER_ID,
	email: "cloud-storage@example.test",
	aud: "authenticated",
	role: "authenticated",
	app_metadata: {},
	user_metadata: {},
	created_at: "2026-01-01T00:00:00.000Z"
};
const HEADERS = {
	"access-control-allow-origin": "*",
	"access-control-allow-headers": "*",
	"access-control-allow-methods": "*"
};

const parseValue = (value: string): unknown => {
	if (value === "true" || value === "false") return value === "true";
	return /^-?\d+(\.\d+)?$/.test(value) ? Number(value) : value;
};

/** Answers a request supabase-js made, by asking the in-memory backend for the same thing. */
async function answerRest(backend: FakeCloudBackend, route: Route): Promise<{ status: number; body: unknown }> {
	const request = route.request();
	const url = new URL(request.url());
	const name = url.pathname.replace("/rest/v1/", "");
	const isSingle = request.headers().accept?.includes("vnd.pgrst.object");

	let result: { data: any; error: { message: string } | null };
	if (name.startsWith("rpc/")) {
		result = await backend.supabase.rpc(name.slice(4), request.postDataJSON());
	} else {
		let query: any = backend.supabase.from(name);
		const isUpsert = request.headers().prefer?.includes("merge-duplicates");
		if (request.method() === "POST")
			query = isUpsert ? query.upsert(request.postDataJSON()) : query.insert(request.postDataJSON());
		if (request.method() === "PATCH") query = query.update(request.postDataJSON());
		for (const [key, value] of url.searchParams) {
			if (key === "select" || key === "columns" || key === "on_conflict") continue;
			else if (key === "limit") query = query.limit(Number(value));
			else if (key === "or") query = query.or(value.slice(1, -1));
			else if (key === "order") {
				for (const order of value.split(",")) {
					const [column, direction] = order.split(".");
					query = query.order(column, { ascending: direction !== "desc" });
				}
			} else {
				const [, operator, operand] = /^(\w+)\.(.*)$/s.exec(value)!;
				query =
					operator === "in"
						? query.in(key, operand.slice(1, -1).split(",").map(parseValue))
						: query[operator](key, parseValue(operand));
			}
		}
		result = await query;
	}
	if (result.error) return { status: 400, body: { code: "P0001", ...result.error } };
	if (!isSingle) return { status: 200, body: result.data ?? [] };
	return result.data?.length === 1
		? { status: 200, body: result.data[0] }
		: { status: 406, body: { code: "PGRST116", details: "The result contains 0 rows", message: "No rows" } };
}

/**
 * Signs the page in to an account with Cloud Storage, whose data is in memory. Saves can be made to fail by answering
 * `isOffline`, as if the network dropped them.
 */
export async function serveCloudStorage(
	page: Page,
	isOffline: (path: string) => boolean,
	backend: FakeCloudBackend = createFakeCloudBackend()
): Promise<FakeCloudBackend> {
	await page.route(`https://${PROJECT}.supabase.co/**/*`, async (route) => {
		const { pathname } = new URL(route.request().url());
		const answer = (body: unknown, status = 200) =>
			route.fulfill({ status, contentType: "application/json", headers: HEADERS, body: JSON.stringify(body) });

		if (route.request().method() === "OPTIONS") return await answer({});
		if (isOffline(pathname)) return await route.abort("internetdisconnected");
		if (pathname === "/auth/v1/user") return await answer(USER);
		if (pathname === "/functions/v1/get-model-catalog") return await answer(BUNDLED_MODEL_CATALOG);
		if (pathname.startsWith("/rest/v1/user_subscriptions")) {
			return await answer({
				user_id: USER.id,
				status: backend.state.plan === "active" ? "active" : "canceled",
				plan_id: "pro",
				stripe_account: "zozoai-prod",
				current_period_end: "2099-12-31T00:00:00.000Z",
				cancel_at_period_end: false
			});
		}
		if (pathname.startsWith("/rest/v1/profiles")) {
			return await answer({ avatar: "", preferredName: "Tester", systemPromptAddition: "" });
		}
		if (pathname === "/functions/v1/purge-my-sync-data") {
			return await answer((await backend.supabase.functions.invoke()).data);
		}
		if (/^\/rest\/v1\/(user_sync|rpc\/)/.test(pathname)) {
			const { status, body } = await answerRest(backend, route);
			return await answer(body, status);
		}
		return await answer({});
	});
	await page.addInitScript(
		({ project, user }) => {
			localStorage.setItem("zodiac-sync-prompt-seen", "true");
			// There is no media from before it had storage of its own, so its maintenance has nothing to do.
			localStorage.setItem("cloudMediaMigrationV1Done", "true");
			localStorage.setItem(
				`sb-${project}-auth-token`,
				JSON.stringify({
					access_token: "playwright-access-token",
					refresh_token: "playwright-refresh-token",
					expires_at: Math.floor(Date.now() / 1000) + 3600,
					expires_in: 3600,
					token_type: "bearer",
					user
				})
			);
		},
		{ project: PROJECT, user: USER }
	);
	return backend;
}
