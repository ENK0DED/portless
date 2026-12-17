/**
 * Explicit app readiness state machine over Portless's route store, proxy
 * discovery, loopback port probes, and hostname resolution.
 */

import * as http from "node:http";
import * as https from "node:https";
import { applyWorktreePrefix, detectWorktreePrefix, resolveWorktreeFlat } from "./auto.js";
import { discoverState, isPortListening, isProxyRunning } from "./cli-utils.js";
import { loadConfig, resolveAppConfig } from "./config.js";
import { PORTLESS_HEADER } from "./proxy.js";
import { RouteStore } from "./routes.js";
import { openTrustedStateDir } from "./state-dir.js";
import { formatUrl, matchesPathPrefix, parseHostnames } from "./utils.js";

/** Named states of a Portless app's readiness lifecycle. */
export type ReadinessPhase =
  | "waiting_for_route"
  | "waiting_for_listener"
  | "waiting_for_proxy"
  | "waiting_for_http"
  | "listening"
  | "ready";

/** Resolved identity and proxy coordinates for a Portless app name. */
export interface AppTarget {
  name: string;
  hostname: string;
  url: string;
  stateDir: string;
  proxyPort: number;
  tls: boolean;
}

/** Point-in-time observation from the readiness state machine. */
export interface ReadinessSnapshot {
  phase: ReadinessPhase;
  name: string;
  hostname: string;
  url: string;
  stateDir: string;
  proxyPort: number;
  tls: boolean;
  port?: number;
  pid?: number;
  httpStatus?: number;
  ready: boolean;
  detail: string;
}

const HTTP_PROBE_TIMEOUT_MS = 2_000,
  MAX_ERROR_BODY_BYTES = 2048;

function pendingSnapshot(target: AppTarget): ReadinessSnapshot {
  return {
    ...target,
    phase: "waiting_for_route",
    ready: false,
    detail: `Waiting for ${target.hostname}.`,
  };
}

/** Resolve an app name to its active Portless hostname, URL, and proxy settings. */
export async function resolveAppTarget(options: {
  name: string;
  cwd?: string;
  noWorktree?: boolean;
  worktreePrefix?: string;
}): Promise<AppTarget> {
  const cwd = options.cwd ?? process.cwd();
  const loaded = options.noWorktree ? null : loadConfig(cwd);
  const app = loaded && resolveAppConfig(loaded.config, loaded.configDir, cwd);
  const worktree = detectWorktreePrefix(cwd, {
    disabled: options.noWorktree,
    prefix: options.worktreePrefix,
    branch: app?.worktreeBranch ?? loaded?.config.worktreeBranch,
  });
  const state = await discoverState();
  const name = applyWorktreePrefix(
    options.name,
    worktree,
    resolveWorktreeFlat(app?.worktreeFlat ?? loaded?.config.worktreeFlat)
  );
  const hostname = parseHostnames(name, state.tlds)[0]!;
  return {
    name: options.name,
    hostname,
    url: formatUrl(hostname, state.port, state.tls),
    stateDir: state.dir,
    proxyPort: state.port,
    tls: state.tls,
  };
}

interface HttpProbeOutcome {
  kind: "response" | "not_proxy" | "network_error";
  status?: number;
  proxyError?: string;
  errorMessage?: string;
}

function parseProxyError(chunks: Buffer[]): string | undefined {
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
      error?: unknown;
      message?: unknown;
    };
    if (typeof parsed.error !== "string") return undefined;
    return typeof parsed.message === "string" && parsed.message.length > 0
      ? `${parsed.error}: ${parsed.message}`
      : parsed.error;
  } catch {
    return undefined;
  }
}

function probeHttpThroughProxy(
  target: AppTarget,
  probePath: string,
  signal: AbortSignal | undefined,
  timeoutMs: number
): Promise<HttpProbeOutcome> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve({ kind: "network_error", errorMessage: "aborted" });
      return;
    }
    let req: http.ClientRequest;
    let activeRes: http.IncomingMessage | undefined;
    let settled = false;
    try {
      req = (target.tls ? https.request : http.request)(
        {
          hostname: "127.0.0.1",
          port: target.proxyPort,
          path: probePath,
          method: "GET",
          agent: false,
          headers: {
            Host: target.hostname,
            Accept: "application/json, text/plain, */*",
            Connection: "close",
          },
          ...(target.tls ? { servername: target.hostname, rejectUnauthorized: false } : {}),
        },
        (res) => {
          activeRes = res;
          res.on("error", (error) =>
            finish({ kind: "network_error", errorMessage: error.message })
          );
          if (res.headers[PORTLESS_HEADER.toLowerCase()] !== "1") {
            finish({ kind: "not_proxy" });
            return;
          }
          const status = res.statusCode ?? 0;
          const json = String(res.headers["content-type"] ?? "")
            .toLowerCase()
            .includes("application/json");
          if (status < 400 || !json) {
            finish({ kind: "response", status });
            return;
          }
          const chunks: Buffer[] = [];
          let total = 0;
          const finishBody = () =>
            finish({ kind: "response", status, proxyError: parseProxyError(chunks) });
          res.on("data", (chunk: Buffer) => {
            const room = MAX_ERROR_BODY_BYTES - total;
            if (room <= 0) return;
            chunks.push(chunk.subarray(0, room));
            total += Math.min(chunk.length, room);
            if (total >= MAX_ERROR_BODY_BYTES) {
              finishBody();
            }
          });
          res.on("end", finishBody);
        }
      );
    } catch (error) {
      resolve({
        kind: "network_error",
        errorMessage: error instanceof Error ? error.message : String(error),
      });
      return;
    }
    const finish = (outcome: HttpProbeOutcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadlineTimer);
      signal?.removeEventListener("abort", onAbort);
      activeRes?.destroy();
      req.destroy();
      resolve(outcome);
    };
    const onAbort = () => {
      finish({ kind: "network_error", errorMessage: "aborted" });
    };
    const deadlineTimer = setTimeout(() => {
      finish({ kind: "network_error", errorMessage: `probe timed out after ${timeoutMs}ms` });
    }, timeoutMs);
    signal?.addEventListener("abort", onAbort, { once: true });
    if (signal?.aborted) {
      onAbort();
      return;
    }
    req.on("error", (error) => finish({ kind: "network_error", errorMessage: error.message }));
    req.end();
  });
}

/** Evaluate a single readiness snapshot using the explicit readiness state machine. */
export async function probeAppReadiness(
  target: AppTarget,
  options: { path?: string; expectedStatus?: number; signal?: AbortSignal; timeoutMs?: number } = {}
): Promise<ReadinessSnapshot> {
  const base = pendingSnapshot(target);
  const opened = openTrustedStateDir(target.stateDir);
  if (opened.status === "missing")
    return { ...base, detail: `No active route for ${target.hostname}.` };
  if (opened.status !== "ok") {
    throw new Error(`Cannot use state directory ${target.stateDir}: ${opened.error}`);
  }
  opened.handle.close();

  // Match the proxy's longest path prefix, then its default multiplex member.
  const route = new RouteStore(target.stateDir)
    .loadRoutes(false, true)
    .filter(
      (route) =>
        route.hostname === target.hostname &&
        matchesPathPrefix(options.path ?? "/", route.pathPrefix ?? "/")
    )
    .sort(
      (a, b) =>
        (b.pathPrefix ?? "/").length - (a.pathPrefix ?? "/").length ||
        (a.label ?? "").localeCompare(b.label ?? "")
    )[0];
  if (!route) return { ...base, detail: `No active route for ${target.hostname}.` };
  const info = { ...base, port: route.port, pid: route.pid };
  const state = (phase: ReadinessPhase, detail: string, extra: Partial<ReadinessSnapshot> = {}) =>
    ({ ...info, phase, detail, ...extra }) as ReadinessSnapshot;

  const validPort = Number.isInteger(route.port) && route.port >= 1 && route.port <= 65535;
  if (!validPort || !(await isPortListening(route.port))) {
    const detail = `Route ${target.hostname} is registered on port ${route.port}, waiting for a listener.`;
    return state("waiting_for_listener", detail);
  }
  if (options.path === undefined) {
    return state("listening", `${target.hostname} is listening on port ${route.port}.`, {
      ready: true,
    });
  }

  const probe = await probeHttpThroughProxy(
    target,
    options.path,
    options.signal,
    options.timeoutMs ?? HTTP_PROBE_TIMEOUT_MS
  );
  if (probe.kind === "not_proxy") {
    return state(
      "waiting_for_proxy",
      `Portless proxy is not responding on port ${target.proxyPort}.`
    );
  }
  if (probe.kind === "network_error") {
    const cutShort =
      probe.errorMessage === "aborted" || probe.errorMessage?.startsWith("probe timed out");
    if (!cutShort && !(await isProxyRunning(target.proxyPort, target.tls))) {
      return state(
        "waiting_for_proxy",
        `Portless proxy is not running on port ${target.proxyPort}.`
      );
    }
    return state(
      "waiting_for_http",
      `GET ${options.path} failed: ${probe.errorMessage ?? "connection error"}.`
    );
  }

  const status = probe.status ?? 0;
  const matched =
    options.expectedStatus !== undefined
      ? status === options.expectedStatus
      : status >= 200 && status < 400;
  if (matched) {
    const detail = `${target.hostname}${options.path} responded with HTTP ${status}.`;
    return state("ready", detail, { ready: true, httpStatus: status });
  }
  const expected =
    options.expectedStatus !== undefined ? String(options.expectedStatus) : "2xx/3xx";
  const reason = probe.proxyError ? ` (${probe.proxyError})` : "";
  return state(
    "waiting_for_http",
    `GET ${options.path} returned HTTP ${status}${reason}, expected ${expected}.`,
    { httpStatus: status }
  );
}
