import { defineConfig } from "vitest/config";

/**
 * Deliberately NOT wired to a `test` script.
 *
 * turbo.json declares `build` as `dependsOn: ["^build", "test"]`, so anything
 * reachable from the `test` task runs during every `bun run build` — including
 * Vercel's build, where there is no database to connect to. These tests need a
 * migrated Postgres, so they hang off `test:db` instead and are invoked only by
 * their own CI job.
 */
export default defineConfig({
  test: {
    environment: "node",
    include: ["__tests__/**/*.test.ts"],
    // Policies are asserted against shared rows; running files in parallel
    // would let one file's cleanup race another's reads.
    fileParallelism: false,
  },
});
