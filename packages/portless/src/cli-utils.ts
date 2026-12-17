import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as http from "node:http";
import * as https from "node:https";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import * as readline from "node:readline";
import { execFileSync, execSync, spawn } from "node:child_process";
import {
  APP_PORT_STRATEGIES,
  MIN_ASSIGNABLE_APP_PORT,
  resolveScript,
  resolveScriptRaw,
} from "./config.js";
import type { AppConfig, AppPortStrategy } from "./config.js";
import {
  HOSTS_SYNC_PATH,
  LOOPBACK_DIAL_OPTIONS,
  PORTLESS_HEADER,
  PORTLESS_LISTENER_PORT_HEADER,
} from "./proxy.js";
import {
  checkHostResolution,
  getManagedHostnames,
  shouldAutoSyncHosts,
  syncHostsFile,
} from "./hosts.js";
import { isProcessAlive, normalizePathPrefix, parsePort, resolveUserHome } from "./utils.js";

export {
  getProcessStartTime,
  isRecordedProcessGroupAlive,
  killOrphanedProcessGroup,
} from "./process-group.js";

import {
  HOSTS_SYNC_AUTH_CHALLENGE_HEADER,
  HOSTS_SYNC_AUTH_HEADER,
  HOSTS_SYNC_AUTH_PROOF_HEADER,
  createHostsSyncProof,
  generateHostsSyncChallenge,
  isValidHostsSyncToken,
  readHostsSyncToken,
} from "./hosts-sync-auth.js";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** True when running on Windows. */
export const isWindows = process.platform === "win32";

/** Unprivileged fallback port used when standard ports are unavailable. */
export const FALLBACK_PROXY_PORT = 1355;

/**
 * @deprecated Use FALLBACK_PROXY_PORT instead. Kept for backward compatibility
 * with tests and external consumers.
 */
export const DEFAULT_PROXY_PORT = FALLBACK_PROXY_PORT;

/** Ports below this threshold require root/sudo to bind (Unix only). */
export const PRIVILEGED_PORT_THRESHOLD = 1024;

/** Internal env var used to preserve an auto-detected LAN IP across daemonization. */
export const INTERNAL_LAN_IP_ENV = "PORTLESS_INTERNAL_LAN_IP";

/** Internal-only flag used to pass an auto-detected LAN IP through re-exec. */
export const INTERNAL_LAN_IP_FLAG = "--lan-ip-auto";

/**
 * @deprecated No longer used. All state now lives in USER_STATE_DIR.
 * Kept as a read-only reference for migration and cleanup of old installs.
 */
export const LEGACY_SYSTEM_STATE_DIR = isWindows
  ? path.join(os.tmpdir(), "portless")
  : "/tmp/portless";

/** Per-user state directory. All proxy state lives here regardless of port. */
export const USER_STATE_DIR = path.join(resolveUserHome(), ".portless");

/** Minimum app port when finding a free port. */
const MIN_APP_PORT = 4000;

/** Maximum app port when finding a free port. */
const MAX_APP_PORT = 4999;

/** Number of random port attempts before sequential scan. */
const RANDOM_PORT_ATTEMPTS = 50;

/**
 * Ports that browsers block for security reasons (WHATWG fetch spec "bad port"
 * list). Frameworks like Next.js also reject these. We skip them when
 * auto-selecting a port so the child process is never handed a port that the
 * browser will refuse to connect to.
 *
 * @see https://fetch.spec.whatwg.org/#port-blocking
 */
export const BLOCKED_PORTS: ReadonlySet<number> = new Set([
  0, 1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95, 101, 102,
  103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137, 139, 143, 161, 179, 389, 427, 465,
  512, 513, 514, 515, 526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993,
  995, 1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668,
  6669, 6679, 6697, 10080,
]);

/** TCP connect timeout (ms) when checking if something is listening. */
const SOCKET_TIMEOUT_MS = 500;

/** Timeout (ms) for PID lookup when finding a process on a port. */
const PID_LOOKUP_TIMEOUT_MS = 5000;

/** Maximum poll attempts when waiting for the proxy to become ready. */
export const WAIT_FOR_PROXY_MAX_ATTEMPTS = 20;

/** Interval (ms) between proxy readiness polls. */
export const WAIT_FOR_PROXY_INTERVAL_MS = 250;

/** Signal name to signal number mapping for exit code calculation. */
export const SIGNAL_CODES: Record<string, number> = {
  SIGHUP: 1,
  SIGINT: 2,
  SIGQUIT: 3,
  SIGABRT: 6,
  SIGKILL: 9,
  SIGTERM: 15,
};

const COMMAND_SHUTDOWN_GRACE_MS = 5000;
export const COMMAND_SHUTDOWN_FORCE_MS = 10_000;
const COMMAND_SHUTDOWN_POLL_MS = 50;

type TrackedProcess = {
  pid: number;
  pgid: number;
};

function trackProcessTree(rootPid: number, tracked: Map<number, TrackedProcess>): void {
  tracked.set(rootPid, { pid: rootPid, pgid: rootPid });
  if (isWindows) {
    return;
  }

  try {
    const output = execFileSync("ps", ["-axo", "pid=,ppid=,pgid="], {
      encoding: "utf-8",
      timeout: PID_LOOKUP_TIMEOUT_MS,
    });
    const rows = output
      .trim()
      .split("\n")
      .map((line) => {
        const match = line.trim().match(/^(\d+)\s+(\d+)\s+(\d+)$/);
        if (!match) return null;
        return {
          pid: parseInt(match[1], 10),
          ppid: parseInt(match[2], 10),
          pgid: parseInt(match[3], 10),
        };
      })
      .filter((row): row is { pid: number; ppid: number; pgid: number } => row !== null);

    const descendants = new Set([rootPid]);
    let foundDescendant = true;
    while (foundDescendant) {
      foundDescendant = false;
      for (const row of rows) {
        if (descendants.has(row.ppid) && !descendants.has(row.pid)) {
          descendants.add(row.pid);
          foundDescendant = true;
        }
      }
    }

    for (const row of rows) {
      if (descendants.has(row.pid)) {
        tracked.set(row.pid, { pid: row.pid, pgid: row.pgid });
      }
    }
  } catch {
    // Fall back to the root process group that was already tracked.
  }
}

function isProcessRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function hasRunningProcesses(tracked: Map<number, TrackedProcess>): boolean {
  return [...tracked.keys()].some(isProcessRunning);
}

function signalTrackedProcesses(
  tracked: Map<number, TrackedProcess>,
  signal: NodeJS.Signals
): void {
  if (isWindows) {
    for (const { pid } of tracked.values()) {
      killWindowsTree(pid);
    }
    return;
  }

  const groups = new Set([...tracked.values()].map(({ pgid }) => pgid));
  for (const pgid of groups) {
    try {
      process.kill(-pgid, signal);
    } catch {
      // Already dead
    }
  }
}

/** Listener address used when the proxy is only accessible from this machine. */
export const IPV4_LOOPBACK_PROXY_HOST = "127.0.0.1";

/** IPv6 listener address used when the proxy is only accessible from this machine. */
export const IPV6_LOOPBACK_PROXY_HOST = "::1";

/** IPv4 listener address used when LAN mode explicitly exposes the proxy. */
export const IPV4_LAN_PROXY_HOST = "0.0.0.0";

/** IPv6 listener address used when LAN mode explicitly exposes the proxy. */
export const IPV6_LAN_PROXY_HOST = "::";

export type ProxyBindTarget = {
  host: string;
  ipv6Only?: boolean;
};

/**
 * Warning printed when LAN mode is requested but mDNS publishing is unavailable.
 * LAN mode still binds every interface, so the proxy stays reachable from the
 * network; only the `.local` name publishing is off.
 */
export function formatMdnsUnavailableWarning(reason: string): string {
  const detail = reason.trim().replace(/\.$/, "");
  return (
    `mDNS publishing is off: ${detail}. ` +
    "The proxy is still reachable from the network on all interfaces; " +
    "only publishing of .local names is disabled."
  );
}

/** Return explicit IPv4 and IPv6 listener targets for the effective proxy mode. */
export function getProxyBindTargets(lanMode: boolean, unprivileged = false): ProxyBindTarget[] {
  return lanMode || unprivileged
    ? [{ host: IPV4_LAN_PROXY_HOST }, { host: IPV6_LAN_PROXY_HOST, ipv6Only: true }]
    : [{ host: IPV4_LOOPBACK_PROXY_HOST }, { host: IPV6_LOOPBACK_PROXY_HOST, ipv6Only: true }];
}

/**
 * Check whether this process may bind `port` on every target without root.
 * Resolves false only when a bind fails with EACCES (or EPERM), so callers can
 * elevate for that case alone. Any other outcome, such as EADDRINUSE, resolves
 * true and is left for the real listen to report.
 */
export async function canBindProxyPort(
  port: number,
  targets: readonly ProxyBindTarget[]
): Promise<boolean> {
  for (const target of targets) {
    const code = await new Promise<string | null>((resolve) => {
      const probe = net.createServer();
      probe.once("error", (err: NodeJS.ErrnoException) => resolve(err.code ?? "UNKNOWN"));
      probe.listen({ port, host: target.host, ipv6Only: target.ipv6Only, exclusive: true }, () =>
        probe.close(() => resolve(null))
      );
    });
    if (code === "EACCES" || code === "EPERM") return false;
  }
  return true;
}

/**
 * Whether this process can bind `port` without root on `platform`. macOS
 * allows any port on the wildcard address since Mojave. Linux moves the
 * boundary with `net.ipv4.ip_unprivileged_port_start`. Windows has none.
 */
export function canBindWithoutRoot(
  port: number,
  platform: NodeJS.Platform = process.platform,
  readUnprivilegedPortStart: () => string = () =>
    fs.readFileSync("/proc/sys/net/ipv4/ip_unprivileged_port_start", "utf-8")
): { ok: true } | { ok: false; reason: string } {
  if (port >= PRIVILEGED_PORT_THRESHOLD || platform === "darwin" || platform === "win32") {
    return { ok: true };
  }
  if (platform !== "linux") {
    return {
      ok: false,
      reason: `Binding port ${port} without root is not supported on ${platform}.`,
    };
  }
  let start: number;
  try {
    start = parseInt(readUnprivilegedPortStart().trim(), 10);
  } catch {
    return { ok: false, reason: "Could not read net.ipv4.ip_unprivileged_port_start." };
  }
  if (!Number.isNaN(start) && port >= start) {
    return { ok: true };
  }
  return {
    ok: false,
    reason: `Port ${port} is below net.ipv4.ip_unprivileged_port_start (${Number.isNaN(start) ? "unreadable" : start}).`,
  };
}

/** Start a proxy listener on the selected interface and port. */
export function listenOnProxyInterface(
  server: net.Server,
  port: number,
  target: ProxyBindTarget,
  listener?: () => void
): void {
  server.listen({ port, host: target.host, ipv6Only: target.ipv6Only }, listener);
}

/**
 * Kill a process and all of its descendants on Windows. Windows has no process
 * groups, and child.kill() only terminates the cmd.exe wrapper, which leaves
 * the dev server running and attached to the console.
 */
function killWindowsTree(pid: number): void {
  try {
    execFileSync("taskkill", ["/T", "/F", "/PID", String(pid)], {
      stdio: "ignore",
      timeout: PID_LOOKUP_TIMEOUT_MS,
      windowsHide: true,
    });
  } catch {
    // Already dead
  }
}

/**
 * Kill the command's descendants if this process dies without running its own
 * cleanup, such as when it is terminated with `taskkill /F`. Windows does not
 * end children with their parent, and the cmd.exe wrapper can exit alongside
 * us, so a detached watcher walks ParentProcessId links from the wrapper pid
 * (which survive the parent's exit) and checks creation times so a reused pid
 * is never killed.
 */
/**
 * Pids from `[pid, parentPid, createdAtMs]` rows that belong to the tree rooted
 * at `root`. A pid is only ours if its creation time fits the lineage: the root
 * was created before the watcher started, and every descendant after its
 * parent. A process holding the root pid that was created later is a reuse; it
 * and anything created after it are left alone. Runs inside the watcher script,
 * so it must stay self-contained.
 */
export function ownedProcessIds(
  rows: ReadonlyArray<readonly [number, number, number]>,
  root: number,
  watcherStartedAt: number
): number[] {
  const rootRow = rows.find(([pid]) => pid === root);
  const impostorAt = rootRow && rootRow[2] > watcherStartedAt ? rootRow[2] : Infinity;
  const created = new Map<number, number>();
  if (rootRow && impostorAt === Infinity) created.set(root, rootRow[2]);
  for (let grew = true; grew;) {
    grew = false;
    for (const [pid, ppid, at] of rows) {
      if (created.has(pid) || pid === root) continue;
      const parentAt = created.get(ppid);
      const ok = ppid === root ? at < impostorAt : parentAt !== undefined && at >= parentAt;
      if (ok) {
        created.set(pid, at);
        grew = true;
      }
    }
  }
  return [...created.keys()];
}

function watchParentOnWindows(
  childPid: number,
  spawnedAt: number
): ReturnType<typeof spawn> | undefined {
  const script = `
    const { spawnSync } = require("child_process");
    const [parent, root, since] = process.argv.slice(1).map(Number);
    const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
    const watcherStartedAt = Date.now();
    const ownedProcessIds = ${ownedProcessIds.toString()};
    const descendants = () => {
      const ps = "Get-CimInstance Win32_Process | ForEach-Object { '{0} {1} {2}' -f $_.ProcessId, $_.ParentProcessId, ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() }";
      const out = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps], { encoding: "utf8", windowsHide: true, timeout: ${PID_LOOKUP_TIMEOUT_MS} }).stdout || "";
      const rows = out.trim().split(/\\r?\\n/).map((l) => l.trim().split(" ").map(Number)).filter((r) => r.length === 3 && r[2] >= since);
      return ownedProcessIds(rows, root, watcherStartedAt);
    };
    const timer = setInterval(() => {
      if (alive(parent)) {
        if (!alive(root)) process.exit(0);
        return;
      }
      clearInterval(timer);
      for (const pid of descendants()) spawnSync("taskkill", ["/F", "/PID", String(pid)], { stdio: "ignore", windowsHide: true, timeout: ${PID_LOOKUP_TIMEOUT_MS} });
      process.exit(0);
    }, 500);
  `;
  try {
    // Run outside the user's cwd so the watcher never holds that directory open.
    const watcher = spawn(
      process.execPath,
      ["-e", script, String(process.pid), String(childPid), String(spawnedAt)],
      { cwd: path.dirname(process.execPath), detached: true, stdio: "ignore", windowsHide: true }
    );
    watcher.unref();
    return watcher;
  } catch {
    // Best effort; normal shutdown still kills the tree.
    return undefined;
  }
}

/**
 * On Windows, kill `child`'s tree if portless is force-killed before cleanup
 * runs. `spawnedAt` is taken just before spawning `child`. No-op elsewhere.
 * The watcher is only needed if we die without cleanup; it stops on a normal
 * exit.
 */
export function guardWindowsOrphans(child: { pid?: number }, spawnedAt: number): void {
  const watcher = isWindows && child.pid ? watchParentOnWindows(child.pid, spawnedAt) : undefined;
  if (watcher) process.once("exit", () => watcher.kill());
}

/**
 * Kill a child process and its entire process tree. On Unix, when the child
 * was spawned with `detached: true`, it leads its own process group and
 * process.kill(-pid) reaches every descendant. On Windows, taskkill /T walks
 * the tree. Falls back to killing just the child when neither is possible.
 */
export function killTree(
  child: ReturnType<typeof spawn>,
  signal: NodeJS.Signals = "SIGTERM"
): void {
  if (!child.pid) {
    child.kill(signal);
    return;
  }
  if (isWindows) {
    killWindowsTree(child.pid);
    return;
  }
  try {
    process.kill(-child.pid, signal);
    return;
  } catch {
    // Process group may already be gone; fall through
  }
  try {
    child.kill(signal);
  } catch {
    // Already dead
  }
}

// ---------------------------------------------------------------------------
// Port configuration
// ---------------------------------------------------------------------------

/**
 * Return the protocol-standard port for the given scheme.
 * HTTPS -> 443, HTTP -> 80.
 */
export function getProtocolPort(tls: boolean): number {
  return tls ? 443 : 80;
}

/**
 * Return the effective default proxy port. Reads the PORTLESS_PORT env var
 * first, then falls back to the protocol-standard port (443 for HTTPS,
 * 80 for HTTP). When `tls` is undefined the legacy fallback (1355) is used
 * so callers that don't yet know the protocol get backward-compatible behavior.
 */
export function getDefaultPort(tls?: boolean): number {
  const envPort = process.env.PORTLESS_PORT;
  if (envPort) {
    const port = parsePort(envPort);
    if (port !== null) return port;
  }
  return tls === undefined ? FALLBACK_PROXY_PORT : getProtocolPort(tls);
}

/**
 * Lines telling the user to restart a running proxy after the CA was
 * regenerated: the proxy keeps the previous CA and the TLS contexts it already
 * built in memory, so it presents the old chain until it restarts.
 */
export function caRegeneratedRestartHint(port: number, tls: boolean): [string, string] {
  const portFlag = port !== getDefaultPort(tls) ? ` -p ${port}` : "";
  return [
    "The running proxy still serves certificates from the previous CA.",
    `Restart it: portless proxy stop${portFlag} && portless proxy start${portFlag}`,
  ];
}

// ---------------------------------------------------------------------------
// State directory resolution
// ---------------------------------------------------------------------------

/**
 * Determine the state directory for a given proxy port.
 * Always returns USER_STATE_DIR (~/.portless) unless PORTLESS_STATE_DIR is set.
 */
export function resolveStateDir(_port?: number): string {
  if (process.env.PORTLESS_STATE_DIR) return process.env.PORTLESS_STATE_DIR;
  return USER_STATE_DIR;
}

/** Read the proxy port from a given state directory. Returns null if unreadable. */
export function readPortFromDir(dir: string): number | null {
  try {
    const raw = fs.readFileSync(path.join(dir, "proxy.port"), "utf-8").trim();
    const port = parseInt(raw, 10);
    return isNaN(port) ? null : port;
  } catch {
    return null;
  }
}

/** Name of the marker file that indicates the proxy is running with TLS. */
const TLS_MARKER_FILE = "proxy.tls";
const CUSTOM_CERT_MARKER_FILE = "proxy.custom-cert";
const INTERNAL_PAGES_DISABLED_MARKER_FILE = "proxy.internal-pages-disabled";

/** Read the TLS marker from a state directory. */
export function readTlsMarker(dir: string): boolean {
  try {
    return fs.existsSync(path.join(dir, TLS_MARKER_FILE));
  } catch {
    return false;
  }
}

/** Write or remove the TLS marker in the state directory. */
export function writeTlsMarker(dir: string, enabled: boolean): void {
  const markerPath = path.join(dir, TLS_MARKER_FILE);
  if (enabled) {
    fs.writeFileSync(markerPath, "1", { mode: 0o644 });
  } else {
    try {
      fs.unlinkSync(markerPath);
    } catch {
      // Marker may already be absent; non-fatal
    }
  }
}

/** Name of the marker file that remembers unprivileged mode across proxy restarts. */
const UNPRIVILEGED_MARKER_FILE = "proxy.unprivileged";

/** Read the unprivileged-mode marker from a state directory. */
export function readUnprivilegedMarker(dir: string): boolean {
  try {
    return fs.existsSync(path.join(dir, UNPRIVILEGED_MARKER_FILE));
  } catch {
    return false;
  }
}

/** Write or remove the unprivileged-mode marker in the state directory. */
export function writeUnprivilegedMarker(dir: string, enabled: boolean): void {
  const markerPath = path.join(dir, UNPRIVILEGED_MARKER_FILE);
  if (enabled) {
    fs.writeFileSync(markerPath, "1", { mode: 0o644 });
  } else {
    try {
      fs.unlinkSync(markerPath);
    } catch {
      // Marker may already be absent; non-fatal
    }
  }
}

/** Read whether the active HTTPS proxy uses user-provided certificate files. */
export function readCustomCertMarker(dir: string): boolean {
  try {
    return fs.existsSync(path.join(dir, CUSTOM_CERT_MARKER_FILE));
  } catch {
    return false;
  }
}

/** Persist custom certificate state for read-only diagnostics. */
export function writeCustomCertMarker(dir: string, enabled: boolean): void {
  const markerPath = path.join(dir, CUSTOM_CERT_MARKER_FILE);
  if (enabled) {
    fs.writeFileSync(markerPath, "1", { mode: 0o644 });
  } else {
    try {
      fs.unlinkSync(markerPath);
    } catch {
      // Marker may already be absent; non-fatal
    }
  }
}

/** Read whether the active proxy intentionally disables its internal pages. */
export function readInternalPagesDisabledMarker(dir: string): boolean {
  try {
    return fs.existsSync(path.join(dir, INTERNAL_PAGES_DISABLED_MARKER_FILE));
  } catch {
    return false;
  }
}

/** Persist intentionally disabled internal-page state for diagnostics. */
export function writeInternalPagesDisabledMarker(dir: string, disabled: boolean): void {
  const markerPath = path.join(dir, INTERNAL_PAGES_DISABLED_MARKER_FILE);
  if (disabled) {
    fs.writeFileSync(markerPath, "1", { mode: 0o644 });
  } else {
    try {
      fs.unlinkSync(markerPath);
    } catch {
      // Marker may already be absent; non-fatal
    }
  }
}

/**
 * Name of the marker file that remembers LAN mode across proxy restarts.
 * While the proxy is running, the file stores the last known LAN IP.
 */
const LAN_MARKER_FILE = "proxy.lan";

/** Read the LAN marker from a state directory. Returns the last known IP or null. */
export function readLanMarker(dir: string): string | null {
  try {
    const raw = fs.readFileSync(path.join(dir, LAN_MARKER_FILE), "utf-8").trim();
    return raw || null;
  } catch {
    return null;
  }
}

/** Return whether the LAN marker exists, regardless of whether it has an IP. */
export function hasLanMarker(dir: string): boolean {
  try {
    return fs.existsSync(path.join(dir, LAN_MARKER_FILE));
  } catch {
    return false;
  }
}

/** Write or remove the LAN marker in the state directory. */
export function writeLanMarker(dir: string, ip: string | null): void {
  const markerPath = path.join(dir, LAN_MARKER_FILE);
  if (!ip) {
    try {
      fs.unlinkSync(markerPath);
    } catch {
      // Marker may already be absent; non-fatal
    }
  } else {
    fs.writeFileSync(markerPath, ip, { mode: 0o644 });
  }
}

/** Persist LAN mode even when the current network has no usable IP. */
export function writeLanModeMarker(dir: string, enabled: boolean, ip: string | null): void {
  if (!enabled) {
    writeLanMarker(dir, null);
    return;
  }

  fs.writeFileSync(path.join(dir, LAN_MARKER_FILE), ip ?? "", { mode: 0o644 });
}

/** Name of the marker file that indicates wildcard routing is enabled. */
const WILDCARD_MARKER_FILE = "proxy.wildcard";

/** Read whether wildcard routing is enabled in a state directory. */
export function readWildcardMarker(dir: string): boolean {
  try {
    return fs.existsSync(path.join(dir, WILDCARD_MARKER_FILE));
  } catch {
    return false;
  }
}

/** Write or remove the wildcard routing marker in the state directory. */
export function writeWildcardMarker(dir: string, enabled: boolean): void {
  const markerPath = path.join(dir, WILDCARD_MARKER_FILE);
  if (enabled) {
    fs.writeFileSync(markerPath, "1", { mode: 0o644 });
  } else {
    try {
      fs.unlinkSync(markerPath);
    } catch {
      // Marker may already be absent; non-fatal
    }
  }
}

/** Default suffix when PORTLESS_TLD is not set. */
export const DEFAULT_TLD = "localhost";

/** Preferred environment variable for configuring a custom suffix. */
export const SUFFIX_ENV = "PORTLESS_SUFFIX";

/** Backward-compatible environment variable for configuring a custom suffix. */
export const LEGACY_TLD_ENV = "PORTLESS_TLD";

/** Public suffixes that work but have known pitfalls worth warning about. */
export const RISKY_TLDS = new Map<string, string>([
  ["local", "conflicts with mDNS/Bonjour on macOS"],
  ["dev", "Google-owned; browsers force HTTPS via preloaded HSTS"],
  ["app", "Google-owned; browsers force HTTPS via preloaded HSTS"],
  ["com", "public TLD; DNS requests will leak to the internet"],
  ["org", "public TLD; DNS requests will leak to the internet"],
  ["net", "public TLD; DNS requests will leak to the internet"],
  ["io", "public TLD; DNS requests will leak to the internet"],
  ["edu", "public TLD; DNS requests will leak to the internet"],
  ["gov", "public TLD; DNS requests will leak to the internet"],
  ["mil", "public TLD; DNS requests will leak to the internet"],
  ["int", "public TLD; DNS requests will leak to the internet"],
]);

/**
 * Risky TLDs whose failure mode applies to the whole suffix tree, so
 * multi-segment TLDs under them inherit the risk: mDNS claims all of
 * `*.local`, and the `.dev`/`.app` HSTS preload entries carry
 * includeSubDomains. Ownership-class entries (com, org, ...) only matter
 * for a bare TLD — a multi-segment TLD under a domain the user owns is
 * the recommended setup, not a pitfall.
 */
const SUFFIX_RISKY_TLDS = new Set(["local", "dev", "app"]);

/**
 * Look up the risky-TLD warning for a configured TLD. Matches exact entries
 * ("dev"), plus multi-segment TLDs whose suffix carries a tree-wide risk
 * ("example.dev" inherits the HSTS preload).
 */
export function getRiskyTldReason(tld: string): string | undefined {
  const exact = RISKY_TLDS.get(tld);
  if (exact) return exact;
  for (const risky of SUFFIX_RISKY_TLDS) {
    if (tld.endsWith(`.${risky}`)) return RISKY_TLDS.get(risky);
  }
  return undefined;
}

/**
 * Validate a TLD string. Returns an error message if invalid, or null if OK.
 * Does not check for risky TLDs (those produce warnings, not errors).
 */
export function validateTld(tld: string): string | null {
  if (!tld) return "TLD cannot be empty";
  if (tld.length > 253) {
    return `Invalid TLD "${tld}": exceeds 253-character DNS limit`;
  }

  const labelRe = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/;
  const labels = tld.split(".");
  for (const label of labels) {
    if (!label) {
      return `Invalid TLD "${tld}": labels cannot be empty`;
    }
    if (label.length > 63) {
      return `Invalid TLD "${tld}": label "${label}" exceeds 63-character DNS limit`;
    }
    if (!labelRe.test(label)) {
      return `Invalid TLD "${tld}": labels must contain only lowercase letters, digits, and interior hyphens`;
    }
  }

  return null;
}

/** Name of the file that stores the proxy's active TLD. */
const TLD_FILE = "proxy.tld";
const TLDS_FILE = "proxy.tlds";

/** Parse a comma-separated suffix list and remove duplicates in order. */
export function parseTldList(value: string, source = "TLD"): string[] {
  const trimmed = value.trim();
  if (!trimmed) return [];

  const tlds: string[] = [];
  const seen = new Set<string>();
  for (const rawPart of trimmed.split(",")) {
    const tld = rawPart.trim().toLowerCase();
    const err = validateTld(tld);
    if (err) throw new Error(source === "TLD" ? err : `${source}: ${err}`);
    if (!seen.has(tld)) {
      seen.add(tld);
      tlds.push(tld);
    }
  }
  return tlds;
}

function readLegacyTldFromDir(dir: string): string {
  try {
    const raw = fs.readFileSync(path.join(dir, TLD_FILE), "utf-8").trim();
    if (!raw) return DEFAULT_TLD;

    const error = validateTld(raw);
    if (error) {
      console.warn(`Warning: ignoring invalid TLD entry in ${TLD_FILE}: ${error}`);
      return DEFAULT_TLD;
    }

    return raw;
  } catch {
    return DEFAULT_TLD;
  }
}

/** Read all persisted suffixes, falling back to the compatibility marker. */
export function readTldsFromDir(dir: string): string[] {
  try {
    const raw = fs.readFileSync(path.join(dir, TLDS_FILE), "utf-8").trim();
    const parsed = raw.startsWith("[")
      ? JSON.parse(raw)
      : raw
          .split(/\r?\n/)
          .flatMap((line) => line.split(","))
          .map((line) => line.trim())
          .filter(Boolean);
    if (!Array.isArray(parsed)) return [readLegacyTldFromDir(dir)];

    const tlds: string[] = [];
    const seen = new Set<string>();
    for (const value of parsed) {
      if (typeof value !== "string") continue;
      try {
        for (const tld of parseTldList(value)) {
          if (!seen.has(tld)) {
            seen.add(tld);
            tlds.push(tld);
          }
        }
      } catch (err) {
        console.warn(
          `Warning: ignoring invalid TLD entry in ${TLDS_FILE}: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }
    return tlds.length > 0 ? tlds : [DEFAULT_TLD];
  } catch {
    return [readLegacyTldFromDir(dir)];
  }
}

/** Read the primary persisted suffix. */
export function readTldFromDir(dir: string): string {
  return readTldsFromDir(dir)[0] ?? DEFAULT_TLD;
}

/** Persist all suffixes and retain proxy.tld as the primary compatibility marker. */
export function writeTldsFile(dir: string, tlds: readonly string[]): void {
  const uniqueTlds = [...new Set(tlds.length > 0 ? tlds : [DEFAULT_TLD])];
  const tldsPath = path.join(dir, TLDS_FILE);
  const tldPath = path.join(dir, TLD_FILE);
  if (uniqueTlds.length === 1 && uniqueTlds[0] === DEFAULT_TLD) {
    try {
      fs.unlinkSync(tldsPath);
    } catch {
      // File may already be absent; non-fatal
    }
    try {
      fs.unlinkSync(tldPath);
    } catch {
      // File may already be absent; non-fatal
    }
  } else {
    fs.writeFileSync(tldsPath, `${uniqueTlds.join("\n")}\n`, { mode: 0o644 });
    fs.writeFileSync(tldPath, uniqueTlds[0] ?? DEFAULT_TLD, { mode: 0o644 });
  }
}

/** Write or remove a single suffix through the compatibility API. */
export function writeTldFile(dir: string, tld: string): void {
  writeTldsFile(dir, [tld]);
}

export function getConfiguredTldEnv(): {
  value: string;
  source: typeof SUFFIX_ENV | typeof LEGACY_TLD_ENV;
} | null {
  const preferred = process.env[SUFFIX_ENV]?.trim().toLowerCase();
  if (preferred) {
    return { value: preferred, source: SUFFIX_ENV };
  }

  const legacy = process.env[LEGACY_TLD_ENV]?.trim().toLowerCase();
  if (legacy) {
    return { value: legacy, source: LEGACY_TLD_ENV };
  }

  return null;
}

export function hasConfiguredTldEnv(): boolean {
  return getConfiguredTldEnv() !== null;
}

/**
 * Return the effective suffix. Reads PORTLESS_SUFFIX first, then
 * PORTLESS_TLD for backward compatibility, falling back to DEFAULT_TLD
 * ("localhost"). Throws on invalid values.
 */
export function getDefaultTld(): string {
  return getDefaultTlds()[0] ?? DEFAULT_TLD;
}

/** Return the effective suffix list using fork precedence and validation. */
export function getDefaultTlds(): string[] {
  const configured = getConfiguredTldEnv();
  if (!configured) return [DEFAULT_TLD];
  const tlds = parseTldList(configured.value, configured.source);
  return tlds.length > 0 ? tlds : [DEFAULT_TLD];
}

/**
 * @deprecated Use isHttpsEnvDisabled instead. HTTPS is now enabled by default;
 * check whether it is disabled rather than enabled.
 */
export function isHttpsEnvEnabled(): boolean {
  const val = process.env.PORTLESS_HTTPS;
  return val === "1" || val === "true";
}

/**
 * Return whether HTTPS is explicitly disabled via the PORTLESS_HTTPS env var.
 * PORTLESS_HTTPS=0 is the env-var equivalent of --no-tls.
 */
export function isHttpsEnvDisabled(): boolean {
  const val = process.env.PORTLESS_HTTPS;
  return val === "0" || val === "false";
}

/**
 * Return whether wildcard subdomain fallback is requested via the
 * PORTLESS_WILDCARD env var.
 */
export function isWildcardEnvEnabled(): boolean {
  const val = process.env.PORTLESS_WILDCARD;
  return val === "1" || val === "true";
}

/**
 * Return whether LAN mode is requested via the PORTLESS_LAN env var.
 */
export function isLanEnvEnabled(): boolean {
  const val = process.env.PORTLESS_LAN;
  return val === "1" || val === "true";
}

/**
 * Return whether unprivileged mode is requested via the PORTLESS_UNPRIVILEGED
 * env var: bind the wildcard address, accept loopback peers only, never sudo.
 */
export function isUnprivilegedEnvEnabled(): boolean {
  const val = process.env.PORTLESS_UNPRIVILEGED;
  return val === "1" || val === "true";
}

/**
 * Read the last-known proxy configuration from the state directory on disk.
 * Unlike {@link discoverState}, this does not check whether the proxy is
 * actually running. It simply reads whatever state files exist so a
 * subsequent auto-start can reuse the previous settings.
 *
 * Returns null when no prior state is found.
 */
export function readPersistedProxyState(): {
  port: number;
  tls: boolean;
  tld: string;
  tlds: string[];
  lanMode: boolean;
  useWildcard: boolean;
  unprivileged: boolean;
} | null {
  const dir = process.env.PORTLESS_STATE_DIR || USER_STATE_DIR;
  const port = readPortFromDir(dir);
  if (port !== null) {
    const tls = readTlsMarker(dir);
    const tlds = readTldsFromDir(dir);
    const tld = tlds[0] ?? DEFAULT_TLD;
    const useWildcard = readWildcardMarker(dir);
    return {
      port,
      tls,
      tld,
      tlds,
      lanMode: hasLanMarker(dir),
      unprivileged: readUnprivilegedMarker(dir),
      useWildcard,
    };
  }

  return null;
}

export function buildSudoEnvArgs(
  env: NodeJS.ProcessEnv | Record<string, string | undefined>,
  overrides: Record<string, string | undefined> = {}
): string[] {
  const values = new Map<string, string>();

  for (const key of Object.keys(env)) {
    const value = env[key];
    if (key.startsWith("PORTLESS_") && value) {
      values.set(key, value);
    }
  }

  if (env.HOME) {
    values.set("HOME", env.HOME);
  }

  for (const [key, value] of Object.entries(overrides)) {
    if (value) {
      values.set(key, value);
    }
  }

  return [...values.entries()].map(([key, value]) => `${key}=${value}`);
}

export function buildProxyStartConfig(options: {
  useHttps: boolean;
  customCertPath?: string | null;
  customKeyPath?: string | null;
  lanMode: boolean;
  lanIp?: string | null;
  lanIpExplicit?: boolean;
  tld: string;
  tlds?: string[];
  tldsExplicit?: boolean;
  useWildcard?: boolean;
  unprivileged?: boolean;
  foreground?: boolean;
  includePort?: boolean;
  proxyPort?: number;
  skipTrust?: boolean;
  routesCleanupIntervalSeconds?: number;
}): { effectiveTld: string; effectiveTlds: string[]; args: string[] } {
  const requestedTlds = [...new Set(options.tlds?.length ? options.tlds : [options.tld])];
  const effectiveTlds = options.lanMode
    ? options.tldsExplicit
      ? requestedTlds.includes("local")
        ? requestedTlds
        : [...requestedTlds, "local"]
      : ["local"]
    : requestedTlds;
  const effectiveTld = effectiveTlds[0] ?? DEFAULT_TLD;
  const args: string[] = [];

  if (options.foreground) {
    args.push("--foreground");
  }

  if (options.includePort && options.proxyPort !== undefined) {
    args.push("--port", options.proxyPort.toString());
  }

  if (options.useHttps) {
    if (options.customCertPath && options.customKeyPath) {
      args.push("--cert", options.customCertPath, "--key", options.customKeyPath);
    } else {
      args.push("--https");
    }
  } else {
    args.push("--no-tls");
  }

  if (options.lanMode) {
    args.push("--lan");
    if (options.tldsExplicit) {
      for (const tld of effectiveTlds) args.push("--suffix", tld);
    }
    if (options.lanIp) {
      if (options.lanIpExplicit) {
        args.push("--ip", options.lanIp);
      } else {
        args.push(INTERNAL_LAN_IP_FLAG, options.lanIp);
      }
    }
  } else if (options.tldsExplicit || effectiveTlds.length > 1 || effectiveTld !== DEFAULT_TLD) {
    for (const tld of effectiveTlds) args.push("--suffix", tld);
  }

  if (options.useWildcard) {
    args.push("--wildcard");
  }

  if (options.unprivileged) {
    args.push("--unprivileged");
  }

  if (options.skipTrust) {
    args.push("--skip-trust");
  }

  if (options.routesCleanupIntervalSeconds !== undefined) {
    args.push("--routes-cleanup-interval", options.routesCleanupIntervalSeconds.toString());
  }

  return { effectiveTld, effectiveTlds, args };
}

/**
 * True when PORTLESS_STATE_DIR is set but holds no port file. Such an isolated
 * state dir has no proxy yet, so callers must not probe the default port: it
 * would reach whatever proxy listens there (for example a system-wide one).
 */
export function isExplicitStateDirEmpty(): boolean {
  const dir = process.env.PORTLESS_STATE_DIR;
  return !!dir && readPortFromDir(dir) === null;
}

/**
 * Like {@link isProxyRunning}, but for the proxy of the current state dir: an
 * explicit state dir without a port file has no proxy, so this answers false
 * without opening a connection to the default port.
 */
export async function isStateDirProxyRunning(port: number, tls = false): Promise<boolean> {
  if (isExplicitStateDirEmpty()) return false;
  return isProxyRunning(port, tls);
}

/**
 * Discover the active proxy's state directory, port, TLS mode, TLD, LAN mode,
 * and current LAN IP when available.
 * Checks the user-level dir first, then the legacy /tmp/portless dir as a
 * read-only fallback for proxies started with older versions.
 */
export async function discoverState(): Promise<{
  dir: string;
  port: number;
  tls: boolean;
  tld: string;
  tlds: string[];
  lanMode: boolean;
  lanIp: string | null;
}> {
  // Env var override
  if (process.env.PORTLESS_STATE_DIR) {
    const dir = process.env.PORTLESS_STATE_DIR;
    const filePort = readPortFromDir(dir);
    const port = filePort ?? getDefaultPort();
    const lanIp = readLanMarker(dir);
    // Without a port file this state dir has no proxy of its own. Probing the
    // default port would reach whatever proxy listens there, so report it as
    // not running instead.
    if (filePort !== null && ((await isProxyRunning(port)) || (await isPortListening(port)))) {
      const tls = readTlsMarker(dir);
      const tlds = readTldsFromDir(dir);
      const tld = tlds[0] ?? DEFAULT_TLD;
      return { dir, port, tls, tld, tlds, lanMode: hasLanMarker(dir), lanIp };
    }

    return {
      dir,
      port,
      tls: readTlsMarker(dir),
      tld: getConfiguredTldEnv() ? getDefaultTld() : readTldFromDir(dir),
      tlds: getConfiguredTldEnv() ? getDefaultTlds() : readTldsFromDir(dir),
      lanMode: hasLanMarker(dir),
      lanIp: null,
    };
  }

  // Check user-level state first (~/.portless)
  const userPort = readPortFromDir(USER_STATE_DIR);
  if (userPort !== null) {
    // Always use plain HTTP for the liveness check. The TLS-enabled proxy
    // accepts plain HTTP via byte-peeking, so this works for both modes and
    // avoids TLS handshake timeouts that can cause false negatives.
    if (await isProxyRunning(userPort)) {
      const tls = readTlsMarker(USER_STATE_DIR);
      const tlds = readTldsFromDir(USER_STATE_DIR);
      const tld = tlds[0] ?? DEFAULT_TLD;
      const lanIp = readLanMarker(USER_STATE_DIR);
      return {
        dir: USER_STATE_DIR,
        port: userPort,
        tls,
        tld,
        tlds,
        lanMode: hasLanMarker(USER_STATE_DIR),
        lanIp,
      };
    }
  }

  // Check legacy system-level state (/tmp/portless) for proxies started with
  // older versions. Read-only: no root operations are performed on this path.
  const legacyPort = readPortFromDir(LEGACY_SYSTEM_STATE_DIR);
  if (legacyPort !== null) {
    if (await isProxyRunning(legacyPort)) {
      const tls = readTlsMarker(LEGACY_SYSTEM_STATE_DIR);
      const tlds = readTldsFromDir(LEGACY_SYSTEM_STATE_DIR);
      const tld = tlds[0] ?? DEFAULT_TLD;
      const lanIp = readLanMarker(LEGACY_SYSTEM_STATE_DIR);
      return {
        dir: LEGACY_SYSTEM_STATE_DIR,
        port: legacyPort,
        tls,
        tld,
        tlds,
        lanMode: hasLanMarker(LEGACY_SYSTEM_STATE_DIR),
        lanIp,
      };
    }
  }

  // State files didn't help. Probe well-known ports as a last resort.
  // Standard ports first (443, 80) since those are the new defaults, then the
  // legacy fallback port, then any PORTLESS_PORT override.
  const configuredPort = getDefaultPort();
  const probePorts = new Set([443, 80, FALLBACK_PROXY_PORT, configuredPort]);
  for (const port of probePorts) {
    if (await isProxyRunning(port)) {
      const dir = resolveStateDir(port);
      const markerTls = readTlsMarker(dir);
      // When the marker is missing, infer TLS from the port:
      // 443 is always HTTPS, 80 is always HTTP.
      const tls = markerTls || port === getProtocolPort(true);
      const tlds = readTldsFromDir(dir);
      const tld = tlds[0] ?? DEFAULT_TLD;
      const lanIp = readLanMarker(dir);
      return { dir, port, tls, tld, tlds, lanMode: hasLanMarker(dir), lanIp };
    }
  }

  const dir = resolveStateDir(configuredPort);
  return {
    dir,
    port: configuredPort,
    tls: readTlsMarker(dir),
    tld: readTldFromDir(dir),
    tlds: readTldsFromDir(dir),
    lanMode: hasLanMarker(dir),
    lanIp: null,
  };
}

/** Read the proxy pid from a given state directory. Returns null if unreadable. */
export function readPidFromDir(dir: string): number | null {
  try {
    const raw = fs.readFileSync(path.join(dir, "proxy.pid"), "utf-8").trim();
    const pid = parseInt(raw, 10);
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

/**
 * Proxy state printed by `portless proxy status --json`. The first eight keys
 * match upstream portless so launchers stay portable; `wildcard` and `lanIp`
 * are fork additions. Every key is always present; all but `running` and
 * `stateDir` are null while the proxy is not running.
 */
export interface ProxyStatus {
  running: boolean;
  /** Process id of the running proxy, or null when it cannot be read. */
  pid: number | null;
  port: number | null;
  tls: boolean | null;
  /** Suffix list the proxy serves (the fork's multi-suffix list). */
  tlds: string[] | null;
  /** Whether the proxy is in LAN mode (mDNS, `.local`). */
  lan: boolean | null;
  /** Whether the proxy was started with `--unprivileged`. */
  unprivileged: boolean | null;
  stateDir: string;
  /** Whether unregistered subdomains fall back to their parent route. */
  wildcard: boolean | null;
  /** LAN IP recorded for LAN mode, or null outside LAN mode or when unknown. */
  lanIp: string | null;
}

/**
 * Describe the proxy `portless` would talk to. Read-only: it probes the port
 * and reads the state markers, and never starts, stops, or elevates anything.
 */
export async function getProxyStatus(): Promise<ProxyStatus> {
  const state = await discoverState();
  if (!(await isProxyRunning(state.port))) {
    return {
      running: false,
      pid: null,
      port: null,
      tls: null,
      tlds: null,
      lan: null,
      unprivileged: null,
      stateDir: state.dir,
      wildcard: null,
      lanIp: null,
    };
  }
  const pid = readPidFromDir(state.dir);
  return {
    running: true,
    pid: pid !== null && isProcessAlive(pid) ? pid : null,
    port: state.port,
    tls: state.tls,
    tlds: state.tlds,
    lan: state.lanMode,
    unprivileged: readUnprivilegedMarker(state.dir),
    stateDir: state.dir,
    wildcard: readWildcardMarker(state.dir),
    lanIp: state.lanMode ? state.lanIp : null,
  };
}

// ---------------------------------------------------------------------------
// Port utilities
// ---------------------------------------------------------------------------

/**
 * Addresses an app port must be free on. A bind on one address does not see a
 * listener on another (on macOS a hostless bind succeeds while 127.0.0.1 or
 * 0.0.0.0 holds the port), and the proxy dials apps on both loopbacks.
 */
const APP_PORT_PROBE_HOSTS = ["127.0.0.1", "::1", "0.0.0.0", "::"];

/** How an app port is picked and from where, resolved from config and environment. */
export interface AppPortAllocation {
  strategy: AppPortStrategy;
  range: [number, number];
}

export const DEFAULT_APP_PORT_RANGE: readonly [number, number] = [MIN_APP_PORT, MAX_APP_PORT];

/** Parse `PORTLESS_APP_PORT_STRATEGY`. */
export function parseAppPortStrategy(
  value: string,
  source = "PORTLESS_APP_PORT_STRATEGY"
): AppPortStrategy {
  const normalized = value.trim().toLowerCase();
  if ((APP_PORT_STRATEGIES as readonly string[]).includes(normalized)) {
    return normalized as AppPortStrategy;
  }
  throw new Error(
    `Invalid ${source}="${value}". Must be one of: ${APP_PORT_STRATEGIES.join(", ")}.`
  );
}

/** Parse `PORTLESS_APP_PORT_RANGE`, written as `min-max` (e.g. `4200-4999`). */
export function parseAppPortRange(
  value: string,
  source = "PORTLESS_APP_PORT_RANGE"
): [number, number] {
  const match = value.trim().match(/^(\d+)-(\d+)$/);
  const min = match ? Number(match[1]) : NaN;
  const max = match ? Number(match[2]) : NaN;
  const isPort = (port: number) => Number.isInteger(port) && port >= 1 && port <= 65535;
  if (!match || !isPort(min) || !isPort(max) || min > max) {
    throw new Error(
      `Invalid ${source}="${value}". Must be min-max with ports between 1 and 65535, e.g. 4200-4999.`
    );
  }
  if (min < MIN_ASSIGNABLE_APP_PORT) {
    throw new Error(
      `Invalid ${source}="${value}". The range must start at ${MIN_ASSIGNABLE_APP_PORT} or higher, because apps cannot bind lower ports without privileges.`
    );
  }
  return [min, max];
}

/**
 * Resolve how to pick an app port: the environment beats the config, which
 * beats the defaults. A fixed `appPort` (flag, `PORTLESS_APP_PORT` or config)
 * is handled by the callers and wins over any strategy, since a fixed port
 * needs no picking.
 */
export function resolveAppPortAllocation(
  config: Pick<AppConfig, "appPortStrategy" | "appPortRange"> | null | undefined,
  env: NodeJS.ProcessEnv = process.env
): AppPortAllocation {
  const envStrategy = env.PORTLESS_APP_PORT_STRATEGY?.trim();
  const envRange = env.PORTLESS_APP_PORT_RANGE?.trim();
  return {
    strategy: envStrategy
      ? parseAppPortStrategy(envStrategy)
      : (config?.appPortStrategy ?? "random"),
    range: envRange
      ? parseAppPortRange(envRange)
      : (config?.appPortRange ?? [DEFAULT_APP_PORT_RANGE[0], DEFAULT_APP_PORT_RANGE[1]]),
  };
}

/**
 * Key that makes a `stable` port repeatable: the app name (worktree prefix
 * included, TLD excluded) plus its route path prefix when it has one, so
 * path-routed apps on one hostname start their scan at different offsets.
 */
export function appPortKey(name: string, pathPrefix?: string): string {
  const normalized = normalizePathPrefix(pathPrefix);
  return normalized === "/" ? name : `${name}${normalized}`;
}

/** FNV-1a over the key, so `stable` picks the same offset on every machine. */
function hashKey(key: string): number {
  let hash = 0x811c9dc5;
  for (const char of key) {
    hash ^= char.codePointAt(0)!;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash;
}

/**
 * Find a free port in the given range (default 4000-4999).
 *
 * `random` tries random ports first for speed, then falls back to a scan.
 * `sequential` scans from the bottom, so the first app gets the bottom port.
 * `stable` starts at an offset derived from `key` and scans forward with
 * wraparound, so one app keeps its port across restarts while different apps
 * spread across the range.
 *
 * `exclude` holds ports other routes already own. Their apps may not have
 * bound yet, and a bottom-first strategy would otherwise hand the same port to
 * two apps started together.
 *
 * Note: There is an inherent TOCTOU race between verifying a port is free
 * and the child process actually binding to it. The random-first strategy
 * minimizes the window.
 */
export async function findFreePort(
  minPort = MIN_APP_PORT,
  maxPort = MAX_APP_PORT,
  options: { strategy?: AppPortStrategy; key?: string; exclude?: ReadonlySet<number> } = {}
): Promise<number> {
  if (minPort > maxPort) {
    throw new Error(`minPort (${minPort}) must be <= maxPort (${maxPort})`);
  }
  const { strategy = "random", key = "", exclude = new Set<number>() } = options;
  const skip = (port: number) => BLOCKED_PORTS.has(port) || exclude.has(port);

  const isFreeOn = (port: number, host: string): Promise<boolean> => {
    return new Promise((resolve) => {
      const server = net.createServer();
      server.once("error", (err: NodeJS.ErrnoException) => {
        resolve(err.code === "EADDRNOTAVAIL" || err.code === "EAFNOSUPPORT");
      });
      server.listen(port, host, () => {
        server.close(() => resolve(true));
      });
    });
  };

  // Probe sequentially: a dual-stack `::` bind collides with a concurrent `0.0.0.0` one.
  const tryPort = async (port: number): Promise<boolean> => {
    for (const host of APP_PORT_PROBE_HOSTS) {
      if (!(await isFreeOn(port, host))) return false;
    }
    return true;
  };

  const size = maxPort - minPort + 1;

  if (strategy === "random") {
    for (let i = 0; i < RANDOM_PORT_ATTEMPTS; i++) {
      const port = minPort + Math.floor(Math.random() * size);
      if (!skip(port) && (await tryPort(port))) {
        return port;
      }
    }
  }

  // Scan the whole range once. Sequential and the random fallback start at the
  // bottom; stable starts at the key's offset and wraps around.
  const start = strategy === "stable" ? hashKey(key) % size : 0;
  for (let i = 0; i < size; i++) {
    const port = minPort + ((start + i) % size);
    if (!skip(port) && (await tryPort(port))) {
      return port;
    }
  }

  throw new Error(`No free port found in range ${minPort}-${maxPort}`);
}

/**
 * Check if a portless proxy is listening on the given port at 127.0.0.1.
 * Makes an HTTP(S) request and verifies the X-Portless response header to
 * distinguish the portless proxy from unrelated services. When available,
 * verifies the listener-port header to avoid false positives from pf/NAT
 * redirects.
 *
 * When `tls` is true, uses HTTPS with certificate verification disabled
 * (the proxy may use a self-signed or locally-trusted CA cert).
 */
export function isProxyRunning(port: number, tls = false): Promise<boolean> {
  return new Promise((resolve) => {
    const requestFn = tls ? https.request : http.request;
    const req = requestFn(
      {
        hostname: "127.0.0.1",
        port,
        path: "/",
        method: "HEAD",
        timeout: SOCKET_TIMEOUT_MS,
        ...(tls ? { rejectUnauthorized: false } : {}),
      },
      (res) => {
        res.resume();
        if (res.headers[PORTLESS_HEADER.toLowerCase()] !== "1") {
          resolve(false);
          return;
        }

        const reportedPort = res.headers[PORTLESS_LISTENER_PORT_HEADER.toLowerCase()];
        if (typeof reportedPort === "string") {
          resolve(parseInt(reportedPort, 10) === port);
          return;
        }
        if (Array.isArray(reportedPort) && reportedPort.length > 0) {
          resolve(parseInt(reportedPort[0], 10) === port);
          return;
        }

        // Older proxies do not report their listener port.
        resolve(true);
      }
    );
    req.on("error", () => resolve(false));
    req.on("timeout", () => {
      req.destroy();
      resolve(false);
    });
    req.end();
  });
}

/** Display text shared by every post-registration resolution warning. */
export function hostsUnresolvedMessage(hostnames: string[]): string {
  return `${hostnames.join(", ")} will not resolve. Run: portless hosts sync`;
}

const HOSTS_SYNC_TRIGGER_TIMEOUT_MS = 500;

export type HostsSyncTrigger = "acted" | "absent" | "disabled" | "mute";

function probeHostsSyncAuth(
  port: number,
  tls: boolean,
  token: string | null,
  challenge: string,
  signal: AbortSignal
): Promise<"available" | "absent" | "mute"> {
  return new Promise((resolve) => {
    const requestFn = tls ? https.request : http.request;
    const req = requestFn(
      {
        hostname: "127.0.0.1",
        port,
        path: "/",
        method: "HEAD",
        headers: { [HOSTS_SYNC_AUTH_CHALLENGE_HEADER]: challenge },
        signal,
        ...(tls ? { rejectUnauthorized: false } : {}),
      },
      (res) => {
        const expectedProof = token ? createHostsSyncProof(token, challenge) : null;
        const suppliedProof = res.headers[HOSTS_SYNC_AUTH_PROOF_HEADER];
        const available =
          res.headers[PORTLESS_HEADER.toLowerCase()] === "1" &&
          typeof suppliedProof === "string" &&
          expectedProof !== null &&
          isValidHostsSyncToken(suppliedProof) &&
          crypto.timingSafeEqual(Buffer.from(suppliedProof), Buffer.from(expectedProof));
        res.resume();
        res.on("end", () => resolve(available ? "available" : "mute"));
        res.on("error", () => resolve("mute"));
      }
    );
    req.on("error", (err: NodeJS.ErrnoException) => {
      resolve(err.code === "ECONNREFUSED" || err.code === "ENOTFOUND" ? "absent" : "mute");
    });
    req.end();
  });
}

export async function triggerHostsSync(
  port: number,
  tls = false,
  stateDir = resolveStateDir(port)
): Promise<HostsSyncTrigger> {
  const signal = AbortSignal.timeout(HOSTS_SYNC_TRIGGER_TIMEOUT_MS);
  const token = readHostsSyncToken(stateDir);
  const challenge = generateHostsSyncChallenge();
  const capability = await probeHostsSyncAuth(port, tls, token, challenge, signal);
  if (capability !== "available") return capability;
  if (!token) return Promise.resolve("mute");
  return new Promise((resolve) => {
    const requestFn = tls ? https.request : http.request;
    const req = requestFn(
      {
        hostname: "127.0.0.1",
        port,
        path: HOSTS_SYNC_PATH,
        method: "POST",
        headers: { [HOSTS_SYNC_AUTH_HEADER]: token },
        signal,
        ...(tls ? { rejectUnauthorized: false } : {}),
      },
      (res) => {
        const result =
          res.statusCode === 204 ? "acted" : res.statusCode === 409 ? "disabled" : "mute";
        res.resume();
        res.on("end", () => resolve(result));
        res.on("error", () => resolve("mute"));
      }
    );
    req.on("error", (err: NodeJS.ErrnoException) => {
      resolve(err.code === "ECONNREFUSED" || err.code === "ENOTFOUND" ? "absent" : "mute");
    });
    req.end();
  });
}

/**
 * How long to wait for a daemon that cannot be asked to sync (an older proxy
 * without the authenticated endpoint) to publish the managed block through its
 * own routes watcher.
 */
export const HOSTS_SYNC_POLL_CEILING_MS = 3500;
const HOSTS_SYNC_POLL_INTERVAL_MS = 100;

/**
 * Warn if a route hostname will not resolve. Issue #364.
 *
 * Reports resolution, not whether the file was written. `.localhost` resolves
 * without a hosts entry on current macOS and glibc, so a skipped write there is
 * invisible; a custom suffix resolves on neither.
 *
 * Asks the daemon to sync first (the authenticated hosts-sync endpoint). When it
 * answers, the block is already written, so the resolver is checked once. An
 * older daemon that cannot be asked is waited on by reading the hosts file, not
 * by re-querying the resolver, because a negative lookup can be cached and a name
 * that is about to resolve would stay negative.
 */
export async function reportHostsSync(
  hostnames: string[],
  port: number,
  tls: boolean,
  lanMode: boolean,
  onWarn: (message: string) => void,
  trigger: (port: number, tls: boolean) => Promise<HostsSyncTrigger> = triggerHostsSync,
  resolves: (hostname: string) => Promise<boolean> = checkHostResolution,
  ceilingMs = HOSTS_SYNC_POLL_CEILING_MS,
  readManaged: () => string[] = getManagedHostnames,
  sleep: (delayMs: number) => Promise<void> = (delayMs) =>
    new Promise<void>((resolve) => setTimeout(resolve, delayMs))
): Promise<void> {
  const uniqueHostnames = [...new Set(hostnames)];
  const checkedHostnames = lanMode
    ? uniqueHostnames.filter((hostname) => !hostname.endsWith(".local"))
    : uniqueHostnames;

  const unresolved = async () => {
    const checked = await Promise.all(checkedHostnames.map((hostname) => resolves(hostname)));
    return checkedHostnames.filter((_, index) => !checked[index]);
  };
  const warnUnresolved = async () => {
    const missing = await unresolved();
    if (missing.length > 0) onWarn(hostsUnresolvedMessage(missing));
  };

  // A local opt-out must not trigger writes on a daemon running with sync
  // enabled. Give its debounced route watcher one cycle before returning.
  const waitForWatcher = () => sleep(Math.min(200, Math.max(0, ceilingMs)));
  if (!shouldAutoSyncHosts(process.env.PORTLESS_SYNC_HOSTS)) {
    await waitForWatcher();
    await warnUnresolved();
    return;
  }

  // The daemon reloads routes before replying, even for mDNS-only names.
  const found = await trigger(port, tls);
  if (found === "mute") await waitForWatcher();
  if (checkedHostnames.length === 0) return;
  if (found !== "mute") {
    await warnUnresolved();
    return;
  }

  const deadline = Date.now() + Math.max(0, ceilingMs);
  while (true) {
    const managed = new Set(readManaged());
    if (checkedHostnames.every((hostname) => managed.has(hostname))) break;

    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    await sleep(Math.min(HOSTS_SYNC_POLL_INTERVAL_MS, remaining));
  }
  await warnUnresolved();
}

/**
 * Sync the daemon's hosts block and latch only non-empty failures. A successful
 * sync re-arms the warning, while an empty route warm-up cannot spend it.
 */
export function syncHostsWithWarning(
  hostnames: string[],
  alreadyWarned: boolean,
  onWarn: () => void,
  sync: (hostnames: string[]) => boolean = syncHostsFile
): boolean {
  const uniqueHostnames = [...new Set(hostnames)];
  if (sync(uniqueHostnames)) return false;
  if (uniqueHostnames.length === 0) return alreadyWarned;
  if (!alreadyWarned) onWarn();
  return true;
}

/** Check whether any process is listening on the given port on loopback. */
export function isPortListening(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.createConnection({ ...LOOPBACK_DIAL_OPTIONS, port });
    let settled = false;

    const finish = (result: boolean) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(result);
    };

    socket.setTimeout(SOCKET_TIMEOUT_MS);
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
    socket.once("timeout", () => finish(false));
  });
}

// ---------------------------------------------------------------------------
// Process utilities
// ---------------------------------------------------------------------------

/**
 * Parse the PID of a process listening on a given port from netstat output.
 * Exported for testing.
 */
export function parsePidFromNetstat(output: string, port: number): number | null {
  for (const line of output.split(/\r?\n/)) {
    if (!line.includes("LISTENING")) continue;
    const parts = line.trim().split(/\s+/);
    // Format: TCP  0.0.0.0:PORT  0.0.0.0:0  LISTENING  PID
    if (parts.length < 5) continue;
    const localAddr = parts[1];
    const lastColon = localAddr.lastIndexOf(":");
    if (lastColon === -1) continue;
    const addrPort = parseInt(localAddr.substring(lastColon + 1), 10);
    if (addrPort === port) {
      const pid = parseInt(parts[parts.length - 1], 10);
      if (!isNaN(pid) && pid > 0) return pid;
    }
  }
  return null;
}

/**
 * PIDs holding a listening TCP socket on `port`, read from /proc. Like lsof
 * without root, it sees only processes whose file descriptors are readable.
 */
function findPidsOnPortFromProc(port: number): number[] {
  const sockets = new Set<string>();
  for (const table of ["/proc/net/tcp", "/proc/net/tcp6"]) {
    if (!fs.existsSync(table)) continue;
    for (const line of fs.readFileSync(table, "utf-8").split("\n").slice(1)) {
      const fields = line.trim().split(/\s+/);
      if (fields[3] === "0A" && fields[9] && parseInt(fields[1].split(":")[1], 16) === port) {
        sockets.add(`socket:[${fields[9]}]`);
      }
    }
  }
  if (sockets.size === 0) return [];
  return fs
    .readdirSync("/proc")
    .filter((entry) => /^\d+$/.test(entry))
    .filter((pid) => {
      let fds: string[];
      try {
        fds = fs.readdirSync(`/proc/${pid}/fd`);
      } catch {
        return false;
      }
      return fds.some((fd) => {
        try {
          return sockets.has(fs.readlinkSync(`/proc/${pid}/fd/${fd}`));
        } catch {
          return false;
        }
      });
    })
    .map(Number);
}

/**
 * Find all PIDs listening on the given TCP port.
 * Uses lsof on macOS/Linux and netstat on Windows.
 */
export function findPidsOnPort(port: number): number[] {
  try {
    if (isWindows) {
      const output = execSync("netstat -ano -p tcp", {
        encoding: "utf-8",
        timeout: PID_LOOKUP_TIMEOUT_MS,
        windowsHide: true,
      });
      const pid = parsePidFromNetstat(output, port);
      return pid === null ? [] : [pid];
    }

    const output = execFileSync("lsof", ["-ti", `tcp:${port}`, "-sTCP:LISTEN"], {
      stdio: ["ignore", "pipe", "ignore"],
      encoding: "utf-8",
      timeout: PID_LOOKUP_TIMEOUT_MS,
    });
    return output
      .trim()
      .split("\n")
      .map((s) => parseInt(s, 10))
      .filter((n) => !isNaN(n) && n > 0);
  } catch (error) {
    if (process.platform === "linux" && (error as NodeJS.ErrnoException).code === "ENOENT") {
      try {
        return findPidsOnPortFromProc(port);
      } catch {
        // Procfs can be absent or restricted in containers.
      }
    }
    return [];
  }
}

/** Whether any process of a process group is alive (EPERM counts as alive). */
function isProcessGroupAlive(groupId: number): boolean {
  try {
    process.kill(-groupId, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Find the listener a command left on `port` after its launcher exited, for
 * commands that self-daemonize (print an address and exit while the server
 * keeps running). Listeners in `excludePids` held the port before the command
 * ran, so they are not its daemon. The wait lasts up to `timeoutMs` while
 * processes from the launcher's process group are alive, or after a clean
 * exit, since a detached daemon leaves the group and may bind later. A failed
 * foreground exit with an empty group returns at once. Windows has no process
 * group to watch, so only a clean exit waits there. Read-only: it never
 * signals anything but the group liveness probe (signal 0).
 */
export async function findSelfDaemonizedListener(
  port: number,
  processGroupId: number | undefined,
  timeoutMs: number,
  exitedCleanly: boolean,
  excludePids: readonly number[] = []
): Promise<number | null> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await isPortListening(port)) {
      const pid = findPidsOnPort(port).find((candidate) => !excludePids.includes(candidate));
      if (pid !== undefined) return pid;
    }
    const groupAlive =
      !isWindows && processGroupId !== undefined && isProcessGroupAlive(processGroupId);
    if (!groupAlive && !exitedCleanly) return null;
    if (Date.now() >= deadline) return null;
    await new Promise((resolve) => setTimeout(resolve, COMMAND_SHUTDOWN_POLL_MS));
  }
}

/** Read the executable name of a process. Returns null on Windows or when it cannot be read. */
export function getProcessCommand(pid: number): string | null {
  if (isWindows || !Number.isInteger(pid) || pid <= 0) return null;
  try {
    const output = execFileSync("ps", ["-o", "comm=", "-p", String(pid)], {
      encoding: "utf-8",
      timeout: PID_LOOKUP_TIMEOUT_MS,
    });
    return path.basename(output.trim()) || null;
  } catch {
    return null;
  }
}

/**
 * Try to find the PID of a process listening on the given TCP port.
 * Uses lsof on macOS/Linux and netstat on Windows.
 * Returns null if the PID cannot be determined.
 */
export function findPidOnPort(port: number): number | null {
  return findPidsOnPort(port)[0] ?? null;
}

/**
 * Poll until the proxy is listening or the timeout is reached.
 * Returns true if the proxy became ready, false on timeout.
 */
export async function waitForProxy(
  port: number,
  maxAttempts = WAIT_FOR_PROXY_MAX_ATTEMPTS,
  intervalMs = WAIT_FOR_PROXY_INTERVAL_MS,
  tls = false
): Promise<boolean> {
  for (let i = 0; i < maxAttempts; i++) {
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
    if (await isProxyRunning(port, tls)) {
      return true;
    }
  }
  return false;
}

/** Escape a string for safe inclusion in a single-quoted shell argument. */
function shellEscape(arg: string): string {
  return `'${arg.replace(/'/g, "'\\''")}'`;
}

/**
 * Walk up from `cwd` to the filesystem root, collecting all
 * `node_modules/.bin` directories that exist. Returns them in
 * nearest-first order so the closest binaries take priority.
 */
function collectBinPaths(cwd: string): string[] {
  const dirs: string[] = [];
  let dir = cwd;
  for (;;) {
    const bin = path.join(dir, "node_modules", ".bin");
    if (fs.existsSync(bin)) {
      dirs.push(bin);
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return dirs;
}

/**
 * Build a PATH string with `node_modules/.bin` directories prepended and the
 * running node's directory appended as a fallback. Empty segments are dropped.
 */
export function augmentedPath(env: NodeJS.ProcessEnv | undefined, cwd?: string): string {
  const source = env ?? process.env;
  // On Windows, the PATH variable may be stored as "Path" (case-insensitive in
  // process.env but case-sensitive in plain objects created via spread).
  const base = source.PATH ?? source.Path ?? "";
  const bins = collectBinPaths(cwd ?? process.cwd());
  // node's own directory goes last, on every platform, as a fallback for
  // Windows .cmd wrappers in node_modules/.bin ("node not recognized").
  // Ahead of the caller's PATH it would shadow the node a version manager
  // (asdf, nvm, fnm, mise, nvm-windows, volta) chose.
  const nodeBin = path.dirname(process.execPath);
  return [...bins, base, nodeBin].filter(Boolean).join(path.delimiter);
}

export function resolveWindowsExecutable(cmd: string, pathStr: string): string | null {
  if (path.isAbsolute(cmd) || cmd.includes("\\") || cmd.includes("/")) {
    return fs.existsSync(cmd) ? path.resolve(cmd) : null;
  }

  const pathext = process.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD";
  const exts = pathext
    .split(";")
    .map((ext) => ext.toLowerCase())
    .filter(Boolean);

  for (const dir of pathStr.split(path.delimiter)) {
    if (!dir) continue;

    const literal = path.join(dir, cmd);
    if (fs.existsSync(literal)) return literal;

    for (const ext of exts) {
      const candidate = path.join(dir, cmd + ext);
      if (fs.existsSync(candidate)) return candidate;
    }
  }

  return null;
}

/** cmd.exe metacharacters that require caret-escaping. */
const CMD_META_CHARS = /([()\][%!^"\x60<>&|;, *?])/g;

/**
 * Arguments matching this need no escaping for cmd.exe: non-empty, no
 * whitespace, no quotes, and no cmd metacharacters. `=` is deliberately
 * allowed, because cmd only treats it specially in the command token, not in
 * arguments.
 */
const CMD_SAFE_ARG = /^[^\s()\][%!^"\x60<>&|;,*?]+$/;

/**
 * Quote a string per Windows argv rules in a single linear scan. A quote
 * preceded by N backslashes becomes 2N+1 backslashes plus an escaped quote,
 * and N trailing backslashes, which precede the closing quote we append,
 * become 2N. A regex implementation can backtrack quadratically on long
 * backslash runs, so the scan stays deliberately linear.
 */
function windowsArgvQuote(arg: string): string {
  let out = "";
  let backslashes = 0;
  for (const ch of arg) {
    if (ch === "\\") {
      backslashes++;
      continue;
    }
    if (ch === '"') {
      out += "\\".repeat(2 * backslashes + 1) + '"';
    } else {
      out += "\\".repeat(backslashes) + ch;
    }
    backslashes = 0;
  }
  return '"' + out + "\\".repeat(2 * backslashes) + '"';
}

/**
 * Escape a string so cmd.exe passes it to the child as a single literal
 * argument. Safe arguments stay bare because cmd built-ins print added quotes
 * literally. Other arguments use Windows argv quoting followed by caret
 * escaping of cmd.exe metacharacters, including the quote characters.
 */
export function cmdEscape(arg: string): string {
  if (CMD_SAFE_ARG.test(arg)) return arg;
  return windowsArgvQuote(arg).replace(CMD_META_CHARS, "^$1");
}

/**
 * Escape the command token of a cmd.exe command line. Bare PATH-resolved
 * names stay unquoted so %~dp0 continues to resolve correctly in package
 * manager shims. Resolved paths containing whitespace or other command-token
 * metacharacters use plain quotes. Caret-escaping percent signs is required
 * in both forms because quotes do not suppress %VAR% expansion.
 */
export function cmdEscapeCommand(command: string): string {
  const escapedPercent = command.replace(/%/g, "^%");
  if (/[\s()\][!^"\x60<>&|;,=*?]/.test(command)) {
    return '"' + escapedPercent + '"';
  }
  return escapedPercent;
}

export interface WindowsCommandInvocation {
  command: string;
  args: string[];
  windowsVerbatimArguments?: true;
}

export function resolveWindowsCommandInvocation(
  command: string,
  args: string[],
  pathValue: string
): WindowsCommandInvocation | null {
  const resolved = resolveWindowsExecutable(command, pathValue);
  if (!resolved) return null;

  const ext = path.extname(resolved).toLowerCase();
  if (ext === ".cmd" || ext === ".bat") {
    return {
      command: "cmd.exe",
      args: [
        "/d",
        "/v:off",
        "/s",
        "/c",
        '"' + [cmdEscapeCommand(resolved), ...args.map(cmdEscape)].join(" ") + '"',
      ],
      windowsVerbatimArguments: true,
    };
  }

  return {
    command: resolved,
    args,
  };
}

/**
 * Spawn a command with proper signal forwarding, error handling, and exit
 * code propagation. Prepends node_modules/.bin to PATH so local project
 * binaries are found.
 */
export function spawnCommand(
  commandArgs: string[],
  options?: {
    env?: NodeJS.ProcessEnv;
    onCleanup?: () => void | Promise<void>;
    noStdin?: boolean;
    /**
     * Awaited after the command exits on its own (not after a signal), before
     * cleanup runs and the process exits. Best-effort: failures are ignored.
     */
    onExit?: (childPid: number | undefined, code: number | null) => Promise<void>;
    /** Called with the child's PID, which is also its process group on Unix. */
    onSpawn?: (pid: number) => void;
  }
): void {
  if (commandArgs.length === 0) {
    console.error("spawnCommand called with empty commandArgs");
    process.exit(1);
  }

  const env: Record<string, string | undefined> = {
    ...(options?.env ?? process.env),
    PATH: augmentedPath(options?.env),
  };

  // On Windows, process.env is a case-insensitive Proxy, but spreading it into
  // a plain object creates case-sensitive keys. The path variable may exist as
  // "Path" (Windows convention) alongside the "PATH" we just set above. cmd.exe
  // may read the wrong key, causing tools like bun to be missing from the child
  // process PATH. Delete any residual casing variants so only our "PATH" remains.
  if (isWindows) {
    for (const key of Object.keys(env)) {
      if (key !== "PATH" && key.toUpperCase() === "PATH") {
        delete env[key];
      }
    }
  }

  const spawnedAt = Date.now();

  // On Unix, spawn detached so the child gets its own process group. This
  // lets us kill the entire tree (shell + grandchild dev server) with a
  // single process.kill(-pid, signal) instead of only the immediate child.
  const stdio: ["ignore" | "inherit", "inherit", "inherit"] = [
    options?.noStdin ? "ignore" : "inherit",
    "inherit",
    "inherit",
  ];
  let child: ReturnType<typeof spawn>;
  if (isWindows) {
    const resolved = resolveWindowsExecutable(commandArgs[0]!, env.PATH ?? "");
    if (resolved === null) {
      console.error(`Failed to run command: "${commandArgs[0]}" not found in PATH`);
      console.error(`Is "${commandArgs[0]}" installed and in your PATH?`);
      void Promise.resolve(options?.onCleanup?.()).finally(() => process.exit(1));
      return;
    }

    const ext = path.extname(resolved).toLowerCase();
    if (ext === ".cmd" || ext === ".bat") {
      const cmdline =
        '"' + [cmdEscapeCommand(resolved), ...commandArgs.slice(1).map(cmdEscape)].join(" ") + '"';
      child = spawn("cmd.exe", ["/d", "/v:off", "/s", "/c", cmdline], {
        stdio,
        env,
        windowsVerbatimArguments: true,
      });
    } else {
      child = spawn(resolved, commandArgs.slice(1), {
        stdio,
        env,
      });
    }
  } else {
    child = spawn("/bin/sh", ["-c", commandArgs.map(shellEscape).join(" ")], {
      stdio,
      env,
      detached: true,
    });
  }

  guardWindowsOrphans(child, spawnedAt);
  if (!isWindows && child.pid) options?.onSpawn?.(child.pid);

  let exiting = false;
  let shutdownSignal: NodeJS.Signals | undefined;
  let childExited = false;
  const trackedProcesses = new Map<number, TrackedProcess>();
  let graceTimer: NodeJS.Timeout | undefined;
  let forceTimer: NodeJS.Timeout | undefined;
  let shutdownPoll: NodeJS.Timeout | undefined;

  const cleanup = () => {
    if (graceTimer) clearTimeout(graceTimer);
    if (forceTimer) clearTimeout(forceTimer);
    if (shutdownPoll) clearInterval(shutdownPoll);
  };

  function awaitCleanup(code: number) {
    // Keep signal handlers installed until the owned routes and providers are released.
    const timeout = setTimeout(() => process.exit(code), COMMAND_SHUTDOWN_FORCE_MS);
    Promise.resolve()
      .then(() => options?.onCleanup?.())
      .catch((error: unknown) => {
        console.warn("Cleanup failed:", error);
      })
      .finally(() => {
        clearTimeout(timeout);
        process.removeListener("SIGHUP", onSigHup);
        process.removeListener("SIGINT", onSigInt);
        process.removeListener("SIGTERM", onSigTerm);
        process.exit(code);
      });
  }

  const finish = (code: number) => {
    if (exiting) return;
    exiting = true;
    cleanup();
    awaitCleanup(code);
  };

  const finishShutdownIfComplete = () => {
    if (!shutdownSignal || !childExited || hasRunningProcesses(trackedProcesses)) return;
    finish(128 + (SIGNAL_CODES[shutdownSignal] || 15));
  };

  const handleSignal = (signal: NodeJS.Signals) => {
    if (exiting) return;
    if (shutdownSignal) {
      if (child.pid) trackProcessTree(child.pid, trackedProcesses);
      signalTrackedProcesses(trackedProcesses, signal);
      return;
    }
    shutdownSignal = signal;
    if (child.pid) trackProcessTree(child.pid, trackedProcesses);
    killTree(child, signal);

    graceTimer = setTimeout(() => {
      if (child.pid) trackProcessTree(child.pid, trackedProcesses);
      signalTrackedProcesses(trackedProcesses, "SIGTERM");
    }, COMMAND_SHUTDOWN_GRACE_MS);

    forceTimer = setTimeout(() => {
      if (child.pid) trackProcessTree(child.pid, trackedProcesses);
      signalTrackedProcesses(trackedProcesses, "SIGKILL");
    }, COMMAND_SHUTDOWN_FORCE_MS);

    shutdownPoll = setInterval(finishShutdownIfComplete, COMMAND_SHUTDOWN_POLL_MS);
  };

  const onSigHup = () => handleSignal("SIGHUP");
  const onSigInt = () => handleSignal("SIGINT");
  const onSigTerm = () => handleSignal("SIGTERM");

  process.on("SIGHUP", onSigHup);
  process.on("SIGINT", onSigInt);
  process.on("SIGTERM", onSigTerm);

  child.on("error", (err) => {
    if (exiting) return;
    childExited = true;
    if (shutdownSignal) return finishShutdownIfComplete();
    console.error(`Failed to run command: ${err.message}`);
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      console.error(`Is "${commandArgs[0]}" installed and in your PATH?`);
    }
    finish(1);
  });

  child.on("exit", (code, signal) => {
    if (exiting) return;
    childExited = true;
    if (shutdownSignal) {
      finishShutdownIfComplete();
      return;
    }
    if (signal) {
      finish(128 + (SIGNAL_CODES[signal] || 15));
      return;
    }
    const onExit = options?.onExit;
    if (!onExit) {
      finish(code ?? 1);
      return;
    }
    onExit(child.pid, code)
      .catch(() => {
        // Exit hooks are best-effort.
      })
      .finally(() =>
        finish(shutdownSignal ? 128 + (SIGNAL_CODES[shutdownSignal] || 15) : (code ?? 1))
      );
  });
}

// ---------------------------------------------------------------------------
// Framework-aware flag injection
// ---------------------------------------------------------------------------

/**
 * Frameworks that ignore the `PORT` env var. `serverSubcommands` lists the
 * subcommands that accept the injected flags, while `defaultIsServer` marks a
 * bare invocation that starts a server. Unknown commands are left untouched
 * because framework CLIs commonly reject server flags on build and inspection
 * commands.
 */
type FrameworkSpec = {
  strictPort: boolean;
  hostFlag?: string;
  serverSubcommands: string[];
  nonServerSubcommands?: string[];
  defaultIsServer: boolean;
  positionalRootIsServer?: boolean;
  valueFlags?: string[];
};

const FRAMEWORKS_NEEDING_PORT: Record<string, FrameworkSpec> = {
  vite: {
    strictPort: true,
    serverSubcommands: ["dev", "serve", "preview"],
    nonServerSubcommands: ["build", "optimize"],
    defaultIsServer: true,
    positionalRootIsServer: true,
    valueFlags: [
      "--assetsDir",
      "--assetsInlineLimit",
      "--base",
      "--configLoader",
      "--host",
      "--manifest",
      "--minify",
      "--open",
      "--outDir",
      "--port",
      "--sourcemap",
      "--ssr",
      "--ssrManifest",
      "--target",
      "-c",
      "--config",
      "-d",
      "--debug",
      "-f",
      "--filter",
      "-l",
      "--logLevel",
      "-m",
      "--mode",
    ],
  },
  vp: { strictPort: true, serverSubcommands: ["dev"], defaultIsServer: false },
  vitepress: {
    strictPort: true,
    serverSubcommands: ["dev", "serve", "preview"],
    nonServerSubcommands: ["build", "init"],
    defaultIsServer: true,
  },
  "react-router": { strictPort: true, serverSubcommands: ["dev"], defaultIsServer: false },
  rsbuild: {
    strictPort: false,
    serverSubcommands: ["dev", "preview"],
    defaultIsServer: true,
    valueFlags: [
      "--base",
      "--config-loader",
      "--dist-path",
      "--env-dir",
      "--env-mode",
      "--environment",
      "--host",
      "--log-level",
      "--output",
      "--port",
      "-c",
      "--config",
      "-m",
      "--mode",
      "-o",
      "--open",
      "-r",
      "--root",
    ],
  },
  astro: {
    strictPort: false,
    serverSubcommands: ["dev", "preview"],
    defaultIsServer: false,
    valueFlags: [
      "--base",
      "--config",
      "--host",
      "--mode",
      "--open",
      "--outDir",
      "--port",
      "--root",
      "--site",
    ],
  },
  ng: {
    strictPort: false,
    serverSubcommands: ["serve", "dev", "s"],
    defaultIsServer: false,
  },
  "laravel-artisan": {
    strictPort: false,
    serverSubcommands: [],
    defaultIsServer: true,
  },
  "react-native": { strictPort: false, serverSubcommands: ["start"], defaultIsServer: false },
  expo: {
    strictPort: false,
    serverSubcommands: ["start", "serve"],
    defaultIsServer: true,
  },
  wrangler: {
    strictPort: false,
    hostFlag: "--ip",
    serverSubcommands: ["dev"],
    defaultIsServer: false,
  },
  // `vinext dev` proxies to Vite (`--host`) and ignores PORT. `vinext start`
  // honors PORT but binds 0.0.0.0 unless given `--hostname`.
  vinext: {
    strictPort: false,
    serverSubcommands: ["dev", "start"],
    nonServerSubcommands: ["init", "build", "check", "lint"],
    defaultIsServer: false,
  },
};

type PackageRunnerSpec = {
  subcommands: string[];
  valueFlags?: string[];
  /**
   * The runner reads options anywhere on the line unless they follow `--`, so
   * injected flags must go after a separator or the runner swallows them.
   */
  separatorRequired?: boolean;
};

/** Known package runners. Values list subcommands that run a package. */
const PACKAGE_RUNNERS: Record<string, PackageRunnerSpec> = {
  // In npm, `-p` is the boolean `--parseable`, not `--package`, so it is not a
  // value flag here. `npm exec` needs a `--` before the flags portless injects.
  npm: {
    subcommands: ["exec", "x"],
    valueFlags: ["-c", "--call", "--package", "-w", "--workspace", "--prefix"],
    separatorRequired: true,
  },
  npx: {
    subcommands: [],
    valueFlags: ["-c", "--call", "-p", "--package", "-w", "--workspace", "--allow-scripts"],
  },
  bunx: { subcommands: [] },
  // `bun <bin>` and `bun run <bin>` can both execute framework CLIs.
  bun: { subcommands: ["run"] },
  pnpx: { subcommands: [], valueFlags: ["-p", "--package"] },
  yarn: { subcommands: ["dlx", "exec"] },
  pnpm: { subcommands: ["dlx", "exec"] },
};

type FrameworkInvocation = {
  basename: string;
  framework: FrameworkSpec;
  frameworkIndex: number;
  /** Null when npm parses the options after the framework and one may consume the next argument. */
  frameworkArgs: string[] | null;
  insertionIndex: number;
  /** Inserted before the injected flags when the runner would otherwise read them. */
  separator?: string;
};

/**
 * Find the framework command inside `commandArgs`, looking past known package
 * runners and preserving the insertion point before a framework `--` marker.
 */
function parseFrameworkInvocation(commandArgs: string[]): FrameworkInvocation | null {
  if (commandArgs.length === 0) return null;

  const first = path.basename(commandArgs[0]);
  if (
    first === "php" &&
    path.basename(commandArgs[1] ?? "") === "artisan" &&
    commandArgs[2] === "serve"
  ) {
    const framework = FRAMEWORKS_NEEDING_PORT["laravel-artisan"]!;
    const frameworkIndex = 2;
    const optionEnd = commandArgs.indexOf("--", frameworkIndex + 1);
    const insertionIndex = optionEnd === -1 ? commandArgs.length : optionEnd;
    return {
      basename: "laravel-artisan",
      framework,
      frameworkIndex,
      frameworkArgs: commandArgs.slice(frameworkIndex + 1, insertionIndex),
      insertionIndex,
    };
  }

  let frameworkIndex: number | null = FRAMEWORKS_NEEDING_PORT[first] ? 0 : null;
  let runnerSeparator = false;
  let needsSeparator = false;

  if (frameworkIndex === null) {
    const runner = PACKAGE_RUNNERS[first];
    if (!runner) return null;

    let i = 1;
    const skipRunnerOptions = () => {
      while (i < commandArgs.length && commandArgs[i]!.startsWith("-")) {
        const option = commandArgs[i]!;
        i++;
        if (option === "--") {
          runnerSeparator = true;
          break;
        }
        if (!option.includes("=") && runner.valueFlags?.includes(option)) i++;
      }
    };

    if (runner.subcommands.length > 0) {
      skipRunnerOptions();
      if (i >= commandArgs.length) return null;
      if (!runner.subcommands.includes(commandArgs[i]!)) {
        const name = path.basename(commandArgs[i]!);
        frameworkIndex = FRAMEWORKS_NEEDING_PORT[name] ? i : null;
      } else {
        i++;
      }
    }

    if (frameworkIndex === null) {
      skipRunnerOptions();
      if (i >= commandArgs.length) return null;
      const name = path.basename(commandArgs[i]!);
      frameworkIndex = FRAMEWORKS_NEEDING_PORT[name] ? i : null;
    }

    if (frameworkIndex !== null) {
      needsSeparator = Boolean(runner.separatorRequired) && !runnerSeparator;
    }
  }

  if (frameworkIndex === null) return null;
  const basename = path.basename(commandArgs[frameworkIndex]!);
  const framework = FRAMEWORKS_NEEDING_PORT[basename];
  if (!framework) return null;
  const optionEnd = commandArgs.indexOf("--", frameworkIndex + 1);
  const insertionIndex = needsSeparator || optionEnd === -1 ? commandArgs.length : optionEnd;
  let frameworkArgs: string[] | null;
  if (needsSeparator) {
    // npm reads every option before its own `--`, so only what follows the
    // separator reaches the framework. Which npm flags take a value depends on
    // npm's config; when a flag without `=` is followed by a bare word, leave
    // the command alone instead of guessing.
    const beforeSeparator =
      optionEnd === -1
        ? commandArgs.slice(frameworkIndex + 1)
        : commandArgs.slice(frameworkIndex + 1, optionEnd);
    const npmMayConsumeValue = beforeSeparator.some(
      (arg, index) =>
        arg.startsWith("-") &&
        !arg.includes("=") &&
        index + 1 < beforeSeparator.length &&
        !beforeSeparator[index + 1]!.startsWith("-")
    );
    frameworkArgs = npmMayConsumeValue
      ? null
      : [
          ...beforeSeparator.filter((arg) => !arg.startsWith("-")),
          ...(optionEnd === -1 ? [] : commandArgs.slice(optionEnd + 1)),
        ];
  } else {
    frameworkArgs = commandArgs.slice(frameworkIndex + 1, insertionIndex);
  }
  return {
    basename,
    framework,
    frameworkIndex,
    frameworkArgs,
    insertionIndex,
    ...(needsSeparator && optionEnd === -1 ? { separator: "--" } : {}),
  };
}

function findFrameworkBasename(commandArgs: string[]): string | null {
  return parseFrameworkInvocation(commandArgs)?.basename ?? null;
}

/**
 * Return framework positionals while consuming known flag values. This keeps
 * a value such as `production` from being mistaken for a build subcommand.
 */
function frameworkPositionals(args: string[], framework: FrameworkSpec): string[] | null {
  const positionals: string[] = [];

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--") break;
    if (!arg.startsWith("-")) {
      positionals.push(arg);
      continue;
    }
    if (arg.includes("=")) continue;
    if (framework.valueFlags?.includes(arg)) {
      i++;
      continue;
    }
    if (!framework.valueFlags && positionals.length === 0) return null;
  }

  return positionals;
}

function invokesFrameworkServer(frameworkArgs: string[], framework: FrameworkSpec): boolean {
  const positionals = frameworkPositionals(frameworkArgs, framework);
  if (positionals === null) return false;

  const [subcommand] = positionals;
  if (subcommand === undefined) return framework.defaultIsServer;
  if (framework.serverSubcommands.includes(subcommand)) return true;
  if (framework.nonServerSubcommands?.includes(subcommand)) return false;
  return framework.positionalRootIsServer === true;
}

const PLACEHOLDERS = ["{PORT}", "{HOST}", "{PORTLESS_URL}"] as const;

type PlaceholderVars = {
  PORT: string;
  HOST: string;
  PORTLESS_URL: string;
};

export function hasPlaceholders(commandArgs: string[]): boolean {
  return commandArgs.some((arg) => (PLACEHOLDERS as readonly string[]).includes(arg));
}

export function replacePlaceholders(commandArgs: string[], vars: PlaceholderVars): void {
  const replacements: Record<string, string> = {
    "{PORT}": vars.PORT,
    "{HOST}": vars.HOST,
    "{PORTLESS_URL}": vars.PORTLESS_URL,
  };

  for (let i = 0; i < commandArgs.length; i++) {
    const replacement = replacements[commandArgs[i]];
    if (replacement !== undefined) {
      commandArgs[i] = replacement;
    }
  }
}

/**
 * Check if `commandArgs` invokes a framework that ignores `PORT` and, if so,
 * mutate the array in-place to append the correct CLI flags so the app
 * listens on the expected port and address.
 *
 * Handles both direct invocation (`vite dev`) and invocation via package
 * runners (`bunx --bun vite dev`, `npx vite dev`, `yarn dlx vite dev`).
 *
 * The portless proxy connects to 127.0.0.1 (IPv4), so we also inject
 * `--host 127.0.0.1` to prevent frameworks from binding to IPv6 `::1`.
 *
 * Note: Expo's `--host` flag is *not* a bind address (it is a connection mode:
 * lan|tunnel|localhost). In LAN mode we skip `--host` entirely — Expo defaults
 * to LAN already and injecting the flag alongside HOST=127.0.0.1 causes Metro's
 * HMR WebSocket to degrade. Outside LAN mode, `--host localhost` keeps the
 * server local.
 */
export function injectFrameworkFlags(commandArgs: string[], port: number): string[] {
  const invocation = parseFrameworkInvocation(commandArgs);
  if (!invocation) return [];
  const { basename, framework, frameworkArgs, insertionIndex, separator } = invocation;

  if (!frameworkArgs || !invokesFrameworkServer(frameworkArgs, framework)) return [];

  // `vinext start` has its own parser (`-p`, `-H`, `--hostname`), while
  // `vinext dev` hands everything to Vite (`--host`, and it rejects the short
  // flags as retired).
  const vinextStart =
    basename === "vinext" && frameworkPositionals(frameworkArgs, framework)?.[0] === "start";

  const flags: string[] = [];
  if (
    !hasCliOption(frameworkArgs, "--port") &&
    !(vinextStart && hasCliOption(frameworkArgs, "-p"))
  ) {
    flags.push("--port", port.toString());
    if (framework.strictPort) flags.push("--strictPort");
  }

  const hostFlag = vinextStart ? "--hostname" : (framework.hostFlag ?? "--host");
  const hasHostChoice =
    hasCliOption(frameworkArgs, hostFlag) ||
    (vinextStart && hasCliOption(frameworkArgs, "-H")) ||
    (basename === "expo" &&
      ["--localhost", "--lan", "--tunnel"].some((option) => hasCliOption(frameworkArgs, option)));
  if (!hasHostChoice) {
    const isExpoLan = basename === "expo" && isLanEnvEnabled();
    if (!isExpoLan) {
      flags.push(hostFlag, basename === "expo" ? "localhost" : "127.0.0.1");
    }
  }

  const inserted = separator && flags.length > 0 ? [separator, ...flags] : flags;
  commandArgs.splice(insertionIndex, 0, ...inserted);
  return inserted;
}

/** Package managers whose `run` command delegates to package.json scripts. */
const PACKAGE_SCRIPT_MANAGERS = new Set(["bun", "npm", "pnpm", "yarn"]);

/**
 * Return true when shell syntax means flags appended to the raw script would
 * be sent to a different command or discarded by the shell.
 */
function isUnsafeToAppendArgs(command: string): boolean {
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  let atWordStart = true;
  const chars = Array.from(command);

  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i]!;
    if (escaped) {
      escaped = false;
      if (ch === "\n" || ch === "\r") continue;
      atWordStart = false;
      continue;
    }
    if (ch === "\\" && !inSingle) {
      escaped = true;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      atWordStart = false;
      continue;
    }
    if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      atWordStart = false;
      continue;
    }
    if (inSingle || inDouble) continue;

    if (ch === ";" || ch === "\n" || ch === "\r" || ch === "|") return true;
    if (ch === "#" && atWordStart) return true;
    if (ch === "&") {
      const prev = chars[i - 1];
      const next = chars[i + 1];
      if (prev === ">" && next !== undefined && /[0-9-]/.test(next)) continue;
      return true;
    }
    atWordStart = ch === " " || ch === "\t";
  }
  return false;
}

/**
 * True when `--help` or `-h` appears anywhere in `args`. Commands that reject
 * unknown flags use this first so a trailing help flag prints help instead of
 * an error, and commands with side effects (`proxy stop`) never run on a probe.
 */
export function hasHelpFlag(args: readonly string[]): boolean {
  return args.some((arg) => arg === "--help" || arg === "-h");
}

function hasCliOption(args: string[], option: string): boolean {
  return args.some((arg) => arg === option || arg.startsWith(`${option}=`));
}

function resolvePackageScriptTokens(commandArgs: string[], packageDir: string): string[] | null {
  if (commandArgs.length < 3) return null;

  const runner = path.basename(commandArgs[0]!);
  if (!PACKAGE_SCRIPT_MANAGERS.has(runner)) return null;

  const [, runSubcommand, scriptName] = commandArgs;
  if (runSubcommand !== "run" || !scriptName || scriptName.startsWith("-")) return null;

  return resolveScript(scriptName, packageDir);
}

function isSafeToInjectIntoScript(
  scriptName: string,
  rawScript: string[],
  packageDir: string
): boolean {
  const rawScriptText = resolveScriptRaw(scriptName, packageDir);
  if (rawScriptText && isUnsafeToAppendArgs(rawScriptText)) return false;
  // A `--` after the framework name ends its option list, so appended flags
  // would arrive as positional data. A `--` before it (`npm exec -- vite dev`)
  // belongs to the runner and is fine.
  const invocation = parseFrameworkInvocation(rawScript);
  if (invocation && rawScript.includes("--", invocation.frameworkIndex + 1)) return false;
  return true;
}

/**
 * Resolve the framework reached by a direct command, package runner, or one
 * package-manager script indirection. This identity is intentionally separate
 * from append safety so Expo's LAN environment carve-out still works when a
 * script is deliberately left untouched.
 */
export function resolveFrameworkBasename(
  commandArgs: string[],
  packageDir: string = process.cwd()
): string | null {
  const direct = findFrameworkBasename(commandArgs);
  if (direct) return direct;
  const scriptTokens = resolvePackageScriptTokens(commandArgs, packageDir);
  return scriptTokens ? findFrameworkBasename(scriptTokens) : null;
}

/**
 * Forward framework flags through `<pm> run <script>` without changing the
 * package manager's Windows spawn path. npm needs `--` before script args;
 * Bun, pnpm, and yarn forward the appended args directly.
 */
export function injectPackageScriptFrameworkFlags(
  commandArgs: string[],
  port: number,
  packageDir: string = process.cwd()
): void {
  const rawScript = resolvePackageScriptTokens(commandArgs, packageDir);
  if (!rawScript) return;
  const [, , scriptName] = commandArgs;
  if (!scriptName || !isSafeToInjectIntoScript(scriptName, rawScript, packageDir)) return;

  const userExtras = commandArgs.slice(3).filter((arg) => arg !== "--");
  const probe = [...rawScript, ...userExtras];
  const forwardedFlags = injectFrameworkFlags(probe, port);
  if (forwardedFlags.length === 0) return;

  if (path.basename(commandArgs[0]!) === "npm" && !commandArgs.includes("--")) {
    commandArgs.push("--");
  }
  commandArgs.push(...forwardedFlags);
}

/**
 * Prompt the user for input via readline. Returns empty string if stdin closes.
 */
export function prompt(question: string): Promise<string> {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });
  return new Promise((resolve) => {
    rl.on("close", () => resolve(""));
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer.trim().toLowerCase());
    });
  });
}
