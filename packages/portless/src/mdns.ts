import { spawn, spawnSync, type ChildProcess } from "node:child_process";

import { getLocalNetworkIp } from "./lan-ip.js";

export { getLocalNetworkIp };

type MdnsPublisher = {
  command: string;
  probeArgs: string[];
  missingReason: string;
  buildArgs: (fqdn: string, name: string, port: number, ip: string) => string[];
};

type LanIpMonitorOptions = {
  initialIp: string | null;
  intervalMs?: number;
  resolveIp?: () => Promise<string | null>;
  onChange: (nextIp: string | null, previousIp: string | null) => void;
  onError?: (error: unknown) => void;
};

/** Map of hostname -> running dns-sd/avahi child process. */
const activePublishers = new Map<string, ChildProcess>();

/** Polling interval (ms) for refreshing the auto-detected LAN IP. */
export const LAN_IP_POLL_INTERVAL_MS = 5000;

function getMdnsPublisher(): MdnsPublisher | null {
  if (process.platform === "darwin") {
    return {
      command: "dns-sd",
      probeArgs: ["-h"],
      missingReason: "dns-sd not found",
      buildArgs: (fqdn, name, port, ip) => [
        "-P",
        name,
        "_http._tcp",
        "local",
        port.toString(),
        fqdn,
        ip,
      ],
    };
  }

  if (process.platform === "linux") {
    return {
      command: "avahi-publish-address",
      probeArgs: ["--help"],
      missingReason:
        "avahi-publish-address not found. Install avahi-utils: sudo apt install avahi-utils",
      buildArgs: (fqdn, _name, _port, ip) => ["-R", fqdn, ip],
    };
  }

  return null;
}

function hasCommand(command: string, probeArgs: string[]): boolean {
  const result = spawnSync(command, probeArgs, {
    stdio: "ignore",
    timeout: 1000,
    windowsHide: true,
  });
  return (result.error as NodeJS.ErrnoException | undefined)?.code !== "ENOENT";
}

/**
 * Poll the default LAN IP and notify when it changes.
 *
 * Used only for auto-detected LAN mode so the daemon can follow Wi-Fi/IP
 * changes without changing the explicit `--ip` contract.
 */
export function startLanIpMonitor(options: LanIpMonitorOptions): { stop: () => void } {
  const resolveIp = options.resolveIp ?? getLocalNetworkIp;
  let currentIp = options.initialIp;
  let stopped = false;
  let polling = false;

  const poll = async () => {
    if (stopped || polling) return;
    polling = true;
    try {
      const nextIp = await resolveIp();
      if (stopped || nextIp === currentIp) return;
      const previousIp = currentIp;
      currentIp = nextIp;
      options.onChange(nextIp, previousIp);
    } catch (error) {
      options.onError?.(error);
    } finally {
      polling = false;
    }
  };

  const timer = setInterval(() => {
    void poll();
  }, options.intervalMs ?? LAN_IP_POLL_INTERVAL_MS);
  timer.unref?.();

  return {
    stop: () => {
      stopped = true;
      clearInterval(timer);
    },
  };
}

/**
 * Check if mDNS publishing is supported on the current platform.
 */
export function isMdnsSupported(): { supported: boolean; reason?: string } {
  const publisher = getMdnsPublisher();
  if (!publisher) {
    return { supported: false, reason: "mDNS publishing is not supported on this platform" };
  }

  if (!hasCommand(publisher.command, publisher.probeArgs)) {
    return { supported: false, reason: publisher.missingReason };
  }

  return { supported: true };
}

/**
 * Extract the service name from a hostname for dns-sd registration.
 * e.g., "myapp.local" -> "myapp", "api.myapp.local" -> "api.myapp"
 */
function serviceName(hostname: string): string {
  return hostname.replace(/\.local$/, "");
}

/**
 * Return an mDNS-publishable FQDN, or null outside the exact .local namespace.
 * LAN mode may route the same app under explicit custom suffixes and .local;
 * custom routes must not acquire a second, synthetic .local suffix.
 */
export function mdnsFqdn(hostname: string): string | null {
  return hostname.endsWith(".local") ? hostname : null;
}

/**
 * Publish an mDNS record for a hostname.
 *
 * On macOS: spawns `dns-sd -P` which publishes both a DNS-SD service record
 * and an A record mapping the hostname to the given IP.
 *
 * On Linux: spawns `avahi-publish-address` to create an mDNS A record.
 *
 * The child process stays alive to maintain the record. Call unpublish()
 * or cleanupAll() to remove it.
 */
export function publish(
  hostname: string,
  port: number,
  ip: string,
  onError?: (msg: string) => void
): void {
  // Don't double-publish
  if (activePublishers.has(hostname)) return;

  const fqdn = mdnsFqdn(hostname);
  if (!fqdn) return;
  const name = serviceName(fqdn);
  const publisher = getMdnsPublisher();
  if (!publisher) {
    return;
  }

  const child = spawn(publisher.command, publisher.buildArgs(fqdn, name, port, ip), {
    stdio: "ignore",
    detached: false,
  });

  // An old publisher can finish after a port or LAN IP change replaced it.
  child.on("error", (err) => {
    if (activePublishers.get(hostname) !== child) return;
    activePublishers.delete(hostname);
    const msg =
      (err as NodeJS.ErrnoException).code === "ENOENT"
        ? publisher.missingReason
        : `mDNS publish error for ${hostname}: ${err.message}`;
    onError?.(msg);
  });

  child.on("exit", () => {
    if (activePublishers.get(hostname) !== child) return;
    activePublishers.delete(hostname);
    onError?.(`mDNS publisher exited unexpectedly for ${hostname}`);
  });

  activePublishers.set(hostname, child);
}

/**
 * Unpublish a previously published mDNS record by killing its child process.
 */
export async function unpublish(hostname: string): Promise<void> {
  const child = activePublishers.get(hostname);
  if (!child) return;
  activePublishers.delete(hostname);
  await new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      child.off("exit", done);
      child.off("close", done);
      resolve();
    };
    const timer = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      done();
    }, 1000);
    child.once("exit", done);
    child.once("close", done);
    if (!child.kill("SIGTERM")) done();
  });
}

/**
 * Kill all active mDNS publisher processes. Called during proxy shutdown.
 */
export async function cleanupAll(): Promise<void> {
  await Promise.all([...activePublishers.keys()].map(unpublish));
}

/** Serialize reconciliation so an IP change never races its own teardown. */
export function createMdnsReconciler(port: number, onHealth: (error: string | null) => void) {
  let previousIp: string | null = null;
  let queue = Promise.resolve();
  let stopped = false;
  const failures = new Map<string, string>();
  const reconcile = (hostnames: readonly string[], ip: string | null) => {
    const desired = new Set(hostnames.filter(mdnsFqdn));
    queue = queue
      .then(async () => {
        if (stopped) return;
        const changing = ip !== previousIp;
        previousIp = ip;
        await Promise.all(
          getPublished()
            .filter((name) => changing || !desired.has(name))
            .map(unpublish)
        );
        if (stopped) return;
        for (const name of failures.keys())
          if (changing || !desired.has(name)) failures.delete(name);
        if (ip)
          for (const name of desired) {
            if (activePublishers.has(name)) {
              failures.delete(name);
              continue;
            }
            publish(name, port, ip, (error) => {
              failures.set(name, error);
              onHealth(error);
            });
          }
        onHealth(failures.values().next().value ?? null);
      })
      .catch((error) => onHealth(String(error)));
    return queue;
  };
  return {
    reconcile,
    async stop() {
      stopped = true;
      await queue;
      await cleanupAll();
    },
  };
}

/**
 * Return the list of currently published hostnames.
 */
export function getPublished(): string[] {
  return [...activePublishers.keys()];
}
