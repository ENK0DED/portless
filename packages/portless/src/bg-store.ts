import { openTrustedStateDir, withEnsuredStateDir, type TrustedStateDir } from "./state-dir.js";
import * as path from "node:path";
import type { RouteProtocol, TunnelProviderName } from "./types.js";
import { APP_PORT_STRATEGIES } from "./config.js";
import type { AppPortStrategy } from "./config.js";
import { normalizePathPrefix } from "./utils.js";

export const BG_DIR_MODE = 0o700;
export const BG_FILE_MODE = 0o600;

export interface BgRouteKey {
  hostname: string;
  pathPrefix: string;
}

export interface BgManagedTunnelOptions {
  provider: TunnelProviderName;
  hostname?: string;
}

export interface BgStartIntent {
  name?: string;
  cwd: string;
  commandArgs: string[];
  explicitCommand: boolean;
  force: boolean;
  appPort?: number;
  protocol?: RouteProtocol;
  pathPrefix: string;
  /**
   * Explicit worktree prefix decision, from --worktree-prefix or
   * PORTLESS_WORKTREE_PREFIX at start time. Replayed on restart so it does not
   * depend on the restarting shell. Absent means "detect from git".
   */
  worktreePrefix?: string;
  /** Worktree prefix turned off (--no-worktree or an empty PORTLESS_WORKTREE_PREFIX). */
  noWorktree?: boolean;
  /**
   * App port strategy exported as PORTLESS_APP_PORT_STRATEGY at start time.
   * Replayed on restart so it does not depend on the restarting shell. Absent
   * means "whatever the config file says".
   */
  appPortStrategy?: AppPortStrategy;
  /** Port range exported as PORTLESS_APP_PORT_RANGE at start time, as `[min, max]`. */
  appPortRange?: [number, number];
  tunnel?: BgManagedTunnelOptions;
  sharing: {
    tailscale: boolean;
    /** Plain-HTTP tailnet share. Absent in entries written before this flag existed. */
    tailscaleHttp?: boolean;
    tailscaleService: boolean;
    tailscaleServiceName?: string;
    funnel: boolean;
    ngrok: boolean;
    netbird: boolean;
    netbirdPassword?: string;
    netbirdPin?: string;
    netbirdGroups?: string;
  };
}

export interface BgProcessEntry {
  version: 1;
  id: string;
  label: string;
  pid: number;
  cwd: string;
  startedAt: string;
  readyAt?: string;
  route?: BgRouteKey;
  url?: string;
  state: "starting" | "ready" | "stopped" | "unknown";
  intent: BgStartIntent;
}

export interface BgPaths {
  rootDir: string;
  registryPath: string;
  lockPath: string;
}

function safeStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

export function isSafeBgId(value: string): boolean {
  return (
    value.length > 0 &&
    value.length <= 128 &&
    /^[A-Za-z0-9_.-]+$/.test(value) &&
    value !== "." &&
    value !== ".." &&
    !value.includes("..")
  );
}

function isValidState(value: unknown): value is BgProcessEntry["state"] {
  return value === "starting" || value === "ready" || value === "stopped" || value === "unknown";
}

function isValidTunnel(value: unknown): value is BgManagedTunnelOptions {
  if (value === undefined) return true;
  if (typeof value !== "object" || value === null) return false;
  const tunnel = value as BgManagedTunnelOptions;
  if (tunnel.provider !== "cloudflare" && tunnel.provider !== "ngrok") return false;
  if (tunnel.hostname !== undefined && typeof tunnel.hostname !== "string") return false;
  return true;
}

function isValidSharing(value: unknown): value is BgStartIntent["sharing"] {
  if (typeof value !== "object" || value === null) return false;
  const sharing = value as BgStartIntent["sharing"];
  return (
    typeof sharing.tailscale === "boolean" &&
    typeof sharing.tailscaleService === "boolean" &&
    typeof sharing.funnel === "boolean" &&
    typeof sharing.ngrok === "boolean" &&
    typeof sharing.netbird === "boolean" &&
    (sharing.tailscaleHttp === undefined || typeof sharing.tailscaleHttp === "boolean") &&
    (sharing.tailscaleServiceName === undefined ||
      typeof sharing.tailscaleServiceName === "string") &&
    (sharing.netbirdPassword === undefined || typeof sharing.netbirdPassword === "string") &&
    (sharing.netbirdPin === undefined || typeof sharing.netbirdPin === "string") &&
    (sharing.netbirdGroups === undefined || typeof sharing.netbirdGroups === "string")
  );
}

function isValidIntent(value: unknown): value is BgStartIntent {
  if (typeof value !== "object" || value === null) return false;
  const intent = value as BgStartIntent;
  if (intent.name !== undefined && typeof intent.name !== "string") return false;
  if (typeof intent.cwd !== "string") return false;
  if (!safeStringArray(intent.commandArgs)) return false;
  if (typeof intent.explicitCommand !== "boolean") return false;
  if (typeof intent.force !== "boolean") return false;
  if (intent.appPort !== undefined && typeof intent.appPort !== "number") return false;
  if (intent.protocol !== undefined && intent.protocol !== "http1" && intent.protocol !== "h2c") {
    return false;
  }
  if (typeof intent.pathPrefix !== "string") return false;
  if (intent.worktreePrefix !== undefined && typeof intent.worktreePrefix !== "string") {
    return false;
  }
  if (intent.noWorktree !== undefined && typeof intent.noWorktree !== "boolean") return false;
  if (
    intent.appPortStrategy !== undefined &&
    !(APP_PORT_STRATEGIES as readonly string[]).includes(intent.appPortStrategy)
  ) {
    return false;
  }
  if (
    intent.appPortRange !== undefined &&
    !(
      Array.isArray(intent.appPortRange) &&
      intent.appPortRange.length === 2 &&
      intent.appPortRange.every((port) => Number.isInteger(port) && port >= 1 && port <= 65535) &&
      intent.appPortRange[0] <= intent.appPortRange[1]
    )
  ) {
    return false;
  }
  if (!isValidTunnel(intent.tunnel)) return false;
  if (!isValidSharing(intent.sharing)) return false;
  try {
    normalizePathPrefix(intent.pathPrefix);
  } catch {
    return false;
  }
  return true;
}

function normalizeRoute(route: BgRouteKey): BgRouteKey {
  return {
    hostname: route.hostname.trim().toLowerCase(),
    pathPrefix: normalizePathPrefix(route.pathPrefix),
  };
}

function isValidRoute(value: unknown): value is BgRouteKey {
  if (value === undefined) return true;
  if (typeof value !== "object" || value === null) return false;
  const route = value as BgRouteKey;
  if (typeof route.hostname !== "string" || route.hostname.trim() === "") return false;
  if (typeof route.pathPrefix !== "string") return false;
  try {
    normalizeRoute(route);
    return true;
  } catch {
    return false;
  }
}

function normalizeEntry(entry: BgProcessEntry): BgProcessEntry {
  return {
    ...entry,
    route: entry.route ? normalizeRoute(entry.route) : undefined,
    intent: {
      ...entry.intent,
      pathPrefix: normalizePathPrefix(entry.intent.pathPrefix),
    },
  };
}

function isValidEntry(value: unknown): value is BgProcessEntry {
  if (typeof value !== "object" || value === null) return false;
  const entry = value as BgProcessEntry;
  return (
    entry.version === 1 &&
    typeof entry.id === "string" &&
    isSafeBgId(entry.id) &&
    typeof entry.label === "string" &&
    typeof entry.pid === "number" &&
    typeof entry.cwd === "string" &&
    typeof entry.startedAt === "string" &&
    (entry.readyAt === undefined || typeof entry.readyAt === "string") &&
    isValidRoute(entry.route) &&
    (entry.url === undefined || typeof entry.url === "string") &&
    isValidState(entry.state) &&
    isValidIntent(entry.intent)
  );
}

export class BgStore {
  readonly stateDir: string;
  private readonly paths: BgPaths;
  private readonly onWarning: ((message: string) => void) | undefined;

  constructor(stateDir: string, options?: { onWarning?: (message: string) => void }) {
    this.stateDir = stateDir;
    const rootDir = path.join(stateDir, "bg");
    this.paths = {
      rootDir,
      registryPath: path.join(rootDir, "registry.json"),
      lockPath: path.join(rootDir, "registry.lock"),
    };
    this.onWarning = options?.onWarning;
  }

  getPaths(): BgPaths {
    return { ...this.paths };
  }

  private withRegistry<T>(run: (handle: TrustedStateDir) => T): T {
    return withEnsuredStateDir(this.stateDir, (parent) => {
      const registry = parent.openSubdir("bg", { create: true, mode: BG_DIR_MODE });
      try {
        return run(registry);
      } finally {
        registry.close();
      }
    });
  }

  ensureDirs(): void {
    this.withRegistry(() => {});
  }

  private withLock<T>(run: (handle: TrustedStateDir) => T): T {
    return this.withRegistry((registry) => registry.withLock("registry.lock", () => run(registry)));
  }

  private saveEntries(registry: TrustedStateDir, entries: BgProcessEntry[]): void {
    registry.writeAtomicFile("registry.json", JSON.stringify(entries, null, 2), BG_FILE_MODE);
  }

  loadEntries(): BgProcessEntry[] {
    const opened = openTrustedStateDir(this.stateDir);
    if (opened.status === "missing") return [];
    if (opened.status !== "ok")
      throw new Error(`Cannot use state directory ${this.stateDir}: ${opened.error}`);
    try {
      const registry = opened.handle.openSubdir("bg");
      if (!registry) return [];
      try {
        return this.readEntries(registry, false);
      } finally {
        registry.close();
      }
    } finally {
      opened.handle.close();
    }
  }

  private readEntries(registry: TrustedStateDir, strict: boolean): BgProcessEntry[] {
    const raw = registry.readFile("registry.json");
    if (!raw) return [];
    const strictError = new Error(
      `Refusing to modify a corrupt background registry: ${this.paths.registryPath}. ` +
        `Move or delete the file to reset background state.`
    );
    const emptyOnCorruption = (): BgProcessEntry[] => {
      if (strict) throw strictError;
      return [];
    };
    try {
      const parsed = JSON.parse(raw.toString("utf8")) as unknown;
      if (!Array.isArray(parsed)) {
        this.onWarning?.(
          `Corrupted background registry (expected array): ${this.paths.registryPath}`
        );
        return emptyOnCorruption();
      }
      const entries: BgProcessEntry[] = [];
      for (const value of parsed) {
        if (!isValidEntry(value)) {
          if (
            typeof value === "object" &&
            value !== null &&
            "version" in value &&
            (value as { version?: unknown }).version !== 1
          ) {
            this.onWarning?.(`Ignoring unsupported background registry entry version`);
          }
          continue;
        }
        entries.push(normalizeEntry(value));
      }
      return entries;
    } catch (err: unknown) {
      if (err === strictError) throw err;
      this.onWarning?.(`Corrupted background registry (invalid JSON): ${this.paths.registryPath}`);
      return emptyOnCorruption();
    }
  }

  upsertEntry(entry: BgProcessEntry): void {
    if (!isValidEntry(entry)) throw new Error("Invalid background process entry");
    return this.withLock((registry) => {
      const normalized = normalizeEntry(entry);
      const entries = this.readEntries(registry, true).filter(
        (existing) => existing.id !== normalized.id
      );
      entries.push(normalized);
      this.saveEntries(registry, entries);
    });
  }

  updateEntry(id: string, patch: Partial<BgProcessEntry>): boolean {
    if (!isSafeBgId(id)) throw new Error("Invalid background process id");
    return this.withLock((registry) => {
      let updated = false;
      const entries = this.readEntries(registry, true).map((entry) => {
        if (entry.id !== id) return entry;
        updated = true;
        const next = normalizeEntry({ ...entry, ...patch, id, version: 1 });
        if (!isValidEntry(next)) throw new Error("Invalid background process entry update");
        return next;
      });
      if (updated) this.saveEntries(registry, entries);
      return updated;
    });
  }

  removeEntry(id: string): boolean {
    if (!isSafeBgId(id)) throw new Error("Invalid background process id");
    return this.withLock((registry) => {
      const entries = this.readEntries(registry, true);
      const next = entries.filter((entry) => entry.id !== id);
      if (next.length === entries.length) return false;
      this.saveEntries(registry, next);
      return true;
    });
  }

  findByRoute(hostname: string, pathPrefix: string): BgProcessEntry | undefined {
    const route = normalizeRoute({ hostname, pathPrefix });
    return this.loadEntries().find(
      (entry) =>
        entry.route?.hostname === route.hostname && entry.route.pathPrefix === route.pathPrefix
    );
  }
}
