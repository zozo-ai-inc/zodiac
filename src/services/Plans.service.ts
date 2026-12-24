import { dispatchEmptyAppEvent } from "../events";
import { supabase } from "./SupabaseClient";

// What each plan includes and whether it is still sold comes from the backend, so that it can change without an app
// release. The last answer is kept for the next start; without one, the plan cards show a placeholder.

export type PlanId = "pro" | "pro_plus" | "max";
export type CreditAmount = number | "unlimited";

export interface Plan {
	id: PlanId;
	imageCreditsPerMonth: CreditAmount;
	megaCreditsPerMonth: CreditAmount;
	storageBytes: number;
	forSale: boolean;
}

interface PlanRow {
	id: string;
	image_credits_per_month: number | null;
	image_credits_unlimited: boolean;
	mega_credits_per_month: number | null;
	mega_credits_unlimited: boolean;
	storage_bytes: number;
	for_sale: boolean;
}

const CACHE_STORAGE_KEY = "plans";
const PLAN_IDS: readonly string[] = ["pro", "pro_plus", "max"] satisfies PlanId[];

let plans: Plan[] = readCachedPlans();

function readCachedPlans(): Plan[] {
	try {
		return parsePlans(JSON.parse(localStorage.getItem(CACHE_STORAGE_KEY) ?? "null"));
	} catch {
		return [];
	}
}

function parseAmount(amount: unknown, unlimited: unknown): CreditAmount | null {
	if (unlimited === true) return "unlimited";
	return typeof amount === "number" && amount >= 0 ? amount : null;
}

/** Skips plans this version of the app doesn't know and rows it can't read. */
function parsePlans(rows: unknown): Plan[] {
	if (!Array.isArray(rows)) return [];
	return (rows as (Partial<PlanRow> | null)[]).flatMap((row) => {
		const image = parseAmount(row?.image_credits_per_month, row?.image_credits_unlimited);
		const mega = parseAmount(row?.mega_credits_per_month, row?.mega_credits_unlimited);
		if (!row?.id || !PLAN_IDS.includes(row.id) || image === null || mega === null) return [];
		if (typeof row.storage_bytes !== "number") return [];
		return [
			{
				id: row.id as PlanId,
				imageCreditsPerMonth: image,
				megaCreditsPerMonth: mega,
				storageBytes: row.storage_bytes,
				forSale: row.for_sale !== false
			}
		];
	});
}

export function getPlan(id: PlanId): Plan | undefined {
	return plans.find((plan) => plan.id === id);
}

export async function refreshPlans(): Promise<void> {
	const { data, error } = await supabase
		.from("plans")
		.select(
			"id,image_credits_per_month,image_credits_unlimited,mega_credits_per_month,mega_credits_unlimited,storage_bytes,for_sale"
		);
	const fetched = parsePlans(data);
	if (error || fetched.length === 0) {
		console.warn("Could not refresh the plans", error?.message);
		return;
	}

	plans = fetched;
	try {
		localStorage.setItem(CACHE_STORAGE_KEY, JSON.stringify(data));
	} catch {
		// Storage is full or blocked; the plans still apply to this page load.
	}
	dispatchEmptyAppEvent("plans-updated");
}

export function initialize(): void {
	void refreshPlans();
	window.addEventListener("online", () => void refreshPlans());
}
