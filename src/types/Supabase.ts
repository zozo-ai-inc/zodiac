export type SubscriptionTier = "free" | "pro" | "pro_plus" | "max" | "canceled";

export interface UserSubscription {
	id: string;
	user_id: string;
	status: string;
	plan_id: string | null;
	stripe_account?: "ysa-prod" | "zozoai-prod" | "manual" | null;
	current_period_end?: string | number | null;
	cancel_at_period_end?: boolean | null;
	stripe_customer_id?: string | null;
	[key: string]: unknown;
}

export interface ImageGenerationRecord {
	user_id: string;
	remaining_image_generations: number | null;
	unlimited?: boolean;
	[key: string]: unknown;
}

export interface MegaCreditsRecord {
	user_id: string;
	remaining_mega_credits: number | null;
	unlimited?: boolean;
	[key: string]: unknown;
}

export type MarketplacePersonaInfo =
	| {
			id: string;
			version: number;
			name: string;
			exists: true;
	  }
	| {
			exists: false;
	  };
