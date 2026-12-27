const GB = 1024 ** 3;

/** Rows of the backend's `plans` table. Not today's amounts, so that these can only come from the tests. */
export const PLANS = [
	{
		id: "pro",
		image_credits_per_month: 61,
		image_credits_unlimited: false,
		mega_credits_per_month: 122,
		mega_credits_unlimited: false,
		storage_bytes: 7 * GB,
		for_sale: true
	},
	{
		id: "pro_plus",
		image_credits_per_month: 1234,
		image_credits_unlimited: false,
		mega_credits_per_month: null,
		mega_credits_unlimited: true,
		storage_bytes: 512 * GB,
		for_sale: true
	},
	{
		id: "max",
		image_credits_per_month: null,
		image_credits_unlimited: true,
		mega_credits_per_month: null,
		mega_credits_unlimited: true,
		storage_bytes: 2048 * GB,
		for_sale: true
	}
];
