/**
 * ⚠️  AUTO-GENERATED FILE - DO NOT EDIT MANUALLY ⚠️
 *
 * This file is generated from the Supabase schema.
 * Run `npm run sync-db-types` to regenerate (maintainer only).
 *
 * Contributors: Treat this as READ-ONLY.
 * If you need schema changes, open an issue describing the required modifications.
 *
 * Generated: 2026-12-27
 */

export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[];

export type Database = {
	// Allows to automatically instantiate createClient with right options
	// instead of createClient<Database, { PostgrestVersion: 'XX' }>(URL, KEY)
	__InternalSupabase: {
		PostgrestVersion: "12.2.12";
	};
	public: {
		Tables: {
			admin_comment_deletions: {
				Row: {
					admin_id: string;
					author_id: string;
					author_username: string;
					comment_content: string;
					deleted_at: string;
					id: string;
					persona_id: string;
					persona_name: string;
				};
				ComputedFields: never;
				Insert: {
					admin_id: string;
					author_id: string;
					author_username: string;
					comment_content: string;
					deleted_at?: string;
					id?: string;
					persona_id: string;
					persona_name: string;
				};
				Update: {
					admin_id?: string;
					author_id?: string;
					author_username?: string;
					comment_content?: string;
					deleted_at?: string;
					id?: string;
					persona_id?: string;
					persona_name?: string;
				};
				Relationships: [
					{
						foreignKeyName: "admin_comment_deletions_admin_id_fkey";
						columns: ["admin_id"];
						isOneToOne: false;
						referencedRelation: "admin_dashboard";
						referencedColumns: ["user_id"];
					}
				];
			};
			admin_persona_deletions: {
				Row: {
					admin_id: string;
					creator_id: string;
					creator_username: string;
					deleted_at: string;
					id: string;
					persona_name: string;
				};
				ComputedFields: never;
				Insert: {
					admin_id: string;
					creator_id: string;
					creator_username: string;
					deleted_at?: string;
					id?: string;
					persona_name: string;
				};
				Update: {
					admin_id?: string;
					creator_id?: string;
					creator_username?: string;
					deleted_at?: string;
					id?: string;
					persona_name?: string;
				};
				Relationships: [
					{
						foreignKeyName: "admin_persona_deletions_admin_id_fkey";
						columns: ["admin_id"];
						isOneToOne: false;
						referencedRelation: "admin_dashboard";
						referencedColumns: ["user_id"];
					}
				];
			};
			admin_spotlight_modifications: {
				Row: {
					action: Database["public"]["Enums"]["spotlight_action"];
					admin_id: string;
					id: string;
					modified_at: string;
					new_order: number | null;
					old_order: number | null;
					persona_id: string;
					persona_name: string;
				};
				ComputedFields: never;
				Insert: {
					action: Database["public"]["Enums"]["spotlight_action"];
					admin_id: string;
					id?: string;
					modified_at?: string;
					new_order?: number | null;
					old_order?: number | null;
					persona_id: string;
					persona_name: string;
				};
				Update: {
					action?: Database["public"]["Enums"]["spotlight_action"];
					admin_id?: string;
					id?: string;
					modified_at?: string;
					new_order?: number | null;
					old_order?: number | null;
					persona_id?: string;
					persona_name?: string;
				};
				Relationships: [
					{
						foreignKeyName: "admin_spotlight_modifications_admin_id_fkey";
						columns: ["admin_id"];
						isOneToOne: false;
						referencedRelation: "admin_dashboard";
						referencedColumns: ["user_id"];
					}
				];
			};
			admin_user_bans: {
				Row: {
					admin_id: string;
					banned_at: string;
					id: string;
					target_user_id: string;
					target_username: string;
				};
				ComputedFields: never;
				Insert: {
					admin_id: string;
					banned_at?: string;
					id?: string;
					target_user_id: string;
					target_username: string;
				};
				Update: {
					admin_id?: string;
					banned_at?: string;
					id?: string;
					target_user_id?: string;
					target_username?: string;
				};
				Relationships: [
					{
						foreignKeyName: "admin_user_bans_admin_id_fkey";
						columns: ["admin_id"];
						isOneToOne: false;
						referencedRelation: "admin_dashboard";
						referencedColumns: ["user_id"];
					}
				];
			};
			announcement_receipts: {
				Row: {
					actioned_at: string | null;
					announcement_id: string;
					dismissed_at: string | null;
					seen_at: string | null;
					user_id: string;
				};
				ComputedFields: never;
				Insert: {
					actioned_at?: string | null;
					announcement_id: string;
					dismissed_at?: string | null;
					seen_at?: string | null;
					user_id?: string;
				};
				Update: {
					actioned_at?: string | null;
					announcement_id?: string;
					dismissed_at?: string | null;
					seen_at?: string | null;
					user_id?: string;
				};
				Relationships: [
					{
						foreignKeyName: "announcement_receipts_announcement_id_fkey";
						columns: ["announcement_id"];
						isOneToOne: false;
						referencedRelation: "announcements";
						referencedColumns: ["id"];
					},
					{
						foreignKeyName: "announcement_receipts_user_id_fkey";
						columns: ["user_id"];
						isOneToOne: false;
						referencedRelation: "admin_dashboard";
						referencedColumns: ["user_id"];
					}
				];
			};
			announcement_tier_targets: {
				Row: {
					announcement_id: string;
					tier: string;
				};
				ComputedFields: never;
				Insert: {
					announcement_id: string;
					tier: string;
				};
				Update: {
					announcement_id?: string;
					tier?: string;
				};
				Relationships: [
					{
						foreignKeyName: "announcement_tier_targets_announcement_id_fkey";
						columns: ["announcement_id"];
						isOneToOne: false;
						referencedRelation: "announcements";
						referencedColumns: ["id"];
					}
				];
			};
			announcement_user_targets: {
				Row: {
					announcement_id: string;
					user_id: string;
				};
				ComputedFields: never;
				Insert: {
					announcement_id: string;
					user_id: string;
				};
				Update: {
					announcement_id?: string;
					user_id?: string;
				};
				Relationships: [
					{
						foreignKeyName: "announcement_user_targets_announcement_id_fkey";
						columns: ["announcement_id"];
						isOneToOne: false;
						referencedRelation: "announcements";
						referencedColumns: ["id"];
					},
					{
						foreignKeyName: "announcement_user_targets_user_id_fkey";
						columns: ["user_id"];
						isOneToOne: false;
						referencedRelation: "admin_dashboard";
						referencedColumns: ["user_id"];
					}
				];
			};
			announcements: {
				Row: {
					action: Database["public"]["Enums"]["announcement_action"] | null;
					action_label: string | null;
					audience_type: Database["public"]["Enums"]["announcement_audience_type"];
					body: string;
					ends_at: string | null;
					hero_image_alt: string | null;
					hero_image_url: string | null;
					id: string;
					key: string;
					priority: number;
					starts_at: string | null;
					status: Database["public"]["Enums"]["announcement_status"];
					title: string;
				};
				ComputedFields: never;
				Insert: {
					action?: Database["public"]["Enums"]["announcement_action"] | null;
					action_label?: string | null;
					audience_type: Database["public"]["Enums"]["announcement_audience_type"];
					body: string;
					ends_at?: string | null;
					hero_image_alt?: string | null;
					hero_image_url?: string | null;
					id?: string;
					key: string;
					priority?: number;
					starts_at?: string | null;
					status?: Database["public"]["Enums"]["announcement_status"];
					title: string;
				};
				Update: {
					action?: Database["public"]["Enums"]["announcement_action"] | null;
					action_label?: string | null;
					audience_type?: Database["public"]["Enums"]["announcement_audience_type"];
					body?: string;
					ends_at?: string | null;
					hero_image_alt?: string | null;
					hero_image_url?: string | null;
					id?: string;
					key?: string;
					priority?: number;
					starts_at?: string | null;
					status?: Database["public"]["Enums"]["announcement_status"];
					title?: string;
				};
				Relationships: [];
			};
			credit_ledger: {
				Row: {
					amount: number;
					balance_after: number;
					bucket: string;
					created_at: string;
					credit_type: string;
					id: number;
					kind: string;
					reference: string | null;
					user_id: string;
				};
				ComputedFields: never;
				Insert: {
					amount: number;
					balance_after: number;
					bucket: string;
					created_at?: string;
					credit_type: string;
					id?: never;
					kind: string;
					reference?: string | null;
					user_id: string;
				};
				Update: {
					amount?: number;
					balance_after?: number;
					bucket?: string;
					created_at?: string;
					credit_type?: string;
					id?: never;
					kind?: string;
					reference?: string | null;
					user_id?: string;
				};
				Relationships: [
					{
						foreignKeyName: "credit_ledger_user_id_fkey";
						columns: ["user_id"];
						isOneToOne: false;
						referencedRelation: "admin_dashboard";
						referencedColumns: ["user_id"];
					}
				];
			};
			dashboard_settings: {
				Row: {
					settings: NonNullable<Json>;
					updated_at: string;
					user_id: string;
				};
				ComputedFields: never;
				Insert: {
					settings?: NonNullable<Json>;
					updated_at?: string;
					user_id: string;
				};
				Update: {
					settings?: NonNullable<Json>;
					updated_at?: string;
					user_id?: string;
				};
				Relationships: [
					{
						foreignKeyName: "dashboard_settings_user_id_fkey";
						columns: ["user_id"];
						isOneToOne: true;
						referencedRelation: "admin_dashboard";
						referencedColumns: ["user_id"];
					}
				];
			};
			deleted_comments: {
				Row: {
					comment_content: string;
					comment_id: string;
					deleted_at: string | null;
					deleted_by: string;
					id: string;
					persona_id: string;
					persona_name: string;
				};
				ComputedFields: never;
				Insert: {
					comment_content: string;
					comment_id: string;
					deleted_at?: string | null;
					deleted_by: string;
					id?: string;
					persona_id: string;
					persona_name: string;
				};
				Update: {
					comment_content?: string;
					comment_id?: string;
					deleted_at?: string | null;
					deleted_by?: string;
					id?: string;
					persona_id?: string;
					persona_name?: string;
				};
				Relationships: [
					{
						foreignKeyName: "deleted_comments_deleted_by_fkey";
						columns: ["deleted_by"];
						isOneToOne: false;
						referencedRelation: "admin_dashboard";
						referencedColumns: ["user_id"];
					}
				];
			};
			deleted_personas: {
				Row: {
					deleted_at: string | null;
					deleted_by: string;
					id: string;
					persona_description: string | null;
					persona_id: string;
					persona_name: string;
				};
				ComputedFields: never;
				Insert: {
					deleted_at?: string | null;
					deleted_by: string;
					id?: string;
					persona_description?: string | null;
					persona_id: string;
					persona_name: string;
				};
				Update: {
					deleted_at?: string | null;
					deleted_by?: string;
					id?: string;
					persona_description?: string | null;
					persona_id?: string;
					persona_name?: string;
				};
				Relationships: [
					{
						foreignKeyName: "deleted_personas_deleted_by_fkey";
						columns: ["deleted_by"];
						isOneToOne: false;
						referencedRelation: "admin_dashboard";
						referencedColumns: ["user_id"];
					}
				];
			};
			feature_flags: {
				Row: {
					key: string;
					value: NonNullable<Json>;
				};
				ComputedFields: never;
				Insert: {
					key: string;
					value: NonNullable<Json>;
				};
				Update: {
					key?: string;
					value?: NonNullable<Json>;
				};
				Relationships: [];
			};
			image_generations: {
				Row: {
					created_at: string;
					id: number;
					remaining_image_generations: number;
					user_id: string;
				};
				ComputedFields: never;
				Insert: {
					created_at?: string;
					id?: number;
					remaining_image_generations?: number;
					user_id: string;
				};
				Update: {
					created_at?: string;
					id?: number;
					remaining_image_generations?: number;
					user_id?: string;
				};
				Relationships: [
					{
						foreignKeyName: "image_generations_user_id_fkey";
						columns: ["user_id"];
						isOneToOne: true;
						referencedRelation: "admin_dashboard";
						referencedColumns: ["user_id"];
					}
				];
			};
			image_sub_allowance: {
				Row: {
					allowance_period_end: string | null;
					allowance_period_start: string | null;
					created_at: string;
					granted_image_generations: number;
					remaining_image_generations: number;
					source_price_id: string | null;
					unlimited: boolean;
					updated_at: string;
					user_id: string;
				};
				ComputedFields: never;
				Insert: {
					allowance_period_end?: string | null;
					allowance_period_start?: string | null;
					created_at?: string;
					granted_image_generations?: number;
					remaining_image_generations?: number;
					source_price_id?: string | null;
					unlimited?: boolean;
					updated_at?: string;
					user_id: string;
				};
				Update: {
					allowance_period_end?: string | null;
					allowance_period_start?: string | null;
					created_at?: string;
					granted_image_generations?: number;
					remaining_image_generations?: number;
					source_price_id?: string | null;
					unlimited?: boolean;
					updated_at?: string;
					user_id?: string;
				};
				Relationships: [
					{
						foreignKeyName: "image_sub_allowance_user_id_fkey";
						columns: ["user_id"];
						isOneToOne: true;
						referencedRelation: "admin_dashboard";
						referencedColumns: ["user_id"];
					}
				];
			};
			llm_usage: {
				Row: {
					cached_tokens: number;
					chat_id: string | null;
					cost: number;
					created_at: string;
					end_model: string;
					fallback: boolean;
					finish_reason: string | null;
					generation_id: string | null;
					id: number;
					input_tokens: number;
					message_count: number | null;
					output_tokens: number;
					reason: string;
					request_slug: string | null;
					requested_model: string;
					status: string;
					tier_snapshot: string | null;
					user_id: string;
				};
				ComputedFields: never;
				Insert: {
					cached_tokens?: number;
					chat_id?: string | null;
					cost: number;
					created_at?: string;
					end_model: string;
					fallback?: boolean;
					finish_reason?: string | null;
					generation_id?: string | null;
					id?: never;
					input_tokens: number;
					message_count?: number | null;
					output_tokens: number;
					reason: string;
					request_slug?: string | null;
					requested_model: string;
					status?: string;
					tier_snapshot?: string | null;
					user_id: string;
				};
				Update: {
					cached_tokens?: number;
					chat_id?: string | null;
					cost?: number;
					created_at?: string;
					end_model?: string;
					fallback?: boolean;
					finish_reason?: string | null;
					generation_id?: string | null;
					id?: never;
					input_tokens?: number;
					message_count?: number | null;
					output_tokens?: number;
					reason?: string;
					request_slug?: string | null;
					requested_model?: string;
					status?: string;
					tier_snapshot?: string | null;
					user_id?: string;
				};
				Relationships: [
					{
						foreignKeyName: "llm_usage_user_id_fkey";
						columns: ["user_id"];
						isOneToOne: false;
						referencedRelation: "admin_dashboard";
						referencedColumns: ["user_id"];
					}
				];
			};
			mega_credits: {
				Row: {
					allowance_period_end: string | null;
					allowance_period_start: string | null;
					created_at: string;
					granted_mega_credits: number;
					remaining_mega_credits: number;
					source_price_id: string | null;
					unlimited: boolean;
					updated_at: string;
					user_id: string;
				};
				ComputedFields: never;
				Insert: {
					allowance_period_end?: string | null;
					allowance_period_start?: string | null;
					created_at?: string;
					granted_mega_credits?: number;
					remaining_mega_credits?: number;
					source_price_id?: string | null;
					unlimited?: boolean;
					updated_at?: string;
					user_id: string;
				};
				Update: {
					allowance_period_end?: string | null;
					allowance_period_start?: string | null;
					created_at?: string;
					granted_mega_credits?: number;
					remaining_mega_credits?: number;
					source_price_id?: string | null;
					unlimited?: boolean;
					updated_at?: string;
					user_id?: string;
				};
				Relationships: [
					{
						foreignKeyName: "mega_credits_user_id_fkey";
						columns: ["user_id"];
						isOneToOne: true;
						referencedRelation: "admin_dashboard";
						referencedColumns: ["user_id"];
					}
				];
			};
			paid_periods: {
				Row: {
					created_at: string;
					ended_at: string | null;
					image_credits_per_month: number | null;
					mega_credits_per_month: number | null;
					month_anchor: string;
					months: number | null;
					period_end: string;
					period_start: string;
					plan_id: string;
					price_id: string | null;
					source: string;
					storage_bytes: number;
					user_id: string;
				};
				ComputedFields: never;
				Insert: {
					created_at?: string;
					ended_at?: string | null;
					image_credits_per_month?: number | null;
					mega_credits_per_month?: number | null;
					month_anchor: string;
					months?: number | null;
					period_end: string;
					period_start: string;
					plan_id: string;
					price_id?: string | null;
					source: string;
					storage_bytes: number;
					user_id: string;
				};
				Update: {
					created_at?: string;
					ended_at?: string | null;
					image_credits_per_month?: number | null;
					mega_credits_per_month?: number | null;
					month_anchor?: string;
					months?: number | null;
					period_end?: string;
					period_start?: string;
					plan_id?: string;
					price_id?: string | null;
					source?: string;
					storage_bytes?: number;
					user_id?: string;
				};
				Relationships: [
					{
						foreignKeyName: "paid_periods_plan_id_fkey";
						columns: ["plan_id"];
						isOneToOne: false;
						referencedRelation: "plans";
						referencedColumns: ["id"];
					},
					{
						foreignKeyName: "paid_periods_user_id_fkey";
						columns: ["user_id"];
						isOneToOne: false;
						referencedRelation: "admin_dashboard";
						referencedColumns: ["user_id"];
					}
				];
			};
			persona_comment_upvotes: {
				Row: {
					comment_id: string;
					created_at: string;
					user_id: string;
				};
				ComputedFields: never;
				Insert: {
					comment_id: string;
					created_at?: string;
					user_id: string;
				};
				Update: {
					comment_id?: string;
					created_at?: string;
					user_id?: string;
				};
				Relationships: [
					{
						foreignKeyName: "persona_comment_upvotes_comment_id_fkey";
						columns: ["comment_id"];
						isOneToOne: false;
						referencedRelation: "persona_comments";
						referencedColumns: ["id"];
					},
					{
						foreignKeyName: "persona_comment_upvotes_comment_id_fkey";
						columns: ["comment_id"];
						isOneToOne: false;
						referencedRelation: "persona_marketplace";
						referencedColumns: ["featured_comment_id"];
					},
					{
						foreignKeyName: "persona_comment_upvotes_comment_id_fkey";
						columns: ["comment_id"];
						isOneToOne: false;
						referencedRelation: "spotlight_marketplace";
						referencedColumns: ["featured_comment_id"];
					}
				];
			};
			persona_comments: {
				Row: {
					content: string;
					created_at: string;
					id: string;
					persona_id: string;
					updated_at: string;
					upvotes: number;
					user_id: string;
				};
				ComputedFields: never;
				Insert: {
					content: string;
					created_at?: string;
					id?: string;
					persona_id: string;
					updated_at?: string;
					upvotes?: number;
					user_id: string;
				};
				Update: {
					content?: string;
					created_at?: string;
					id?: string;
					persona_id?: string;
					updated_at?: string;
					upvotes?: number;
					user_id?: string;
				};
				Relationships: [
					{
						foreignKeyName: "persona_comments_persona_id_fkey";
						columns: ["persona_id"];
						isOneToOne: false;
						referencedRelation: "persona_marketplace";
						referencedColumns: ["id"];
					},
					{
						foreignKeyName: "persona_comments_persona_id_fkey";
						columns: ["persona_id"];
						isOneToOne: false;
						referencedRelation: "personas";
						referencedColumns: ["id"];
					},
					{
						foreignKeyName: "persona_comments_persona_id_fkey";
						columns: ["persona_id"];
						isOneToOne: false;
						referencedRelation: "spotlight_marketplace";
						referencedColumns: ["id"];
					}
				];
			};
			persona_downloads: {
				Row: {
					downloaded_at: string;
					id: string;
					persona_id: string;
					user_id: string;
				};
				ComputedFields: never;
				Insert: {
					downloaded_at?: string;
					id?: string;
					persona_id?: string;
					user_id?: string;
				};
				Update: {
					downloaded_at?: string;
					id?: string;
					persona_id?: string;
					user_id?: string;
				};
				Relationships: [
					{
						foreignKeyName: "persona_downloads_persona_id_fkey";
						columns: ["persona_id"];
						isOneToOne: false;
						referencedRelation: "persona_marketplace";
						referencedColumns: ["id"];
					},
					{
						foreignKeyName: "persona_downloads_persona_id_fkey";
						columns: ["persona_id"];
						isOneToOne: false;
						referencedRelation: "personas";
						referencedColumns: ["id"];
					},
					{
						foreignKeyName: "persona_downloads_persona_id_fkey";
						columns: ["persona_id"];
						isOneToOne: false;
						referencedRelation: "spotlight_marketplace";
						referencedColumns: ["id"];
					},
					{
						foreignKeyName: "persona_downloads_user_id_fkey";
						columns: ["user_id"];
						isOneToOne: false;
						referencedRelation: "admin_dashboard";
						referencedColumns: ["user_id"];
					}
				];
			};
			persona_ratings: {
				Row: {
					created_at: string;
					id: string;
					persona_id: string;
					rating: number;
					user_id: string;
				};
				ComputedFields: never;
				Insert: {
					created_at?: string;
					id?: string;
					persona_id: string;
					rating: number;
					user_id: string;
				};
				Update: {
					created_at?: string;
					id?: string;
					persona_id?: string;
					rating?: number;
					user_id?: string;
				};
				Relationships: [
					{
						foreignKeyName: "persona_ratings_persona_id_fkey";
						columns: ["persona_id"];
						isOneToOne: false;
						referencedRelation: "persona_marketplace";
						referencedColumns: ["id"];
					},
					{
						foreignKeyName: "persona_ratings_persona_id_fkey";
						columns: ["persona_id"];
						isOneToOne: false;
						referencedRelation: "personas";
						referencedColumns: ["id"];
					},
					{
						foreignKeyName: "persona_ratings_persona_id_fkey";
						columns: ["persona_id"];
						isOneToOne: false;
						referencedRelation: "spotlight_marketplace";
						referencedColumns: ["id"];
					}
				];
			};
			personas: {
				Row: {
					aggressiveness: number;
					category: Database["public"]["Enums"]["persona_category"];
					created_at: string;
					creator_id: string;
					description: string;
					id: string;
					image_url: string | null;
					independence: number;
					internet_enabled: boolean;
					last_updated: string;
					name: string;
					nsfw: boolean;
					prompt: string;
					roleplay_enabled: boolean;
					sensuality: number;
					tags: string[];
					tone_examples: string[] | null;
					version: number;
				};
				ComputedFields: never;
				Insert: {
					aggressiveness?: number;
					category?: Database["public"]["Enums"]["persona_category"];
					created_at?: string;
					creator_id: string;
					description?: string;
					id?: string;
					image_url?: string | null;
					independence?: number;
					internet_enabled?: boolean;
					last_updated?: string;
					name?: string;
					nsfw?: boolean;
					prompt?: string;
					roleplay_enabled?: boolean;
					sensuality?: number;
					tags?: string[];
					tone_examples?: string[] | null;
					version?: number;
				};
				Update: {
					aggressiveness?: number;
					category?: Database["public"]["Enums"]["persona_category"];
					created_at?: string;
					creator_id?: string;
					description?: string;
					id?: string;
					image_url?: string | null;
					independence?: number;
					internet_enabled?: boolean;
					last_updated?: string;
					name?: string;
					nsfw?: boolean;
					prompt?: string;
					roleplay_enabled?: boolean;
					sensuality?: number;
					tags?: string[];
					tone_examples?: string[] | null;
					version?: number;
				};
				Relationships: [
					{
						foreignKeyName: "Personas_creator_id_fkey";
						columns: ["creator_id"];
						isOneToOne: false;
						referencedRelation: "admin_dashboard";
						referencedColumns: ["user_id"];
					}
				];
			};
			plan_prices: {
				Row: {
					interval_months: number;
					plan_id: string;
					price_id: string;
					stripe_account: string;
				};
				ComputedFields: never;
				Insert: {
					interval_months: number;
					plan_id: string;
					price_id: string;
					stripe_account: string;
				};
				Update: {
					interval_months?: number;
					plan_id?: string;
					price_id?: string;
					stripe_account?: string;
				};
				Relationships: [
					{
						foreignKeyName: "plan_prices_plan_id_fkey";
						columns: ["plan_id"];
						isOneToOne: false;
						referencedRelation: "plans";
						referencedColumns: ["id"];
					}
				];
			};
			plans: {
				Row: {
					for_sale: boolean;
					id: string;
					image_credits_per_month: number | null;
					image_credits_unlimited: boolean;
					mega_credits_per_month: number | null;
					mega_credits_unlimited: boolean;
					name: string;
					storage_bytes: number;
					updated_at: string;
				};
				ComputedFields: never;
				Insert: {
					for_sale?: boolean;
					id: string;
					image_credits_per_month?: number | null;
					image_credits_unlimited?: boolean;
					mega_credits_per_month?: number | null;
					mega_credits_unlimited?: boolean;
					name: string;
					storage_bytes: number;
					updated_at?: string;
				};
				Update: {
					for_sale?: boolean;
					id?: string;
					image_credits_per_month?: number | null;
					image_credits_unlimited?: boolean;
					mega_credits_per_month?: number | null;
					mega_credits_unlimited?: boolean;
					name?: string;
					storage_bytes?: number;
					updated_at?: string;
				};
				Relationships: [];
			};
			profiles: {
				Row: {
					avatar: string | null;
					created_at: string;
					id: number;
					preferredName: string | null;
					role: Database["public"]["Enums"]["user_role"];
					systemPromptAddition: string | null;
					user_id: string | null;
					username: string | null;
				};
				ComputedFields: never;
				Insert: {
					avatar?: string | null;
					created_at?: string;
					id?: number;
					preferredName?: string | null;
					role?: Database["public"]["Enums"]["user_role"];
					systemPromptAddition?: string | null;
					user_id?: string | null;
					username?: string | null;
				};
				Update: {
					avatar?: string | null;
					created_at?: string;
					id?: number;
					preferredName?: string | null;
					role?: Database["public"]["Enums"]["user_role"];
					systemPromptAddition?: string | null;
					user_id?: string | null;
					username?: string | null;
				};
				Relationships: [
					{
						foreignKeyName: "profiles_user_id_fkey";
						columns: ["user_id"];
						isOneToOne: false;
						referencedRelation: "admin_dashboard";
						referencedColumns: ["user_id"];
					}
				];
			};
			spotlight_personas: {
				Row: {
					added_by: string;
					created_at: string;
					display_order: number;
					id: string;
					persona_id: string;
				};
				ComputedFields: never;
				Insert: {
					added_by: string;
					created_at?: string;
					display_order?: number;
					id?: string;
					persona_id: string;
				};
				Update: {
					added_by?: string;
					created_at?: string;
					display_order?: number;
					id?: string;
					persona_id?: string;
				};
				Relationships: [
					{
						foreignKeyName: "spotlight_personas_added_by_fkey";
						columns: ["added_by"];
						isOneToOne: false;
						referencedRelation: "admin_dashboard";
						referencedColumns: ["user_id"];
					},
					{
						foreignKeyName: "spotlight_personas_persona_id_fkey";
						columns: ["persona_id"];
						isOneToOne: true;
						referencedRelation: "persona_marketplace";
						referencedColumns: ["id"];
					},
					{
						foreignKeyName: "spotlight_personas_persona_id_fkey";
						columns: ["persona_id"];
						isOneToOne: true;
						referencedRelation: "personas";
						referencedColumns: ["id"];
					},
					{
						foreignKeyName: "spotlight_personas_persona_id_fkey";
						columns: ["persona_id"];
						isOneToOne: true;
						referencedRelation: "spotlight_marketplace";
						referencedColumns: ["id"];
					}
				];
			};
			stripe_processed_events: {
				Row: {
					event_id: string;
					processed_at: string;
				};
				ComputedFields: never;
				Insert: {
					event_id: string;
					processed_at?: string;
				};
				Update: {
					event_id?: string;
					processed_at?: string;
				};
				Relationships: [];
			};
			user_subscriptions: {
				Row: {
					cancel_at_period_end: boolean | null;
					created_at: string;
					current_period_end: string | null;
					plan_id: string | null;
					price_id: string | null;
					price_lookup_key: string | null;
					remaining_image_generations: number;
					status: string;
					stripe_account: string;
					stripe_customer_id: string | null;
					stripe_subscription_id: string | null;
					updated_at: string;
					user_id: string;
				};
				ComputedFields: never;
				Insert: {
					cancel_at_period_end?: boolean | null;
					created_at?: string;
					current_period_end?: string | null;
					plan_id?: string | null;
					price_id?: string | null;
					price_lookup_key?: string | null;
					remaining_image_generations?: number;
					status: string;
					stripe_account?: string;
					stripe_customer_id?: string | null;
					stripe_subscription_id?: string | null;
					updated_at?: string;
					user_id: string;
				};
				Update: {
					cancel_at_period_end?: boolean | null;
					created_at?: string;
					current_period_end?: string | null;
					plan_id?: string | null;
					price_id?: string | null;
					price_lookup_key?: string | null;
					remaining_image_generations?: number;
					status?: string;
					stripe_account?: string;
					stripe_customer_id?: string | null;
					stripe_subscription_id?: string | null;
					updated_at?: string;
					user_id?: string;
				};
				Relationships: [
					{
						foreignKeyName: "user_subscriptions_plan_id_fkey";
						columns: ["plan_id"];
						isOneToOne: false;
						referencedRelation: "plans";
						referencedColumns: ["id"];
					},
					{
						foreignKeyName: "user_subscriptions_user_id_fkey";
						columns: ["user_id"];
						isOneToOne: true;
						referencedRelation: "admin_dashboard";
						referencedColumns: ["user_id"];
					}
				];
			};
			user_sync_preferences: {
				Row: {
					created_at: string;
					encryption_salt: string | null;
					key_verification: string | null;
					key_verification_iv: string | null;
					sync_enabled: boolean;
					updated_at: string;
					user_id: string;
				};
				ComputedFields: never;
				Insert: {
					created_at?: string;
					encryption_salt?: string | null;
					key_verification?: string | null;
					key_verification_iv?: string | null;
					sync_enabled?: boolean;
					updated_at?: string;
					user_id: string;
				};
				Update: {
					created_at?: string;
					encryption_salt?: string | null;
					key_verification?: string | null;
					key_verification_iv?: string | null;
					sync_enabled?: boolean;
					updated_at?: string;
					user_id?: string;
				};
				Relationships: [
					{
						foreignKeyName: "user_sync_preferences_user_id_fkey";
						columns: ["user_id"];
						isOneToOne: true;
						referencedRelation: "admin_dashboard";
						referencedColumns: ["user_id"];
					}
				];
			};
			user_sync_quotas: {
				Row: {
					created_at: string;
					storage_quota_bytes: number;
					storage_used_bytes: number;
					updated_at: string;
					user_id: string;
				};
				ComputedFields: never;
				Insert: {
					created_at?: string;
					storage_quota_bytes?: number;
					storage_used_bytes?: number;
					updated_at?: string;
					user_id: string;
				};
				Update: {
					created_at?: string;
					storage_quota_bytes?: number;
					storage_used_bytes?: number;
					updated_at?: string;
					user_id?: string;
				};
				Relationships: [
					{
						foreignKeyName: "user_sync_quotas_user_id_fkey";
						columns: ["user_id"];
						isOneToOne: true;
						referencedRelation: "admin_dashboard";
						referencedColumns: ["user_id"];
					}
				];
			};
			user_synced_chat_messages: {
				Row: {
					chat_id: string;
					created_at: string;
					encrypted_data: string;
					id: string;
					iv: string;
					position: number;
					updated_at: string;
					user_id: string;
				};
				ComputedFields: never;
				Insert: {
					chat_id: string;
					created_at?: string;
					encrypted_data: string;
					id: string;
					iv: string;
					position: number;
					updated_at?: string;
					user_id: string;
				};
				Update: {
					chat_id?: string;
					created_at?: string;
					encrypted_data?: string;
					id?: string;
					iv?: string;
					position?: number;
					updated_at?: string;
					user_id?: string;
				};
				Relationships: [
					{
						foreignKeyName: "user_synced_chat_messages_user_id_chat_id_fkey";
						columns: ["user_id", "chat_id"];
						isOneToOne: false;
						referencedRelation: "user_synced_chats";
						referencedColumns: ["user_id", "id"];
					}
				];
			};
			user_synced_chats: {
				Row: {
					created_at: string;
					deleted: boolean;
					encrypted_data: string;
					id: string;
					iv: string;
					message_format: number;
					message_format_changed_at: string | null;
					updated_at: string;
					user_id: string;
				};
				ComputedFields: never;
				Insert: {
					created_at?: string;
					deleted?: boolean;
					encrypted_data: string;
					id: string;
					iv: string;
					message_format?: number;
					message_format_changed_at?: string | null;
					updated_at?: string;
					user_id: string;
				};
				Update: {
					created_at?: string;
					deleted?: boolean;
					encrypted_data?: string;
					id?: string;
					iv?: string;
					message_format?: number;
					message_format_changed_at?: string | null;
					updated_at?: string;
					user_id?: string;
				};
				Relationships: [
					{
						foreignKeyName: "user_synced_chats_user_id_fkey";
						columns: ["user_id"];
						isOneToOne: false;
						referencedRelation: "admin_dashboard";
						referencedColumns: ["user_id"];
					}
				];
			};
			user_synced_messages: {
				Row: {
					chat_id: string;
					created_at: string;
					deleted: boolean;
					encrypted_data: string;
					iv: string;
					message_index: number;
					updated_at: string;
					user_id: string;
				};
				ComputedFields: never;
				Insert: {
					chat_id: string;
					created_at?: string;
					deleted?: boolean;
					encrypted_data: string;
					iv: string;
					message_index: number;
					updated_at?: string;
					user_id: string;
				};
				Update: {
					chat_id?: string;
					created_at?: string;
					deleted?: boolean;
					encrypted_data?: string;
					iv?: string;
					message_index?: number;
					updated_at?: string;
					user_id?: string;
				};
				Relationships: [
					{
						foreignKeyName: "user_synced_messages_chat_fkey";
						columns: ["user_id", "chat_id"];
						isOneToOne: false;
						referencedRelation: "user_synced_chats";
						referencedColumns: ["user_id", "id"];
					},
					{
						foreignKeyName: "user_synced_messages_user_id_fkey";
						columns: ["user_id"];
						isOneToOne: false;
						referencedRelation: "admin_dashboard";
						referencedColumns: ["user_id"];
					}
				];
			};
			user_synced_personas: {
				Row: {
					created_at: string;
					deleted: boolean;
					encrypted_data: string;
					id: string;
					iv: string;
					updated_at: string;
					user_id: string;
				};
				ComputedFields: never;
				Insert: {
					created_at?: string;
					deleted?: boolean;
					encrypted_data: string;
					id: string;
					iv: string;
					updated_at?: string;
					user_id: string;
				};
				Update: {
					created_at?: string;
					deleted?: boolean;
					encrypted_data?: string;
					id?: string;
					iv?: string;
					updated_at?: string;
					user_id?: string;
				};
				Relationships: [
					{
						foreignKeyName: "user_synced_personas_user_id_fkey";
						columns: ["user_id"];
						isOneToOne: false;
						referencedRelation: "admin_dashboard";
						referencedColumns: ["user_id"];
					}
				];
			};
			user_synced_settings: {
				Row: {
					created_at: string;
					encrypted_data: string;
					iv: string;
					updated_at: string;
					user_id: string;
				};
				ComputedFields: never;
				Insert: {
					created_at?: string;
					encrypted_data: string;
					iv: string;
					updated_at?: string;
					user_id: string;
				};
				Update: {
					created_at?: string;
					encrypted_data?: string;
					iv?: string;
					updated_at?: string;
					user_id?: string;
				};
				Relationships: [
					{
						foreignKeyName: "user_synced_settings_user_id_fkey";
						columns: ["user_id"];
						isOneToOne: true;
						referencedRelation: "admin_dashboard";
						referencedColumns: ["user_id"];
					}
				];
			};
		};
		Views: {
			admin_dashboard: {
				Row: {
					email: string | null;
					granted_mega_credits: number | null;
					granted_subscription_image_gens: number | null;
					image_allowance_period_end: string | null;
					image_allowance_period_start: string | null;
					last_activity_timestamp: string | null;
					last_chat_timestamp: string | null;
					mega_allowance_period_end: string | null;
					mega_allowance_period_start: string | null;
					name: string | null;
					price_lookup_key: string | null;
					remaining_image_gens: number | null;
					remaining_mega_credits: number | null;
					remaining_purchased_image_gens: number | null;
					remaining_subscription_image_gens: number | null;
					stripe_account: string | null;
					stripe_customer_id: string | null;
					stripe_subscription_id: string | null;
					subscription_cancel_at_period_end: boolean | null;
					subscription_created_at: string | null;
					subscription_current_period_end: string | null;
					subscription_status: string | null;
					subscription_tier: string | null;
					subscription_updated_at: string | null;
					sync_storage_quota_bytes: number | null;
					sync_storage_used_bytes: number | null;
					tier: string | null;
					total_bucket_storage_bytes: number | null;
					user_created_at: string | null;
					user_id: string | null;
					username: string | null;
				};
				ComputedFields: never;
				Relationships: [];
			};
			persona_marketplace: {
				Row: {
					aggressiveness: number | null;
					category: Database["public"]["Enums"]["persona_category"] | null;
					comment_count: number | null;
					created_at: string | null;
					creator_id: string | null;
					creator_name: string | null;
					description: string | null;
					download_count: number | null;
					featured_comment_author: string | null;
					featured_comment_id: string | null;
					featured_comment_text: string | null;
					featured_comment_upvotes: number | null;
					id: string | null;
					image_url: string | null;
					independence: number | null;
					internet_enabled: boolean | null;
					last_updated: string | null;
					name: string | null;
					nsfw: boolean | null;
					prompt: string | null;
					rating: number | null;
					roleplay_enabled: boolean | null;
					sensuality: number | null;
					tags: string[] | null;
					tone_examples: string[] | null;
					version: number | null;
				};
				ComputedFields: never;
				Relationships: [
					{
						foreignKeyName: "Personas_creator_id_fkey";
						columns: ["creator_id"];
						isOneToOne: false;
						referencedRelation: "admin_dashboard";
						referencedColumns: ["user_id"];
					}
				];
			};
			public_profiles: {
				Row: {
					avatar: string | null;
					user_id: string | null;
					username: string | null;
				};
				ComputedFields: never;
				Insert: {
					avatar?: string | null;
					user_id?: string | null;
					username?: string | null;
				};
				Update: {
					avatar?: string | null;
					user_id?: string | null;
					username?: string | null;
				};
				Relationships: [
					{
						foreignKeyName: "profiles_user_id_fkey";
						columns: ["user_id"];
						isOneToOne: false;
						referencedRelation: "admin_dashboard";
						referencedColumns: ["user_id"];
					}
				];
			};
			spotlight_marketplace: {
				Row: {
					aggressiveness: number | null;
					category: Database["public"]["Enums"]["persona_category"] | null;
					comment_count: number | null;
					created_at: string | null;
					creator_id: string | null;
					creator_name: string | null;
					description: string | null;
					display_order: number | null;
					download_count: number | null;
					featured_comment_author: string | null;
					featured_comment_id: string | null;
					featured_comment_text: string | null;
					featured_comment_upvotes: number | null;
					id: string | null;
					image_url: string | null;
					independence: number | null;
					internet_enabled: boolean | null;
					last_updated: string | null;
					name: string | null;
					nsfw: boolean | null;
					prompt: string | null;
					rating: number | null;
					roleplay_enabled: boolean | null;
					sensuality: number | null;
					spotlight_added_at: string | null;
					tags: string[] | null;
					tone_examples: string[] | null;
					version: number | null;
				};
				ComputedFields: never;
				Relationships: [
					{
						foreignKeyName: "Personas_creator_id_fkey";
						columns: ["creator_id"];
						isOneToOne: false;
						referencedRelation: "admin_dashboard";
						referencedColumns: ["user_id"];
					}
				];
			};
		};
		Functions: {
			add_purchased_image_credits: {
				Args: {
					credits_to_add: number;
					p_reference?: string;
					target_user_id: string;
				};
				Returns: number;
			};
			admin_llm_usage_models: {
				Args: Record<PropertyKey, never>;
				Returns: {
					model: string;
				}[];
			};
			admin_llm_usage_series: {
				Args: {
					p_bucket_seconds: number;
					p_model?: string;
					p_since: string;
					p_until: string;
					p_user_id?: string;
				};
				Returns: {
					bucket_ms: number;
					calls: number;
					context_extraction: number;
					fallback: number;
					spend: number;
					tokens_in: number;
					tokens_out: number;
				}[];
			};
			admin_llm_usage_summary: {
				Args: {
					p_model?: string;
					p_since: string;
					p_until: string;
					p_user_id?: string;
				};
				Returns: Json;
			};
			admin_search_users: {
				Args: { result_limit?: number; search_query: string };
				Returns: {
					email: string;
					user_id: string;
				}[];
			};
			admin_user_emails: {
				Args: { ids: string[] };
				Returns: {
					email: string;
					user_id: string;
				}[];
			};
			assert_sync_library: {
				Args: { p_library: string; p_user_id: string };
				Returns: undefined;
			};
			can_read_cloud_sync: {
				Args: { target_user_id: string };
				Returns: boolean;
			};
			can_use_cloud_sync: { Args: { target_user_id: string }; Returns: boolean };
			check_array_items_length: {
				Args: { arr: string[]; max_len: number };
				Returns: boolean;
			};
			check_sync_blob_quota: {
				Args: { additional_bytes: number };
				Returns: {
					allowed: boolean;
					projected_bytes: number;
					quota_bytes: number;
					used_bytes: number;
				}[];
			};
			cleanup_sync_tombstones: {
				Args: Record<PropertyKey, never>;
				Returns: undefined;
			};
			consume_image_credits: {
				Args: { p_cost: number; p_reference?: string; p_user_id: string };
				Returns: {
					consumed_purchased: number;
					consumed_subscription: number;
					remaining_purchased: number;
					remaining_subscription: number;
					success: boolean;
				}[];
			};
			consume_mega_credits: {
				Args: { p_cost?: number; p_reference?: string; p_user_id: string };
				Returns: {
					consumed: number;
					remaining: number;
					success: boolean;
				}[];
			};
			count_paid_months: {
				Args: { p_end: string; p_start: string };
				Returns: number;
			};
			delete_synced_chat: {
				Args: { p_chat_id: string; p_library?: string };
				Returns: undefined;
			};
			delete_synced_persona: {
				Args: { p_id: string; p_library?: string };
				Returns: undefined;
			};
			end_plan_credits: {
				Args: { p_now?: string; p_user_id: string };
				Returns: undefined;
			};
			get_persona_download_count: {
				Args: { persona_uuid: string };
				Returns: number;
			};
			get_popular_tags: {
				Args: { tag_limit?: number };
				Returns: {
					tag: string;
					total_downloads: number;
				}[];
			};
			migrate_to_image_generations: {
				Args: Record<PropertyKey, never>;
				Returns: undefined;
			};
			paid_period_month: {
				Args: {
					p_at: string;
					p_period: Omit<
						Database["public"]["Tables"]["paid_periods"]["Row"],
						Database["public"]["Tables"]["paid_periods"]["ComputedFields"]
					>;
				};
				Returns: Record<string, unknown>;
			};
			plan_credits_due: {
				Args: {
					p_from: string;
					p_month_end: string;
					p_month_start: string;
					p_previous_end: string;
					p_previous_granted: number;
					p_previous_start: string;
					p_rate: number;
				};
				Returns: Record<string, unknown>;
			};
			plan_id_from_lookup_key: { Args: { lookup_key: string }; Returns: string };
			purge_expired_synced_data: {
				Args: Record<PropertyKey, never>;
				Returns: undefined;
			};
			recalculate_user_storage: {
				Args: { target_user_id: string };
				Returns: undefined;
			};
			record_paid_invoice: {
				Args: {
					p_interval_months: number;
					p_invoice_id: string;
					p_now?: string;
					p_period_end: string;
					p_period_start: string;
					p_plan_id: string;
					p_price_id: string;
					p_user_id: string;
				};
				Returns: string;
			};
			refund_image_credits: {
				Args: {
					p_purchased: number;
					p_reference?: string;
					p_subscription: number;
					p_user_id: string;
				};
				Returns: undefined;
			};
			refund_mega_credits: {
				Args: { p_amount: number; p_reference?: string; p_user_id: string };
				Returns: undefined;
			};
			release_due_plan_credits: { Args: { p_now?: string }; Returns: number };
			release_plan_credits: {
				Args: { p_now?: string; p_user_id: string };
				Returns: boolean;
			};
			save_synced_chat: {
				Args: {
					p_base_iv?: string;
					p_chat_id: string;
					p_create?: boolean;
					p_deletes?: Json;
					p_encrypted_data?: string;
					p_iv?: string;
					p_library?: string;
					p_upserts?: Json;
				};
				Returns: Json;
			};
			save_synced_persona: {
				Args: {
					p_base_iv?: string;
					p_check_version?: boolean;
					p_encrypted_data: string;
					p_id: string;
					p_iv: string;
					p_library?: string;
				};
				Returns: boolean;
			};
			save_synced_settings: {
				Args: { p_encrypted_data: string; p_iv: string; p_library?: string };
				Returns: undefined;
			};
			set_credit_change: {
				Args: { p_kind: string; p_reference?: string };
				Returns: undefined;
			};
			set_session_user: { Args: { user_id_value: string }; Returns: undefined };
			set_user_storage_quota: {
				Args: { new_quota_bytes: number; target_user_id: string };
				Returns: undefined;
			};
			start_paid_period: {
				Args: {
					p_month_anchor: string;
					p_months: number;
					p_now: string;
					p_period_end: string;
					p_period_start: string;
					p_plan_id: string;
					p_price_id: string;
					p_source: string;
					p_user_id: string;
				};
				Returns: string;
			};
			synced_message_copy_retention: {
				Args: Record<PropertyKey, never>;
				Returns: string;
			};
			synced_message_id: {
				Args: { chat_id: string; message_index: number };
				Returns: string;
			};
			verify_purge_sync_cron_secret: {
				Args: { candidate: string };
				Returns: boolean;
			};
			verify_settle_usage_cron_secret: {
				Args: { candidate: string };
				Returns: boolean;
			};
			wipe_my_synced_data: {
				Args: Record<PropertyKey, never>;
				Returns: undefined;
			};
		};
		Enums: {
			announcement_action: "dismiss" | "next";
			announcement_audience_type: "all" | "tiers" | "users";
			announcement_status: "draft" | "published" | "archived";
			persona_category: "character" | "assistant";
			spotlight_action: "add" | "remove" | "move";
			subscription_tier:
				| "price_1S0hdiGiJrKwXclRByeNLSPu"
				| "price_1S0heGGiJrKwXclR69Ku7XEc"
				| "price_1SDdbKGiJrKwXclR7hn7fF4s"
				| "price_1SDeIFGiJrKwXclRCNThnoXH"
				| "price_1SDf2NGiJrKwXclRwDs7XOd0"
				| "price_1SDf2rGiJrKwXclReGeg8fQo"
				| "price_1SOU2lKcI9PDo3JBhsT8URS9"
				| "price_1T9CqjKcI9PDo3JBP6613Pzh"
				| "price_1T9CqqKcI9PDo3JBBGC59S8O"
				| "price_1T9CqqKcI9PDo3JB7LXgL5MV"
				| "price_1T9DCYKcI9PDo3JBsFc4nlZa"
				| "price_1T9CqkKcI9PDo3JBEqHYJU68";
			user_role: "user" | "admin";
		};
		CompositeTypes: {
			[_ in never]: never;
		};
	};
};

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">;

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">];

export type Tables<
	DefaultSchemaTableNameOrOptions extends
		| keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
		| { schema: keyof DatabaseWithoutInternals },
	TableName extends DefaultSchemaTableNameOrOptions extends {
		schema: keyof DatabaseWithoutInternals;
	}
		? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
				DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
		: never = never
> = DefaultSchemaTableNameOrOptions extends {
	schema: keyof DatabaseWithoutInternals;
}
	? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
			DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
			Row: infer R;
		}
		? R
		: never
	: DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
		? (DefaultSchema["Tables"] & DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
				Row: infer R;
			}
			? R
			: never
		: never;

export type TablesInsert<
	DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"] | { schema: keyof DatabaseWithoutInternals },
	TableName extends DefaultSchemaTableNameOrOptions extends {
		schema: keyof DatabaseWithoutInternals;
	}
		? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
		: never = never
> = DefaultSchemaTableNameOrOptions extends {
	schema: keyof DatabaseWithoutInternals;
}
	? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
			Insert: infer I;
		}
		? I
		: never
	: DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
		? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
				Insert: infer I;
			}
			? I
			: never
		: never;

export type TablesUpdate<
	DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"] | { schema: keyof DatabaseWithoutInternals },
	TableName extends DefaultSchemaTableNameOrOptions extends {
		schema: keyof DatabaseWithoutInternals;
	}
		? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
		: never = never
> = DefaultSchemaTableNameOrOptions extends {
	schema: keyof DatabaseWithoutInternals;
}
	? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
			Update: infer U;
		}
		? U
		: never
	: DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
		? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
				Update: infer U;
			}
			? U
			: never
		: never;

export type Enums<
	DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"] | { schema: keyof DatabaseWithoutInternals },
	EnumName extends DefaultSchemaEnumNameOrOptions extends {
		schema: keyof DatabaseWithoutInternals;
	}
		? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
		: never = never
> = DefaultSchemaEnumNameOrOptions extends {
	schema: keyof DatabaseWithoutInternals;
}
	? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
	: DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
		? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
		: never;

export type CompositeTypes<
	PublicCompositeTypeNameOrOptions extends
		| keyof DefaultSchema["CompositeTypes"]
		| { schema: keyof DatabaseWithoutInternals },
	CompositeTypeName extends PublicCompositeTypeNameOrOptions extends {
		schema: keyof DatabaseWithoutInternals;
	}
		? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
		: never = never
> = PublicCompositeTypeNameOrOptions extends {
	schema: keyof DatabaseWithoutInternals;
}
	? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
	: PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
		? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
		: never;

export const Constants = {
	public: {
		Enums: {
			announcement_action: ["dismiss", "next"],
			announcement_audience_type: ["all", "tiers", "users"],
			announcement_status: ["draft", "published", "archived"],
			persona_category: ["character", "assistant"],
			spotlight_action: ["add", "remove", "move"],
			subscription_tier: [
				"price_1S0hdiGiJrKwXclRByeNLSPu",
				"price_1S0heGGiJrKwXclR69Ku7XEc",
				"price_1SDdbKGiJrKwXclR7hn7fF4s",
				"price_1SDeIFGiJrKwXclRCNThnoXH",
				"price_1SDf2NGiJrKwXclRwDs7XOd0",
				"price_1SDf2rGiJrKwXclReGeg8fQo",
				"price_1SOU2lKcI9PDo3JBhsT8URS9",
				"price_1T9CqjKcI9PDo3JBP6613Pzh",
				"price_1T9CqqKcI9PDo3JBBGC59S8O",
				"price_1T9CqqKcI9PDo3JB7LXgL5MV",
				"price_1T9DCYKcI9PDo3JBsFc4nlZa",
				"price_1T9CqkKcI9PDo3JBEqHYJU68"
			],
			user_role: ["user", "admin"]
		}
	}
} as const;
