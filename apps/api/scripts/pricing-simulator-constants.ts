import type { CLIOptions } from "./pricing-simulator-types";

export const DEFAULT_OPTIONS: CLIOptions = {
    limit: 5,
    runs: 1,
    randomize: false,
    plan: "all",
    min: 10000,
    max: 10000000,
    seed: Date.now(),
    verbose: false,
    includeInactive: true,
    debug: false,
};

export const DIFF_TOLERANCE = 1e-6;