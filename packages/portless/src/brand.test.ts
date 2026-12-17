import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { cloverDark, cloverLight, icon, wordmark } from "./brand.js";
import { renderPage, renderShell, renderWordmarkHero } from "./pages.js";
import { renderStartingPage } from "./startup-page.js";

describe("Clover artwork", () => {
  it("keeps the docs, README and social artwork in sync with the inline vectors", () => {
    const docs = new URL("../../../apps/docs/", import.meta.url);
    for (const [file, svg] of [
      ["public/portless.svg", wordmark(cloverLight)],
      ["public/portless-dark.svg", wordmark(cloverDark)],
      ["src/app/icon.svg", icon],
    ]) {
      expect(readFileSync(new URL(file, docs), "utf8").replaceAll("\r\n", "\n").trim()).toBe(svg);
    }
  });

  it("includes the wordmark in both the hero and the linked footer without fetching images", () => {
    const html = renderShell({
      title: "Dashboard",
      hero: renderWordmarkHero("Local dashboard"),
      body: "",
    });
    expect(html.split(wordmark())).toHaveLength(3);
    expect(html).toContain('href="https://github.com/ENK0DED/portless">' + wordmark());
    expect(html).toContain('href="data:image/svg+xml,' + encodeURIComponent(icon) + '"');
    for (const theme of [cloverLight, cloverDark]) {
      expect(html).toContain("--fg: " + theme.ink);
      expect(html).toContain("--accent: " + theme.accent);
    }
  });

  it("preserves the status hero and uses the same footer while waiting or showing an error", () => {
    const starting = renderStartingPage("shop.localhost", true);
    const missing = renderPage(404, "Not Found", "");
    expect(starting).toContain("Starting<span");
    expect(missing).toContain("<h1>404</h1>");
    for (const page of [starting, missing]) expect(page.split(wordmark())).toHaveLength(2);
  });

  it("keeps UI text and badge labels at 4.5:1 or better on their surfaces", () => {
    const css = renderPage(404, "Not Found", "").split("<style>")[1].split("</style>")[0];
    const themes = Array.from(css.matchAll(/:root\s*\{([^}]+)\}/g), (m) => m[1]);
    expect(themes).toHaveLength(2);
    for (const theme of themes) {
      const colors = Object.fromEntries(
        Array.from(theme.matchAll(/--([\w-]+):\s*(#[\da-f]{6}|var\(--[\w-]+\));/gi), (m) => [
          m[1],
          m[2],
        ])
      );
      function luminance(name: string) {
        const color = colors[name];
        const hex = color.startsWith("var(") ? colors[color.slice(6, -1)] : color;
        const [r, g, b] = [1, 3, 5].map((i) => {
          const v = parseInt(hex.slice(i, i + 2), 16) / 255;
          return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      }
      function check(fg: string, bg: string) {
        const a = luminance(fg) + 0.05,
          b = luminance(bg) + 0.05;
        expect(
          Math.max(a / b, b / a),
          fg + " on " + bg + " (" + colors.bg + ")"
        ).toBeGreaterThanOrEqual(4.5);
      }
      for (const text of ["fg", "text-2", "text-3", "accent-text"]) {
        for (const surface of ["bg", "surface", "surface-2"]) check(text, surface);
      }
      for (const state of ["ok", "idle", "warn", "danger"]) check(state, state + "-weak");
      check("accent-fg", "accent");
      check("accent-text", "accent-weak");
      check("accent", "surface");
      check("accent", "bg");
    }
  });
});
