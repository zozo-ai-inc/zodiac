// AUTO-GENERATED FILE - DO NOT EDIT MANUALLY
// Run `npm run sync-backend-contract` to regenerate (maintainers only).

export type ReasoningEffort = "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

// Ascending. "none" is not a level: thinking is turned off with thinkingConfig.includeThoughts instead.
export const REASONING_EFFORTS: ReasoningEffort[] = ["minimal", "low", "medium", "high", "xhigh", "max"];

export function isReasoningEffort(value: unknown): value is ReasoningEffort {
    return REASONING_EFFORTS.includes(value as ReasoningEffort);
}

// The accepted level closest to the requested one, ties going to the higher; undefined when none are accepted.
export function nearestReasoningEffort(
    accepted: ReasoningEffort[] | undefined,
    requested: ReasoningEffort,
): ReasoningEffort | undefined {
    const rank = (effort: ReasoningEffort) => REASONING_EFFORTS.indexOf(effort);
    const distance = (effort: ReasoningEffort) => Math.abs(rank(effort) - rank(requested));
    return [...(accepted ?? [])].sort((a, b) => distance(a) - distance(b) || rank(b) - rank(a))[0];
}
