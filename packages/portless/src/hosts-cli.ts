import colors from "./colors.js";
import { syncHostsFileResult } from "./hosts.js";

const isWindows = process.platform === "win32";
export const HOSTS_DISPLAY = isWindows ? "hosts file" : "/etc/hosts";

/** Share the permission check between hosts sync, hosts clean and full cleanup. */
export function updateHosts(
  command: "sync" | "clean",
  hostnames: string[],
  elevate: (command: "sync" | "clean") => boolean,
  hostsPath?: string
): boolean {
  const result = syncHostsFileResult(hostnames, hostsPath);
  if (result === "ambiguous") {
    console.error(
      colors.red(
        `Ambiguous portless block in ${HOSTS_DISPLAY}. Repair the # portless-start and # portless-end markers manually, then retry.`
      )
    );
    return false;
  }
  if (result === "permission" && !isWindows && process.getuid?.() !== 0) {
    if (elevate(command)) return true;
  }
  if (result !== "ok") {
    const hint = result === "permission" && isWindows ? " (run as Administrator)" : "";
    console.error(colors.red(`Failed to update ${HOSTS_DISPLAY}${hint}.`));
    return false;
  }
  if (command === "clean") {
    console.log(colors.green(`Removed portless entries from ${HOSTS_DISPLAY}.`));
  } else if (hostnames.length === 0) {
    console.log(colors.yellow(`No active routes. ${HOSTS_DISPLAY} has no portless entries.`));
  } else {
    console.log(colors.green(`Synced ${hostnames.length} hostname(s) to ${HOSTS_DISPLAY}:`));
    for (const hostname of hostnames) console.log(colors.accent(`  127.0.0.1 ${hostname}`));
  }
  return true;
}
