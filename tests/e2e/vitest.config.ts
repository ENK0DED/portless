import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    testTimeout: 120_000,
    hookTimeout: 30_000,
    // Fixtures assert .localhost URLs even when the developer uses custom suffixes.
    env: { PORTLESS_SUFFIX: "localhost", PORTLESS_SYNC_HOSTS: "0" },
    // Each test binds to a unique TCP port; sequential execution avoids
    // port collisions when cleanup from one test overlaps startup of the next.
    fileParallelism: false,
  },
});
