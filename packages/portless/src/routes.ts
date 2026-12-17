import * as fs from "node:fs";
import * as path from "node:path";
import { randomUUID } from "node:crypto";
import type { RouteInfo, RouteProtocol, TunnelProviderName } from "./types.js";
import { isRecordedProcessGroupAlive } from "./process-group.js";
import { fixOwnership, isErrnoException, isProcessAlive, normalizePathPrefix } from "./utils.js";

/** How long (ms) before a lock directory is considered stale and forcibly removed. */
const STALE_LOCK_THRESHOLD_MS = 10_000;

/** Total time budget (ms) for acquiring the file lock before giving up. */
const LOCK_TIMEOUT_MS = 15_000;

/** Initial delay (ms) between lock acquisition retries (doubles each attempt). */
const LOCK_RETRY_BASE_MS = 10;

/** Maximum delay (ms) between lock acquisition retries. */
const LOCK_RETRY_CAP_MS = 100;

/** File permission mode for route and state files. */
export const FILE_MODE = 0o644;

/** Directory permission mode for the state directory. */
export const DIR_MODE = 0o755;

export function isRetryableLockError(err: unknown): boolean {
  return (
    isErrnoException(err) &&
    (err.code === "EEXIST" || err.code === "EPERM" || err.code === "EACCES")
  );
}

export interface RouteMapping extends RouteInfo {
  pid: number;
  /** Distinguishing label when several routes multiplex one hostname. */
  label?: string;
  /** Process group of the command portless spawned for this route. */
  childPgid?: number;
  /** Start time of the process group leader, as reported by `ps`. */
  childStartTime?: string;
  tailscaleUrl?: string;
  tailscaleHttpsPort?: number;
  tailscaleFunnel?: boolean;
  tailscaleHttp?: boolean;
  tailscaleServiceName?: string;
  tailscaleServiceUrl?: string;
  tailscaleServicePending?: boolean;
  ngrokUrl?: string;
  ngrokPid?: number;
  tunnelProvider?: TunnelProviderName;
  tunnelUrl?: string;
  tunnelExternalHostname?: string;
  tunnelPid?: number;
  netbirdUrl?: string;
  netbirdPid?: number;
  cloudflareUrl?: string;
  cloudflarePid?: number;
}

/** Route fields describing public exposure, all owned by the session that died. */
const SHARING_FIELDS = [
  "tailscaleUrl",
  "tailscaleHttpsPort",
  "tailscaleFunnel",
  "tailscaleHttp",
  "tailscaleServiceName",
  "tailscaleServiceUrl",
  "tailscaleServicePending",
  "ngrokUrl",
  "ngrokPid",
  "tunnelProvider",
  "tunnelUrl",
  "tunnelExternalHostname",
  "tunnelPid",
  "netbirdUrl",
  "netbirdPid",
  "cloudflareUrl",
  "cloudflarePid",
] as const satisfies readonly (keyof RouteMapping)[];

function hasSharing(route: RouteMapping): boolean {
  return SHARING_FIELDS.some((field) => route[field] !== undefined);
}

function withoutSharing(route: RouteMapping): RouteMapping {
  const copy = { ...route };
  for (const field of SHARING_FIELDS) delete copy[field];
  return copy;
}

type RouteMetadataPatch = {
  childPgid?: number | null;
  childStartTime?: string | null;
  tailscaleUrl?: string | null;
  tailscaleHttpsPort?: number | null;
  tailscaleFunnel?: boolean | null;
  tailscaleHttp?: boolean | null;
  tailscaleServiceName?: string | null;
  tailscaleServiceUrl?: string | null;
  tailscaleServicePending?: boolean | null;
  ngrokUrl?: string | null;
  ngrokPid?: number | null;
  tunnelProvider?: TunnelProviderName | null;
  tunnelUrl?: string | null;
  tunnelExternalHostname?: string | null;
  tunnelPid?: number | null;
  netbirdUrl?: string | null;
  netbirdPid?: number | null;
  cloudflareUrl?: string | null;
  cloudflarePid?: number | null;
};

interface AddRouteOptions {
  protocol?: RouteProtocol;
  pathPrefix?: string;
  /**
   * When set, the route joins (or replaces, by label) a multiplexed hostname
   * shared by several apps instead of claiming sole ownership of it.
   */
  label?: string;
}

interface RouteKeyOptions {
  pathPrefix?: string;
  /** When set, only the multiplexed member with this label is targeted. */
  label?: string;
}

/** Normalize a multiplex label: trimmed, or undefined for a sole-owner route. */
function normalizeLabel(label: string | undefined): string | undefined {
  if (label === undefined) return undefined;
  const trimmed = label.trim();
  return trimmed === "" ? undefined : trimmed;
}

/** Runtime check that a parsed JSON value is a valid RouteMapping. */
function isValidRoute(value: unknown): value is RouteMapping {
  if (!(
    typeof value === "object" &&
    value !== null &&
    typeof (value as RouteMapping).hostname === "string" &&
    typeof (value as RouteMapping).port === "number" &&
    typeof (value as RouteMapping).pid === "number"
  )) {
    return false;
  }
  const pathPrefix = (value as RouteMapping).pathPrefix;
  if (pathPrefix !== undefined) {
    if (typeof pathPrefix !== "string") return false;
    try {
      normalizePathPrefix(pathPrefix);
    } catch {
      return false;
    }
  }
  const label = (value as RouteMapping).label;
  if (label !== undefined && typeof label !== "string") return false;
  return true;
}

function invalidPersistedRouteWarning(route: {
  hostname: string;
  port: number;
  pid: number;
  pathPrefix: unknown;
  reason: string;
}): string {
  const displayedPrefix = typeof route.pathPrefix === "string" ? route.pathPrefix : "<invalid>";
  return (
    `Removed invalid route "${route.hostname}${displayedPrefix}" (PID ${route.pid}) from routes.json: ${route.reason}. ` +
    `Re-register with: portless alias ${route.hostname} ${route.port} --path <valid-prefix>`
  );
}

function routePathPrefix(route: Pick<RouteMapping, "pathPrefix">): string {
  return normalizePathPrefix(route.pathPrefix);
}

function routeMatchesKey(route: RouteMapping, hostname: string, pathPrefix: string): boolean {
  return route.hostname === hostname && routePathPrefix(route) === pathPrefix;
}

// A sole owner replaces the whole slot. A multiplex member keeps siblings
// owned by other processes, including their ports during app startup.
function replacesRoute(
  route: RouteMapping,
  hostnames: readonly string[],
  pathPrefix: string,
  label: string | undefined,
  pid: number
): boolean {
  return (
    hostnames.includes(route.hostname) &&
    routePathPrefix(route) === pathPrefix &&
    (label === undefined || route.label === undefined || route.label === label || route.pid === pid)
  );
}

function routeLabel(hostname: string, pathPrefix: string): string {
  return pathPrefix === "/" ? hostname : `${hostname}${pathPrefix}`;
}

/**
 * Thrown when a route is already registered by a live process and --force was
 * not specified. With --force, the existing process is killed instead.
 */
export class RouteConflictError extends Error {
  readonly hostname: string;
  readonly existingPid: number;
  readonly pathPrefix: string;

  constructor(
    hostname: string,
    existingPid: number,
    pathPrefix = "/",
    options: {
      conflict?: "sole-owner" | "multiplex-host" | "same-label" | "static-alias";
      label?: string;
    } = {}
  ) {
    const target = routeLabel(hostname, pathPrefix);
    let detail: string;
    switch (options.conflict) {
      case "multiplex-host":
        detail =
          `"${target}" is already shared by other apps (multiplex mode). ` +
          `Register this app with --multiplex too, or use --force to take over.`;
        break;
      case "static-alias":
        detail =
          `"${target}" is a static alias. Use --force to replace it; ` +
          `re-add the alias with "portless alias" afterwards.`;
        break;
      case "same-label":
        detail =
          `"${target}" already has a running app labeled "${options.label}" (PID ${existingPid}). ` +
          `Pass a different --label, or use --force to replace it.`;
        break;
      default:
        detail =
          `"${target}" is already registered by a running process (PID ${existingPid}). ` +
          `Use --multiplex to share the hostname, or --force to override.`;
    }
    super(detail);
    this.name = "RouteConflictError";
    this.hostname = hostname;
    this.existingPid = existingPid;
    this.pathPrefix = pathPrefix;
  }
}

/**
 * Whether the process that owns a route still exists. Pid `0` marks a reserved
 * or static route with no owner, which is always live. Other users' processes
 * (EPERM) count as alive, so a route owned by another account is never judged
 * dead by a daemon that cannot signal it. Read-only: it sends signal 0 only.
 */
export function isRouteOwnerAlive(route: Pick<RouteMapping, "pid">): boolean {
  return route.pid === 0 || isProcessAlive(route.pid);
}

/** True when any route's owner has died since the routes were loaded. */
export function hasDeadRouteOwner(routes: readonly Pick<RouteMapping, "pid">[]): boolean {
  return routes.some((route) => !isRouteOwnerAlive(route));
}

/**
 * Manages route mappings stored as a JSON file on disk.
 * Supports file locking and stale-route cleanup.
 */
export class RouteStore {
  /** The state directory path. */
  readonly dir: string;
  private readonly routesPath: string;
  private readonly lockPath: string;
  readonly pidPath: string;
  readonly portFilePath: string;
  private readonly onWarning: ((message: string) => void) | undefined;
  private lockDepth = 0;

  constructor(dir: string, options?: { onWarning?: (message: string) => void }) {
    this.dir = dir;
    this.routesPath = path.join(dir, "routes.json");
    this.lockPath = path.join(dir, "routes.lock");
    this.pidPath = path.join(dir, "proxy.pid");
    this.portFilePath = path.join(dir, "proxy.port");
    this.onWarning = options?.onWarning;
  }

  ensureDir(): void {
    if (!fs.existsSync(this.dir)) {
      fs.mkdirSync(this.dir, { recursive: true, mode: DIR_MODE });
    }
    try {
      fs.chmodSync(this.dir, DIR_MODE);
    } catch {
      // May fail if directory is owned by another user; non-fatal
    }
    fixOwnership(this.dir);
  }

  getRoutesPath(): string {
    return this.routesPath;
  }

  // Locking
  // ---------------------------------------------------------------------------

  private static readonly sleepBuffer = new Int32Array(new SharedArrayBuffer(4));

  private syncSleep(ms: number): void {
    Atomics.wait(RouteStore.sleepBuffer, 0, 0, ms);
  }

  private acquireLock(): boolean {
    const deadline = Date.now() + LOCK_TIMEOUT_MS;
    let delay = LOCK_RETRY_BASE_MS;

    while (Date.now() < deadline) {
      try {
        fs.mkdirSync(this.lockPath);
        return true;
      } catch (err: unknown) {
        if (isRetryableLockError(err)) {
          try {
            const stat = fs.statSync(this.lockPath);
            if (Date.now() - stat.mtimeMs > STALE_LOCK_THRESHOLD_MS) {
              fs.rmSync(this.lockPath, { recursive: true, force: true });
              continue;
            }
          } catch {
            // The lock may have disappeared or be temporarily inaccessible.
          }
          const jitter = Math.floor(Math.random() * delay);
          this.syncSleep(delay + jitter);
          delay = Math.min(delay * 2, LOCK_RETRY_CAP_MS);
        } else {
          return false;
        }
      }
    }
    return false;
  }

  private releaseLock(): void {
    try {
      fs.rmSync(this.lockPath, { recursive: true, force: true });
    } catch {
      // Lock may already be removed; non-fatal
    }
  }

  // Route I/O
  // ---------------------------------------------------------------------------

  private isProcessAlive(pid: number): boolean {
    return isRouteOwnerAlive({ pid });
  }

  /**
   * A route whose owning portless process is gone while the command it spawned
   * still runs, verified by the process group and leader start time recorded at
   * spawn. It no longer routes, but its record is the only link that lets the
   * next `run` or `prune` stop the orphaned dev server.
   */
  isOrphaned(route: RouteMapping): boolean {
    if (route.pid === 0 || this.isProcessAlive(route.pid)) return false;
    return isRecordedProcessGroupAlive(route.childPgid, route.childStartTime);
  }

  private loadAndMigrateRoutes(strict = false): RouteMapping[] {
    if (!fs.existsSync(this.routesPath)) {
      return [];
    }
    const strictError = new Error(
      `Refusing to modify a corrupt routes file: ${this.routesPath}. ` +
        `Move or delete the file to reset routing state.`
    );
    const emptyOnCorruption = (): RouteMapping[] => {
      if (strict) throw strictError;
      return [];
    };
    try {
      const raw = fs.readFileSync(this.routesPath, "utf-8");
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        this.onWarning?.(`Corrupted routes file (invalid JSON): ${this.routesPath}`);
        return emptyOnCorruption();
      }
      if (!Array.isArray(parsed)) {
        this.onWarning?.(`Corrupted routes file (expected array): ${this.routesPath}`);
        return emptyOnCorruption();
      }
      let migrationChanged = false;
      const routes: RouteMapping[] = [];
      for (const value of parsed) {
        if (
          typeof value === "object" &&
          value !== null &&
          typeof (value as RouteMapping).hostname === "string" &&
          typeof (value as RouteMapping).port === "number" &&
          typeof (value as RouteMapping).pid === "number" &&
          (value as RouteMapping).pathPrefix !== undefined
        ) {
          try {
            if (typeof (value as RouteMapping).pathPrefix !== "string") {
              throw new Error("path prefix must be a string");
            }
            normalizePathPrefix((value as RouteMapping).pathPrefix);
          } catch (err) {
            this.onWarning?.(
              invalidPersistedRouteWarning({
                hostname: (value as RouteMapping).hostname,
                port: (value as RouteMapping).port,
                pid: (value as RouteMapping).pid,
                pathPrefix: (value as RouteMapping).pathPrefix,
                reason: err instanceof Error ? err.message : "invalid path prefix",
              })
            );
            migrationChanged = true;
            continue;
          }
        }

        if (!isValidRoute(value)) {
          migrationChanged = true;
          continue;
        }

        const route = { ...value };
        const normalizedPathPrefix = normalizePathPrefix(route.pathPrefix);
        if (normalizedPathPrefix === "/") {
          if (route.pathPrefix !== undefined) {
            delete route.pathPrefix;
            migrationChanged = true;
          }
        } else if (route.pathPrefix !== normalizedPathPrefix) {
          route.pathPrefix = normalizedPathPrefix;
          migrationChanged = true;
        }
        routes.push(route);
      }
      if (migrationChanged && this.lockDepth > 0) {
        try {
          this.saveRoutes(routes);
        } catch {
          // Write may fail (permissions); non-fatal
        }
      }
      return routes;
    } catch (err: unknown) {
      if (err === strictError) throw err;
      return emptyOnCorruption();
    }
  }

  /**
   * Load routes from disk, filtering out stale entries whose owning process
   * is no longer alive. Stale-route cleanup is only persisted when the caller
   * already holds the lock (i.e. inside addRoute/removeRoute) to avoid
   * unprotected concurrent writes.
   */
  loadRoutes(persistCleanup = false, strict = false): RouteMapping[] {
    return this.loadRoutesForWrite(persistCleanup, strict).routes;
  }

  /**
   * Like loadRoutes, but also returns the orphaned routes (see isOrphaned).
   * They are not routable, yet persisting cleanup must not drop them, so a
   * caller that rewrites the file passes them back to saveRoutes.
   */
  private loadRoutesForWrite(
    persistCleanup = false,
    strict = false
  ): { routes: RouteMapping[]; orphans: RouteMapping[] } {
    const all = this.loadAndMigrateRoutes(strict);
    const routes: RouteMapping[] = [];
    const orphans: RouteMapping[] = [];
    for (const r of all) {
      if (r.pid === 0 || this.isProcessAlive(r.pid)) routes.push(r);
      else if (this.isOrphaned(r)) orphans.push(r);
    }
    if (persistCleanup && routes.length + orphans.length !== all.length) {
      try {
        this.saveRoutes(routes, orphans);
      } catch {
        // Write may fail (permissions); non-fatal
      }
    }
    return { routes, orphans };
  }

  /** Routes whose owner exited but whose spawned process group still runs. */
  loadOrphanedRoutes(): RouteMapping[] {
    return this.loadAndMigrateRoutes().filter((r) => this.isOrphaned(r));
  }

  private saveRoutes(routes: RouteMapping[], orphans: RouteMapping[] = []): void {
    const content = JSON.stringify([...routes, ...orphans], null, 2);
    const tempPrefix = `${path.basename(this.routesPath)}.tmp-${process.pid}-`;
    let tempPath: string | undefined;

    try {
      for (let attempt = 0; attempt < 10; attempt++) {
        const candidate = path.join(this.dir, `${tempPrefix}${randomUUID()}`);
        let fd: number | undefined;
        try {
          fd = fs.openSync(
            candidate,
            fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL,
            FILE_MODE
          );
          tempPath = candidate;
          fs.writeFileSync(fd, content, "utf-8");
          break;
        } catch (err: unknown) {
          if (isErrnoException(err) && err.code === "EEXIST" && tempPath === undefined) {
            continue;
          }
          throw err;
        } finally {
          if (fd !== undefined) fs.closeSync(fd);
        }
      }

      if (tempPath === undefined) {
        throw new Error(`Failed to create a unique temporary routes file in ${this.dir}`);
      }

      try {
        fs.chmodSync(tempPath, FILE_MODE);
      } catch {
        // May fail if the file is owned by another user; non-fatal
      }
      fixOwnership(tempPath);
      fs.renameSync(tempPath, this.routesPath);
      tempPath = undefined;
      fixOwnership(this.routesPath);
    } finally {
      if (tempPath !== undefined) {
        try {
          fs.rmSync(tempPath, { force: true });
        } catch {
          // Best-effort cleanup; non-fatal
        }
      }
    }
  }

  private buildEntry(
    hostname: string,
    port: number,
    pid: number,
    pathPrefix: string,
    protocol: RouteProtocol | undefined,
    label: string | undefined
  ): RouteMapping {
    return {
      hostname,
      port,
      pid,
      registeredAt: Date.now(),
      ...(pathPrefix !== "/" ? { pathPrefix } : {}),
      ...(protocol && protocol !== "http1" ? { protocol } : {}),
      ...(label !== undefined ? { label } : {}),
    };
  }

  /**
   * Register a route. Two modes:
   *
   * - Sole-owner (default): the route claims its hostname exclusively. A live
   *   route already on the slot is a conflict unless `force` is set, in which
   *   case it is sent SIGTERM and replaced.
   * - Multiplex (`options.label` set): the route joins a hostname shared by
   *   several apps, distinguished by label. A new member coexists with other
   *   live members; only a same-label member or a displaced sole owner is
   *   replaced. Mixing a sole owner with members requires `force`.
   *
   * Returns the PID of a process killed during a forced takeover (if any).
   */
  addRoute(
    hostname: string,
    port: number,
    pid: number,
    force = false,
    options: AddRouteOptions = {}
  ): number | undefined {
    return this.commitRoutes([hostname], port, pid, force, options, false)?.at(-1);
  }

  /**
   * Probe outside the synchronous route lock. A concurrent launcher may have
   * claimed the same free port before its app binds, so commit checks again.
   * Fixed ports and static aliases intentionally allow shared backends.
   */
  async registerRoutes(
    hostnames: readonly string[],
    portOrPick: number | ((excluded: ReadonlySet<number>) => Promise<number>),
    pid: number,
    force = false,
    options: AddRouteOptions = {}
  ): Promise<{ port: number; killedPids: number[] }> {
    if (!hostnames.length) throw new Error("At least one hostname is required");
    const automatic = typeof portOrPick === "function";
    const excluded = new Set<number>();
    if (automatic) {
      const pathPrefix = normalizePathPrefix(options.pathPrefix);
      const label = normalizeLabel(options.label);
      for (const route of this.loadRoutes(false, true)) {
        if (!replacesRoute(route, hostnames, pathPrefix, label, pid)) excluded.add(route.port);
      }
    }
    for (;;) {
      const port = automatic ? await portOrPick(excluded) : portOrPick;
      if (excluded.has(port)) throw new Error(`Port picker returned excluded port ${port}`);
      const killedPids = this.commitRoutes(hostnames, port, pid, force, options, automatic);
      if (killedPids) return { port, killedPids };
      excluded.add(port);
    }
  }

  /** Return null only when an automatic port was claimed during the probe. */
  private commitRoutes(
    hostnames: readonly string[],
    port: number,
    pid: number,
    force: boolean,
    options: AddRouteOptions,
    automatic: boolean
  ): number[] | null {
    this.ensureDir();
    if (!this.acquireLock()) throw new Error("Failed to acquire route lock");
    this.lockDepth++;
    try {
      const { routes, orphans } = this.loadRoutesForWrite(false, true);
      const pathPrefix = normalizePathPrefix(options.pathPrefix);
      const label = normalizeLabel(options.label);
      const displaced = new Set<number>();
      const retained: RouteMapping[] = [];
      for (const route of routes) {
        if (!replacesRoute(route, hostnames, pathPrefix, label, pid)) {
          retained.push(route);
          continue;
        }
        if (route.pid === pid) continue;
        if (!force) {
          throw new RouteConflictError(route.hostname, route.pid, pathPrefix, {
            conflict:
              route.pid === 0
                ? "static-alias"
                : route.label === undefined
                  ? "sole-owner"
                  : label === undefined
                    ? "multiplex-host"
                    : "same-label",
            label,
          });
        }
        if (route.pid > 0) displaced.add(route.pid);
      }
      if (automatic && retained.some((route) => route.port === port)) return null;

      for (const hostname of new Set(hostnames)) {
        retained.push(this.buildEntry(hostname, port, pid, pathPrefix, options.protocol, label));
      }
      this.saveRoutes(
        retained,
        orphans.filter((r) => !hostnames.includes(r.hostname) || routePathPrefix(r) !== pathPrefix)
      );

      // Do not signal a displaced owner until the entire registration succeeded.
      const killedPids: number[] = [];
      for (const owner of displaced) {
        try {
          process.kill(owner, "SIGTERM");
          killedPids.push(owner);
        } catch {
          // Process may have exited between the check and the kill.
        }
      }
      return killedPids;
    } finally {
      this.lockDepth--;
      this.releaseLock();
    }
  }

  /**
   * Load all routes from disk without filtering out dead PIDs. Used by
   * `portless prune` to discover stale entries whose owning CLI is gone
   * but whose dev server may still be holding a port.
   */
  loadRoutesRaw(): RouteMapping[] {
    return this.loadAndMigrateRoutes();
  }

  /**
   * Remove all route entries whose owning process is dead and persist the
   * result. Returns the stale entries so the caller can act on them.
   *
   * With `keepOrphaned`, a route whose spawned process group still runs (see
   * isOrphaned) stays in the file so the next `run` or `prune` can stop that
   * group. Its public exposure is stripped from the stored entry, and the
   * pre-strip entry is returned so the caller tears the sharing down once.
   */
  pruneStaleRoutes(options: { keepOrphaned?: boolean } = {}): RouteMapping[] {
    this.ensureDir();
    if (!this.acquireLock()) {
      throw new Error("Failed to acquire route lock");
    }
    this.lockDepth++;
    try {
      const all = this.loadRoutesRaw();
      const kept: RouteMapping[] = [];
      const stale: RouteMapping[] = [];
      let changed = false;
      for (const r of all) {
        if (r.pid === 0 || this.isProcessAlive(r.pid)) {
          kept.push(r);
        } else if (options.keepOrphaned && this.isOrphaned(r)) {
          if (hasSharing(r)) {
            stale.push(r);
            kept.push(withoutSharing(r));
            changed = true;
          } else {
            kept.push(r);
          }
        } else {
          stale.push(r);
          changed = true;
        }
      }
      if (changed) {
        this.saveRoutes(kept);
      }
      return stale;
    } finally {
      this.lockDepth--;
      this.releaseLock();
    }
  }

  /**
   * Update metadata on an existing route entry. Only provided fields are
   * merged; the route must already exist (matched by hostname and path prefix).
   */
  updateRoute(hostname: string, fields: RouteMetadataPatch, options: RouteKeyOptions = {}): void {
    this.ensureDir();
    if (!this.acquireLock()) {
      throw new Error("Failed to acquire route lock");
    }
    this.lockDepth++;
    try {
      const { routes, orphans } = this.loadRoutesForWrite(true, true);
      const pathPrefix = normalizePathPrefix(options.pathPrefix);
      const label = normalizeLabel(options.label);
      const route = routes.find(
        (r) =>
          routeMatchesKey(r, hostname, pathPrefix) && (label === undefined || r.label === label)
      );
      if (!route) return;
      if ("childPgid" in fields) {
        if (fields.childPgid === null) delete route.childPgid;
        else if (fields.childPgid !== undefined) route.childPgid = fields.childPgid;
      }
      if ("childStartTime" in fields) {
        if (fields.childStartTime === null) delete route.childStartTime;
        else if (fields.childStartTime !== undefined) route.childStartTime = fields.childStartTime;
      }
      if ("tailscaleUrl" in fields) {
        if (fields.tailscaleUrl === null) delete route.tailscaleUrl;
        else if (fields.tailscaleUrl !== undefined) route.tailscaleUrl = fields.tailscaleUrl;
      }
      if ("tailscaleHttpsPort" in fields) {
        if (fields.tailscaleHttpsPort === null) delete route.tailscaleHttpsPort;
        else if (fields.tailscaleHttpsPort !== undefined)
          route.tailscaleHttpsPort = fields.tailscaleHttpsPort;
      }
      if ("tailscaleFunnel" in fields) {
        if (fields.tailscaleFunnel === null) delete route.tailscaleFunnel;
        else if (fields.tailscaleFunnel !== undefined)
          route.tailscaleFunnel = fields.tailscaleFunnel;
      }
      if ("tailscaleHttp" in fields) {
        if (fields.tailscaleHttp === null) delete route.tailscaleHttp;
        else if (fields.tailscaleHttp !== undefined) route.tailscaleHttp = fields.tailscaleHttp;
      }
      if ("tailscaleServiceName" in fields) {
        if (fields.tailscaleServiceName === null) delete route.tailscaleServiceName;
        else if (fields.tailscaleServiceName !== undefined)
          route.tailscaleServiceName = fields.tailscaleServiceName;
      }
      if ("tailscaleServiceUrl" in fields) {
        if (fields.tailscaleServiceUrl === null) delete route.tailscaleServiceUrl;
        else if (fields.tailscaleServiceUrl !== undefined)
          route.tailscaleServiceUrl = fields.tailscaleServiceUrl;
      }
      if ("tailscaleServicePending" in fields) {
        if (fields.tailscaleServicePending === null) delete route.tailscaleServicePending;
        else if (fields.tailscaleServicePending !== undefined)
          route.tailscaleServicePending = fields.tailscaleServicePending;
      }
      if ("ngrokUrl" in fields) {
        if (fields.ngrokUrl === null) delete route.ngrokUrl;
        else if (fields.ngrokUrl !== undefined) route.ngrokUrl = fields.ngrokUrl;
      }
      if ("ngrokPid" in fields) {
        if (fields.ngrokPid === null) delete route.ngrokPid;
        else if (fields.ngrokPid !== undefined) route.ngrokPid = fields.ngrokPid;
      }
      if ("tunnelProvider" in fields) {
        if (fields.tunnelProvider === null) delete route.tunnelProvider;
        else if (fields.tunnelProvider !== undefined) route.tunnelProvider = fields.tunnelProvider;
      }
      if ("tunnelUrl" in fields) {
        if (fields.tunnelUrl === null) delete route.tunnelUrl;
        else if (fields.tunnelUrl !== undefined) route.tunnelUrl = fields.tunnelUrl;
      }
      if ("tunnelExternalHostname" in fields) {
        if (fields.tunnelExternalHostname === null) delete route.tunnelExternalHostname;
        else if (fields.tunnelExternalHostname !== undefined)
          route.tunnelExternalHostname = fields.tunnelExternalHostname;
      }
      if ("tunnelPid" in fields) {
        if (fields.tunnelPid === null) delete route.tunnelPid;
        else if (fields.tunnelPid !== undefined) route.tunnelPid = fields.tunnelPid;
      }
      if ("netbirdUrl" in fields) {
        if (fields.netbirdUrl === null) delete route.netbirdUrl;
        else if (fields.netbirdUrl !== undefined) route.netbirdUrl = fields.netbirdUrl;
      }
      if ("netbirdPid" in fields) {
        if (fields.netbirdPid === null) delete route.netbirdPid;
        else if (fields.netbirdPid !== undefined) route.netbirdPid = fields.netbirdPid;
      }
      if ("cloudflareUrl" in fields) {
        if (fields.cloudflareUrl === null) delete route.cloudflareUrl;
        else if (fields.cloudflareUrl !== undefined) route.cloudflareUrl = fields.cloudflareUrl;
      }
      if ("cloudflarePid" in fields) {
        if (fields.cloudflarePid === null) delete route.cloudflarePid;
        else if (fields.cloudflarePid !== undefined) route.cloudflarePid = fields.cloudflarePid;
      }
      this.saveRoutes(routes, orphans);
    } finally {
      this.lockDepth--;
      this.releaseLock();
    }
  }

  /**
   * Hand a route to the process a self-daemonizing command left behind, so the
   * proxy keeps serving it and the owner check drops it when that process
   * dies. The route is matched by hostname, path prefix and (for multiplexed
   * hostnames) label, and moves only while `fromPid` still owns it, so a
   * `--force` takeover is never overwritten.
   *
   * The previous owner's session ends with the command, so everything it
   * owned goes with it: every public exposure field (tunnels, Tailscale,
   * NetBird; their helper processes are stopped by the exit cleanup) and the
   * recorded process group, whose leader (the exited launcher) can no longer
   * be verified. The transferred route is therefore never an orphan while its
   * new owner lives. Returns null when nothing moved, otherwise whether
   * sharing was cleared.
   */
  transferRoute(
    hostname: string,
    fromPid: number,
    toPid: number,
    options: RouteKeyOptions = {}
  ): { hadSharing: boolean } | null {
    this.ensureDir();
    if (!this.acquireLock()) {
      throw new Error("Failed to acquire route lock");
    }
    this.lockDepth++;
    try {
      const pathPrefix = normalizePathPrefix(options.pathPrefix);
      const label = normalizeLabel(options.label);
      const loaded = this.loadRoutesForWrite(true, true);
      const index = loaded.routes.findIndex(
        (r) =>
          routeMatchesKey(r, hostname, pathPrefix) &&
          r.pid === fromPid &&
          (label === undefined || r.label === label)
      );
      if (index === -1) return null;
      const current = loaded.routes[index]!;
      const hadSharing = hasSharing(current);
      const moved = withoutSharing(current);
      delete moved.childPgid;
      delete moved.childStartTime;
      moved.pid = toPid;
      loaded.routes[index] = moved;
      this.saveRoutes(loaded.routes, loaded.orphans);
      return { hadSharing };
    } finally {
      this.lockDepth--;
      this.releaseLock();
    }
  }

  /**
   * Remove a route by hostname. When `ownerPid` is provided, the entry is
   * only removed while it is still owned by that pid. Exit cleanups must
   * pass their own pid: after a `--force` takeover the killed process would
   * otherwise deregister the route the new owner just registered.
   */
  removeRoute(hostname: string, ownerPid?: number, options: RouteKeyOptions = {}): void {
    this.ensureDir();
    if (!this.acquireLock()) {
      throw new Error("Failed to acquire route lock");
    }
    this.lockDepth++;
    try {
      const pathPrefix = normalizePathPrefix(options.pathPrefix);
      const label = normalizeLabel(options.label);
      const loaded = this.loadRoutesForWrite(true, true);
      const routes = loaded.routes.filter((r) => {
        if (!routeMatchesKey(r, hostname, pathPrefix)) return true;
        if (ownerPid !== undefined && r.pid !== ownerPid) return true;
        if (label !== undefined && r.label !== label) return true;
        return false;
      });
      this.saveRoutes(routes, loaded.orphans);
    } finally {
      this.lockDepth--;
      this.releaseLock();
    }
  }
}
