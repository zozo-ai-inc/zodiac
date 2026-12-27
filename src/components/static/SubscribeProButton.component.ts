import { getCurrentUser, getSubscriptionTier, getUserSubscription } from "../../services/Supabase.service";
import { createSubscriptionCheckout, offerCustomerPortal } from "../../services/Checkout.service";
import * as overlayService from "../../services/Overlay.service";
import * as toastService from "../../services/Toast.service";
import { onAppEvent } from "../../events";
import type { SubscriptionPurchaseType } from "../../types/Price";

type PlanType = "pro" | "pro_plus" | "max";
type BillingMode = "monthly" | "yearly";

const subscriptionForm = document.querySelector<HTMLElement>("#form-subscription");
const proButton = document.querySelector<HTMLButtonElement>("#btn-subscribe-pro");
const proPlusButton = document.querySelector<HTMLButtonElement>("#btn-subscribe-pro-plus");
const maxButton = document.querySelector<HTMLButtonElement>("#btn-subscribe-max");

if (!subscriptionForm || !proButton || !proPlusButton || !maxButton) {
	console.error("One or more subscription CTA buttons are missing");
	throw new Error("Missing subscription pricing CTA elements");
}

const ensuredSubscriptionForm = subscriptionForm;

const subscriptionButtons: Array<{ plan: PlanType; button: HTMLButtonElement }> = [
	{ plan: "pro", button: proButton },
	{ plan: "pro_plus", button: proPlusButton },
	{ plan: "max", button: maxButton }
];

function getBillingMode(): BillingMode {
	return ensuredSubscriptionForm.dataset.billing === "yearly" ? "yearly" : "monthly";
}

function getPurchaseType(plan: PlanType, billingMode: BillingMode): SubscriptionPurchaseType {
	if (plan === "pro") {
		return billingMode === "yearly" ? "pro_yearly" : "pro_monthly";
	}

	if (plan === "pro_plus") {
		return billingMode === "yearly" ? "pro_plus_yearly" : "pro_plus_monthly";
	}

	return billingMode === "yearly" ? "max_yearly" : "max_monthly";
}

function setButtonsLoadingState(isLoading: boolean, activeButton?: HTMLButtonElement): void {
	subscriptionButtons.forEach(({ button }) => {
		button.disabled = isLoading;
		button.textContent =
			isLoading && button === activeButton ? "Redirecting..." : (button.dataset.label ?? "Subscribe");
	});
}

function getButtonLabel(plan: PlanType, currentTier: ReturnType<typeof getSubscriptionTier>): string {
	return plan === currentTier ? "Current Plan" : "Subscribe";
}

async function refreshSubscriptionButtonLabels(): Promise<void> {
	const user = await getCurrentUser();
	const currentSubscription = user ? await getUserSubscription() : null;
	const currentTier = getSubscriptionTier(currentSubscription);

	subscriptionButtons.forEach(({ plan, button }) => {
		const label = getButtonLabel(plan, currentTier);
		button.dataset.label = label;
		button.textContent = label;
	});
}

async function sendToCustomerPortal(): Promise<void> {
	if ((await offerCustomerPortal()) === "opened") overlayService.closeOverlay();
}

async function startCheckout(plan: PlanType, button: HTMLButtonElement): Promise<void> {
	const user = await getCurrentUser();
	if (!user) {
		overlayService.show("login-register-tabs");
		return;
	}

	const currentSubscription = await getUserSubscription();
	const currentTier = getSubscriptionTier(currentSubscription);
	const hasPaidSubscription = currentTier === "pro" || currentTier === "pro_plus" || currentTier === "max";

	if (hasPaidSubscription) {
		await sendToCustomerPortal();
		return;
	}

	const purchaseType = getPurchaseType(plan, getBillingMode());

	try {
		setButtonsLoadingState(true, button);

		const url = await createSubscriptionCheckout(purchaseType);
		if (!url) {
			setButtonsLoadingState(false);
			await sendToCustomerPortal();
			return;
		}

		overlayService.closeOverlay();
		window.location.href = url;
	} catch (error) {
		console.error(error);
		setButtonsLoadingState(false);
		toastService.danger({
			title: "Checkout Failed",
			text: "Unable to start checkout. Please try again in a moment."
		});
	}
}

subscriptionButtons.forEach(({ plan, button }) => {
	button.addEventListener(
		"click",
		() =>
			void (async () => {
				await startCheckout(plan, button);
			})()
	);
});

void refreshSubscriptionButtonLabels();
onAppEvent("auth-state-changed", () => {
	void refreshSubscriptionButtonLabels();
});
onAppEvent("subscription-updated", () => {
	void refreshSubscriptionButtonLabels();
});

// Back from checkout can restore this page from the back/forward cache still showing "Redirecting...".
window.addEventListener("pageshow", (event) => {
	if (event.persisted) setButtonsLoadingState(false);
});
