import { onAppEvent } from "../../events";
import { getPlan, type CreditAmount, type PlanId } from "../../services/Plans.service";
import type { SubscriptionTier } from "../../types/Supabase";

const PLAN_CARD_IDS: Record<PlanId, string> = {
	pro: "profile-pro-card",
	pro_plus: "profile-pro-plus-card",
	max: "profile-max-card"
};

const cards = (Object.entries(PLAN_CARD_IDS) as [PlanId, string][]).map(([planId, cardId]) => {
	const card = document.getElementById(cardId);
	const storage = card?.querySelector<HTMLElement>("[data-plan-storage]");
	const megaCredits = card?.querySelector<HTMLElement>("[data-plan-mega-credits]");
	const imageCredits = card?.querySelector<HTMLElement>("[data-plan-image-credits]");
	if (!card || !storage || !megaCredits || !imageCredits) {
		throw new Error(`Missing subscription plan card elements: ${cardId}`);
	}
	return { planId, card, storage, megaCredits, imageCredits };
});

let currentTier: SubscriptionTier = "free";

function formatCredits(amount: CreditAmount): string {
	return amount === "unlimited" ? "Unlimited" : `${amount.toLocaleString()} / month`;
}

function formatStorage(bytes: number): string {
	const gigabytes = bytes / 1024 ** 3;
	return gigabytes >= 1024 ? `${gigabytes / 1024}TB` : `${gigabytes}GB`;
}

function renderPlanCards(): void {
	for (const { planId, card, storage, megaCredits, imageCredits } of cards) {
		const plan = getPlan(planId);
		if (!plan) continue;
		storage.textContent = formatStorage(plan.storageBytes);
		megaCredits.textContent = formatCredits(plan.megaCreditsPerMonth);
		imageCredits.textContent = formatCredits(plan.imageCreditsPerMonth);
		// People who have a retired plan keep it, so they still see what it includes.
		card.classList.toggle("hidden", !plan.forSale && currentTier !== planId);
	}
}

onAppEvent("plans-updated", renderPlanCards);
onAppEvent("subscription-updated", (event) => {
	currentTier = event.detail.tier;
	renderPlanCards();
});

renderPlanCards();
