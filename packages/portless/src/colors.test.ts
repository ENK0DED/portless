import { afterEach, describe, expect, it, vi } from "vitest";

describe("terminal palette", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("uses the terminal green for commands and bold green for the primary URL", async () => {
    vi.stubEnv("NO_COLOR", undefined);
    vi.stubEnv("FORCE_COLOR", "1");
    const { default: colors } = await import("./colors.js");
    expect(colors.accent("portless")).toBe("\x1b[32mportless\x1b[39m");
    expect(colors.accent.bold("url")).toBe("\x1b[1;32murl\x1b[22;39m");
    expect(colors.red("error")).toBe("\x1b[31merror\x1b[39m");
    expect(colors.yellow("warning")).toBe("\x1b[33mwarning\x1b[39m");
  });

  it("keeps tool output plain even with color forced by the parent process", async () => {
    vi.stubEnv("NO_COLOR", "1");
    vi.stubEnv("FORCE_COLOR", "1");
    const { default: colors } = await import("./colors.js");
    expect(colors.accent("portless")).toBe("portless");
    expect(colors.accent.bold("url")).toBe("url");
  });
});
