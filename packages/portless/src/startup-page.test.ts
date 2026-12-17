import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";
import { renderStartingPage, WAIT_SCRIPT } from "./startup-page.js";

/** Run the actual inline script with a controllable tab, network and clock. */
function waitingTab(status: number) {
  const hint = { hidden: true, dataset: { wait: String(status) }, textContent: "" };
  const document = {
    hidden: false,
    querySelector: (selector: string) => (selector === "[data-wait]" ? hint : null),
    addEventListener: vi.fn(),
  };
  const fetch = vi.fn();
  const location = { href: "https://app.localhost/settings?limit=1", reload: vi.fn() };
  const setTimeout = vi.fn();
  const clock = { now: vi.fn().mockReturnValue(0) };
  runInNewContext(WAIT_SCRIPT, {
    window: { fetch },
    fetch,
    document,
    location,
    setTimeout,
    Date: clock,
  });
  const check = () => setTimeout.mock.lastCall![0]();
  return { hint, document, fetch, location, setTimeout, check, clock };
}

describe("startup page", () => {
  it("uses only static script text even for an untrusted host", () => {
    const page = renderStartingPage("</script><script>.localhost", true);
    expect(page).toContain("&lt;/script&gt;&lt;script&gt;.localhost");
    expect(page.match(/<script>/g)).toHaveLength(1);
    expect(page).toContain(`<script>${WAIT_SCRIPT}</script>`);
  });

  it("backs off on network errors and reloads when a route registers", async () => {
    const { hint, fetch, location, setTimeout, check } = waitingTab(404);
    expect(hint.hidden).toBe(false);
    expect(setTimeout.mock.lastCall![1]).toBe(1000);
    const headers = new Headers({ "X-Portless-Waiting": "1" });
    fetch.mockResolvedValueOnce({ status: 404, headers }).mockRejectedValue(new Error("offline"));
    await check();
    expect(fetch).toHaveBeenCalledWith(
      location.href,
      expect.objectContaining({
        method: "HEAD",
        cache: "no-store",
        redirect: "manual",
        headers: { accept: "text/html" },
      })
    );
    expect(setTimeout.mock.lastCall![1]).toBe(1500);
    for (let i = 0; i < 5; i++) await check();
    expect(setTimeout.mock.lastCall![1]).toBe(5000);
    expect(location.reload).not.toHaveBeenCalled();
    fetch.mockResolvedValueOnce({ status: 503, headers });
    await check();
    expect(location.reload).toHaveBeenCalledOnce();
  });

  it.each([200, 503, 0])(
    "resumes a hidden tab for app status %i, including opaque redirects",
    async (status) => {
      const { document, fetch, location, check } = waitingTab(503);
      document.hidden = true;
      await check();
      expect(fetch).not.toHaveBeenCalled();
      expect(document.addEventListener).toHaveBeenCalledWith(
        "visibilitychange",
        expect.any(Function),
        { once: true }
      );
      document.hidden = false;
      fetch.mockResolvedValue({ status, headers: new Headers() });
      await document.addEventListener.mock.lastCall![1]();
      expect(location.reload).toHaveBeenCalledOnce();
    }
  );

  it("stops automatic retries and offers guidance after two minutes", async () => {
    const { hint, fetch, clock, check, setTimeout } = waitingTab(503);
    clock.now.mockReturnValue(120000);
    fetch.mockResolvedValue({ status: 503, headers: new Headers({ "X-Portless-Waiting": "1" }) });
    await check();
    expect(hint.textContent).toContain("reload this page");
    expect(setTimeout).toHaveBeenCalledOnce();
  });
});
