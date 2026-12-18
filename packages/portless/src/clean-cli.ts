import { stopBgEntriesForState } from "./bg.js";
import { untrustCA } from "./certs.js";
import { getProcessStartTime, isProxyRunning, isWindows } from "./cli-utils.js";
import colors from "./colors.js";
import { HOSTS_DISPLAY } from "./hosts-cli.js";
import { ProxyState } from "./proxy-state.js";
import { cleanupRouteSharing } from "./route-cleanup.js";
import { RouteStore } from "./routes.js";
import type { ServiceUninstallResult } from "./service.js";
import { TunnelAliasStore } from "./tunnel-aliases.js";
import { stopTunnelPid } from "./tunnel.js";
import { isProcessAlive } from "./utils.js";
import {
  attemptCATrustRemovalForCleanup,
  collectStateDirsForCleanupWithFailures,
  removePortlessStateFiles,
} from "./clean-utils.js";

interface CleanDependencies {
  stopProxy(store: RouteStore, port: number, tls: boolean): Promise<void>;
  uninstallService(): ServiceUninstallResult;
  uninstallWithSudo(reason: string): boolean;
  cleanHosts(): boolean;
}

function removeStartupService(deps: CleanDependencies): boolean {
  const serviceResult = deps.uninstallService();
  if (serviceResult.removed) {
    console.log(colors.green("Removed startup service."));
  } else if (serviceResult.needsElevation && !isWindows && (process.getuid?.() ?? -1) !== 0) {
    if (!deps.uninstallWithSudo("Removing the startup service requires elevated privileges.")) {
      console.error(colors.red("Failed to remove startup service with sudo."));
      return false;
    }
  } else if (serviceResult.error) {
    const adminHint = isWindows ? " Run as Administrator and try again." : "";
    const message = `Could not remove startup service: ${serviceResult.error}${adminHint}`;
    console.error(colors.red(message));
    return false;
  }
  return true;
}

export async function handleClean(args: string[], deps: CleanDependencies): Promise<void> {
  if (args[1] === "--help" || args[1] === "-h") {
    console.log(`
${colors.bold("portless clean [--dry-run]")} - Remove portless artifacts from this machine.

Stops the proxy if it is running, uninstalls the startup service if installed,
removes the local CA from the OS trust store when it was installed by portless,
deletes known files under state directories (~/.portless, the system state
directory, and PORTLESS_STATE_DIR when set), and removes the portless block
from ${HOSTS_DISPLAY}.

If a directory is unsafe or locked, clean skips it, keeps the startup service,
active proxies and hosts block, and exits with status 1 after cleaning other
verified directories. Repair ambiguous hosts markers manually before retrying.

Only allowlisted filenames under each state directory are deleted. Custom
certificate paths from --cert and --key are never removed. If trust removal
fails, the CA certificate and key are retained so clean can safely retry.
On macOS, clean selects each local CA by its SHA-256 fingerprint.

macOS/Linux may prompt for sudo when the proxy, trust store, or ${HOSTS_DISPLAY}
require elevated privileges. On Windows, run as Administrator if needed.

${colors.bold("Usage:")}
  ${colors.accent("portless clean [--dry-run]")}

${colors.bold("Options:")}
  --dry-run              Preview cleanup without stopping, deleting or elevating
  --help, -h             Show this help
`);
    process.exit(0);
  }

  const dryRun = args[1] === "--dry-run";
  if (args.length > (dryRun ? 2 : 1)) {
    console.error(colors.red(`Error: Unknown argument "${args[dryRun ? 2 : 1]}".`));
    console.error(colors.accent("  portless clean --help"));
    process.exit(1);
  }

  const plan = collectStateDirsForCleanupWithFailures();
  const partial = plan.failures.length > 0;
  let failed = partial;
  function reportFailure(message: string) {
    failed = true;
    console.error(colors.red(message));
  }

  if (partial) {
    for (const file of plan.failures) {
      reportFailure(`Cannot safely clean ${file}. Check ownership, permissions and active locks.`);
    }
    console.warn(
      colors.yellow("Keeping the startup service, active proxies and managed hosts block.")
    );
  }
  if (dryRun) {
    console.log("Dry run. No changes will be made.");
    if (!partial)
      console.log(
        "Would remove any installed startup service, stop tracked proxies and clean the managed hosts block."
      );
    console.log(
      "Would stop background apps and shares and remove local CA trust in selected directories."
    );
  } else if (!partial && !removeStartupService(deps)) {
    process.exitCode = 1;
    return;
  }

  let selected = 0;
  for (const [dir, files] of plan.directories) {
    try {
      const state = new ProxyState(dir).read();
      // A retained service could restart the proxy while we delete its files.
      if (partial && state.pid !== null && isProcessAlive(state.pid)) {
        reportFailure(`Keeping ${dir} while proxy PID ${state.pid} is active.`);
        continue;
      }
      if (dryRun) {
        for (const filename of files) console.log(`Would remove ${filename}`);
        selected += files.length;
        continue;
      }
      const store = new RouteStore(dir, { onWarning: reportFailure });
      if (state.port !== null) {
        if (state.pid === null && (await isProxyRunning(state.port))) {
          reportFailure(`Cannot verify the proxy owner on port ${state.port}. Retaining ${dir}.`);
          continue;
        }
        if (state.pid !== null) {
          if (isProcessAlive(state.pid)) {
            if (
              !(await isProxyRunning(state.port)) ||
              (state.startTime && getProcessStartTime(state.pid) !== state.startTime)
            ) {
              reportFailure(`Cannot verify proxy PID ${state.pid}. Retaining ${dir}.`);
              continue;
            }
            await deps.stopProxy(store, state.port, state.tls);
            const deadline = Date.now() + 5000;
            while (Date.now() < deadline && (await isProxyRunning(state.port))) {
              await new Promise((resolve) => setTimeout(resolve, 100));
            }
            if (await isProxyRunning(state.port)) {
              reportFailure(`Proxy still running on port ${state.port}. Retaining ${dir}.`);
              continue;
            }
          }
        }
      } else if (state.pid !== null && isProcessAlive(state.pid)) {
        reportFailure(`Cannot verify the port for proxy PID ${state.pid}. Retaining ${dir}.`);
        continue;
      }

      const result = await stopBgEntriesForState(dir);
      if (result.stopped > 0)
        console.log(colors.green(`Stopped ${result.stopped} background app(s).`));
      if (result.failed > 0) {
        reportFailure(`Could not stop ${result.failed} background app(s). Retaining ${dir}.`);
        continue;
      }

      const tunnelAliasStore = new TunnelAliasStore(dir, { onWarning: reportFailure });
      const stopped = new Set<number>();
      const failedRoutes = store.cleanupAllSharing((route) =>
        cleanupRouteSharing(route, { tunnelAliasStore, stoppedPids: stopped })
      );
      const { failed: failedAliases } = tunnelAliasStore.pruneManagedAliases(
        stopTunnelPid,
        stopped,
        "all"
      );
      if (failedRoutes || failedAliases) {
        reportFailure(`Sharing cleanup incomplete. Retaining ${dir} for retry.`);
        continue;
      }

      const trust = attemptCATrustRemovalForCleanup([dir], untrustCA).get(dir);
      if (trust?.removed)
        console.log(colors.green("Removed local CA from the system trust store."));
      else if (trust)
        reportFailure(
          `Could not remove CA trust in ${dir}: ${trust.error ?? "unknown error"}. Retained CA identity files for retry.`
        );
      const failures = removePortlessStateFiles(dir, {
        preserveCAIdentity: !!trust && !trust.removed,
      });
      for (const file of failures) reportFailure(`Could not remove ${file}.`);
      if (!failures.length && (!trust || trust.removed))
        console.log(colors.green(`Removed portless state files from ${dir}.`));
    } catch (error) {
      reportFailure(
        `Could not finish cleanup in ${dir}. Retaining state for retry. ${String(error)}`
      );
    }
  }

  if (dryRun && !selected) console.log("No state files selected.");
  if (!dryRun && !failed && !deps.cleanHosts()) failed = true;
  if (failed) process.exitCode = 1;
  else if (!dryRun) console.log(colors.green("Clean finished."));
}
