import { parsePort, isProcessAlive } from "./utils.js";
import { getProcessStartTime } from "./process-group.js";
import { openTrustedStateDir, withEnsuredStateDir, type TrustedStateDir } from "./state-dir.js";
import { HOSTS_SYNC_AUTH_FILE, HOSTS_SYNC_AUTH_TEMP_FILE } from "./hosts-sync-auth.js";

export const DEFAULT_TLD = "localhost";
export const STATE_FILE = "proxy.state.json";
export const MAX_IDLE_EXIT_SECONDS = 2_147_483;
export const DEFAULT_IDLE_EXIT_SECONDS = 5;
export function parseIdleExitSeconds(value: string): number | null {
  const seconds = Number(value);
  return /^\d+$/.test(value.trim()) && seconds > 0 && seconds <= MAX_IDLE_EXIT_SECONDS
    ? seconds
    : null;
}

function readText(handle: TrustedStateDir, name: string): string {
  return (
    handle
      .readFile(name, 64 * 1024)
      ?.toString("utf8")
      .trim() ?? ""
  );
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

function readLegacyTldFromDir(handle: TrustedStateDir): string {
  try {
    const raw = readText(handle, TLD_FILE);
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
function readLegacyTlds(handle: TrustedStateDir): string[] {
  try {
    const raw = readText(handle, TLDS_FILE);
    if (!raw) return [readLegacyTldFromDir(handle)];
    const parsed = raw.startsWith("[")
      ? JSON.parse(raw)
      : raw
          .split(/\r?\n/)
          .flatMap((line) => line.split(","))
          .map((line) => line.trim())
          .filter(Boolean);
    if (!Array.isArray(parsed)) return [readLegacyTldFromDir(handle)];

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
    return [readLegacyTldFromDir(handle)];
  }
}

export interface ProxySettings {
  pid: number | null;
  startTime: string | null;
  port: number | null;
  idlePort: number | null;
  idleExit: number;
  tls: boolean;
  customCert: boolean;
  internalPagesDisabled: boolean;
  unprivileged: boolean;
  useWildcard: boolean;
  lanMode: boolean;
  lanIp: string | null;
  tlds: string[];
}

function defaults(): ProxySettings {
  return {
    pid: null,
    startTime: null,
    port: null,
    idlePort: null,
    idleExit: 0,
    tls: false,
    customCert: false,
    internalPagesDisabled: false,
    unprivileged: false,
    useWildcard: false,
    lanMode: false,
    lanIp: null,
    tlds: [DEFAULT_TLD],
  };
}

function pidFromText(raw: string): number | null {
  const pid = Number(raw);
  return /^\d+$/.test(raw) && pid > 0 && pid <= 0x7fffffff ? pid : null;
}

function legacy(handle: TrustedStateDir): ProxySettings {
  const read = (name: string) => readText(handle, name);
  return {
    ...defaults(),
    pid: pidFromText(read("proxy.pid")),
    port: parsePort(read("proxy.port")),
    tls: handle.hasRegularFile("proxy.tls"),
    customCert: handle.hasRegularFile("proxy.custom-cert"),
    internalPagesDisabled: handle.hasRegularFile("proxy.internal-pages-disabled"),
    useWildcard: handle.hasRegularFile("proxy.wildcard"),
    unprivileged: handle.hasRegularFile("proxy.unprivileged"),
    lanMode: handle.hasRegularFile("proxy.lan"),
    lanIp: read("proxy.lan") || null,
    tlds: readLegacyTlds(handle),
  };
}

/** Read one complete snapshot. A newer format must never be overwritten by this binary. */
export function readProxyStateFrom(handle: TrustedStateDir): ProxySettings {
  const raw = handle.readFile(STATE_FILE, 256 * 1024);
  if (!raw) return legacy(handle);
  const data = JSON.parse(raw.toString("utf8"));
  if (data?.version !== 1 || data.format !== "portless-fork")
    throw new Error("Unsupported proxy.state.json version. Use the version that created it.");
  const validPort = (p: unknown) => (typeof p === "number" ? parsePort(String(p)) : null);
  const pid = typeof data.pid === "number" ? pidFromText(String(data.pid)) : null;
  // A downgraded proxy may have taken over the directory after this snapshot.
  const marker = pidFromText(readText(handle, "proxy.pid"));
  if (marker !== null && marker !== pid && isProcessAlive(marker)) return legacy(handle);
  const lanMode = data.lanMode === true;
  const tlds = Array.isArray(data.tlds)
    ? data.tlds.filter((v: unknown) => typeof v === "string" && !validateTld(v))
    : [];
  return {
    pid,
    startTime: typeof data.startTime === "string" ? data.startTime : null,
    port: validPort(data.port),
    idlePort: validPort(data.idlePort),
    idleExit:
      typeof data.idleExit === "number" ? (parseIdleExitSeconds(String(data.idleExit)) ?? 0) : 0,
    tls: data.tls === true,
    customCert: data.customCert === true,
    internalPagesDisabled: data.internalPagesDisabled === true,
    unprivileged: data.unprivileged === true,
    useWildcard: data.useWildcard === true,
    lanMode,
    lanIp: lanMode && typeof data.lanIp === "string" ? data.lanIp : null,
    tlds: tlds.length ? [...new Set<string>(tlds)] : [DEFAULT_TLD],
  };
}

/** Publish a single authoritative record. Mirror the fork's older markers for older CLI clients. */
function write(handle: TrustedStateDir, s: ProxySettings): void {
  handle.writeAtomicFile(
    STATE_FILE,
    JSON.stringify({ version: 1, format: "portless-fork", ...s }) + "\n"
  );
  const put = (name: string, value: string | null) => {
    if (value === null) handle.removeFile(name);
    else handle.writeAtomicFile(name, value);
  };
  const custom = s.tlds.length !== 1 || s.tlds[0] !== DEFAULT_TLD;
  put("proxy.tld", custom ? s.tlds[0] : null);
  put("proxy.tlds", custom ? s.tlds.join("\n") + "\n" : null);
  put("proxy.lan", s.lanMode ? (s.lanIp ?? "") : null);
  put("proxy.wildcard", s.useWildcard ? "1" : null);
  put("proxy.tls", s.tls && !(s.port === null && s.unprivileged) ? "1" : null);
  put("proxy.custom-cert", s.customCert ? "1" : null);
  put("proxy.internal-pages-disabled", s.internalPagesDisabled ? "1" : null);
  put("proxy.unprivileged", s.unprivileged ? "1" : null);
  put("proxy.pid", s.pid === null ? null : String(s.pid));
  put("proxy.port", s.port === null ? null : String(s.port));
}

export class ProxyState {
  constructor(readonly dir: string) {}
  read(): ProxySettings {
    const opened = openTrustedStateDir(this.dir);
    if (opened.status !== "ok") return defaults();
    try {
      return readProxyStateFrom(opened.handle);
    } catch {
      return defaults();
    } finally {
      opened.handle.close();
    }
  }
  private mutate(
    transform: (previous: ProxySettings) => ProxySettings | null,
    cleanup = false
  ): boolean {
    return withEnsuredStateDir(this.dir, (handle) =>
      handle.withLock("proxy.state.lock", () => {
        const next = transform(readProxyStateFrom(handle));
        if (!next) return false;
        write(handle, next);
        if (cleanup) {
          handle.removeFile(HOSTS_SYNC_AUTH_FILE);
          handle.removeFile(HOSTS_SYNC_AUTH_TEMP_FILE);
          handle.removeFile("mdns.error");
        }
        return true;
      })
    );
  }
  publish(
    settings: Omit<ProxySettings, "idlePort" | "startTime" | "idleExit"> & { idleExit?: number }
  ): void {
    this.mutate((previous) => {
      if (
        previous.pid &&
        previous.pid !== settings.pid &&
        previous.startTime &&
        getProcessStartTime(previous.pid) === previous.startTime &&
        isProcessAlive(previous.pid)
      ) {
        throw new Error("Another live proxy owns this state directory.");
      }
      return {
        ...settings,
        idlePort: null,
        idleExit: settings.idleExit ?? 0,
        startTime: settings.pid ? getProcessStartTime(settings.pid) : null,
      };
    });
  }
  update(changes: Partial<ProxySettings>): void {
    this.mutate((previous) => ({ ...previous, ...changes }));
  }
  setLanIp(ip: string | null, pid = process.pid): void {
    this.mutate((previous) => (previous.pid === pid ? { ...previous, lanIp: ip } : null));
  }
  reset(options: { keepSettings?: boolean; expectedPid?: number | null } = {}): boolean {
    return this.mutate((previous) => {
      if (options.expectedPid !== undefined && previous.pid !== options.expectedPid) return null;
      if (options.keepSettings)
        return {
          ...previous,
          pid: null,
          startTime: null,
          idlePort: previous.port ?? previous.idlePort,
          port: null,
        };
      return {
        ...defaults(),
        unprivileged: previous.unprivileged,
        tls: previous.unprivileged && previous.tls,
        idleExit: previous.idleExit,
      };
    }, true);
  }
}
