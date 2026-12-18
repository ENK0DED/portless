import * as fs from "node:fs";
import * as dns from "node:dns";
import * as path from "node:path";

const isWindows = process.platform === "win32";

const HOSTS_PATH = isWindows
  ? path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "drivers", "etc", "hosts")
  : "/etc/hosts";
const LOOPBACK_ADDRESS = "127.0.0.1";
const MARKER_START = "# portless-start";
const MARKER_END = "# portless-end";

/** Only a missing file is empty. Propagate other errors to prevent data loss. */
function readHostsFile(hostsPath: string): string {
  try {
    return fs.readFileSync(hostsPath, "utf-8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "";
    throw error;
  }
}

/** Only a single, ordered pair of standalone marker lines is safe to edit. */
function managedRange(content: string): { start: number; end: number } | null | false {
  const start = content.indexOf(MARKER_START);
  const end = content.indexOf(MARKER_END);
  if (start === -1 && end === -1) return null;
  if (
    start === -1 ||
    end <= start ||
    start !== content.lastIndexOf(MARKER_START) ||
    end !== content.lastIndexOf(MARKER_END)
  )
    return false;
  const standalone = (index: number, marker: string) => {
    const next = content.indexOf("\n", index);
    return (
      content.slice(content.lastIndexOf("\n", index) + 1, next < 0 ? undefined : next).trim() ===
      marker
    );
  };
  if (!standalone(start, MARKER_START) || !standalone(end, MARKER_END)) return false;
  return { start, end };
}

/**
 * Extract the portless-managed block from /etc/hosts content.
 * Returns the lines between the markers (exclusive), or an empty array
 * if no managed block exists.
 */
export function extractManagedBlock(content: string): string[] {
  const range = managedRange(content);
  if (!range) return [];
  const block = content.slice(range.start + MARKER_START.length, range.end);
  return block
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
}

/**
 * Remove the portless-managed block from /etc/hosts content and return
 * the cleaned content with trailing newlines normalized.
 */
export function removeBlock(content: string): string {
  const range = managedRange(content);
  if (!range) return content;
  const before = content.slice(0, range.start);
  const after = content.slice(range.end + MARKER_END.length);
  return (before + after).replace(/\n{3,}/g, "\n\n").trimEnd() + "\n";
}

/**
 * Build a portless-managed block for the given hostnames.
 */
export function buildBlock(hostnames: string[]): string {
  const uniqueHostnames = deduplicateHostnames(hostnames);
  if (uniqueHostnames.length === 0) return "";
  const entries = uniqueHostnames
    .map((h) => `${LOOPBACK_ADDRESS} ${assertSafeHostsHostname(h)}`)
    .join("\n");
  return `${MARKER_START}\n${entries}\n${MARKER_END}`;
}

/** Return hostnames in input order without duplicate entries. */
export function deduplicateHostnames(hostnames: readonly string[]): string[] {
  return [...new Set(hostnames)];
}

/**
 * Hosts file writes can run with elevated privileges, so this boundary validates
 * route hostnames again even though normal CLI paths already call parseHostname.
 */
function assertSafeHostsHostname(hostname: string): string {
  if (hostname.length === 0 || hostname.length > 253) {
    throw new Error(`Unsafe hostname for hosts file: ${JSON.stringify(hostname)}`);
  }
  if (hostname.includes("..")) {
    throw new Error(`Unsafe hostname for hosts file: ${JSON.stringify(hostname)}`);
  }

  const labels = hostname.split(".");
  for (const label of labels) {
    if (
      label.length === 0 ||
      label.length > 63 ||
      !/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/i.test(label)
    ) {
      throw new Error(`Unsafe hostname for hosts file: ${JSON.stringify(hostname)}`);
    }
  }

  return hostname;
}

/**
 * Whether the proxy should write route hostnames to the hosts file.
 * Disabled only when `PORTLESS_SYNC_HOSTS` is `0` or `false` (opt-out).
 */
export function shouldAutoSyncHosts(syncVal: string | undefined): boolean {
  return syncVal !== "0" && syncVal !== "false";
}

/**
 * Whether the managed block is exactly these hostnames, with every hostname
 * mapped to loopback. A stale extra entry is not a match because it would keep
 * a removed route resolving indefinitely.
 */
export function blockMatchesHostnames(content: string, hostnames: string[]): boolean {
  const range = managedRange(content);
  if (range === false) return false;
  if (hostnames.length === 0) return range === null;
  const lines = extractManagedBlock(content);
  const wanted = new Set(hostnames);
  if (wanted.size !== hostnames.length) return false;

  const seen = new Set<string>();
  for (const line of lines) {
    const uncommented = line.split("#", 1)[0].trim();
    if (!uncommented) continue;
    const tokens = uncommented.split(/\s+/);
    const [address, ...aliases] = tokens;
    if (address !== LOOPBACK_ADDRESS || aliases.length === 0) return false;

    for (const hostname of aliases) {
      if (!wanted.has(hostname) || seen.has(hostname)) return false;
      seen.add(hostname);
    }
  }

  return seen.size === wanted.size;
}

/**
 * Rewrite the managed block and verify it. Only permission errors warrant
 * asking for elevation in the CLI.
 *
 * Writes are in place, not a temp file plus rename: a rename would replace the
 * file with a new inode and drop its mode, owner, ACLs and any symlink. The
 * optional path lets tests use a real file instead of the system hosts file.
 */
export function syncHostsFileResult(
  hostnames: string[],
  hostsPath = HOSTS_PATH
): "ok" | "ambiguous" | "permission" | "failed" {
  try {
    const uniqueHostnames = deduplicateHostnames(hostnames);
    const content = readHostsFile(hostsPath);
    if (managedRange(content) === false) return "ambiguous";
    if (blockMatchesHostnames(content, uniqueHostnames)) return "ok";
    const cleaned = removeBlock(content);
    const prefix = cleaned.trim() === "" ? "" : cleaned.trimEnd() + "\n\n";
    const next =
      uniqueHostnames.length === 0 ? cleaned : prefix + buildBlock(uniqueHostnames) + "\n";
    fs.writeFileSync(hostsPath, next);
    // Compare the entire file so a partial write cannot masquerade as cleanup.
    return fs.readFileSync(hostsPath, "utf-8") === next ? "ok" : "failed";
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === "EACCES" || code === "EPERM" ? "permission" : "failed";
  }
}

export function syncHostsFile(hostnames: string[], hostsPath = HOSTS_PATH): boolean {
  return syncHostsFileResult(hostnames, hostsPath) === "ok";
}

/**
 * Remove the portless-managed block from /etc/hosts.
 * Returns true on success, false on failure.
 */
export function cleanHostsFile(hostsPath = HOSTS_PATH): boolean {
  return syncHostsFile([], hostsPath);
}

/**
 * Return the current portless-managed hostnames from /etc/hosts.
 * A read failure returns an empty array for best-effort callers; it does not
 * prove that the hosts file is empty or was read successfully.
 */
export function getManagedHostnames(hostsPath = HOSTS_PATH): string[] {
  let content: string;
  try {
    content = readHostsFile(hostsPath);
  } catch {
    return [];
  }
  return extractManagedBlock(content).flatMap((line) => {
    const [, ...aliases] = line.split("#", 1)[0].trim().split(/\s+/);
    return aliases;
  });
}

/**
 * Check whether the system DNS resolver selects an address where the local
 * proxy listens.
 */
export function checkHostResolution(hostname: string): Promise<boolean> {
  return new Promise((resolve) => {
    dns.lookup(hostname, (err, address) => {
      if (err) {
        resolve(false);
        return;
      }
      resolve(address === "127.0.0.1" || address === "::1");
    });
  });
}
