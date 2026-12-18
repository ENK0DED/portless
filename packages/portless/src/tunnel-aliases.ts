import {
  openTrustedStateDir,
  requireStateDir,
  withEnsuredStateDir,
  type TrustedStateDir,
} from "./state-dir.js";
import * as path from "node:path";
import type { TunnelAlias } from "./types.js";
import { FILE_MODE } from "./routes.js";
import { isProcessAlive, normalizePathPrefix } from "./utils.js";

function hasControlCharacters(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

export function normalizeTunnelHostname(value: string): string {
  const trimmed = value.trim().toLowerCase();
  if (
    trimmed === "" ||
    trimmed.includes("://") ||
    trimmed.includes("/") ||
    trimmed.includes("\\") ||
    trimmed.includes(":") ||
    trimmed.includes("*") ||
    /\s/.test(trimmed) ||
    hasControlCharacters(trimmed)
  ) {
    throw new Error(
      `Invalid tunnel hostname "${value}": use an exact hostname without scheme, port, path, wildcard, spaces, or control characters`
    );
  }

  const labels = trimmed.split(".");
  if (
    labels.some(
      (label) =>
        label === "" ||
        label.length > 63 ||
        !/^[a-z0-9-]+$/.test(label) ||
        label.startsWith("-") ||
        label.endsWith("-")
    )
  ) {
    throw new Error(`Invalid tunnel hostname "${value}": hostname labels are invalid`);
  }

  return trimmed;
}

function normalizeAlias(alias: TunnelAlias): TunnelAlias {
  const normalized: TunnelAlias = {
    externalHostname: normalizeTunnelHostname(alias.externalHostname),
    targetHostname: normalizeTunnelHostname(alias.targetHostname),
    targetPathPrefix: normalizePathPrefix(alias.targetPathPrefix),
  };
  if (alias.managed !== undefined) normalized.managed = alias.managed;
  if (alias.provider !== undefined) normalized.provider = alias.provider;
  if (alias.url !== undefined) normalized.url = alias.url;
  if (alias.tunnelPid !== undefined) normalized.tunnelPid = alias.tunnelPid;
  if (alias.routeOwnerPid !== undefined) normalized.routeOwnerPid = alias.routeOwnerPid;
  return normalized;
}

function isValidAlias(value: unknown): value is TunnelAlias {
  if (typeof value !== "object" || value === null) return false;
  const alias = value as TunnelAlias;
  if (typeof alias.externalHostname !== "string" || typeof alias.targetHostname !== "string") {
    return false;
  }
  if (alias.targetPathPrefix !== undefined && typeof alias.targetPathPrefix !== "string") {
    return false;
  }
  if (alias.managed !== undefined && typeof alias.managed !== "boolean") return false;
  if (
    alias.provider !== undefined &&
    alias.provider !== "ngrok" &&
    alias.provider !== "cloudflare"
  ) {
    return false;
  }
  if (alias.url !== undefined && typeof alias.url !== "string") return false;
  if (alias.tunnelPid !== undefined && typeof alias.tunnelPid !== "number") return false;
  if (alias.routeOwnerPid !== undefined && typeof alias.routeOwnerPid !== "number") return false;
  try {
    normalizeAlias(alias);
    return true;
  } catch {
    return false;
  }
}

export class TunnelAliasStore {
  readonly dir: string;
  private readonly aliasesPath: string;
  private readonly onWarning: ((message: string) => void) | undefined;

  constructor(dir: string, options?: { onWarning?: (message: string) => void }) {
    this.dir = dir;
    this.aliasesPath = path.join(dir, "tunnel-aliases.json");
    this.onWarning = options?.onWarning;
  }

  ensureDir(): void {
    requireStateDir(this.dir);
  }

  getAliasesPath(): string {
    return this.aliasesPath;
  }

  private withLock<T>(run: (handle: TrustedStateDir) => T): T {
    return withEnsuredStateDir(this.dir, (handle) =>
      handle.withLock("tunnel-aliases.lock", () => run(handle))
    );
  }

  private saveAliases(handle: TrustedStateDir, aliases: TunnelAlias[]): void {
    handle.writeAtomicFile("tunnel-aliases.json", JSON.stringify(aliases, null, 2), FILE_MODE);
  }

  loadAliases(strict = false): TunnelAlias[] {
    const opened = openTrustedStateDir(this.dir);
    if (opened.status === "missing") return [];
    if (opened.status !== "ok")
      throw new Error(`Cannot use state directory ${this.dir}: ${opened.error}`);
    try {
      return this.readAliases(opened.handle, strict);
    } finally {
      opened.handle.close();
    }
  }

  private readAliases(handle: TrustedStateDir, strict: boolean): TunnelAlias[] {
    const raw = handle.readFile("tunnel-aliases.json");
    if (!raw) return [];
    const strictError = new Error(
      `Refusing to modify a corrupt tunnel aliases file: ${this.aliasesPath}. ` +
        `Move or delete the file to reset alias state.`
    );
    const emptyOnCorruption = (): TunnelAlias[] => {
      if (strict) throw strictError;
      return [];
    };
    try {
      const parsed = JSON.parse(raw.toString("utf8")) as unknown;
      if (!Array.isArray(parsed)) {
        this.onWarning?.(`Corrupted tunnel aliases file (expected array): ${this.aliasesPath}`);
        return emptyOnCorruption();
      }
      return parsed.filter(isValidAlias).map(normalizeAlias);
    } catch (err: unknown) {
      if (err === strictError) throw err;
      this.onWarning?.(`Corrupted tunnel aliases file (invalid JSON): ${this.aliasesPath}`);
      return emptyOnCorruption();
    }
  }

  setAlias(alias: TunnelAlias): void {
    const normalized = normalizeAlias(alias);
    return this.withLock((handle) => {
      const aliases = this.readAliases(handle, true).filter(
        (entry) => entry.externalHostname !== normalized.externalHostname
      );
      aliases.push(normalized);
      this.saveAliases(handle, aliases);
    });
  }

  removeAlias(externalHostname: string): boolean {
    const normalizedExternal = normalizeTunnelHostname(externalHostname);
    return this.withLock((handle) => {
      const aliases = this.readAliases(handle, true);
      const filtered = aliases.filter((entry) => entry.externalHostname !== normalizedExternal);
      if (filtered.length === aliases.length) return false;
      this.saveAliases(handle, filtered);
      return true;
    });
  }

  removeManagedAlias(
    externalHostname: string,
    routeOwnerPid: number | undefined,
    stoppedPids: ReadonlySet<number>
  ): boolean {
    const normalizedExternal = normalizeTunnelHostname(externalHostname);
    return this.withLock((handle) => {
      const aliases = this.readAliases(handle, true);
      const filtered = aliases.filter(
        (entry) =>
          entry.externalHostname !== normalizedExternal ||
          !entry.managed ||
          (entry.tunnelPid !== undefined && !stoppedPids.has(entry.tunnelPid)) ||
          (routeOwnerPid !== undefined && entry.routeOwnerPid !== routeOwnerPid)
      );
      if (filtered.length === aliases.length) return false;
      this.saveAliases(handle, filtered);
      return true;
    });
  }

  /** A legacy alias may be the only remaining record of its tunnel helper. */
  pruneManagedAliases(
    stop: (pid: number) => void,
    stoppedPids = new Set<number>(),
    scope: "stale" | "all" = "stale"
  ): { removed: TunnelAlias[]; failed: number } {
    return this.withLock((handle) => {
      const aliases = this.readAliases(handle, true);
      const kept: TunnelAlias[] = [];
      const removed: TunnelAlias[] = [];
      let failed = 0;
      for (const alias of aliases) {
        if (
          !alias.managed ||
          (scope === "stale" &&
            (alias.routeOwnerPid === undefined || isProcessAlive(alias.routeOwnerPid)))
        ) {
          kept.push(alias);
          continue;
        }
        if (alias.tunnelPid && !stoppedPids.has(alias.tunnelPid)) {
          try {
            stop(alias.tunnelPid);
            stoppedPids.add(alias.tunnelPid);
          } catch (error) {
            kept.push(alias);
            failed++;
            this.onWarning?.(`Retaining ${alias.externalHostname} for retry: ${String(error)}`);
            continue;
          }
        }
        removed.push(alias);
      }
      if (removed.length > 0) this.saveAliases(handle, kept);
      return { removed, failed };
    });
  }
}
