// AUTO-GENERATED FILE - DO NOT EDIT MANUALLY
// Run `npm run sync-backend-contract` to regenerate (maintainers only).

import type { ModelCatalog } from "./model-catalog";

// A cached catalog older than this moment gives way to the bundled one.
export const BUNDLED_MODEL_CATALOG_SYNCED_AT = "2026-12-25T02:59:58.502Z";

export const BUNDLED_MODEL_CATALOG: ModelCatalog = {
	"chat": {
		"models": [
			{
				"id": "gemini-3.1-flash-lite",
				"label": "Gemini 3.1 Flash Lite",
				"provider": "gemini",
				"premiumModel": "google/gemini-3.1-flash-lite",
				"mega": false,
				"modelPickerGroup": "Flash Lite",
				"supportsThinking": true,
				"reasoningEfforts": [
					"minimal",
					"low",
					"medium",
					"high"
				],
				"supportsTemperature": true,
				"supportsImageInput": true,
				"supportsFileInput": true,
				"supportsImageOutput": false,
				"localOnly": true,
				"roleplaySuggestions": true
			},
			{
				"id": "gemini-3.5-flash",
				"label": "Gemini 3.5 Flash",
				"provider": "gemini",
				"premiumModel": "google/gemini-3.5-flash",
				"mega": false,
				"modelPickerGroup": "Flash",
				"supportsThinking": true,
				"requiresThinking": true,
				"reasoningEfforts": [
					"minimal",
					"low",
					"medium",
					"high"
				],
				"supportsTemperature": true,
				"supportsImageInput": true,
				"supportsFileInput": true,
				"supportsImageOutput": false,
				"localOnly": true
			},
			{
				"id": "gemini-3-flash-preview",
				"label": "Gemini 3 Flash Preview",
				"provider": "gemini",
				"premiumModel": "google/gemini-3-flash-preview",
				"mega": false,
				"modelPickerGroup": "Flash",
				"supportsThinking": true,
				"reasoningEfforts": [
					"minimal",
					"low",
					"medium",
					"high"
				],
				"supportsTemperature": true,
				"supportsImageInput": true,
				"supportsFileInput": true,
				"supportsImageOutput": false,
				"localOnly": true
			},
			{
				"id": "gemini-3.1-pro-preview",
				"label": "Gemini 3.1 Pro Preview",
				"provider": "gemini",
				"premiumModel": "google/gemini-3.1-pro-preview",
				"mega": true,
				"modelPickerGroup": "Pro",
				"supportsThinking": true,
				"requiresThinking": true,
				"reasoningEfforts": [
					"low",
					"medium",
					"high"
				],
				"roleplaySuggestionThinkingCap": 128,
				"supportsTemperature": true,
				"supportsImageInput": true,
				"supportsFileInput": true,
				"supportsImageOutput": false,
				"localOnly": true
			},
			{
				"id": "gemini-2.5-pro",
				"label": "Gemini 2.5 Pro",
				"provider": "gemini",
				"premiumModel": "google/gemini-2.5-pro",
				"mega": false,
				"modelPickerGroup": "Pro",
				"supportsThinking": true,
				"requiresThinking": true,
				"supportsTemperature": true,
				"supportsImageInput": true,
				"supportsFileInput": true,
				"supportsImageOutput": false,
				"deprecationDate": "2026-10-20T00:00:00Z",
				"replacementModel": "gemini-3-flash-preview",
				"localOnly": true
			},
			{
				"id": "gemini-2.5-flash",
				"label": "Gemini 2.5 Flash",
				"provider": "gemini",
				"premiumModel": "google/gemini-2.5-flash",
				"mega": false,
				"modelPickerGroup": "Flash",
				"supportsThinking": false,
				"supportsTemperature": true,
				"supportsImageInput": true,
				"supportsFileInput": true,
				"supportsImageOutput": false,
				"deprecationDate": "2026-10-20T00:00:00Z",
				"localOnly": true
			},
			{
				"id": "gemini-2.5-flash-lite",
				"label": "Gemini 2.5 Flash Lite",
				"provider": "gemini",
				"premiumModel": "google/gemini-2.5-flash-lite",
				"mega": false,
				"modelPickerGroup": "Flash Lite",
				"supportsThinking": false,
				"supportsTemperature": true,
				"supportsImageInput": false,
				"supportsFileInput": true,
				"supportsImageOutput": false,
				"deprecationDate": "2026-10-20T00:00:00Z",
				"localOnly": true
			},
			{
				"id": "google/gemini-3.1-flash-lite",
				"label": "Gemini 3.1 Flash Lite via OpenRouter",
				"premiumLabel": "Gemini 3.1 Flash Lite",
				"provider": "openrouter",
				"mega": false,
				"modelPickerGroup": "Flash Lite",
				"supportsThinking": true,
				"reasoningEfforts": [
					"minimal",
					"low",
					"medium",
					"high"
				],
				"supportsTemperature": true,
				"supportsImageInput": true,
				"supportsFileInput": true,
				"supportsImageOutput": false,
				"roleplaySuggestions": true
			},
			{
				"id": "google/gemini-3-flash-preview",
				"label": "Gemini 3 Flash Preview via OpenRouter",
				"premiumLabel": "Gemini 3 Flash Preview",
				"provider": "openrouter",
				"mega": false,
				"modelPickerGroup": "Flash",
				"supportsThinking": true,
				"reasoningEfforts": [
					"minimal",
					"low",
					"medium",
					"high"
				],
				"supportsTemperature": true,
				"supportsImageInput": true,
				"supportsFileInput": true,
				"supportsImageOutput": false
			},
			{
				"id": "google/gemini-3.5-flash",
				"label": "Gemini 3.5 Flash via OpenRouter",
				"premiumLabel": "Gemini 3.5 Flash",
				"provider": "openrouter",
				"mega": false,
				"modelPickerGroup": "Flash",
				"supportsThinking": true,
				"requiresThinking": true,
				"reasoningEfforts": [
					"minimal",
					"low",
					"medium",
					"high"
				],
				"supportsTemperature": true,
				"supportsImageInput": true,
				"supportsFileInput": true,
				"supportsImageOutput": false
			},
			{
				"id": "google/gemini-3.5-flash-lite",
				"label": "Gemini 3.5 Flash Lite",
				"provider": "openrouter",
				"mega": false,
				"modelPickerGroup": "Flash Lite",
				"supportsThinking": true,
				"requiresThinking": true,
				"reasoningEfforts": [
					"minimal",
					"low",
					"medium",
					"high"
				],
				"supportsTemperature": true,
				"supportsImageInput": true,
				"supportsFileInput": true,
				"supportsImageOutput": false
			},
			{
				"id": "google/gemini-3.6-flash",
				"label": "Gemini 3.6 Flash",
				"provider": "openrouter",
				"mega": false,
				"modelPickerGroup": "Flash",
				"supportsThinking": true,
				"requiresThinking": true,
				"reasoningEfforts": [
					"minimal",
					"low",
					"medium",
					"high"
				],
				"supportsTemperature": true,
				"supportsImageInput": true,
				"supportsFileInput": true,
				"supportsImageOutput": false,
				"deprecationDate": "2027-01-28T00:00:00Z"
			},
			{
				"id": "google/gemini-3.7-flash",
				"label": "Gemini 3.7 Flash",
				"provider": "openrouter",
				"mega": false,
				"modelPickerGroup": "Flash",
				"supportsThinking": true,
				"requiresThinking": true,
				"reasoningEfforts": [
					"low",
					"medium",
					"high"
				],
				"supportsTemperature": true,
				"supportsImageInput": true,
				"supportsFileInput": true,
				"supportsImageOutput": false,
				"deprecationDate": "2027-01-28T00:00:00Z"
			},
			{
				"id": "google/gemini-3.8-flash",
				"label": "Gemini 3.8 Flash",
				"provider": "openrouter",
				"mega": false,
				"modelPickerGroup": "Flash",
				"supportsThinking": true,
				"requiresThinking": true,
				"reasoningEfforts": [
					"low",
					"medium",
					"high"
				],
				"supportsTemperature": true,
				"supportsImageInput": true,
				"supportsFileInput": true,
				"supportsImageOutput": false
			},
			{
				"id": "google/gemini-4-argon",
				"label": "Gemini 4 Argon",
				"provider": "openrouter",
				"mega": true,
				"supportsThinking": true,
				"requiresThinking": true,
				"reasoningEfforts": [
					"low",
					"medium",
					"high"
				],
				"supportsTemperature": true,
				"supportsImageInput": true,
				"supportsFileInput": true,
				"supportsImageOutput": false
			},
			{
				"id": "google/gemini-4-carbon",
				"label": "Gemini 4 Carbon",
				"provider": "openrouter",
				"mega": true,
				"supportsThinking": true,
				"requiresThinking": true,
				"reasoningEfforts": [
					"low",
					"medium",
					"high"
				],
				"supportsTemperature": true,
				"supportsImageInput": true,
				"supportsFileInput": true,
				"supportsImageOutput": false
			},
			{
				"id": "google/gemini-4-neon",
				"label": "Gemini 4 Neon",
				"provider": "openrouter",
				"mega": true,
				"supportsThinking": true,
				"requiresThinking": true,
				"reasoningEfforts": [
					"low",
					"medium",
					"high",
					"xhigh"
				],
				"supportsTemperature": true,
				"supportsImageInput": true,
				"supportsFileInput": true,
				"supportsImageOutput": false
			},
			{
				"id": "google/gemini-4-hydrogen",
				"label": "Gemini 4 Hydrogen",
				"provider": "openrouter",
				"mega": false,
				"supportsThinking": true,
				"requiresThinking": true,
				"reasoningEfforts": [
					"low",
					"medium",
					"high",
					"xhigh"
				],
				"supportsTemperature": true,
				"supportsImageInput": true,
				"supportsFileInput": true,
				"supportsImageOutput": false
			},
			{
				"id": "google/gemini-2.5-flash",
				"label": "Gemini 2.5 Flash via OpenRouter",
				"premiumLabel": "Gemini 2.5 Flash",
				"provider": "openrouter",
				"mega": false,
				"modelPickerGroup": "Flash",
				"supportsThinking": false,
				"supportsTemperature": true,
				"supportsImageInput": true,
				"supportsFileInput": true,
				"supportsImageOutput": false,
				"deprecationDate": "2026-10-20T00:00:00Z"
			},
			{
				"id": "google/gemini-2.5-flash-lite",
				"label": "Gemini 2.5 Flash Lite via OpenRouter",
				"premiumLabel": "Gemini 2.5 Flash Lite",
				"provider": "openrouter",
				"mega": false,
				"modelPickerGroup": "Flash Lite",
				"supportsThinking": false,
				"supportsTemperature": true,
				"supportsImageInput": false,
				"supportsFileInput": true,
				"supportsImageOutput": false,
				"deprecationDate": "2026-10-20T00:00:00Z"
			},
			{
				"id": "google/gemini-3.1-pro-preview",
				"label": "Gemini 3.1 Pro Preview via OpenRouter",
				"premiumLabel": "Gemini 3.1 Pro Preview",
				"provider": "openrouter",
				"mega": true,
				"modelPickerGroup": "Pro",
				"supportsThinking": true,
				"requiresThinking": true,
				"reasoningEfforts": [
					"low",
					"medium",
					"high"
				],
				"supportsTemperature": true,
				"supportsImageInput": true,
				"supportsFileInput": true,
				"supportsImageOutput": false,
				"roleplaySuggestionThinkingCap": 128
			},
			{
				"id": "google/gemini-2.5-pro",
				"label": "Gemini 2.5 Pro via OpenRouter",
				"premiumLabel": "Gemini 2.5 Pro",
				"provider": "openrouter",
				"mega": false,
				"modelPickerGroup": "Pro",
				"supportsThinking": true,
				"requiresThinking": true,
				"supportsTemperature": true,
				"supportsImageInput": true,
				"supportsFileInput": true,
				"supportsImageOutput": false,
				"deprecationDate": "2026-10-20T00:00:00Z",
				"replacementModel": "google/gemini-3-flash-preview"
			},
			{
				"id": "openai/gpt-5.4",
				"label": "GPT-5.4",
				"provider": "openrouter",
				"mega": false,
				"supportsThinking": true,
				"reasoningEfforts": [
					"low",
					"medium",
					"high",
					"xhigh"
				],
				"supportsTemperature": false,
				"supportsImageInput": true,
				"supportsFileInput": true,
				"supportsImageOutput": false
			},
			{
				"id": "openai/gpt-5.5",
				"label": "GPT-5.5",
				"provider": "openrouter",
				"mega": true,
				"supportsThinking": true,
				"reasoningEfforts": [
					"low",
					"medium",
					"high",
					"xhigh"
				],
				"supportsTemperature": false,
				"supportsImageInput": true,
				"supportsFileInput": true,
				"supportsImageOutput": false
			},
			{
				"id": "openai/gpt-5.6-luna",
				"label": "GPT-5.6 Luna",
				"provider": "openrouter",
				"mega": false,
				"supportsThinking": true,
				"reasoningEfforts": [
					"low",
					"medium",
					"high",
					"xhigh",
					"max"
				],
				"supportsTemperature": false,
				"supportsImageInput": true,
				"supportsFileInput": true,
				"supportsImageOutput": false
			},
			{
				"id": "openai/gpt-5.6-sol",
				"label": "GPT-5.6 Sol",
				"provider": "openrouter",
				"mega": false,
				"supportsThinking": true,
				"reasoningEfforts": [
					"low",
					"medium",
					"high",
					"xhigh",
					"max"
				],
				"supportsTemperature": false,
				"supportsImageInput": true,
				"supportsFileInput": true,
				"supportsImageOutput": false
			},
			{
				"id": "openai/gpt-5.6-terra",
				"label": "GPT-5.6 Terra",
				"provider": "openrouter",
				"mega": false,
				"supportsThinking": true,
				"reasoningEfforts": [
					"low",
					"medium",
					"high",
					"xhigh",
					"max"
				],
				"supportsTemperature": false,
				"supportsImageInput": true,
				"supportsFileInput": true,
				"supportsImageOutput": false
			},
			{
				"id": "openai/gpt-6-luna",
				"label": "GPT-6 Luna",
				"provider": "openrouter",
				"mega": false,
				"supportsThinking": true,
				"reasoningEfforts": [
					"low",
					"medium",
					"high",
					"xhigh",
					"max"
				],
				"supportsTemperature": false,
				"supportsImageInput": true,
				"supportsFileInput": true,
				"supportsImageOutput": false
			},
			{
				"id": "openai/gpt-6-sol",
				"label": "GPT-6 Sol",
				"provider": "openrouter",
				"mega": false,
				"supportsThinking": true,
				"reasoningEfforts": [
					"low",
					"medium",
					"high",
					"xhigh",
					"max"
				],
				"supportsTemperature": false,
				"supportsImageInput": true,
				"supportsFileInput": true,
				"supportsImageOutput": false
			},
			{
				"id": "openai/gpt-6-astra",
				"label": "GPT-6 Astra",
				"provider": "openrouter",
				"mega": true,
				"supportsThinking": true,
				"requiresThinking": true,
				"reasoningEfforts": [
					"low",
					"medium",
					"high",
					"xhigh",
					"max"
				],
				"supportsTemperature": false,
				"supportsImageInput": true,
				"supportsFileInput": true,
				"supportsImageOutput": false
			},
			{
				"id": "openai/gpt-6.1-sol",
				"label": "GPT-6.1 Sol",
				"provider": "openrouter",
				"mega": false,
				"supportsThinking": true,
				"requiresThinking": true,
				"reasoningEfforts": [
					"low",
					"medium",
					"high",
					"xhigh",
					"max"
				],
				"supportsTemperature": false,
				"supportsImageInput": true,
				"supportsFileInput": true,
				"supportsImageOutput": false
			},
			{
				"id": "openai/gpt-6.1-terra",
				"label": "GPT-6.1 Terra",
				"provider": "openrouter",
				"mega": false,
				"supportsThinking": true,
				"reasoningEfforts": [
					"low",
					"medium",
					"high",
					"xhigh",
					"max"
				],
				"supportsTemperature": false,
				"supportsImageInput": true,
				"supportsFileInput": true,
				"supportsImageOutput": false
			},
			{
				"id": "openai/gpt-6.1-terra-pro",
				"label": "GPT-6.1 Terra Pro",
				"provider": "openrouter",
				"mega": true,
				"supportsThinking": true,
				"requiresThinking": true,
				"reasoningEfforts": [
					"low",
					"medium",
					"high",
					"xhigh",
					"max"
				],
				"supportsTemperature": false,
				"supportsImageInput": true,
				"supportsFileInput": true,
				"supportsImageOutput": false
			},
			{
				"id": "openai/gpt-6.2-sol",
				"label": "GPT-6.2 Sol",
				"provider": "openrouter",
				"mega": false,
				"supportsThinking": true,
				"requiresThinking": true,
				"reasoningEfforts": [
					"low",
					"medium",
					"high",
					"xhigh",
					"max"
				],
				"supportsTemperature": false,
				"supportsImageInput": true,
				"supportsFileInput": true,
				"supportsImageOutput": false
			},
			{
				"id": "openai/gpt-6.2-sol-pro",
				"label": "GPT-6.2 Sol Pro",
				"provider": "openrouter",
				"mega": true,
				"supportsThinking": true,
				"requiresThinking": true,
				"reasoningEfforts": [
					"low",
					"medium",
					"high",
					"xhigh",
					"max"
				],
				"supportsTemperature": false,
				"supportsImageInput": true,
				"supportsFileInput": true,
				"supportsImageOutput": false
			},
			{
				"id": "openai/gpt-6.2-astra",
				"label": "GPT-6.2 Astra",
				"provider": "openrouter",
				"mega": true,
				"supportsThinking": true,
				"requiresThinking": true,
				"reasoningEfforts": [
					"low",
					"medium",
					"high",
					"xhigh",
					"max"
				],
				"supportsTemperature": false,
				"supportsImageInput": true,
				"supportsFileInput": true,
				"supportsImageOutput": false
			},
			{
				"id": "openai/gpt-6.2-astra-pro",
				"label": "GPT-6.2 Astra Pro",
				"provider": "openrouter",
				"mega": true,
				"supportsThinking": true,
				"requiresThinking": true,
				"reasoningEfforts": [
					"low",
					"medium",
					"high",
					"xhigh",
					"max"
				],
				"supportsTemperature": false,
				"supportsImageInput": true,
				"supportsFileInput": true,
				"supportsImageOutput": false
			},
			{
				"id": "openai/gpt-6.3-astra",
				"label": "GPT-6.3 Astra",
				"provider": "openrouter",
				"mega": true,
				"supportsThinking": true,
				"requiresThinking": true,
				"reasoningEfforts": [
					"low",
					"medium",
					"high",
					"xhigh",
					"max"
				],
				"supportsTemperature": false,
				"supportsImageInput": true,
				"supportsFileInput": true,
				"supportsImageOutput": false
			},
			{
				"id": "openai/gpt-oss-120b",
				"label": "GPT-OSS 120B",
				"provider": "openrouter",
				"mega": false,
				"supportsThinking": true,
				"requiresThinking": true,
				"reasoningEfforts": [
					"low",
					"medium",
					"high"
				],
				"supportsTemperature": true,
				"supportsImageInput": false,
				"supportsFileInput": false,
				"supportsImageOutput": false,
				"roleplaySuggestionThinkingCap": 128
			},
			{
				"id": "openai/gpt-5.3-chat",
				"label": "GPT-5.3 Chat",
				"provider": "openrouter",
				"mega": false,
				"supportsThinking": true,
				"supportsTemperature": true,
				"supportsImageInput": true,
				"supportsFileInput": true,
				"supportsImageOutput": false,
				"deprecationDate": "2026-10-08T00:00:00Z"
			},
			{
				"id": "openai/gpt-4o",
				"label": "GPT-4o",
				"provider": "openrouter",
				"mega": false,
				"supportsThinking": false,
				"supportsTemperature": true,
				"supportsImageInput": true,
				"supportsFileInput": true,
				"supportsImageOutput": false
			},
			{
				"id": "anthropic/claude-sonnet-4.6",
				"label": "Claude Sonnet 4.6",
				"provider": "openrouter",
				"mega": false,
				"modelPickerGroup": "Sonnet",
				"supportsThinking": true,
				"reasoningEfforts": [
					"low",
					"medium",
					"high",
					"max"
				],
				"supportsTemperature": true,
				"supportsImageInput": true,
				"supportsFileInput": false,
				"supportsImageOutput": false
			},
			{
				"id": "anthropic/claude-haiku-4.5",
				"label": "Claude Haiku 4.5",
				"provider": "openrouter",
				"mega": false,
				"modelPickerGroup": "Haiku",
				"supportsThinking": true,
				"supportsTemperature": true,
				"supportsImageInput": true,
				"supportsFileInput": false,
				"supportsImageOutput": false
			},
			{
				"id": "anthropic/claude-opus-4.6",
				"label": "Claude Opus 4.6",
				"provider": "openrouter",
				"mega": true,
				"modelPickerGroup": "Opus",
				"supportsThinking": true,
				"reasoningEfforts": [
					"low",
					"medium",
					"high",
					"max"
				],
				"supportsTemperature": true,
				"supportsImageInput": true,
				"supportsFileInput": false,
				"supportsImageOutput": false
			},
			{
				"id": "anthropic/claude-opus-4.7",
				"label": "Claude Opus 4.7",
				"provider": "openrouter",
				"mega": true,
				"modelPickerGroup": "Opus",
				"supportsThinking": true,
				"reasoningEfforts": [
					"low",
					"medium",
					"high",
					"xhigh",
					"max"
				],
				"supportsTemperature": false,
				"supportsImageInput": true,
				"supportsFileInput": false,
				"supportsImageOutput": false
			},
			{
				"id": "anthropic/claude-opus-4.8",
				"label": "Claude Opus 4.8",
				"provider": "openrouter",
				"mega": true,
				"modelPickerGroup": "Opus",
				"supportsThinking": true,
				"reasoningEfforts": [
					"low",
					"medium",
					"high",
					"xhigh",
					"max"
				],
				"supportsTemperature": false,
				"supportsImageInput": true,
				"supportsFileInput": false,
				"supportsImageOutput": false
			},
			{
				"id": "anthropic/claude-sonnet-5",
				"label": "Claude Sonnet 5",
				"provider": "openrouter",
				"mega": false,
				"modelPickerGroup": "Sonnet",
				"supportsThinking": true,
				"reasoningEfforts": [
					"low",
					"medium",
					"high",
					"xhigh",
					"max"
				],
				"supportsTemperature": false,
				"supportsImageInput": true,
				"supportsFileInput": false,
				"supportsImageOutput": false
			},
			{
				"id": "anthropic/claude-opus-5",
				"label": "Claude Opus 5",
				"provider": "openrouter",
				"mega": true,
				"modelPickerGroup": "Opus",
				"supportsThinking": true,
				"reasoningEfforts": [
					"low",
					"medium",
					"high",
					"xhigh",
					"max"
				],
				"supportsTemperature": false,
				"supportsImageInput": true,
				"supportsFileInput": false,
				"supportsImageOutput": false
			},
			{
				"id": "anthropic/claude-fable-5",
				"label": "Claude Fable 5",
				"provider": "openrouter",
				"mega": true,
				"modelPickerGroup": "Fable",
				"supportsThinking": true,
				"requiresThinking": true,
				"reasoningEfforts": [
					"low",
					"medium",
					"high",
					"xhigh",
					"max"
				],
				"supportsTemperature": false,
				"supportsImageInput": true,
				"supportsFileInput": false,
				"supportsImageOutput": false
			},
			{
				"id": "anthropic/claude-fable-5.1",
				"label": "Claude Fable 5.1",
				"provider": "openrouter",
				"mega": true,
				"modelPickerGroup": "Fable",
				"supportsThinking": true,
				"requiresThinking": true,
				"reasoningEfforts": [
					"low",
					"medium",
					"high",
					"xhigh",
					"max"
				],
				"supportsTemperature": false,
				"supportsImageInput": true,
				"supportsFileInput": false,
				"supportsImageOutput": false
			},
			{
				"id": "anthropic/claude-fable-5.2",
				"label": "Claude Fable 5.2",
				"provider": "openrouter",
				"mega": true,
				"modelPickerGroup": "Fable",
				"supportsThinking": true,
				"requiresThinking": true,
				"reasoningEfforts": [
					"low",
					"medium",
					"high",
					"xhigh",
					"max"
				],
				"supportsTemperature": false,
				"supportsImageInput": true,
				"supportsFileInput": false,
				"supportsImageOutput": false
			},
			{
				"id": "anthropic/claude-opus-5.5",
				"label": "Claude Opus 5.5",
				"provider": "openrouter",
				"mega": true,
				"modelPickerGroup": "Opus",
				"supportsThinking": true,
				"requiresThinking": true,
				"reasoningEfforts": [
					"low",
					"medium",
					"high",
					"xhigh",
					"max"
				],
				"supportsTemperature": false,
				"supportsImageInput": true,
				"supportsFileInput": false,
				"supportsImageOutput": false
			},
			{
				"id": "anthropic/claude-sonnet-5.5",
				"label": "Claude Sonnet 5.5",
				"provider": "openrouter",
				"mega": false,
				"modelPickerGroup": "Sonnet",
				"supportsThinking": true,
				"requiresThinking": true,
				"reasoningEfforts": [
					"low",
					"medium",
					"high",
					"xhigh",
					"max"
				],
				"supportsTemperature": false,
				"supportsImageInput": true,
				"supportsFileInput": false,
				"supportsImageOutput": false
			},
			{
				"id": "anthropic/claude-haiku-5.5",
				"label": "Claude Haiku 5.5",
				"provider": "openrouter",
				"mega": false,
				"modelPickerGroup": "Haiku",
				"supportsThinking": true,
				"reasoningEfforts": [
					"low",
					"medium",
					"high",
					"xhigh",
					"max"
				],
				"supportsTemperature": false,
				"supportsImageInput": true,
				"supportsFileInput": false,
				"supportsImageOutput": false,
				"roleplaySuggestions": true
			},
			{
				"id": "deepseek/deepseek-v4-pro",
				"label": "DeepSeek V4 Pro",
				"provider": "openrouter",
				"mega": false,
				"modelPickerGroup": "Pro",
				"supportsThinking": true,
				"reasoningEfforts": [
					"high",
					"xhigh"
				],
				"supportsTemperature": true,
				"supportsImageInput": false,
				"supportsFileInput": false,
				"supportsImageOutput": false
			},
			{
				"id": "deepseek/deepseek-v4-flash",
				"label": "DeepSeek V4 Flash",
				"provider": "openrouter",
				"mega": false,
				"modelPickerGroup": "Flash",
				"supportsThinking": true,
				"reasoningEfforts": [
					"high",
					"xhigh"
				],
				"supportsTemperature": true,
				"supportsImageInput": false,
				"supportsFileInput": false,
				"supportsImageOutput": false
			},
			{
				"id": "deepseek/deepseek-v4.1-flash",
				"label": "DeepSeek V4.1 Flash",
				"provider": "openrouter",
				"mega": false,
				"modelPickerGroup": "Flash",
				"supportsThinking": true,
				"reasoningEfforts": [
					"low",
					"high",
					"max"
				],
				"supportsTemperature": true,
				"supportsImageInput": true,
				"supportsFileInput": false,
				"supportsImageOutput": false
			},
			{
				"id": "deepseek/deepseek-v4.1-flash-1017",
				"label": "DeepSeek V4.1 Flash 1017",
				"provider": "openrouter",
				"mega": false,
				"modelPickerGroup": "Flash",
				"supportsThinking": true,
				"reasoningEfforts": [
					"low",
					"high",
					"max"
				],
				"supportsTemperature": true,
				"supportsImageInput": true,
				"supportsFileInput": false,
				"supportsImageOutput": false,
				"roleplaySuggestions": true
			},
			{
				"id": "deepseek/deepseek-v4.1-flash-1214",
				"label": "DeepSeek V4.1 Flash 1214",
				"provider": "openrouter",
				"mega": false,
				"modelPickerGroup": "Flash",
				"supportsThinking": true,
				"reasoningEfforts": [
					"low",
					"high",
					"max"
				],
				"supportsTemperature": true,
				"supportsImageInput": true,
				"supportsFileInput": false,
				"supportsImageOutput": false,
				"roleplaySuggestions": true
			},
			{
				"id": "experiential/deepseek-v4.1-flash-uncensored",
				"label": "DeepSeek V4.1 Flash Uncensored",
				"provider": "openrouter",
				"premiumOnly": true,
				"mega": false,
				"modelPickerGroup": "Flash",
				"supportsThinking": true,
				"reasoningEfforts": [
					"low",
					"high",
					"max"
				],
				"supportsTemperature": true,
				"supportsImageInput": false,
				"supportsFileInput": false,
				"supportsImageOutput": false
			},
			{
				"id": "experiential/glm-5.3-flash-uncensored",
				"label": "GLM 5.3 Flash Uncensored",
				"provider": "openrouter",
				"premiumOnly": true,
				"mega": false,
				"supportsThinking": true,
				"requiresThinking": true,
				"reasoningEfforts": [
					"low",
					"high",
					"max"
				],
				"supportsTemperature": true,
				"supportsImageInput": false,
				"supportsFileInput": false,
				"supportsImageOutput": false
			},
			{
				"id": "google/gemma-4-31b-it",
				"label": "Gemma 4 31B",
				"provider": "openrouter",
				"mega": false,
				"supportsThinking": true,
				"supportsTemperature": true,
				"supportsImageInput": true,
				"supportsFileInput": false,
				"supportsImageOutput": false
			},
			{
				"id": "z-ai/glm-5",
				"label": "GLM 5",
				"provider": "openrouter",
				"mega": false,
				"supportsThinking": true,
				"supportsTemperature": true,
				"supportsImageInput": false,
				"supportsFileInput": false,
				"supportsImageOutput": false
			},
			{
				"id": "z-ai/glm-5.1",
				"label": "GLM 5.1",
				"provider": "openrouter",
				"mega": false,
				"supportsThinking": true,
				"supportsTemperature": true,
				"supportsImageInput": false,
				"supportsFileInput": false,
				"supportsImageOutput": false
			},
			{
				"id": "z-ai/glm-5.2",
				"label": "GLM 5.2",
				"provider": "openrouter",
				"mega": false,
				"supportsThinking": true,
				"reasoningEfforts": [
					"high",
					"xhigh"
				],
				"supportsTemperature": true,
				"supportsImageInput": false,
				"supportsFileInput": false,
				"supportsImageOutput": false
			},
			{
				"id": "z-ai/glm-5.3",
				"label": "GLM 5.3",
				"provider": "openrouter",
				"mega": false,
				"supportsThinking": true,
				"requiresThinking": true,
				"reasoningEfforts": [
					"low",
					"high",
					"max"
				],
				"supportsTemperature": true,
				"supportsImageInput": false,
				"supportsFileInput": false,
				"supportsImageOutput": false
			},
			{
				"id": "z-ai/glm-5.3-flash",
				"label": "GLM 5.3 Flash",
				"provider": "openrouter",
				"mega": false,
				"supportsThinking": true,
				"requiresThinking": true,
				"reasoningEfforts": [
					"low",
					"high",
					"max"
				],
				"supportsTemperature": true,
				"supportsImageInput": true,
				"supportsFileInput": false,
				"supportsImageOutput": false
			},
			{
				"id": "z-ai/glm-5.3-flashx",
				"label": "GLM 5.3 FlashX",
				"provider": "openrouter",
				"mega": false,
				"supportsThinking": true,
				"requiresThinking": true,
				"reasoningEfforts": [
					"low",
					"high",
					"max"
				],
				"supportsTemperature": true,
				"supportsImageInput": true,
				"supportsFileInput": false,
				"supportsImageOutput": false
			},
			{
				"id": "z-ai/glm-5.3-prime",
				"label": "GLM 5.3 Prime",
				"provider": "openrouter",
				"mega": true,
				"supportsThinking": true,
				"requiresThinking": true,
				"reasoningEfforts": [
					"low",
					"high",
					"max"
				],
				"supportsTemperature": true,
				"supportsImageInput": false,
				"supportsFileInput": false,
				"supportsImageOutput": false
			},
			{
				"id": "z-ai/glm-5.3-flashx-legal",
				"label": "GLM 5.3 FlashX Legal",
				"provider": "openrouter",
				"mega": false,
				"supportsThinking": true,
				"requiresThinking": true,
				"reasoningEfforts": [
					"low",
					"high",
					"max"
				],
				"supportsTemperature": true,
				"supportsImageInput": true,
				"supportsFileInput": false,
				"supportsImageOutput": false
			},
			{
				"id": "z-ai/glm-5.4",
				"label": "GLM 5.4",
				"provider": "openrouter",
				"mega": false,
				"supportsThinking": true,
				"requiresThinking": true,
				"reasoningEfforts": [
					"low",
					"high",
					"max"
				],
				"supportsTemperature": true,
				"supportsImageInput": true,
				"supportsFileInput": false,
				"supportsImageOutput": false,
				"roleplaySuggestions": true
			},
			{
				"id": "inception/mercury-2",
				"label": "Mercury 2",
				"provider": "openrouter",
				"mega": false,
				"supportsThinking": true,
				"reasoningEfforts": [
					"low",
					"medium",
					"high"
				],
				"supportsTemperature": true,
				"supportsImageInput": false,
				"supportsFileInput": false,
				"supportsImageOutput": false,
				"deprecationDate": "2026-11-08T00:00:00Z"
			},
			{
				"id": "inception/mercury-2.5",
				"label": "Mercury 2.5",
				"provider": "openrouter",
				"mega": false,
				"supportsThinking": true,
				"reasoningEfforts": [
					"low",
					"medium",
					"high"
				],
				"supportsTemperature": true,
				"supportsImageInput": false,
				"supportsFileInput": false,
				"supportsImageOutput": false,
				"deprecationDate": "2026-11-08T00:00:00Z"
			},
			{
				"id": "qwen/qwen3.5-397b-a17b",
				"label": "Qwen3.5 397B",
				"provider": "openrouter",
				"mega": false,
				"supportsThinking": true,
				"supportsTemperature": true,
				"supportsImageInput": true,
				"supportsFileInput": false,
				"supportsImageOutput": false
			},
			{
				"id": "qwen/qwen3.5-plus-02-15",
				"label": "Qwen3.5 Plus",
				"provider": "openrouter",
				"mega": false,
				"supportsThinking": true,
				"supportsTemperature": true,
				"supportsImageInput": true,
				"supportsFileInput": false,
				"supportsImageOutput": false
			},
			{
				"id": "qwen/qwen3.6-plus",
				"label": "Qwen3.6 Plus",
				"provider": "openrouter",
				"mega": false,
				"supportsThinking": true,
				"supportsTemperature": true,
				"supportsImageInput": true,
				"supportsFileInput": false,
				"supportsImageOutput": false
			},
			{
				"id": "qwen/qwen3.7-plus",
				"label": "Qwen3.7 Plus",
				"provider": "openrouter",
				"mega": false,
				"supportsThinking": true,
				"supportsTemperature": true,
				"supportsImageInput": true,
				"supportsFileInput": false,
				"supportsImageOutput": false
			},
			{
				"id": "qwen/qwen3.7-max",
				"label": "Qwen3.7 Max",
				"provider": "openrouter",
				"mega": false,
				"supportsThinking": true,
				"supportsTemperature": true,
				"supportsImageInput": false,
				"supportsFileInput": false,
				"supportsImageOutput": false
			},
			{
				"id": "qwen/qwen3.7-flash",
				"label": "Qwen3.7 Flash",
				"provider": "openrouter",
				"mega": false,
				"supportsThinking": true,
				"supportsTemperature": true,
				"supportsImageInput": true,
				"supportsFileInput": false,
				"supportsImageOutput": false
			},
			{
				"id": "qwen/qwen3.8-flash",
				"label": "Qwen3.8 Flash",
				"provider": "openrouter",
				"mega": false,
				"supportsThinking": true,
				"supportsTemperature": true,
				"supportsImageInput": true,
				"supportsFileInput": false,
				"supportsImageOutput": false
			},
			{
				"id": "qwen/qwen3.8-flash-next",
				"label": "Qwen3.8 Flash Next",
				"provider": "openrouter",
				"mega": false,
				"supportsThinking": true,
				"supportsTemperature": true,
				"supportsImageInput": true,
				"supportsFileInput": false,
				"supportsImageOutput": false,
				"roleplaySuggestions": true
			},
			{
				"id": "qwen/qwen3.8-max-0902",
				"label": "Qwen3.8 Max",
				"provider": "openrouter",
				"mega": false,
				"supportsThinking": true,
				"requiresThinking": true,
				"reasoningEfforts": [
					"minimal",
					"low",
					"medium",
					"high",
					"xhigh"
				],
				"supportsTemperature": true,
				"supportsImageInput": true,
				"supportsFileInput": false,
				"supportsImageOutput": false
			},
			{
				"id": "qwen/qwen3.8-max-prime",
				"label": "Qwen3.8 Max Prime",
				"provider": "openrouter",
				"mega": true,
				"supportsThinking": true,
				"requiresThinking": true,
				"reasoningEfforts": [
					"minimal",
					"low",
					"medium",
					"high",
					"xhigh"
				],
				"supportsTemperature": true,
				"supportsImageInput": true,
				"supportsFileInput": false,
				"supportsImageOutput": false
			},
			{
				"id": "qwen/qwen4-max",
				"label": "Qwen4 Max",
				"provider": "openrouter",
				"mega": false,
				"supportsThinking": true,
				"reasoningEfforts": [
					"low",
					"high",
					"xhigh"
				],
				"supportsTemperature": true,
				"supportsImageInput": true,
				"supportsFileInput": false,
				"supportsImageOutput": false
			},
			{
				"id": "qwen/qwen4-35b-a3b",
				"label": "Qwen4 35B A3B",
				"provider": "openrouter",
				"mega": false,
				"supportsThinking": true,
				"reasoningEfforts": [
					"low",
					"high",
					"xhigh"
				],
				"supportsTemperature": true,
				"supportsImageInput": true,
				"supportsFileInput": false,
				"supportsImageOutput": false
			},
			{
				"id": "qwen/qwen3.6-max-preview",
				"label": "Qwen3.6 Max Preview",
				"provider": "openrouter",
				"mega": true,
				"supportsThinking": true,
				"supportsTemperature": true,
				"supportsImageInput": false,
				"supportsFileInput": false,
				"supportsImageOutput": false,
				"deprecationDate": "2026-10-09T00:00:00Z"
			},
			{
				"id": "x-ai/grok-4.3",
				"label": "Grok 4.3",
				"provider": "openrouter",
				"mega": false,
				"supportsThinking": true,
				"reasoningEfforts": [
					"low",
					"medium",
					"high"
				],
				"supportsTemperature": true,
				"supportsImageInput": true,
				"supportsFileInput": false,
				"supportsImageOutput": false
			},
			{
				"id": "x-ai/grok-4.5",
				"label": "Grok 4.5",
				"provider": "openrouter",
				"mega": false,
				"supportsThinking": true,
				"requiresThinking": true,
				"reasoningEfforts": [
					"low",
					"medium",
					"high"
				],
				"supportsTemperature": true,
				"supportsImageInput": true,
				"supportsFileInput": false,
				"supportsImageOutput": false
			},
			{
				"id": "x-ai/grok-4.6",
				"label": "Grok 4.6",
				"provider": "openrouter",
				"mega": false,
				"supportsThinking": true,
				"requiresThinking": true,
				"reasoningEfforts": [
					"low",
					"medium",
					"high",
					"xhigh"
				],
				"supportsTemperature": true,
				"supportsImageInput": true,
				"supportsFileInput": false,
				"supportsImageOutput": false
			},
			{
				"id": "x-ai/grok-4.7",
				"label": "Grok 4.7",
				"provider": "openrouter",
				"mega": false,
				"supportsThinking": true,
				"requiresThinking": true,
				"reasoningEfforts": [
					"low",
					"medium",
					"high",
					"xhigh"
				],
				"supportsTemperature": true,
				"supportsImageInput": true,
				"supportsFileInput": false,
				"supportsImageOutput": false
			},
			{
				"id": "moonshotai/kimi-k3",
				"label": "Kimi K3",
				"provider": "openrouter",
				"mega": true,
				"supportsThinking": true,
				"reasoningEfforts": [
					"low",
					"high",
					"max"
				],
				"supportsTemperature": true,
				"supportsImageInput": true,
				"supportsFileInput": false,
				"supportsImageOutput": false
			},
			{
				"id": "moonshotai/kimi-k3.1-pro",
				"label": "Kimi K3.1 Pro",
				"provider": "openrouter",
				"mega": true,
				"supportsThinking": true,
				"reasoningEfforts": [
					"low",
					"high",
					"max"
				],
				"supportsTemperature": true,
				"supportsImageInput": true,
				"supportsFileInput": false,
				"supportsImageOutput": false
			},
			{
				"id": "mistralai/mistral-large-4-0",
				"label": "Mistral Large 4",
				"provider": "openrouter",
				"mega": false,
				"supportsThinking": true,
				"reasoningEfforts": [
					"high"
				],
				"supportsTemperature": true,
				"supportsImageInput": true,
				"supportsFileInput": false,
				"supportsImageOutput": false
			},
			{
				"id": "aion-labs/aion-3.5",
				"label": "Aion 3.5",
				"provider": "openrouter",
				"mega": false,
				"supportsThinking": true,
				"requiresThinking": true,
				"reasoningEfforts": [
					"low",
					"high",
					"max"
				],
				"supportsTemperature": true,
				"supportsImageInput": false,
				"supportsFileInput": false,
				"supportsImageOutput": false
			},
			{
				"id": "aion-labs/aion-3.5-mini",
				"label": "Aion 3.5 Mini",
				"provider": "openrouter",
				"mega": false,
				"supportsThinking": true,
				"requiresThinking": true,
				"reasoningEfforts": [
					"low",
					"high",
					"max"
				],
				"supportsTemperature": true,
				"supportsImageInput": false,
				"supportsFileInput": false,
				"supportsImageOutput": false
			},
			{
				"id": "z-ai/glm-5.3:free",
				"label": "GLM 5.3 (free)",
				"provider": "openrouter",
				"free": true,
				"mega": false,
				"supportsThinking": true,
				"requiresThinking": true,
				"reasoningEfforts": [
					"low",
					"high",
					"max"
				],
				"supportsTemperature": true,
				"supportsImageInput": false,
				"supportsFileInput": false,
				"supportsImageOutput": false,
				"localOnly": true
			},
			{
				"id": "nvidia/nemotron-3-ultra-550b-a55b:free",
				"label": "Nemotron 3 Ultra (free)",
				"provider": "openrouter",
				"free": true,
				"mega": false,
				"supportsThinking": true,
				"supportsTemperature": true,
				"supportsImageInput": false,
				"supportsFileInput": false,
				"supportsImageOutput": false,
				"localOnly": true
			},
			{
				"id": "google/gemma-4-31b-it:free",
				"label": "Gemma 4 31B (free)",
				"provider": "openrouter",
				"free": true,
				"mega": false,
				"supportsThinking": true,
				"supportsTemperature": true,
				"supportsImageInput": true,
				"supportsFileInput": false,
				"supportsImageOutput": false,
				"localOnly": true
			},
			{
				"id": "openrouter/free",
				"label": "Free Models Router",
				"provider": "openrouter",
				"free": true,
				"mega": false,
				"supportsThinking": true,
				"supportsTemperature": true,
				"supportsImageInput": true,
				"supportsFileInput": false,
				"supportsImageOutput": false,
				"localOnly": true
			},
			{
				"id": "openai/gpt-5.4-pro",
				"label": "GPT-5.4 Pro",
				"provider": "openrouter",
				"mega": true,
				"supportsThinking": true,
				"requiresThinking": true,
				"roleplaySuggestionThinkingCap": 128,
				"supportsTemperature": true,
				"supportsImageInput": true,
				"supportsFileInput": true,
				"supportsImageOutput": false,
				"deprecationDate": "2026-03-11T00:00:00Z"
			}
		],
		"defaults": {
			"gemini": "gemini-3.5-flash",
			"openRouter": "openai/gpt-5.4",
			"geminiUtility": "gemini-3.1-flash-lite",
			"openRouterUtility": "z-ai/glm-5"
		}
	},
	"messages": {
		"characterLimits": {
			"pro": 5000,
			"pro_plus": 15000,
			"max": 15000
		}
	},
	"attachments": {
		"maxFiles": 5,
		"maxBytes": 10485760,
		"rules": [
			{
				"label": "TXT",
				"extensions": [
					".txt"
				],
				"mimeTypes": [
					"text/plain"
				],
				"maxBytes": 524288
			},
			{
				"label": "Markdown",
				"extensions": [
					".md"
				],
				"mimeTypes": [
					"text/markdown",
					"text/plain"
				],
				"maxBytes": 524288
			},
			{
				"label": "JSON",
				"extensions": [
					".json"
				],
				"mimeTypes": [
					"application/json"
				],
				"maxBytes": 524288
			},
			{
				"label": "PDF",
				"extensions": [
					".pdf"
				],
				"mimeTypes": [
					"application/pdf"
				],
				"maxBytes": 1048576
			},
			{
				"label": "JPEG",
				"extensions": [
					".jpg",
					".jpeg"
				],
				"mimeTypes": [
					"image/jpeg"
				],
				"maxBytes": 5242880
			},
			{
				"label": "PNG",
				"extensions": [
					".png"
				],
				"mimeTypes": [
					"image/png"
				],
				"maxBytes": 5242880
			}
		]
	},
	"images": {
		"models": [
			{
				"id": "illustrious",
				"label": "Illustrious (Anime)",
				"providers": [
					"EDGE"
				],
				"generation": true,
				"editing": false,
				"promptType": "TAG",
				"loraArchitecture": "illustrious"
			},
			{
				"id": "biglust",
				"label": "BLXL (Realism)",
				"providers": [
					"EDGE"
				],
				"generation": true,
				"editing": false,
				"promptType": "TAG",
				"loraArchitecture": "sdxl"
			},
			{
				"id": "qwen",
				"label": "Qwen Image Edit",
				"providers": [
					"EDGE"
				],
				"generation": false,
				"editing": true,
				"promptType": "SEMANTIC",
				"maxInputImages": 3
			},
			{
				"id": "qwen-2-0-pro",
				"label": "Qwen 2.0 Pro",
				"providers": [
					"EDGE"
				],
				"generation": true,
				"editing": true,
				"promptType": "SEMANTIC",
				"maxInputImages": 3
			},
			{
				"id": "qwen-2-0",
				"label": "Qwen 2.0",
				"providers": [
					"EDGE"
				],
				"generation": true,
				"editing": true,
				"promptType": "SEMANTIC",
				"maxInputImages": 3
			},
			{
				"id": "seedream",
				"label": "Seedream 4.0 Edit",
				"providers": [
					"EDGE"
				],
				"generation": false,
				"editing": true,
				"promptType": "SEMANTIC",
				"maxInputImages": 5
			},
			{
				"id": "seedream-5-0-pro",
				"label": "Seedream 5.0 Pro",
				"providers": [
					"EDGE"
				],
				"generation": true,
				"editing": true,
				"promptType": "SEMANTIC",
				"maxInputImages": 5
			},
			{
				"id": "seedream-4-5",
				"label": "Seedream 4.5",
				"providers": [
					"EDGE"
				],
				"generation": true,
				"editing": true,
				"promptType": "SEMANTIC",
				"maxInputImages": 5
			},
			{
				"id": "pruna",
				"label": "P-Image Edit",
				"providers": [
					"EDGE"
				],
				"generation": false,
				"editing": true,
				"promptType": "SEMANTIC",
				"maxInputImages": 5
			},
			{
				"id": "gemini-2.5-flash-image",
				"label": "Nano Banana",
				"providers": [
					"EDGE",
					"OPENROUTER",
					"GOOGLE"
				],
				"generation": true,
				"editing": true,
				"promptType": "SEMANTIC",
				"maxInputImages": 5,
				"openRouterModelId": "google/gemini-2.5-flash-image"
			},
			{
				"id": "gemini-3-pro-image-preview",
				"label": "Nano Banana Pro",
				"providers": [
					"EDGE",
					"OPENROUTER",
					"GOOGLE"
				],
				"generation": true,
				"editing": true,
				"promptType": "SEMANTIC",
				"maxInputImages": 5,
				"openRouterModelId": "google/gemini-3-pro-image-preview"
			},
			{
				"id": "gemini-3.1-flash-image-preview",
				"label": "Nano Banana 2",
				"providers": [
					"EDGE",
					"OPENROUTER",
					"GOOGLE"
				],
				"generation": true,
				"editing": true,
				"promptType": "SEMANTIC",
				"maxInputImages": 5,
				"openRouterModelId": "google/gemini-3.1-flash-image-preview"
			},
			{
				"id": "grok-imagine-image-quality",
				"label": "Grok Imagine Image Quality",
				"providers": [
					"EDGE",
					"OPENROUTER"
				],
				"generation": true,
				"editing": true,
				"promptType": "SEMANTIC",
				"maxInputImages": 3,
				"openRouterModelId": "x-ai/grok-imagine-image-quality"
			}
		],
		"defaults": {
			"generation": "illustrious",
			"editing": "qwen"
		}
	},
	"loras": {
		"baseModels": [
			{
				"name": "Illustrious",
				"architecture": "illustrious"
			},
			{
				"name": "SDXL 1.0",
				"architecture": "sdxl"
			},
			{
				"name": "SDXL 0.9",
				"architecture": "sdxl"
			}
		]
	}
};
