import { defineConfig } from "vitest/config";
import { availableParallelism } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
    resolve: {
        alias: {
            "@": path.resolve(rootDir, "src"),
            "@core": path.resolve(rootDir, "src/core"),
            "@pipeline": path.resolve(rootDir, "src/pipeline"),
            "@protocols": path.resolve(rootDir, "src/protocols"),
            "@executors": path.resolve(rootDir, "src/executors"),
            "@providers": path.resolve(rootDir, "src/providers"),
            "@observability": path.resolve(rootDir, "src/observability"),
        },
    },
    test: {
        environment: "node",
        testTimeout: 60000,
        hookTimeout: 60000,
        maxConcurrency: 1,
        // Limit simultaneous file workers when several local suites share a machine.
        maxWorkers: !process.env.CI && availableParallelism() > 4 ? 2 : undefined,
        include: ["tests/**/*.spec.ts", "tests/**/*.test.ts", "src/**/*.test.ts", "tools/**/*.test.ts"],
        setupFiles: [path.join(rootDir, "tests", "setup.ts")],
        reporters: [
            "default",
            path.join(rootDir, "tests", "table-reporter.js"),
        ],
    },
});
