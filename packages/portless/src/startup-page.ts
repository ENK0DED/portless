import { renderShell } from "./pages.js";
import { escapeHtml } from "./utils.js";

/**
 * Probe the current URL without following login redirects. A change from
 * unregistered to starting also reloads the tab so it shows the new state.
 * Keep this script static, with no request or route data interpolated.
 */
export const WAIT_SCRIPT = `
(function () {
  const hint = document.querySelector("[data-wait]");
  if (!window.fetch || !hint) return;
  hint.hidden = false;
  const dots = document.querySelector("[data-dots]");
  const animation = dots && !matchMedia("(prefers-reduced-motion: reduce)").matches
    ? dots.animate?.({ opacity: [1, 0.25, 1] }, { duration: 1200, iterations: Infinity })
    : null;
  const deadline = Date.now() + 120000;
  let delay = 1000;
  async function check() {
    if (document.hidden) {
      document.addEventListener("visibilitychange", check, { once: true });
      return;
    }
    try {
      const response = await fetch(location.href, {
        method: "HEAD",
        cache: "no-store",
        redirect: "manual",
        headers: { accept: "text/html" },
        signal: window.AbortSignal?.timeout?.(5000)
      });
      if (String(response.status) !== hint.dataset.wait || !response.headers.has("x-portless-waiting")) {
        location.reload();
        return;
      }
    } catch {
      // The proxy itself may be restarting.
    }
    if (Date.now() >= deadline) {
      animation?.cancel();
      hint.textContent = "Still waiting. Check the app logs and reload this page to try again.";
      return;
    }
    delay = Math.min(delay * 1.5, 5000);
    setTimeout(check, delay);
  }
  setTimeout(check, delay);
})();`;

export function renderWaitHint(status: 404 | 503): string {
  const hint =
    status === 404
      ? "This page reloads when an app starts here."
      : "This page reloads when it responds.";
  return `<p class="desc" data-wait="${status}" role="status" hidden>${hint}</p>`;
}

export function renderStartingPage(host: string, autoReload: boolean): string {
  return renderShell({
    title: "Starting",
    hero: '<div class="hero"><div class="starting">Starting<span class="dot" aria-hidden="true" data-dots>...</span></div><h2>Waiting for the app</h2></div>',
    body: `<div class="content"><p class="desc"><strong>${escapeHtml(host)}</strong></p>${autoReload ? renderWaitHint(503) : ""}</div>`,
    ...(autoReload ? { script: WAIT_SCRIPT } : {}),
  });
}
