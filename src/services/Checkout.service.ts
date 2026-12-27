import { FunctionsHttpError } from "@supabase/supabase-js";

import type { SubscriptionPurchaseType } from "../types/Price";
import { confirmDialog } from "../utils/helpers";
import {
	getImageGenerationRecord,
	getUserSubscription,
	openCustomerPortal,
	supabase,
	updateSubscriptionUI
} from "./Supabase.service";
import * as toastService from "./Toast.service";

/**
 * Asks for a checkout page for a plan. Null when the server refuses because the user already has a subscription, which
 * the app may not know yet: it can have started in another tab or on another device.
 */
export async function createSubscriptionCheckout(purchaseType: SubscriptionPurchaseType): Promise<string | null> {
	const { data, error } = await supabase.functions.invoke("stripe", {
		method: "POST",
		body: JSON.stringify({ purchaseType })
	});

	if (error) {
		if (await isAlreadySubscribed(error)) {
			await showCurrentSubscription();
			return null;
		}
		console.error("Stripe checkout creation failed:", error);
		throw new Error(error.message || "Stripe checkout failed");
	}

	if (!data?.url) {
		console.error("Stripe returned no URL", data);
		throw new Error("No checkout URL returned");
	}
	return data.url;
}

async function isAlreadySubscribed(error: unknown): Promise<boolean> {
	if (!(error instanceof FunctionsHttpError)) return false;
	const body = await (error.context as Response).json().catch(() => null);
	return body?.code === "ALREADY_SUBSCRIBED";
}

/** Gives the user what their subscription includes. A finished checkout does that by loading the page again. */
async function showCurrentSubscription(): Promise<void> {
	const subscription = await getUserSubscription();
	if (subscription) await updateSubscriptionUI(null, subscription, await getImageGenerationRecord());
}

/** Tells a subscriber that plans are changed in the customer portal, and opens it if they want. */
export async function offerCustomerPortal(): Promise<"opened" | "declined" | "failed"> {
	const shouldOpenPortal = await confirmDialog(
		"You already have an active subscription. We can take you to your customer portal, where you can change your plan, billing interval, and cancellation settings.",
		{
			okText: "Open Customer Portal",
			cancelText: "Cancel"
		}
	);
	if (!shouldOpenPortal) return "declined";

	try {
		await openCustomerPortal();
		return "opened";
	} catch (error) {
		console.error(error);
		toastService.danger({
			title: "Portal Unavailable",
			text: "Unable to open your customer portal right now. Please try again in a moment."
		});
		return "failed";
	}
}
