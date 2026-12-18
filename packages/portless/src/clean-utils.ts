import * as fs from "node:fs";
import * as path from "node:path";
import { openTrustedStateDir, type TrustedStateDir } from "./state-dir.js";
import { readProxyStateFrom, STATE_FILE } from "./proxy-state.js";
import { LEGACY_SYSTEM_STATE_DIR, USER_STATE_DIR } from "./cli-utils.js";

/** Filenames portless creates under a state directory (allowlisted for clean). */
const PORTLESS_STATE_FILES = [
  "routes.json",
  "compose-ports.json",
  STATE_FILE,
  "mdns.error",
  "tunnel-aliases.json",
  "proxy.pid",
  "proxy.port",
  "proxy.log",
  "proxy.tls",
  "proxy.custom-cert",
  "proxy.internal-pages-disabled",
  "proxy.tld",
  "proxy.tlds",
  "proxy.lan",
  "proxy.wildcard",
  "proxy.unprivileged",
  "proxy.hosts-sync-token",
  "proxy.hosts-sync-token.tmp",
  "ca.trusted",
  "ca.trust-refresh-pending",
  "ca-key.pem",
  "ca.pem",
  "server-key.pem",
  "server.pem",
  "server.csr",
  "server-ext.cnf",
  "ca.srl",
  "cloudflared.yml",
];

const STATE_LOCKS = [
  "compose-ports.lock",
  "routes.lock",
  "proxy.state.lock",
  "tunnel-aliases.lock",
  "ca.lock",
];
const CA_IDENTITY_FILES = new Set(["ca-key.pem", "ca.pem", "ca.trust-refresh-pending"]);
const BUNDLE_FILE = /^ca-bundle-[a-f0-9]{64}\.pem$/;
const TURBO_FILE = /^turbo-env-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\.cjs$/;

export type RemovePortlessStateFilesOptions = {
  preserveCAIdentity?: boolean;
};

export type CATrustRemovalResult = {
  removed: boolean;
  error?: string;
};

export interface CleanupPlan {
  directories: Map<string, string[]>;
  failures: string[];
}

/** Resolve each trusted directory once. Do not follow a redirected legacy system path. */
export function collectStateDirsForCleanupWithFailures(): CleanupPlan {
  const dirs = new Set<string>();
  const failures = new Set<string>();
  const add = (input?: string, followSymlinks = true) => {
    if (!input?.trim()) return;
    const dir = path.resolve(input.trim());
    const opened = openTrustedStateDir(dir, { followSymlinks });
    if (opened.status === "missing") return;
    if (opened.status !== "ok") {
      failures.add(dir);
      return;
    }
    dirs.add(opened.handle.canonical);
    opened.handle.close();
  };
  add(USER_STATE_DIR);
  add(LEGACY_SYSTEM_STATE_DIR, false);
  add(process.env.PORTLESS_STATE_DIR);
  const directories = new Map<string, string[]>();
  for (const dir of dirs) {
    // A nested lock or unsafe file invalidates the entire directory, including
    // any files already visited during preview.
    const selected: string[] = [];
    const rejected = visitState(dir, {}, selected);
    if (rejected.length) {
      for (const failure of rejected) failures.add(failure);
      continue;
    }
    directories.set(dir, selected);
  }
  return { directories, failures: [...failures] };
}

export function collectStateDirsForCleanup(): string[] {
  return [...collectStateDirsForCleanupWithFailures().directories.keys()];
}

/** Attempt CA trust removal wherever cleanup finds a CA certificate. */
export function attemptCATrustRemovalForCleanup(
  stateDirs: string[],
  untrust: (stateDir: string) => CATrustRemovalResult
): Map<string, CATrustRemovalResult> {
  const results = new Map<string, CATrustRemovalResult>();
  for (const stateDir of stateDirs) {
    const opened = openTrustedStateDir(stateDir, { followSymlinks: false });
    if (opened.status === "missing") continue;
    if (opened.status !== "ok") {
      results.set(stateDir, {
        removed: false,
        error: `Could not inspect CA certificate: ${opened.error}`,
      });
      continue;
    }
    let hasCA: boolean;
    try {
      const caPath = opened.handle.entryPath("ca.pem");
      if (fs.lstatSync(caPath).isSymbolicLink()) {
        results.set(stateDir, {
          removed: false,
          error: "Could not inspect CA certificate: refusing symlinked ca.pem",
        });
        continue;
      }
      hasCA = opened.handle.readFile("ca.pem") !== null;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      const message = error instanceof Error ? error.message : String(error);
      results.set(stateDir, {
        removed: false,
        error: `Could not inspect CA certificate: ${message}`,
      });
      continue;
    } finally {
      opened.handle.close();
    }
    if (hasCA) {
      try {
        results.set(stateDir, untrust(stateDir));
      } catch (error) {
        results.set(stateDir, { removed: false, error: String(error) });
      }
    }
  }
  return results;
}

/** A preview uses the same ownership checks and allowlist as the actual cleanup. */
function visitState(
  dir: string,
  options: RemovePortlessStateFilesOptions,
  preview?: string[]
): string[] {
  const opened = openTrustedStateDir(dir, { followSymlinks: false });
  if (opened.status === "missing") return [];
  if (opened.status !== "ok") return [dir];
  const failures: string[] = [];
  const { handle } = opened;
  function checkLocks(parent: TrustedStateDir, locks: string[]): boolean {
    const entries = parent.listEntries();
    for (const lock of locks) {
      if (!entries.includes(lock)) continue;
      const full = path.join(parent.canonical, lock);
      const stat = fs.lstatSync(parent.entryPath(lock));
      // A very recent lock can still be publishing its owner.
      if (
        stat.isSymbolicLink() ||
        Date.now() - stat.mtimeMs <= 10_000 ||
        parent.hasLiveLock(lock)
      ) {
        failures.push(full);
        return false;
      }
      if (preview) preview.push(full);
      else {
        // The lock implementation rechecks the owner and inode before reclaiming it.
        parent.withLock(lock, () => {});
      }
    }
    return true;
  }
  function visitFiles(parent: TrustedStateDir, matches: (name: string) => boolean) {
    for (const name of parent.listEntries().filter(matches)) {
      const full = path.join(parent.canonical, name);
      try {
        if (!parent.hasRegularFile(name)) failures.push(full);
        else if (preview) preview.push(full);
        else parent.removeFile(name);
      } catch {
        failures.push(full);
      }
    }
  }
  function visitChild(
    parent: TrustedStateDir,
    name: string,
    run: (child: TrustedStateDir) => void
  ) {
    try {
      const child = parent.openSubdir(name);
      if (!child) return;
      try {
        run(child);
      } finally {
        child.close();
      }
      if (!preview) fs.rmdirSync(parent.entryPath(name));
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      // Preserve unrelated user files, even in a generated subdirectory.
      if (code !== "ENOENT" && code !== "ENOTEMPTY" && code !== "EEXIST")
        failures.push(path.join(parent.canonical, name));
    }
  }
  try {
    if (!checkLocks(handle, STATE_LOCKS)) return failures;
    // A best-effort read could mistake a newer or corrupt snapshot for a stopped proxy.
    try {
      readProxyStateFrom(handle);
    } catch {
      return [path.join(handle.canonical, STATE_FILE)];
    }
    visitFiles(
      handle,
      (name) =>
        !(options.preserveCAIdentity && CA_IDENTITY_FILES.has(name)) &&
        (PORTLESS_STATE_FILES.includes(name) || BUNDLE_FILE.test(name) || TURBO_FILE.test(name))
    );
    visitChild(handle, "host-certs", (cache) => {
      visitFiles(cache, (name) => /^[a-z0-9_][a-z0-9_-]*\.(?:pem|csr|cnf)$/i.test(name));
    });
    visitChild(handle, "bg", (bg) => {
      if (!checkLocks(bg, ["registry.lock"])) return;
      visitFiles(
        bg,
        (name) => name === "registry.json" || /^[a-z0-9_.-]+\.ready\.json$/i.test(name)
      );
      visitChild(bg, "logs", (logs) => {
        visitFiles(logs, (name) => /^[a-z0-9_.-]+\.(?:stdout|stderr|bg)\.log$/i.test(name));
      });
    });
  } catch {
    failures.push(dir);
  } finally {
    handle.close();
  }
  return failures;
}

export function removePortlessStateFiles(
  dir: string,
  options: RemovePortlessStateFilesOptions = {}
): string[] {
  return visitState(dir, options);
}
