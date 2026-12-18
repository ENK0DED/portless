import { describe, it, expect, afterAll } from "vitest";
import { startApp, fixtureDir, type E2EContext } from "./harness.js";

describe("astro", () => {
  let ctx: E2EContext;

  afterAll(async () => {
    await ctx?.cleanup();
  });

  it("serves through the proxy", async () => {
    ctx = await startApp({
      name: "astro-test",
      // Keep Astro 7 in the foreground even when it detects an agent.
      command: ["astro", "dev", "--ignore-lock"],
      // Astro skips its dev server middleware when it inherits Vitest's marker.
      env: { VITEST: "" },
      cwd: fixtureDir("astro-app"),
      proxyPort: 19005,
    });
    const res = await fetch(ctx.proxyUrl);
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain("hello from astro");
  });
});
