#!/usr/bin/env node
/**
 * Sync the backend contract
 *
 * Copies what the app shares with the backend into src/backend-contract/: the types and rules both sides use, and the
 * model catalog that is bundled as a fallback for people who can't reach the backend.
 * Only maintainers can run this (it reads a checkout of the private zozo-edge repository).
 *
 * Usage: npm run sync-backend-contract [-- <path to zozo-edge>]   (default: ../zozo-edge)
 */

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const outputDir = join(rootDir, "src", "backend-contract");
const backendDir = resolve(process.argv[2] ?? join(rootDir, "..", "zozo-edge"));
const exporter = join(backendDir, "scripts", "check-client-contract.mts");

const HEADER = `// AUTO-GENERATED FILE - DO NOT EDIT MANUALLY
// Run \`npm run sync-backend-contract\` to regenerate (maintainers only).
`;

if (!existsSync(exporter)) {
	console.error(`No zozo-edge checkout with a client contract at ${backendDir}. Pass its path as an argument.`);
	process.exit(1);
}

let contract;
try {
	// The exporter checks the contract first and exits with an error when it finds a problem.
	contract = JSON.parse(
		execFileSync(process.execPath, ["--no-warnings", exporter, "--export"], {
			encoding: "utf8",
			stdio: ["ignore", "pipe", "inherit"]
		})
	);
} catch (error) {
	console.error("Failed to export the backend contract:", error.message);
	process.exit(1);
}

for (const name of readdirSync(outputDir)) {
	if (name.endsWith(".ts")) rmSync(join(outputDir, name));
}

for (const [name, source] of Object.entries(contract.files)) {
	// Deno spells imports with a file extension and an npm: prefix, the app's bundler without either.
	const adapted = source.replace(/from "(\.\/[^"]+)\.ts"/g, 'from "$1"').replace(/from "npm:([^"]+)"/g, 'from "$1"');
	writeFileSync(join(outputDir, name), `${HEADER}\n${adapted}`);
}

writeFileSync(
	join(outputDir, "bundled-model-catalog.ts"),
	`${HEADER}
import type { ModelCatalog } from "./model-catalog";

// A cached catalog older than this moment gives way to the bundled one.
export const BUNDLED_MODEL_CATALOG_SYNCED_AT = ${JSON.stringify(new Date().toISOString())};

export const BUNDLED_MODEL_CATALOG: ModelCatalog = ${JSON.stringify(contract.catalog, null, "\t")};
`
);
console.log(`Backend contract synced to src/backend-contract/ from ${backendDir}`);
