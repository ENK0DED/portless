import * as fs from "node:fs";
import * as path from "node:path";
import {
  openTrustedStateDir,
  requireStateDir,
  StateDirLockError,
  withEnsuredStateDir,
  type TrustedStateDir,
} from "./state-dir.js";
import type { RouteInfo, RouteProtocol, TunnelProviderName } from "./types.js";
import { isRecordedProcessGroupAlive } from "./process-group.js";
import { isErrnoException, isProcessAlive, normalizePathPrefix } from "./utils.js";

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
  /** Exact Docker project name. DNS labels alone cannot prove ownership. */
  composeProject?: string;
  pid: number;
  /** Preserve a failed cleanup without making the route live again on PID reuse. */
  retired?: boolean;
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
  composeProject?: string;
  protocol?: RouteProtocol;
  pathPrefix?: string;
  /**
   * When set, the route joins (or replaces, by label) a multiplexed hostname
   * shared by several apps instead of claiming sole ownership of it.
   */
  label?: string;
}

interface RouteKeyOptions {
  /** Ignore metadata from a launcher displaced by a more recent registration. */
  ownerPid?: number;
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
export function isRouteOwnerAlive(route: Pick<RouteMapping, "pid" | "retired">): boolean {
  return route.pid === 0 || (!route.retired && isProcessAlive(route.pid));
}

/** True when any route's owner has died since the routes were loaded. */
export function hasDeadRouteOwner(
  routes: readonly Pick<RouteMapping, "pid" | "retired">[]
): boolean {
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
  readonly pidPath: string;
  readonly portFilePath: string;
  private readonly onWarning: ((message: string) => void) | undefined;

  constructor(dir: string, options?: { onWarning?: (message: string) => void }) {
    this.dir = dir;
    this.routesPath = path.join(dir, "routes.json");
    this.pidPath = path.join(dir, "proxy.pid");
    this.portFilePath = path.join(dir, "proxy.port");
    this.onWarning = options?.onWarning;
  }

  ensureDir(): void {
    requireStateDir(this.dir);
  }

  getRoutesPath(): string {
    return this.routesPath;
  }

  ensureRoutesFile(): void {
    this.withLock((handle) => {
      if (handle.readFile("routes.json") === null) this.saveRoutes(handle, []);
    });
  }

  /** Watch the directory so atomic replacement never detaches a file watcher. */
  watch(onChange: () => void, extraFiles: readonly string[] = []): () => void {
    return withEnsuredStateDir(this.dir, (handle) => {
      const names = new Set(["routes.json", ...extraFiles.map((file) => path.basename(file))]);
      let debounce: ReturnType<typeof setTimeout> | undefined;
      let poll: ReturnType<typeof setInterval> | undefined;
      let watcher: fs.FSWatcher | undefined;
      let closed = false;
      const fallback = () => {
        if (closed || poll) return;
        watcher?.close();
        this.onWarning?.("fs.watch unavailable; falling back to polling for route changes");
        poll = setInterval(onChange, 3000);
      };
      try {
        watcher = fs.watch(handle.basePath, (_event, file) => {
          if (closed || (file && !names.has(file.toString()))) return;
          clearTimeout(debounce);
          debounce = setTimeout(onChange, 100);
        });
        watcher.on("error", fallback);
      } catch {
        fallback();
      }
      return () => {
        closed = true;
        clearTimeout(debounce);
        clearInterval(poll);
        watcher?.close();
      };
    });
  }

  private withLock<T>(run: (handle: TrustedStateDir) => T): T {
    return withEnsuredStateDir(this.dir, (handle) => {
      try {
        return handle.withLock("routes.lock", () => run(handle));
      } catch (error) {
        if (error instanceof StateDirLockError)
          throw new Error("Failed to acquire route lock", { cause: error });
        throw error;
      }
    });
  }

  /**
   * A route whose owning portless process is gone while the command it spawned
   * still runs, verified by the process group and leader start time recorded at
   * spawn. It no longer routes, but its record is the only link that lets the
   * next `run` or `prune` stop the orphaned dev server.
   */
  isOrphaned(route: RouteMapping): boolean {
    if (isRouteOwnerAlive(route)) return false;
    return isRecordedProcessGroupAlive(route.childPgid, route.childStartTime);
  }

  private loadAndMigrateRoutes(
    strict = false,
    handle?: TrustedStateDir,
    locked = false
  ): RouteMapping[] {
    if (!handle) {
      const opened = openTrustedStateDir(this.dir);
      if (opened.status === "missing") return [];
      if (opened.status !== "ok")
        throw new Error(`Cannot use state directory ${this.dir}: ${opened.error}`);
      try {
        return this.loadAndMigrateRoutes(strict, opened.handle);
      } finally {
        opened.handle.close();
      }
    }
    const raw = handle.readFile("routes.json")?.toString("utf8");
    if (raw === undefined) return [];
    const strictError = new Error(
      `Refusing to modify a corrupt routes file: ${this.routesPath}. ` +
        `Move or delete the file to reset routing state.`
    );
    const emptyOnCorruption = (): RouteMapping[] => {
      if (strict) throw strictError;
      return [];
    };
    try {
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
      if (migrationChanged && locked) {
        try {
          this.saveRoutes(handle, routes);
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
    return persistCleanup
      ? this.withLock((handle) => this.loadRoutesForWrite(true, strict, handle).routes)
      : this.loadRoutesForWrite(false, strict).routes;
  }

  /**
   * Like loadRoutes, but also returns the orphaned routes (see isOrphaned).
   * They are not routable, yet persisting cleanup must not drop them, so a
   * caller that rewrites the file passes them back to saveRoutes.
   */
  private loadRoutesForWrite(
    persistCleanup = false,
    strict = false,
    handle?: TrustedStateDir
  ): { routes: RouteMapping[]; orphans: RouteMapping[] } {
    const all = this.loadAndMigrateRoutes(strict, handle, !!handle);
    const routes: RouteMapping[] = [];
    const orphans: RouteMapping[] = [];
    let changed = false;
    for (const r of all) {
      if (isRouteOwnerAlive(r)) routes.push(r);
      else if (hasSharing(r) || this.isOrphaned(r)) {
        if (!r.retired) changed = true;
        orphans.push({ ...r, retired: true });
      } else changed = true;
    }
    if (handle && persistCleanup && changed) {
      try {
        this.saveRoutes(handle, routes, orphans);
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

  private saveRoutes(
    handle: TrustedStateDir,
    routes: RouteMapping[],
    orphans: RouteMapping[] = []
  ): void {
    handle.writeAtomicFile(
      "routes.json",
      JSON.stringify([...routes, ...orphans], null, 2),
      FILE_MODE
    );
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
      const { routes, orphans } = this.loadRoutesForWrite(false, true);
      for (const route of orphans) {
        if (hasSharing(route)) excluded.add(route.port);
      }
      for (const route of routes) {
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
    return this.withLock((handle) => {
      const { routes, orphans } = this.loadRoutesForWrite(false, true, handle);
      const pathPrefix = normalizePathPrefix(options.pathPrefix);
      const label = normalizeLabel(options.label);
      if (orphans.some((r) => r.port === port && hasSharing(r))) {
        if (automatic) return null;
        throw new Error(
          `Port ${port} is reserved by a stale share. Run portless prune before reusing it.`
        );
      }
      const displaced = new Set<number>();
      const retained: RouteMapping[] = [];
      for (const route of routes) {
        if (!replacesRoute(route, hostnames, pathPrefix, label, pid)) {
          retained.push(route);
          continue;
        }
        // Detached Compose routes all use PID 0, as do ordinary aliases.
        if (
          route.composeProject === options.composeProject &&
          (route.pid === pid || (route.pid === 0 && options.composeProject !== undefined))
        )
          continue;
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
        const entry = this.buildEntry(hostname, port, pid, pathPrefix, options.protocol, label);
        if (options.composeProject !== undefined) entry.composeProject = options.composeProject;
        retained.push(entry);
      }
      this.saveRoutes(
        handle,
        retained,
        orphans.filter(
          (r) =>
            hasSharing(r) || !hostnames.includes(r.hostname) || routePathPrefix(r) !== pathPrefix
        )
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
    });
  }

  /** A partial compose down can leave running and stopped siblings. */
  removeInactiveComposeRoutes(project: string, retained: ReadonlySet<number>): void {
    this.withLock((handle) => {
      const { routes, orphans } = this.loadRoutesForWrite(false, true, handle);
      const kept = routes.filter(
        (route) => route.pid !== 0 || route.composeProject !== project || retained.has(route.port)
      );
      if (kept.length !== routes.length) this.saveRoutes(handle, kept, orphans);
    });
  }

  /**
   * Load all routes from disk without filtering out dead PIDs. Used by
   * `portless prune` to discover stale entries whose owning CLI is gone
   * but whose dev server may still be holding a port.
   */
  loadRoutesRaw(strict = false): RouteMapping[] {
    return this.loadAndMigrateRoutes(strict);
  }

  /** Full clean includes live owners. Record each completed stop before retrying others. */
  cleanupAllSharing(stop: (route: RouteMapping) => void): number {
    return this.withLock((handle) => {
      const routes = this.loadAndMigrateRoutes(true, handle);
      let failures = 0;
      let changed = false;
      const updated = routes.map((route) => {
        if (!hasSharing(route)) return route;
        const pending = { ...route };
        try {
          stop(pending);
          changed = true;
          return withoutSharing(route);
        } catch (error) {
          this.onWarning?.(`Sharing cleanup failed for ${route.hostname}: ${String(error)}`);
          failures++;
          if (SHARING_FIELDS.some((field) => pending[field] !== route[field])) changed = true;
          return pending;
        }
      });
      if (changed) this.saveRoutes(handle, updated);
      return failures;
    });
  }

  /**
   * Remove all route entries whose owning process is dead and persist the
   * result. Returns the stale entries so the caller can act on them.
   *
   * With `keepOrphaned`, a route whose spawned process group still runs (see
   * isOrphaned) stays in the file so the next `run` or `prune` can stop that
   * group. A shared record is retired and reserves its port until the caller
   * confirms cleanup succeeded, even when the owner PID has been reused.
   */
  pruneStaleRoutes(
    options: { keepOrphaned?: boolean; cleanupSharing?: (route: RouteMapping) => boolean } = {}
  ): RouteMapping[] {
    return this.withLock((handle) => {
      const all = this.loadAndMigrateRoutes(true, handle);
      const kept: RouteMapping[] = [];
      const stale: RouteMapping[] = [];
      let changed = false;
      for (const r of all) {
        if (isRouteOwnerAlive(r)) {
          kept.push(r);
          continue;
        }
        if (hasSharing(r)) {
          // A partial cleanup drops the completed provider fields from this copy.
          const pending = { ...r };
          let cleaned = false;
          try {
            cleaned = options.cleanupSharing?.(pending) ?? false;
          } catch (error) {
            this.onWarning?.(`Sharing cleanup failed for ${r.hostname}: ${String(error)}`);
          }
          if (!cleaned) {
            pending.retired = true;
            kept.push(pending);
            if (!r.retired || SHARING_FIELDS.some((field) => pending[field] !== r[field]))
              changed = true;
            continue;
          }
        }
        if (options.keepOrphaned && this.isOrphaned(r)) {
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
        this.saveRoutes(handle, kept);
      }
      return stale;
    });
  }

  /**
   * Update metadata on an existing route entry. Only provided fields are
   * merged; the route must already exist (matched by hostname and path prefix).
   */
  updateRoute(
    hostname: string,
    fields: RouteMetadataPatch,
    options: RouteKeyOptions = {}
  ): boolean {
    return this.withLock((handle) => {
      const { routes, orphans } = this.loadRoutesForWrite(true, true, handle);
      const pathPrefix = normalizePathPrefix(options.pathPrefix);
      const label = normalizeLabel(options.label);
      const route = routes.find(
        (r) =>
          routeMatchesKey(r, hostname, pathPrefix) &&
          (options.ownerPid === undefined || options.ownerPid === r.pid) &&
          (label === undefined || r.label === label)
      );
      if (!route) return false;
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
      this.saveRoutes(handle, routes, orphans);
      return true;
    });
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
    return this.withLock((handle) => {
      const pathPrefix = normalizePathPrefix(options.pathPrefix);
      const label = normalizeLabel(options.label);
      const loaded = this.loadRoutesForWrite(true, true, handle);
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
      this.saveRoutes(handle, loaded.routes, loaded.orphans);
      return { hadSharing };
    });
  }

  /** Preserve the recovery record if the share outlives its owner. */
  retireRoute(hostname: string, ownerPid: number, options: RouteKeyOptions = {}): void {
    if (!ownerPid) throw new Error("Static aliases cannot be retired");
    this.withLock((handle) => {
      const routes = this.loadAndMigrateRoutes(true, handle);
      const prefix = normalizePathPrefix(options.pathPrefix);
      const label = normalizeLabel(options.label);
      const match = routes.find(
        (r) =>
          !r.retired &&
          r.pid === ownerPid &&
          routeMatchesKey(r, hostname, prefix) &&
          (label === undefined || r.label === label)
      );
      if (!match) return;
      match.retired = true;
      this.saveRoutes(handle, routes);
    });
  }

  /** Remove exact static aliases in one transaction, even after a suffix change. */
  removeStaticAliases(name: string, hostnames: readonly string[], pathPrefix = "/"): string[] {
    return this.withLock((handle) => {
      const prefix = normalizePathPrefix(pathPrefix);
      const exact = name
        .trim()
        .replace(/^https?:\/\//i, "")
        .split("/")[0]
        .toLowerCase();
      const routes = this.loadAndMigrateRoutes(true, handle);
      const aliases = routes.filter(
        (r) => r.pid === 0 && r.composeProject === undefined && routePathPrefix(r) === prefix
      );
      const selected = aliases.filter((r) => hostnames.includes(r.hostname));
      if (!hostnames.includes(exact)) {
        const former = aliases.filter((r) => r.hostname === exact);
        if (former.length && selected.length) {
          throw new Error(
            `Ambiguous alias "${exact}". Specify the full hostname of the current alias first.`
          );
        }
        selected.push(...former);
      }
      const removed = new Set(selected);
      if (removed.size)
        this.saveRoutes(
          handle,
          routes.filter((r) => !removed.has(r))
        );
      return selected.map((r) => r.hostname);
    });
  }

  /**
   * Remove a route by hostname. When `ownerPid` is provided, the entry is
   * only removed while it is still owned by that pid. Exit cleanups must
   * pass their own pid: after a `--force` takeover the killed process would
   * otherwise deregister the route the new owner just registered.
   */
  removeRoute(hostname: string, ownerPid?: number, options: RouteKeyOptions = {}): void {
    return this.withLock((handle) => {
      const pathPrefix = normalizePathPrefix(options.pathPrefix);
      const label = normalizeLabel(options.label);
      const loaded = this.loadRoutesForWrite(true, true, handle);
      const routes = loaded.routes.filter((r) => {
        if (!routeMatchesKey(r, hostname, pathPrefix)) return true;
        if (ownerPid !== undefined && r.pid !== ownerPid) return true;
        if (label !== undefined && r.label !== label) return true;
        return false;
      });
      this.saveRoutes(handle, routes, loaded.orphans);
    });
  }
}
