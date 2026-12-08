import dotenv from "dotenv";
import { vi } from "vitest";
import path from "node:path";
import { fileURLToPath } from "node:url";

const setupDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(setupDir, "..");
const envPath = path.resolve(rootDir, ".env.local");
const result = dotenv.config({ path: envPath });
if (!result.parsed) {
    console.log("Warning: No .env.local found or file is empty");
}

// Anthropic user profiles are on whenever ANTHROPIC_API_KEY is set, and their lookup goes through
// Supabase and fetch. Default them off so tests that mock fetch for Anthropic see only their own
// calls. Suites that test profiles mock or unmock this module themselves.
vi.mock("@core/anthropic-user-profiles", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@core/anthropic-user-profiles")>()),
    anthropicUserProfileHeaders: async () => ({}),
    anthropicUserProfileApplies: () => false,
    prefetchAnthropicUserProfile: () => undefined,
}));
