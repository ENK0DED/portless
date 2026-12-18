#!/usr/bin/env node

declare const __VERSION__: string;

import { createIdleExitTracker, holdProxyLease } from "./idle-exit.js";
import { ProxyState, parseIdleExitSeconds, DEFAULT_IDLE_EXIT_SECONDS } from "./proxy-state.js";
import { withTrustedStateDir, withEnsuredStateDir } from "./state-dir.js";
import {
  normalizeTlds,
  primaryTld,
  resolveProxyConfig,
  type ProxyConfig,
  type ProxyConfigExplicitness,
} from "./proxy-mode.js";
import colors from "./colors.js";
import * as fs from "node:fs";
import * as path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import {
  createSNICallback,
  ensureCerts,
  isCATrusted,
  nssCertutilMissingWarning,
  trustCA,
  untrustCA,
} from "./certs.js";
import { createHttpRedirectServer, createProxyServer } from "./proxy.js";
import type { RouteProtocol, TunnelAlias, TunnelProviderName } from "./types.js";
import {
  formatUptime,
  formatUrl,
  isErrnoException,
  isProcessAlive,
  normalizePathPrefix,
  parseHostname,
  parseHostnames,
  parsePort,
} from "./utils.js";
import { getUrl } from "./api.js";
import {
  syncHostsFile,
  cleanHostsFile,
  shouldAutoSyncHosts,
  deduplicateHostnames,
} from "./hosts.js";
import {
  generateHostsSyncToken,
  readHostsSyncToken,
  writeHostsSyncToken,
} from "./hosts-sync-auth.js";
import {
  FILE_MODE,
  RouteConflictError,
  RouteStore,
  hasDeadRouteOwner,
  type RouteMapping,
} from "./routes.js";
import { TunnelAliasStore, normalizeTunnelHostname } from "./tunnel-aliases.js";
import {
  ensureTunnelProviderAvailable,
  getTunnelProvider,
  stopTunnelPid,
  stopTunnelProcess,
  type TunnelInstance,
} from "./tunnel.js";
import {
  ensureTailscaleReady,
  findAvailableServePort,
  formatTailscaleUrl,
  getUsedServePorts,
  registerService,
  registerFunnel,
  registerServe,
  unregisterTailscale,
  buildTailscaleServiceName,
  type ServeScheme,
} from "./tailscale.js";
import { ensureNgrokAvailable, startNgrok, stopNgrokProcess } from "./ngrok.js";
import { ensureNetbirdReady, startNetbirdExpose, stopNetbirdExpose } from "./netbird.js";
import {
  inferProjectName,
  applyWorktreePrefix,
  buildPeerUrlEnv,
  detectWorktreePrefix,
  resolveWorktreeFlat,
  truncateLabel,
  sanitizeForHostname,
  WorktreePrefixError,
} from "./auto.js";
import type { WorktreePrefix } from "./auto.js";
import {
  buildProxyStartConfig,
  buildSudoEnvArgs,
  canBindProxyPort,
  canBindWithoutRoot,
  isUnprivilegedEnvEnabled,
  readUnprivilegedMarker,
  BLOCKED_PORTS,
  DEFAULT_TLD,
  FALLBACK_PROXY_PORT,
  getProxyStatus,
  INTERNAL_LAN_IP_ENV,
  INTERNAL_LAN_IP_FLAG,
  PRIVILEGED_PORT_THRESHOLD,
  getRiskyTldReason,
  WAIT_FOR_PROXY_INTERVAL_MS,
  WAIT_FOR_PROXY_MAX_ATTEMPTS,
  discoverState,
  readPortFromDir,
  getProtocolPort,
  appPortKey,
  findFreePort,
  resolveAppPortAllocation,
  findPidOnPort,
  findPidsOnPort,
  findSelfDaemonizedListener,
  getConfiguredTldEnv,
  getDefaultPort,
  caRegeneratedRestartHint,
  getDefaultTlds,
  formatMdnsUnavailableWarning,
  getProxyBindTargets,
  hasConfiguredTldEnv,
  hasPlaceholders,
  injectPackageScriptFrameworkFlags,
  injectFrameworkFlags,
  hasHelpFlag,
  isHttpsEnvDisabled,
  isPortListening,
  isWildcardEnvEnabled,
  isLanEnvEnabled,
  isProxyRunning,
  isStateDirProxyRunning,
  isExplicitStateDirEmpty,
  isWindows,
  killTree,
  SIGNAL_CODES,
  listenOnProxyInterface,
  hasLanMarker,
  readPersistedProxyState,
  reportHostsSync,
  readWildcardMarker,
  cmdEscape,
  cmdEscapeCommand,
  resolveWindowsExecutable,
  resolveStateDir,
  replacePlaceholders,
  resolveFrameworkBasename,
  spawnCommand,
  getProcessStartTime,
  guardWindowsOrphans,
  killOrphanedProcessGroup,
  augmentedPath,
  parseTldList,
  syncHostsWithWarning,
  waitForProxy,
} from "./cli-utils.js";
import type { AppPortAllocation } from "./cli-utils.js";
import {
  attemptCATrustRemovalForCleanup,
  collectStateDirsForCleanupWithFailures,
  removePortlessStateFiles,
} from "./clean-utils.js";
import {
  getLocalNetworkIp,
  isMdnsSupported,
  createMdnsReconciler,
  startLanIpMonitor,
} from "./mdns.js";
import {
  loadConfig,
  resolveAppConfig,
  withRootAppPortDefaults,
  resolveScriptCommand,
  hasScript,
  isServerCommand,
  splitCommand,
  detectPackageManager,
  loadPackagePortlessConfig,
  ConfigValidationError,
} from "./config.js";
import type { AppConfig, WorktreeBranchMode } from "./config.js";
import { findWorkspaceRoot, discoverWorkspacePackages } from "./workspace.js";
import type { WorkspacePackage } from "./workspace.js";
import { publishTurboEnv, canRunRootScript, childCaBundle, hasTurboConfig } from "./turbo.js";
import type { ManifestEntry } from "./turbo.js";
import { formatViteAllowedHosts } from "./vite.js";
import { buildServiceUninstallSudoArgs, handleService, tryUninstallService } from "./service.js";
import {
  buildUpArgs,
  composeGlobalError,
  explicitProject,
  isDetachedUp,
  isGlobalFlagSet,
  parseContainers,
  planCompose,
  readsComposeFromStdin,
  routePort,
  splitComposeArgs,
  type ComposeContainers,
  type ComposeModel,
} from "./compose.js";
import { reserveComposePorts, releaseComposePorts } from "./compose-state.js";
import { runMcp } from "./mcp.js";
import { handleBg, pruneBgEntriesForState, stopBgEntriesForState } from "./bg.js";
import { routeProviders } from "./route-providers.js";
import { DeadOwnerSharingStopper, cleanupRouteSharing } from "./route-cleanup.js";
import { PORTLESS_BG_ID_ENV, PORTLESS_BG_READY_PATH_ENV, writeBgReadyFile } from "./bg-ready.js";
import {
  collectDoctorSnapshot,
  evaluateDoctor,
  type DoctorFinding,
  type DoctorStatus,
} from "./doctor.js";

const chalk = colors;

type LoadedAppConfig = {
  config: AppConfig;
  sourceLabel: string;
  worktreeFlat?: boolean;
  worktreeBranch?: WorktreeBranchMode;
};

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

/** Display-friendly hosts file path. */
const WHOLE_APP_TUNNEL_NOTICE =
  "  Notice: the tunnel exposes the whole app, including paths outside the route prefix.";
const HOSTS_DISPLAY = isWindows ? "hosts file" : "/etc/hosts";

/**
 * Interval (ms) at which the proxy daemon checks whether the owner of any
 * served route has died, so a killed owner stops being served within about a
 * second even though the routes file did not change.
 */
const OWNER_CHECK_INTERVAL_MS = 1000;

/** Default interval (seconds) for the proxy's background stale-route sweep. */
const DEFAULT_ROUTES_CLEANUP_INTERVAL_SECONDS = 300;

/** Grace period (ms) for connections to drain before force-exiting the proxy. */
const EXIT_TIMEOUT_MS = 2000;

/** Timeout (ms) for the sudo spawn when auto-starting the proxy. */
const SUDO_SPAWN_TIMEOUT_MS = 30_000;

function formatTldList(tlds: readonly string[]): string {
  return tlds.map((tld) => `.${tld}`).join(", ");
}

function readCurrentProxyConfig(dir: string): ProxyConfig {
  const state = new ProxyState(dir).read();
  return {
    useHttps: state.tls,
    customCertPath: null,
    customKeyPath: null,
    lanMode: state.lanMode,
    lanIp: state.lanIp,
    lanIpExplicit: false,
    tld: primaryTld(state.tlds),
    tlds: state.tlds,
    tldsExplicit: true,
    useWildcard: state.useWildcard,
    unprivileged: state.unprivileged,
  };
}

function getProxyConfigMismatchMessages(
  desiredConfig: ProxyConfig,
  actualConfig: ProxyConfig,
  explicit: ProxyConfigExplicitness
): string[] {
  const messages: string[] = [];

  if (explicit.unprivileged && desiredConfig.unprivileged !== actualConfig.unprivileged) {
    messages.push("requested unprivileged mode differs from the running proxy");
  }

  if (explicit.lanMode && desiredConfig.lanMode !== actualConfig.lanMode) {
    messages.push(
      desiredConfig.lanMode
        ? "requested LAN mode, but the running proxy is not using LAN mode"
        : "requested non-LAN mode, but the running proxy is using LAN mode"
    );
  }

  if (explicit.lanIp && desiredConfig.lanIp !== actualConfig.lanIp) {
    messages.push(
      `requested LAN IP ${desiredConfig.lanIp}, but the running proxy is using ${actualConfig.lanIp ?? "auto-detected LAN mode"}`
    );
  }

  if (explicit.useHttps && desiredConfig.useHttps !== actualConfig.useHttps) {
    messages.push(
      desiredConfig.useHttps
        ? "requested HTTPS, but the running proxy is using HTTP"
        : "requested HTTP, but the running proxy is using HTTPS"
    );
  }

  if (
    explicit.tld &&
    (desiredConfig.tlds.length !== actualConfig.tlds.length ||
      desiredConfig.tlds.some((tld, index) => tld !== actualConfig.tlds[index]))
  ) {
    messages.push(
      `requested ${formatTldList(desiredConfig.tlds)}, but the running proxy is using ${formatTldList(actualConfig.tlds)}`
    );
  }

  if (explicit.useWildcard && desiredConfig.useWildcard !== actualConfig.useWildcard) {
    messages.push(
      desiredConfig.useWildcard
        ? "requested wildcard routing, but the running proxy is using strict routing"
        : "requested strict routing, but the running proxy is using wildcard routing"
    );
  }

  return messages;
}

function needsHostsPrivileges(config: ProxyConfig): boolean {
  return (
    shouldAutoSyncHosts(process.env.PORTLESS_SYNC_HOSTS) &&
    config.tlds.some((suffix) => suffix !== DEFAULT_TLD && !(config.lanMode && suffix === "local"))
  );
}

/** How to avoid sudo when only the file sync needs root, not the port. */
function formatRootSkipHint(proxyPort: number): string {
  return `(Port ${proxyPort} does not need root, so a different port will not skip sudo. To skip it, set PORTLESS_SYNC_HOSTS=0, pass --unprivileged, or use the default .${DEFAULT_TLD} suffix)`;
}

function formatProxyStartCommand(proxyPort: number, config: ProxyConfig): string {
  const needsSudo =
    !config.unprivileged &&
    !isWindows &&
    (needsHostsPrivileges(config) || proxyPort < PRIVILEGED_PORT_THRESHOLD);
  const { args } = buildProxyStartConfig({
    useHttps: config.useHttps,
    customCertPath: config.customCertPath,
    customKeyPath: config.customKeyPath,
    lanMode: config.lanMode,
    lanIp: config.lanIpExplicit ? config.lanIp : null,
    lanIpExplicit: config.lanIpExplicit,
    tld: config.tld,
    tlds: config.tlds,
    tldsExplicit: config.tldsExplicit,
    useWildcard: config.useWildcard,
    unprivileged: config.unprivileged,
    includePort: proxyPort !== getDefaultPort(config.useHttps),
    proxyPort,
  });
  return `${needsSudo ? "sudo " : ""}portless proxy start${args.length > 0 ? ` ${args.join(" ")}` : ""}`;
}

function printProxyConfigMismatch(
  proxyPort: number,
  desiredConfig: ProxyConfig,
  messages: string[]
): never {
  const needsSudo = !isWindows && proxyPort < PRIVILEGED_PORT_THRESHOLD;
  const portFlag = proxyPort !== getDefaultPort(desiredConfig.useHttps) ? ` -p ${proxyPort}` : "";
  console.error(
    chalk.yellow(`Proxy is already running on port ${proxyPort} with a different config.`)
  );
  for (const message of messages) {
    console.error(chalk.yellow(`- ${message}`));
  }
  console.error(chalk.blue("Stop it first, then restart with the desired settings:"));
  console.error(chalk.accent(`  ${needsSudo ? "sudo " : ""}portless proxy stop${portFlag}`));
  console.error(chalk.accent(`  ${formatProxyStartCommand(proxyPort, desiredConfig)}`));
  process.exit(1);
}

/**
 * Return the path to the portless entry script. Guards against the
 * (unlikely) case where process.argv[1] is undefined.
 */
function getEntryScript(): string {
  const script = process.argv[1];
  if (!script) {
    throw new Error("Cannot determine portless entry script (process.argv[1] is undefined)");
  }
  return script;
}

/**
 * Check whether portless is installed as a project dependency by walking
 * up from cwd looking for node_modules/@enk0ded/portless. Used to distinguish a
 * local `npx portless` (allowed) from a one-off download (blocked).
 */
function isLocallyInstalled(): boolean {
  let dir = process.cwd();
  for (;;) {
    if (fs.existsSync(path.join(dir, "node_modules", "@enk0ded", "portless", "package.json"))) {
      return true;
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return false;
}

/**
 * Collect env vars that must survive sudo as KEY=VALUE strings suitable for
 * `sudo env KEY=VAL ...` invocations (sudo may strip the environment).
 */
function collectPortlessEnvArgs(): string[] {
  return buildSudoEnvArgs(process.env);
}

/**
 * Re-run `portless proxy stop` under sudo. Returns true if sudo succeeded.
 */
function sudoStop(port: number): boolean {
  const stopArgs = [process.execPath, getEntryScript(), "proxy", "stop", "-p", String(port)];
  console.log(colors.yellow("Proxy is running as root. Elevating with sudo to stop it..."));
  const result = spawnSync(
    "sudo",
    [
      "env",
      ...buildSudoEnvArgs(process.env, { PORTLESS_STATE_DIR: resolveStateDir(port) }),
      ...stopArgs,
    ],
    {
      stdio: "inherit",
      timeout: SUDO_SPAWN_TIMEOUT_MS,
    }
  );
  return result.status === 0;
}

function runCleanWithSudo(reason: string): boolean {
  console.log(colors.yellow(`${reason} Requesting sudo...`));
  const result = spawnSync(
    "sudo",
    ["env", ...collectPortlessEnvArgs(), process.execPath, getEntryScript(), "clean"],
    {
      stdio: "inherit",
      timeout: SUDO_SPAWN_TIMEOUT_MS,
    }
  );
  return result.status === 0;
}

function runServiceUninstallWithSudo(reason: string): boolean {
  console.log(colors.yellow(`${reason} Requesting sudo...`));
  const result = spawnSync("sudo", buildServiceUninstallSudoArgs(getEntryScript()), {
    stdio: "inherit",
    timeout: SUDO_SPAWN_TIMEOUT_MS,
  });
  return result.status === 0;
}

function isEnabledEnv(value: string | undefined): boolean {
  return value === "1" || value === "true";
}

function hasNetbirdConfigEnv(env: NodeJS.ProcessEnv = process.env): boolean {
  return !!(
    env.PORTLESS_NETBIRD_PASSWORD ||
    env.PORTLESS_NETBIRD_PIN ||
    env.PORTLESS_NETBIRD_GROUPS
  );
}

function parseCsvEnv(value: string | undefined): string[] {
  if (!value) return [];
  return value
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
}

function buildNetbirdNamePrefix(hostname: string): string {
  const prefix = hostname
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32)
    .replace(/-+$/g, "");
  return prefix || "portless";
}

function formatProcessExitSuffix(code: number | null, signal: NodeJS.Signals | null): string {
  if (signal) return ` (signal ${signal})`;
  if (code !== null) return ` (exit ${code})`;
  return "";
}

function buildHostnames(name: string, tlds: readonly string[]): string[] {
  return parseHostnames(name, normalizeTlds(tlds));
}

function loadViteRouteMetadata(
  store: RouteStore,
  hostnames: readonly string[],
  pathPrefix: string
): RouteMapping[] {
  const hostnameSet = new Set(hostnames);
  return store
    .loadRoutes()
    .filter(
      (route) =>
        route.pid === process.pid &&
        hostnameSet.has(route.hostname) &&
        normalizePathPrefix(route.pathPrefix) === pathPrefix
    );
}

function formatBindEndpoint(host: string, port: number): string {
  return host.includes(":") ? `[${host}]:${port}` : `${host}:${port}`;
}

function isUnavailableIpv6Bind(err: NodeJS.ErrnoException, host: string): boolean {
  return host.includes(":") && (err.code === "EAFNOSUPPORT" || err.code === "EADDRNOTAVAIL");
}

type RouteRegistrationOptions = {
  protocol?: RouteProtocol;
  pathPrefix?: string;
  label?: string;
};

function registerAppRoutes(
  store: RouteStore,
  hostnames: readonly string[],
  name: string,
  fixedPort: number | undefined,
  allocation: AppPortAllocation,
  force: boolean,
  options: RouteRegistrationOptions
) {
  return store.registerRoutes(
    hostnames,
    fixedPort ??
      ((exclude) =>
        findFreePort(allocation.range[0], allocation.range[1], {
          strategy: allocation.strategy,
          key: appPortKey(name, options.pathPrefix),
          exclude,
        })),
    process.pid,
    force,
    options
  );
}

function removeRoutes(
  store: RouteStore,
  hostnames: readonly string[],
  ownerPid?: number,
  options: Pick<RouteRegistrationOptions, "pathPrefix" | "label"> = {}
): void {
  for (const hostname of hostnames) {
    try {
      store.removeRoute(hostname, ownerPid, options);
    } catch {
      // Non-fatal cleanup.
    }
  }
}

/**
 * Stop dev servers left running by portless sessions that died without
 * cleanup (SIGKILL, crash). Their routes keep the recorded process group, the
 * only link to the orphaned tree; the group is signaled only while its leader
 * still has the start time recorded at spawn. Called before a new route
 * registers, because registration drops dead-owner routes.
 */
function stopOrphanedProcessGroups(store: RouteStore): void {
  const seen = new Set<number>();
  for (const route of store.loadOrphanedRoutes()) {
    const pgid = route.childPgid;
    if (!pgid || seen.has(pgid)) continue;
    seen.add(pgid);
    if (killOrphanedProcessGroup(pgid, route.childStartTime)) {
      console.log(
        colors.yellow(`Stopped orphaned dev server from a previous session (process group ${pgid})`)
      );
    }
  }
}

/**
 * Record the process group portless spawned for these routes, with its
 * leader's start time, so a later `run` or `prune` can stop the tree if this
 * process dies without cleanup. Unix only: Windows has no process groups.
 */
function recordChildProcessGroup(
  store: RouteStore,
  hostnames: readonly string[],
  pgid: number,
  options: Pick<RouteRegistrationOptions, "pathPrefix" | "label">
): void {
  if (isWindows) return;
  const childStartTime = getProcessStartTime(pgid) ?? undefined;
  for (const hostname of hostnames) {
    try {
      store.updateRoute(
        hostname,
        { childPgid: pgid, childStartTime },
        { ...options, ownerPid: process.pid }
      );
    } catch {
      // Without the group, prune falls back to the route port; non-fatal.
    }
  }
}

/** PIDs already listening on a port before a command is spawned. */
async function findPreexistingListeners(port: number): Promise<number[]> {
  return (await isPortListening(port)) ? findPidsOnPort(port) : [];
}

/**
 * Keep routes served when the command self-daemonized: its launcher exited
 * (on its own, not by a signal) but a new listener is on the assigned port,
 * as `astro dev` does when it detects an agent. The routes move to that
 * listener's pid, so the proxy keeps serving them and the owner check drops
 * them when it exits. A listener that held the port before the command ran is
 * not the command's daemon, so its routes are left to the normal cleanup.
 * Nothing is signaled: identity is only "whoever listens on the port portless
 * assigned", never a kill target. Sharing the exit cleanup tears down is
 * cleared from the route (see RouteStore.transferRoute). Issue #411.
 */
async function transferRoutesToDaemon(
  store: RouteStore,
  hostnames: readonly string[],
  port: number,
  processGroupId: number | undefined,
  preexistingPids: readonly number[],
  exitedCleanly: boolean,
  options: Pick<RouteRegistrationOptions, "pathPrefix" | "label"> = {}
): Promise<void> {
  const listenerPid = await findSelfDaemonizedListener(
    port,
    processGroupId,
    EXIT_TIMEOUT_MS,
    exitedCleanly,
    preexistingPids
  );
  if (listenerPid === null) return;
  let transferred = false;
  let hadSharing = false;
  for (const hostname of hostnames) {
    try {
      const result = store.transferRoute(hostname, process.pid, listenerPid, options);
      if (result) {
        transferred = true;
        hadSharing = hadSharing || result.hadSharing;
      }
    } catch {
      // Lock acquisition may fail during cleanup; the exit cleanup removes the route.
    }
  }
  if (!transferred) return;
  console.warn(
    colors.yellow(
      `Command exited but PID ${listenerPid} is still serving port ${port}. Keeping ${hostnames[0]} routed to it. Stop it with: kill ${listenerPid}`
    )
  );
  if (hadSharing) {
    console.warn(colors.yellow("Sharing stops with this command; the route is local only."));
  }
}

/** Warn on this terminal when a registered route still has no resolution. */
function reportHostsSyncHere(
  hostnames: string[],
  port: number,
  tls: boolean,
  lanMode: boolean
): Promise<void> {
  return reportHostsSync(hostnames, port, tls, lanMode, (message) =>
    console.warn(colors.yellow(message))
  );
}

function commandExists(command: string): boolean {
  if (!command) return false;

  const pathValue = augmentedPath(process.env);
  if (isWindows) {
    return resolveWindowsExecutable(command, pathValue) !== null;
  }

  const isPathLike = path.isAbsolute(command) || command.includes("/");
  const candidates = isPathLike
    ? [command]
    : pathValue
        .split(path.delimiter)
        .filter(Boolean)
        .map((dir) => path.join(dir, command));

  for (const candidate of candidates) {
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return true;
    } catch {
      // Try the next PATH entry
    }
  }

  return false;
}

// ---------------------------------------------------------------------------
// Proxy server lifecycle
// ---------------------------------------------------------------------------

function startProxyServer(
  store: RouteStore,
  proxyPort: number,
  tld: string,
  tlds: string[],
  tlsOptions?: import("./types.js").ProxyServerOptions["tls"],
  lanIp?: string | null,
  strict?: boolean,
  {
    lanMode = false,
    customCert = false,
    unprivileged = false,
    idleSeconds = 0,
    routesCleanupIntervalSeconds = DEFAULT_ROUTES_CLEANUP_INTERVAL_SECONDS,
  }: {
    lanMode?: boolean;
    customCert?: boolean;
    unprivileged?: boolean;
    idleSeconds?: number;
    routesCleanupIntervalSeconds?: number;
  } = {}
): void {
  store.ensureDir();

  const isTls = !!tlsOptions;
  const mdnsSupport = isMdnsSupported();
  let activeLanIp = lanIp && mdnsSupport.supported ? lanIp : null;
  const bindTargets = getProxyBindTargets(lanMode, unprivileged);
  const primaryBindTarget = bindTargets[0]!;
  const lanIpPinned = !!process.env.PORTLESS_LAN_IP;
  let lanMonitor: ReturnType<typeof startLanIpMonitor> | null = null;
  if (lanIp && !mdnsSupport.supported) {
    const reason = mdnsSupport.reason ?? "mDNS publishing is not supported on this platform.";
    console.warn(chalk.yellow(formatMdnsUnavailableWarning(reason)));
  }

  store.ensureRoutesFile();
  // Cache routes in memory and reload on file change (debounced)
  const tunnelAliasStore = new TunnelAliasStore(store.dir);
  let cachedRoutes = store.loadRoutes();
  let stoppingForIdle = false;
  const idle =
    idleSeconds > 0
      ? createIdleExitTracker({
          graceMs: idleSeconds * 1000,
          hasLiveRoutes: () => {
            try {
              return store.loadRoutes(false, true).length > 0;
            } catch {
              return true;
            }
          },
          onIdle: () => {
            stoppingForIdle = true;
            cleanup();
          },
        })
      : undefined;
  const pinAliases = () => idle?.setPinned(cachedRoutes.some((route) => route.pid === 0));
  let cachedOrphanedRoutes = store.loadOrphanedRoutes();
  let cachedTunnelAliases = tunnelAliasStore.loadAliases();
  let routesCleanupInterval: ReturnType<typeof setInterval> | null = null;
  let ownerCheckInterval: ReturnType<typeof setInterval> | null = null;

  const autoSyncHosts = !unprivileged && shouldAutoSyncHosts(process.env.PORTLESS_SYNC_HOSTS);
  const hostsSyncToken = generateHostsSyncToken();
  let hostsSyncWarned = false;

  const syncHostsAndLatch = (hostnames: string[]): void => {
    hostsSyncWarned = syncHostsWithWarning(hostnames, hostsSyncWarned, () =>
      console.warn(colors.yellow(`Could not write ${HOSTS_DISPLAY} for route hostnames.`))
    );
  };

  const onHostsSyncRequest = (): "acted" | "disabled" => {
    reloadRoutes();
    return autoSyncHosts ? "acted" : "disabled";
  };

  let lastFailure: string | null | undefined;
  const mdns = createMdnsReconciler(proxyPort, (error) => {
    if (lastFailure === error) return;
    lastFailure = error;
    if (error) console.warn(chalk.yellow(error));
    try {
      withTrustedStateDir(store.dir, (dir) => {
        if (error) dir.writeAtomicFile("mdns.error", error.replace(/[\r\n]+/g, " ").slice(0, 512));
        else dir.removeFile("mdns.error");
      });
    } catch {
      /* A stopped proxy may no longer own the state directory. */
    }
  });
  const publishCachedRoutes = () => {
    if (lanMode)
      void mdns.reconcile(
        cachedRoutes.map((route) => route.hostname),
        activeLanIp
      );
  };
  const retryMdns = lanMode ? setInterval(publishCachedRoutes, 5000).unref() : undefined;

  const updateLanIp = (nextIp: string | null, previousIp = activeLanIp) => {
    if (nextIp === activeLanIp) return;

    activeLanIp = nextIp;
    new ProxyState(store.dir).setLanIp(activeLanIp);

    if (previousIp && nextIp) {
      console.log(chalk.green(`LAN IP changed: ${previousIp} -> ${nextIp}`));
    } else if (previousIp && !nextIp) {
      console.warn(chalk.yellow("LAN mode temporarily unavailable: no active LAN IP"));
    } else if (!previousIp && nextIp) {
      console.log(chalk.green(`LAN mode restored: ${nextIp}`));
    }

    publishCachedRoutes();
  };

  const reloadRoutes = (sync = true) => {
    try {
      cachedRoutes = store.loadRoutes(false, true);
      pinAliases();
      cachedOrphanedRoutes = store.loadOrphanedRoutes();
      const currentHostnames = new Set(
        deduplicateHostnames(cachedRoutes.map((route) => route.hostname))
      );
      if (sync && autoSyncHosts) {
        syncHostsAndLatch([...currentHostnames]);
      }
      publishCachedRoutes();
      return true;
    } catch {
      // File may be mid-write, so keep existing cached routes.
      return false;
    }
  };

  const reloadTunnelAliases = () => {
    try {
      cachedTunnelAliases = tunnelAliasStore.loadAliases();
    } catch {
      // File may be mid-write; keep the existing cached aliases
    }
  };

  const stopWatching = store.watch(() => {
    reloadRoutes();
    reloadTunnelAliases();
  }, [tunnelAliasStore.getAliasesPath()]);
  // Catch any write between the initial read and observer registration.
  reloadRoutes();
  reloadTunnelAliases();

  // A SIGKILLed owner never touches the routes file, so no watcher event fires
  // and the cache would keep serving its route. Probe each cached owner with
  // signal 0 and reload the in-memory routes when one has died. loadRoutes
  // drops the dead owner from the routable set, and loadOrphanedRoutes moves it
  // to the dashboard's orphan list. An owner that exited cleanly took its
  // sharing down itself; after a SIGKILL its tunnel, Tailscale serve and
  // NetBird helpers would keep the route public, so stop them once per death.
  // That signals sharing helpers only, never the dev server (the never-kill
  // rule), and writes nothing, so the sweep below stays the only writer.
  const deadOwnerSharing = new DeadOwnerSharingStopper((route) =>
    cleanupRouteSharing(route, { tunnelAliasStore })
  );
  ownerCheckInterval = setInterval(() => {
    if (!hasDeadRouteOwner(cachedRoutes)) return;
    deadOwnerSharing.stopForDeadOwners(cachedRoutes);
    reloadRoutes();
  }, OWNER_CHECK_INTERVAL_MS).unref();

  if (routesCleanupIntervalSeconds > 0) {
    routesCleanupInterval = setInterval(() => {
      const stoppedPids = new Set<number>();
      try {
        // Never kill here. A dead-owner route whose spawned process group still
        // runs stays on file, marked orphaned, until the next run or prune.
        store.pruneStaleRoutes({
          keepOrphaned: true,
          cleanupSharing(route) {
            if (!deadOwnerSharing.consume(route))
              cleanupRouteSharing(route, { tunnelAliasStore, stoppedPids });
            else for (const { pid } of routeProviders(route)) if (pid) stoppedPids.add(pid);
            return true;
          },
        });
      } catch {
        // Best-effort background route cleanup; non-fatal.
      }

      try {
        const staleAliases = tunnelAliasStore.pruneManagedAliases();
        for (const alias of staleAliases) {
          if (alias.tunnelPid && !stoppedPids.has(alias.tunnelPid)) {
            stoppedPids.add(alias.tunnelPid);
            stopTunnelPid(alias.tunnelPid);
          }
        }
      } catch {
        // Best-effort background alias cleanup; non-fatal.
      }
    }, routesCleanupIntervalSeconds * 1000).unref();
  }

  if (autoSyncHosts) {
    syncHostsAndLatch(deduplicateHostnames(cachedRoutes.map((route) => route.hostname)));
  }

  // Publish mDNS for routes that already exist at startup
  publishCachedRoutes();

  // Memoize the OS trust check: isCATrusted can spawn `security`/`certutil`,
  // so cache it and refresh at most once a minute for the dashboard/cert page.
  const CA_TRUST_TTL_MS = 60_000;
  let caTrustedCache: { value: boolean | undefined; at: number } | null = null;
  const getCaTrusted = (): boolean | undefined => {
    if (!isTls) return undefined;
    const now = Date.now();
    if (caTrustedCache && now - caTrustedCache.at < CA_TRUST_TTL_MS) {
      return caTrustedCache.value;
    }
    let value: boolean | undefined;
    try {
      value = isCATrusted(store.dir);
    } catch {
      value = undefined;
    }
    caTrustedCache = { value, at: now };
    return value;
  };

  if (tlsOptions?.ca && !customCert) {
    tlsOptions.SNICallback = createSNICallback(
      store.dir,
      tlsOptions.cert,
      tlsOptions.key,
      tlds,
      tlsOptions.ca,
      {
        isRegistered: (name: string) => cachedRoutes.some((route) => route.hostname === name),
      }
    );
  }
  const createServer = () =>
    createProxyServer({
      getRoutes: () => cachedRoutes,
      getOrphanedRoutes: () => cachedOrphanedRoutes,
      getTunnelAliases: () => cachedTunnelAliases,
      proxyPort,
      tld,
      tlds,
      strict,
      loopbackOnly: unprivileged && !lanMode,
      onError: (msg) => console.error(colors.red(msg)),
      tls: tlsOptions,
      internalPages: process.env.PORTLESS_DASHBOARD !== "0",
      getCaTrusted,
      onHostsSyncRequest,
      onRoutesReload: () => reloadRoutes(false),
      onLeaseRequest: idle?.lease,
      hostsSyncToken,
    });
  const server = createServer();
  const additionalServers = new Set<ReturnType<typeof createProxyServer>>();
  const redirectServers = new Set<ReturnType<typeof createHttpRedirectServer>>();

  const closeAuxiliaryServers = () => {
    for (const auxiliaryServer of [...additionalServers, ...redirectServers]) {
      try {
        auxiliaryServer.close();
      } catch {
        // The listener may have failed before it started; nothing to close.
      }
    }
  };

  server.on("error", (err: NodeJS.ErrnoException) => {
    if (err.code === "EADDRINUSE") {
      console.error(colors.red(`Port ${proxyPort} is already in use.`));
      console.error(colors.blue("Stop the existing proxy first:"));
      console.error(colors.accent("  portless proxy stop"));
      console.error(colors.blue("Or check what is using the port:"));
      console.error(
        colors.accent(
          isWindows ? `  netstat -ano | findstr :${proxyPort}` : `  lsof -ti tcp:${proxyPort}`
        )
      );
    } else if (err.code === "EACCES") {
      console.error(colors.red(`Permission denied for port ${proxyPort}.`));
      console.error(colors.blue("Use an unprivileged port (no sudo needed):"));
      console.error(colors.accent("  portless proxy start -p 1355"));
    } else {
      console.error(colors.red(`Proxy error: ${err.message}`));
    }
    closeAuxiliaryServers();
    process.exit(1);
  });

  const proto = isTls ? "HTTPS/2" : "HTTP";
  const tldLabel =
    tlds.length > 1 || tld !== DEFAULT_TLD ? ` (suffixes: ${formatTldList(tlds)})` : "";
  const modeLabel = strict === false ? " (wildcard)" : "";

  for (const bindTarget of bindTargets.slice(1)) {
    const additionalServer = createServer();
    additionalServers.add(additionalServer);
    additionalServer.on("error", (err: NodeJS.ErrnoException) => {
      additionalServers.delete(additionalServer);
      if (!isUnavailableIpv6Bind(err, bindTarget.host)) {
        console.warn(
          colors.yellow(
            `Could not listen on ${formatBindEndpoint(bindTarget.host, proxyPort)}: ${err.message}`
          )
        );
      }
    });
    listenOnProxyInterface(additionalServer, proxyPort, bindTarget, () => {
      console.log(
        colors.green(
          `${proto} proxy listening on ${formatBindEndpoint(bindTarget.host, proxyPort)}${tldLabel}${modeLabel}`
        )
      );
    });
  }

  // When TLS is enabled, start a plain HTTP server on port 80 that redirects
  // to HTTPS. Best-effort: if port 80 is unavailable, skip silently (the main
  // proxy on 443 still works; users just won't get automatic redirects).
  if (isTls && proxyPort !== 80) {
    for (const bindTarget of bindTargets) {
      const redirectServer = createHttpRedirectServer(proxyPort, unprivileged && !lanMode);
      redirectServers.add(redirectServer);
      redirectServer.on("error", () => {
        redirectServers.delete(redirectServer);
      });
      listenOnProxyInterface(redirectServer, 80, bindTarget, () => {
        console.log(
          colors.green(
            `HTTP-to-HTTPS redirect listening on ${formatBindEndpoint(bindTarget.host, 80)}`
          )
        );
      });
    }
  }

  listenOnProxyInterface(server, proxyPort, primaryBindTarget, () => {
    new ProxyState(store.dir).publish({
      idleExit: idleSeconds,
      pid: process.pid,
      port: proxyPort,
      tls: isTls,
      customCert: isTls && customCert,
      unprivileged,
      useWildcard: strict === false,
      internalPagesDisabled: process.env.PORTLESS_DASHBOARD === "0",
      tlds: [...tlds],
      lanMode,
      lanIp: activeLanIp,
    });
    idle?.start();
    pinAliases();
    if (!writeHostsSyncToken(store.dir, hostsSyncToken)) {
      console.warn(colors.yellow("Could not publish hosts sync authorization."));
    }
    console.log(
      colors.green(
        `${proto} proxy listening on ${formatBindEndpoint(primaryBindTarget.host, proxyPort)}${tldLabel}${modeLabel}`
      )
    );
    if (activeLanIp) {
      console.log(chalk.green(`LAN mode: ${activeLanIp}`));
      console.log(chalk.gray("Services are discoverable as <name>.local on your network"));
      if (isTls && !customCert) {
        console.log(chalk.yellow("For HTTPS on devices, install the CA certificate:"));
        console.log(chalk.gray(`  ${path.join(store.dir, "ca.pem")}`));
      }
      if (!lanIpPinned) {
        lanMonitor = startLanIpMonitor({
          initialIp: activeLanIp,
          onChange: (nextIp, previousIp) => updateLanIp(nextIp, previousIp),
          onError: (error) => {
            const message = error instanceof Error ? error.message : String(error);
            console.warn(chalk.yellow(`Failed to refresh LAN IP: ${message}`));
          },
        });
      }
    }
  });

  // Cleanup on exit
  let exiting = false;
  const cleanup = () => {
    if (exiting) return;
    exiting = true;
    idle?.closeAll();
    stopWatching();
    clearInterval(retryMdns);
    if (routesCleanupInterval) clearInterval(routesCleanupInterval);
    if (ownerCheckInterval) clearInterval(ownerCheckInterval);
    if (lanMonitor) lanMonitor.stop();
    const stoppedMdns = mdns.stop();
    closeAuxiliaryServers();
    // Older versions let a second proxy take over this state directory. Leave
    // the state alone when proxy.pid names that other proxy.
    const state = new ProxyState(store.dir);
    const currentPid = state.read().pid;
    if (
      (currentPid === null || currentPid === process.pid) &&
      state.reset({ expectedPid: currentPid, keepSettings: stoppingForIdle }) &&
      autoSyncHosts
    )
      cleanHostsFile();
    server.close(() => void stoppedMdns.finally(() => process.exit(0)));
    // Force exit after a short timeout in case connections don't drain
    setTimeout(() => process.exit(0), EXIT_TIMEOUT_MS).unref();
  };

  process.on("SIGHUP", cleanup);
  process.on("SIGINT", cleanup);
  process.on("SIGTERM", cleanup);

  console.log(colors.accent("\nProxy is running. Press Ctrl+C to stop.\n"));
  if (process.env.PORTLESS_DASHBOARD !== "0") {
    const scheme = isTls ? "https" : "http";
    const portPart = proxyPort === (isTls ? 443 : 80) ? "" : `:${proxyPort}`;
    console.log(colors.gray(`Dashboard:   ${scheme}://portless.${tld}${portPart}`));
  }
  console.log(colors.gray(`Routes file: ${store.getRoutesPath()}`));
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

function sudoStopOrHint(port: number): void {
  if (!isWindows) {
    if (!sudoStop(port)) {
      console.error(colors.red("Failed to stop proxy with sudo."));
      console.error(colors.blue("Try manually:"));
      console.error(colors.accent(`  portless proxy stop -p ${port}`));
    }
  } else {
    console.error(colors.red("Permission denied. The proxy was started with elevated privileges."));
    console.error(colors.blue("Stop it with:"));
    console.error(colors.accent("  Run portless proxy stop as Administrator"));
  }
}

/**
 * Port of the live proxy that the state files track, when it is not `port`.
 * That proxy owns the state files, so work on `port` must not touch them.
 * A tracked proxy counts as live only when its PID is alive and its port is
 * answering, so stale files cannot block a start or redirect a stop.
 */
async function findOtherTrackedProxyPort(store: RouteStore, port: number): Promise<number | null> {
  const trackedPort = readPortFromDir(store.dir);
  if (trackedPort === null || trackedPort === port) return null;
  const pid = new ProxyState(store.dir).read().pid;
  if (pid === null || !isProcessAlive(pid)) return null;
  const serving =
    (await isProxyRunning(trackedPort)) ||
    (!!process.env.PORTLESS_STATE_DIR && (await isPortListening(trackedPort)));
  return serving ? trackedPort : null;
}

async function stopProxy(store: RouteStore, proxyPort: number, _tls: boolean): Promise<void> {
  const state = new ProxyState(store.dir);
  const tracked = state.read();
  const pid = tracked.pid;
  const otherTrackedPort = await findOtherTrackedProxyPort(store, proxyPort);

  if (pid === null || otherTrackedPort !== null) {
    // The PID file is missing or belongs to another proxy; check whether
    // something is still listening on the requested port.
    // Use plain HTTP: the TLS proxy accepts it via byte-peeking, and this
    // avoids false negatives from TLS handshake timeouts.
    if (await isProxyRunning(proxyPort)) {
      console.log(
        colors.yellow(
          otherTrackedPort === null
            ? `PID file is missing but port ${proxyPort} is still in use.`
            : `PID file tracks the proxy on port ${otherTrackedPort}; leaving it running.`
        )
      );
      const pid = findPidOnPort(proxyPort);
      if (pid !== null) {
        try {
          process.kill(pid, "SIGTERM");
          if (otherTrackedPort === null) {
            state.reset({ expectedPid: tracked.pid });
          }
          console.log(colors.green(`Killed process ${pid}. Proxy stopped.`));
        } catch (err: unknown) {
          if (isErrnoException(err) && err.code === "EPERM") {
            sudoStopOrHint(proxyPort);
          } else {
            const message = err instanceof Error ? err.message : String(err);
            console.error(colors.red(`Failed to stop proxy: ${message}`));
            console.error(colors.blue("Check if the process is still running:"));
            console.error(
              colors.accent(
                isWindows ? `  netstat -ano | findstr :${proxyPort}` : `  lsof -ti tcp:${proxyPort}`
              )
            );
          }
        }
      } else if (!isWindows && process.getuid?.() !== 0) {
        sudoStopOrHint(proxyPort);
      } else {
        console.error(colors.red(`Could not identify the process on port ${proxyPort}.`));
        console.error(colors.blue("Try manually:"));
        console.error(
          colors.accent(
            isWindows ? "  taskkill /F /PID <pid>" : `  sudo kill "$(lsof -ti tcp:${proxyPort})"`
          )
        );
      }
    } else {
      if (otherTrackedPort === null && tracked.idlePort === proxyPort)
        state.reset({ expectedPid: null });
      console.log(colors.yellow("Proxy is not running."));
    }
    return;
  }

  try {
    if (
      tracked.startTime &&
      getProcessStartTime(pid) !== tracked.startTime &&
      isProcessAlive(pid)
    ) {
      console.error(
        colors.red("Proxy PID no longer identifies the recorded process. Refusing to stop it.")
      );
      return;
    }
    // Check if the process is still alive before trying to kill it
    try {
      process.kill(pid, 0);
    } catch (err: unknown) {
      if (isErrnoException(err) && err.code === "EPERM") {
        sudoStopOrHint(proxyPort);
        return;
      }
      console.log(colors.yellow("Proxy process is no longer running. Cleaning up stale files."));
      state.reset({ expectedPid: pid });
      return;
    }

    // Verify the process is actually running a proxy on the expected port.
    // If the PID was recycled by an unrelated process, the port won't be listening.
    // Plain HTTP works for both TLS and non-TLS proxies (byte-peeking).
    if (!(await isProxyRunning(proxyPort))) {
      console.log(
        colors.yellow(
          `PID file exists but port ${proxyPort} is not listening. The PID may have been recycled.`
        )
      );
      console.log(colors.yellow("Removing stale PID file."));
      state.reset({ expectedPid: pid });
      return;
    }

    process.kill(pid, "SIGTERM");
    state.reset({ expectedPid: pid });
    console.log(colors.green("Proxy stopped."));
  } catch (err: unknown) {
    if (isErrnoException(err) && err.code === "EPERM") {
      sudoStopOrHint(proxyPort);
    } else {
      const message = err instanceof Error ? err.message : String(err);
      console.error(colors.red(`Failed to stop proxy: ${message}`));
      console.error(colors.blue("Check if the process is still running:"));
      console.error(
        colors.accent(
          isWindows ? `  netstat -ano | findstr :${proxyPort}` : `  lsof -ti tcp:${proxyPort}`
        )
      );
    }
  }
}

function tunnelAliasLabel(alias: Pick<TunnelAlias, "targetHostname" | "targetPathPrefix">): string {
  const targetPathPrefix = normalizePathPrefix(alias.targetPathPrefix);
  return targetPathPrefix === "/"
    ? alias.targetHostname
    : `${alias.targetHostname}${targetPathPrefix}`;
}

function formatRouteLabel(route: Pick<RouteMapping, "hostname" | "pathPrefix">): string {
  const pathPrefix = normalizePathPrefix(route.pathPrefix);
  return pathPrefix === "/" ? route.hostname : `${route.hostname}${pathPrefix}`;
}

function formatSharedUrl(url: string, pathPrefix: string): string {
  return pathPrefix === "/" ? url : `${url}${pathPrefix}`;
}

function aliasesForRoute(
  aliases: TunnelAlias[],
  hostname: string,
  pathPrefix: string
): TunnelAlias[] {
  return aliases.filter(
    (alias) =>
      alias.targetHostname === hostname &&
      normalizePathPrefix(alias.targetPathPrefix) === pathPrefix
  );
}

function listRoutes(
  store: RouteStore,
  proxyPort: number,
  tls: boolean,
  asJson = false,
  aliases: TunnelAlias[] = []
): void {
  const routes = store.loadRoutes();
  const orphaned = store.loadOrphanedRoutes();

  if (asJson) {
    const orphanPayload = orphaned.map((route) => ({
      hostname: route.hostname,
      url: formatUrl(route.hostname, proxyPort, tls, route.pathPrefix),
      target_port: route.port,
      path_prefix: normalizePathPrefix(route.pathPrefix),
      upstream_protocol: route.protocol ?? "http1",
      pid: route.pid,
      kind: "orphan",
      orphaned: true,
      process_group: route.childPgid,
    }));
    const payload = routes.map((route) => {
      const pathPrefix = normalizePathPrefix(route.pathPrefix);
      const routeAliases = aliasesForRoute(aliases, route.hostname, pathPrefix);
      const providers = routeProviders(route).flatMap(({ provider, url }) =>
        url ? [{ provider, url: formatSharedUrl(url, pathPrefix) }] : []
      );
      return {
        hostname: route.hostname,
        url: formatUrl(route.hostname, proxyPort, tls, route.pathPrefix),
        target_port: route.port,
        path_prefix: pathPrefix,
        upstream_protocol: route.protocol ?? "http1",
        pid: route.pid,
        kind: route.pid === 0 ? "alias" : "app",
        ...(typeof route.registeredAt === "number" ? { registered_at: route.registeredAt } : {}),
        ...(route.tailscaleUrl
          ? { tailscale_url: formatSharedUrl(route.tailscaleUrl, pathPrefix) }
          : {}),
        ...(route.tailscaleServiceUrl
          ? {
              tailscale_service_url: formatSharedUrl(route.tailscaleServiceUrl, pathPrefix),
              tailscale_service_name: route.tailscaleServiceName,
              tailscale_service_pending: !!route.tailscaleServicePending,
            }
          : {}),
        ...(providers.length ? { providers } : {}),
        ...(route.ngrokUrl ? { ngrok_url: formatSharedUrl(route.ngrokUrl, pathPrefix) } : {}),
        ...(route.tunnelUrl
          ? {
              tunnel_url: formatSharedUrl(route.tunnelUrl, pathPrefix),
              tunnel_provider: route.tunnelProvider,
              tunnel_external_hostname: route.tunnelExternalHostname,
            }
          : {}),
        ...(routeAliases.length > 0 ? { tunnel_aliases: routeAliases } : {}),
        ...(route.netbirdUrl ? { netbird_url: formatSharedUrl(route.netbirdUrl, pathPrefix) } : {}),
      };
    });
    process.stdout.write(JSON.stringify([...payload, ...orphanPayload], null, 2) + "\n");
    return;
  }

  if (routes.length === 0) {
    console.log(colors.yellow("No active routes."));
    console.log(colors.gray("Start an app with: portless <name> <command>"));
    if (aliases.length === 0 && orphaned.length === 0) return;
  } else {
    console.log(colors.blue.bold("\nActive routes:\n"));
  }

  for (const route of routes) {
    const pathPrefix = normalizePathPrefix(route.pathPrefix);
    const url = formatUrl(route.hostname, proxyPort, tls, pathPrefix);
    const label = route.pid === 0 ? "(alias)" : `(pid ${route.pid})`;
    const uptime = route.pid === 0 ? null : formatUptime(route.registeredAt, Date.now());
    const targetPath = pathPrefix === "/" ? "" : pathPrefix;
    const target = `localhost:${route.port}${targetPath}${route.protocol === "h2c" ? " (h2c)" : ""}`;
    console.log(
      `  ${colors.accent(url)}  ${colors.gray("->")}  ${colors.white(target)}  ${colors.gray(label)}${uptime ? ` ${colors.gray(`up ${uptime}`)}` : ""}`
    );
    if (route.tailscaleUrl) {
      const tsLabel = route.tailscaleFunnel
        ? "funnel"
        : route.tailscaleHttp
          ? "tailscale http"
          : "tailscale";
      console.log(
        `    ${colors.gray(tsLabel + ":")} ${colors.green(formatSharedUrl(route.tailscaleUrl, pathPrefix))}`
      );
    }
    if (route.tailscaleServiceUrl) {
      const pending = route.tailscaleServicePending ? " (pending admin approval)" : "";
      console.log(
        `    ${colors.gray("tailscale service:")} ${colors.green(formatSharedUrl(route.tailscaleServiceUrl, pathPrefix))}${colors.yellow(pending)}`
      );
    }
    const displayed = new Set<string>();
    for (const { provider, url } of routeProviders(route)) {
      if (!url || displayed.has(url)) continue;
      displayed.add(url);
      console.log(
        `    ${colors.gray(provider + ":")} ${colors.green(formatSharedUrl(url, pathPrefix))}`
      );
    }
  }
  if (orphaned.length > 0) {
    console.log(colors.yellow("\nOrphaned (owner exited, dev server still running):\n"));
    for (const route of orphaned) {
      const pathPrefix = normalizePathPrefix(route.pathPrefix);
      const url = formatUrl(route.hostname, proxyPort, tls, pathPrefix);
      console.log(
        `  ${colors.accent(url)}  ${colors.gray("->")}  ${colors.white(`localhost:${route.port}`)}  ${colors.gray(`(was pid ${route.pid}, process group ${route.childPgid})`)}`
      );
    }
    console.log(
      colors.gray("  Run portless prune to stop them, or start the app again with portless run.")
    );
  }
  if (aliases.length > 0) {
    console.log(colors.blue.bold("\nTunnel aliases:\n"));
    for (const alias of aliases) {
      const label = alias.managed ? `${alias.provider ?? "managed"} managed` : "manual";
      console.log(
        `  ${colors.accent(alias.externalHostname)}  ${colors.gray("->")}  ${colors.white(tunnelAliasLabel(alias))}  ${colors.gray(`(${label})`)}`
      );
    }
  }
  console.log();
}

type EnsureProxyResult =
  { started: true; state: Awaited<ReturnType<typeof discoverState>> } | { started: false };

interface ProxyDesiredState {
  explicit: ProxyConfigExplicitness;
  desiredConfig: ReturnType<typeof resolveProxyConfig>;
  envTlds: string[];
}

function resolveProxyDesiredState(lanMode: boolean): ProxyDesiredState {
  const envTlds = getDefaultTlds();
  const explicit: ProxyConfigExplicitness = {
    useHttps: process.env.PORTLESS_HTTPS !== undefined,
    unprivileged: process.env.PORTLESS_UNPRIVILEGED !== undefined,
    customCert: false,
    lanMode: process.env.PORTLESS_LAN !== undefined,
    lanIp: process.env.PORTLESS_LAN_IP !== undefined,
    tld: hasConfiguredTldEnv(),
    useWildcard: process.env.PORTLESS_WILDCARD !== undefined,
  };
  const desiredConfig = resolveProxyConfig({
    persistedLanMode: lanMode,
    persistedTls: new ProxyState(resolveStateDir()).read().tls,
    explicit,
    defaultTlds: envTlds,
    useHttps: !isHttpsEnvDisabled(),
    customCertPath: null,
    customKeyPath: null,
    lanMode: isLanEnvEnabled(),
    lanIp: process.env.PORTLESS_LAN_IP || null,
    tlds: envTlds,
    useWildcard: isWildcardEnvEnabled(),
    unprivileged:
      process.env.PORTLESS_UNPRIVILEGED !== undefined
        ? isUnprivilegedEnvEnabled()
        : readUnprivilegedMarker(resolveStateDir()),
  });
  return { explicit, desiredConfig, envTlds };
}

/**
 * Check if the proxy is running and auto-start it if needed.
 * Returns the discovered state after start, or `{ started: false }` when
 * the proxy was already up.
 */
async function ensureProxyRunning(
  proxyPort: number,
  tls: boolean,
  desired: ProxyDesiredState
): Promise<EnsureProxyResult> {
  const { explicit, desiredConfig } = desired;

  // An explicit state dir without a port file has no proxy; never probe the
  // default port on its behalf.
  const isolatedEmpty = isExplicitStateDirEmpty();
  const proxyResponsive = !isolatedEmpty && (await isProxyRunning(proxyPort, tls));
  const proxyListeningFromStateDir =
    !isolatedEmpty && !!process.env.PORTLESS_STATE_DIR && (await isPortListening(proxyPort));

  if (proxyResponsive || proxyListeningFromStateDir) {
    return { started: false };
  }

  const persisted = readPersistedProxyState();
  const startConfig = { ...desiredConfig };
  let startPort: number | undefined;

  if (persisted) {
    if (!explicit.useHttps && !explicit.unprivileged && persisted.tls !== desiredConfig.useHttps) {
      startConfig.useHttps = persisted.tls;
    }
    if (!explicit.tld) {
      startConfig.tlds = persisted.tlds;
      startConfig.tld = primaryTld(persisted.tlds);
      startConfig.tldsExplicit = true;
    }
    if (!explicit.lanMode && persisted.lanMode !== desiredConfig.lanMode) {
      startConfig.lanMode = persisted.lanMode;
    }
    if (!explicit.useWildcard && persisted.useWildcard !== desiredConfig.useWildcard) {
      startConfig.useWildcard = persisted.useWildcard;
    }
    const envPort = getDefaultPort(startConfig.useHttps);
    if (
      persisted.port !== envPort &&
      !process.env.PORTLESS_PORT &&
      !(explicit.useHttps && persisted.port === getProtocolPort(persisted.tls))
    ) {
      startPort = persisted.port;
    }
  }

  const effectivePort = startPort ?? getDefaultPort(startConfig.useHttps);
  const needsSudo =
    !startConfig.unprivileged &&
    !isWindows &&
    (process.getuid?.() ?? -1) !== 0 &&
    (needsHostsPrivileges(startConfig) ||
      !(await canBindProxyPort(effectivePort, getProxyBindTargets(startConfig.lanMode))));
  const manualStartCommand = formatProxyStartCommand(effectivePort, startConfig);
  const fallbackStartCommand = formatProxyStartCommand(FALLBACK_PROXY_PORT, startConfig);

  const isInteractive = !!process.stdin.isTTY && !process.env.CI;

  if (needsSudo && !isInteractive) {
    console.error(colors.red("Proxy is not running and no TTY is available for sudo."));
    console.error(colors.blue("Option 1: start the proxy in a terminal (will prompt for sudo):"));
    console.error(colors.accent(`  ${manualStartCommand}`));
    console.error(
      colors.blue(
        `Option 2: use an unprivileged port (no sudo needed, URLs will include :${FALLBACK_PROXY_PORT}):`
      )
    );
    console.error(colors.accent(`  ${fallbackStartCommand}`));
    process.exit(1);
  }

  progress(colors.gray("Starting proxy..."));
  const proxyStartConfig = buildProxyStartConfig({
    useHttps: startConfig.useHttps,
    customCertPath: startConfig.customCertPath,
    customKeyPath: startConfig.customKeyPath,
    lanMode: startConfig.lanMode,
    lanIp: startConfig.lanIpExplicit ? startConfig.lanIp : null,
    lanIpExplicit: startConfig.lanIpExplicit,
    tld: startConfig.tld,
    tlds: startConfig.tlds,
    tldsExplicit: startConfig.tldsExplicit,
    useWildcard: startConfig.useWildcard,
    unprivileged: startConfig.unprivileged,
    includePort: startPort !== undefined,
    proxyPort: startPort,
    routesCleanupIntervalSeconds: resolveRoutesCleanupIntervalSeconds([]),
  });
  const startArgs = [getEntryScript(), "proxy", "start", ...proxyStartConfig.args];

  const result = spawnSync(process.execPath, startArgs, {
    stdio: quiet ? ["inherit", "ignore", "inherit"] : "inherit",
    timeout: SUDO_SPAWN_TIMEOUT_MS,
  });

  let discovered: Awaited<ReturnType<typeof discoverState>> | null = null;
  if (!result.signal) {
    for (let i = 0; i < WAIT_FOR_PROXY_MAX_ATTEMPTS; i++) {
      await new Promise((r) => setTimeout(r, WAIT_FOR_PROXY_INTERVAL_MS));
      const state = await discoverState();
      if (await isProxyRunning(state.port)) {
        discovered = state;
        break;
      }
    }
  }

  if (!discovered) {
    console.error(colors.red("Failed to start proxy."));
    const fallbackDir = resolveStateDir(effectivePort);
    const logPath = path.join(fallbackDir, "proxy.log");
    console.error(colors.blue("Try starting it manually:"));
    console.error(colors.accent(`  ${manualStartCommand}`));
    if (fs.existsSync(logPath)) {
      console.error(colors.gray(`Logs: ${logPath}`));
    }
    process.exit(1);
    return { started: false }; // unreachable; helps TypeScript narrow `discovered`
  }

  return { started: true, state: discovered };
}

async function leaseRunningProxy(dir: string, port: number, tls: boolean): Promise<void> {
  if (new ProxyState(dir).read().idleExit === 0) return;
  const result = await holdProxyLease(port, tls, readHostsSyncToken(dir));
  if (result !== "held")
    throw new Error(`Cannot hold the idle proxy open (${result}). Check portless proxy status.`);
}

async function runApp(
  initialStore: RouteStore,
  proxyPort: number,
  stateDir: string,
  name: string,
  commandArgs: string[],
  tls: boolean,
  tlds: string[],
  force: boolean,
  autoInfo?: { nameSource: string; prefix?: string; prefixSource?: string },
  desiredPort?: number,
  lanMode = false,
  lanIp?: string | null,
  scriptContext?: { scriptName: string; packageDir: string },
  childEnv: Record<string, string> = {},
  protocol?: RouteProtocol,
  pathPrefix?: string,
  tunnel?: ManagedTunnelOptions,
  allocation: AppPortAllocation = resolveAppPortAllocation(null)
) {
  let store = initialStore;
  progress(chalk.blue.bold(`\nportless\n`));

  // Check tailscale readiness early, before auto-starting the proxy.
  // No point starting the proxy if tailscale will fail afterward.
  const wantsFunnel = isEnabledEnv(process.env.PORTLESS_FUNNEL);
  const wantsTailscaleService =
    isEnabledEnv(process.env.PORTLESS_TAILSCALE_SERVICE) ||
    !!process.env.PORTLESS_TAILSCALE_SERVICE_NAME;
  const wantsPlainTailscale = isEnabledEnv(process.env.PORTLESS_TAILSCALE);
  const wantsTailscaleHttp = isEnabledEnv(process.env.PORTLESS_TAILSCALE_HTTP);
  if (wantsTailscaleHttp && wantsFunnel) {
    console.error(colors.red("Error: --tailscale-http cannot be combined with --funnel."));
    console.error(
      colors.blue(
        "Funnel serves the public internet over TLS and has no plain-HTTP mode. Use one or the other."
      )
    );
    process.exit(1);
  }
  if (wantsTailscaleHttp && wantsTailscaleService) {
    console.error(
      colors.red("Error: --tailscale-http cannot be combined with --tailscale-service.")
    );
    console.error(
      colors.blue("Tailscale Services are HTTPS-only and need MagicDNS. Use one or the other.")
    );
    process.exit(1);
  }
  if (wantsTailscaleService && wantsFunnel) {
    console.error(colors.red("Error: --tailscale-service cannot be combined with --funnel."));
    process.exit(1);
  }
  if (wantsTailscaleService && wantsPlainTailscale) {
    console.error(colors.red("Error: --tailscale-service cannot be combined with --tailscale."));
    process.exit(1);
  }
  const wantsTailscale =
    wantsFunnel || wantsPlainTailscale || wantsTailscaleService || wantsTailscaleHttp;
  const tailscaleScheme: ServeScheme = wantsTailscaleHttp ? "http" : "https";
  const wantsNgrok = isEnabledEnv(process.env.PORTLESS_NGROK);
  const requestedTunnel = tunnel ?? tunnelFromEnv();
  const wantsNetbird = isEnabledEnv(process.env.PORTLESS_NETBIRD) || hasNetbirdConfigEnv();
  let tsBaseUrl: string | undefined;
  let tsTailnetDnsSuffix: string | undefined;

  if (wantsNgrok && requestedTunnel) {
    console.error(colors.red("Error: --ngrok cannot be combined with --tunnel."));
    process.exit(1);
  }

  if (wantsTailscale) {
    try {
      const tsReady = ensureTailscaleReady({
        requireFunnel: wantsFunnel,
        requireService: wantsTailscaleService,
        requireHttps: !wantsTailscaleHttp,
        scheme: tailscaleScheme,
      });
      tsBaseUrl = tsReady.baseUrl;
      tsTailnetDnsSuffix = tsReady.tailnetDnsSuffix;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(colors.red(`Error: ${message}`));
      if (message.includes("not found")) {
        console.error(colors.blue("Install Tailscale: https://tailscale.com/download"));
      } else if (
        !message.includes("not enabled on your tailnet") &&
        !message.includes("MagicDNS is disabled")
      ) {
        console.error(colors.blue("Make sure Tailscale is connected:"));
        console.error(colors.accent("  tailscale up"));
      }
      process.exit(1);
    }
  }

  if (wantsNgrok) {
    try {
      ensureNgrokAvailable();
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(colors.red(`Error: ${message}`));
      if (message.includes("not found")) {
        console.error(colors.blue("Install ngrok: https://ngrok.com/download"));
      }
      process.exit(1);
    }
  }

  if (requestedTunnel) {
    try {
      ensureTunnelProviderAvailable(requestedTunnel.provider);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(colors.red(`Error: ${message}`));
      if (message.includes("cloudflared CLI not found")) {
        console.error(
          colors.blue(
            "Install cloudflared: https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/downloads/"
          )
        );
      } else if (message.includes("ngrok CLI not found")) {
        console.error(colors.blue("Install ngrok: https://ngrok.com/download"));
      }
      process.exit(1);
    }
  }

  if (wantsNetbird) {
    try {
      ensureNetbirdReady();
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(colors.red(`Error: ${message}`));
      if (message.includes("not found")) {
        console.error(colors.blue("Install NetBird: https://netbird.io/download"));
      } else if (message.includes("not connected")) {
        console.error(colors.blue("Make sure NetBird is connected before using --netbird."));
      }
      process.exit(1);
    }
  }

  let desired: ProxyDesiredState;
  try {
    desired = resolveProxyDesiredState(lanMode);
  } catch (err) {
    console.error(colors.red(`Error: ${(err as Error).message}`));
    process.exit(1);
  }

  // Validate the hostname before we try to auto-start the proxy.
  buildHostnames(name, tlds);

  const ensureResult = await ensureProxyRunning(proxyPort, tls, desired);

  if (ensureResult.started) {
    proxyPort = ensureResult.state.port;
    stateDir = ensureResult.state.dir;
    tlds = ensureResult.state.tlds;
    tls = ensureResult.state.tls;
    lanMode = ensureResult.state.lanMode;
    lanIp = ensureResult.state.lanIp;
    store = new RouteStore(stateDir, {
      onWarning: (msg: string) => console.warn(colors.yellow(msg)),
    });
    if (tls && !isCATrusted(stateDir)) {
      await handleTrust();
    }
  } else {
    const runningConfig = readCurrentProxyConfig(stateDir);

    const mismatchMessages = getProxyConfigMismatchMessages(
      desired.desiredConfig,
      runningConfig,
      desired.explicit
    );
    if (mismatchMessages.length > 0) {
      printProxyConfigMismatch(proxyPort, desired.desiredConfig, mismatchMessages);
    }
    lanMode = runningConfig.lanMode;
    lanIp = runningConfig.lanIp;
    tlds = runningConfig.tlds;
    progress(chalk.gray("-- Proxy is running"));
  }

  await leaseRunningProxy(stateDir, proxyPort, tls);
  // Compute hostname after auto-start so tld reflects the running proxy
  // (e.g. --lan changes tld from "localhost" to "local")
  const hostnames = buildHostnames(name, tlds);
  const hostname = hostnames[0]!;
  const routePathPrefix = normalizePathPrefix(pathPrefix);
  const routeDisplayLabel = formatRouteLabel({ hostname, pathPrefix: routePathPrefix });

  const configuredTldEnv = getConfiguredTldEnv();
  if (
    configuredTldEnv &&
    desired.explicit.tld &&
    (desired.envTlds.length !== tlds.length ||
      desired.envTlds.some((configuredTld, index) => configuredTld !== tlds[index]))
  ) {
    console.warn(
      chalk.yellow(
        `Warning: ${configuredTldEnv.source}=${desired.envTlds.join(",")} but the running proxy uses ${formatTldList(tlds)}.`
      )
    );
  }

  if (lanIp) {
    progress(chalk.gray(`-- ${hostnames.join(", ")} (LAN: ${lanIp})`));
  } else {
    progress(chalk.gray(`-- ${hostnames.join(", ")} (auto-resolves to 127.0.0.1)`));
  }
  if (autoInfo) {
    const baseName = autoInfo.prefix ? name.slice(autoInfo.prefix.length + 1) : name;
    progress(chalk.gray(`-- Name "${baseName}" (from ${autoInfo.nameSource})`));
    if (autoInfo.prefix) {
      progress(chalk.gray(`-- Prefix "${autoInfo.prefix}" (from ${autoInfo.prefixSource})`));
    }
  }

  // Register route (--force kills the existing owner if any)
  for (const [index, configuredHostname] of hostnames.entries()) {
    assertNotReservedHostname(configuredHostname, tlds[index]!);
  }
  stopOrphanedProcessGroups(store);
  let port: number;
  let killedPids: number[];
  try {
    ({ port, killedPids } = await registerAppRoutes(
      store,
      hostnames,
      name,
      desiredPort,
      allocation,
      force,
      {
        protocol,
        pathPrefix: routePathPrefix,
        label: multiplexLabelFromEnv(),
      }
    ));
  } catch (err) {
    if (err instanceof RouteConflictError) {
      console.error(colors.red(`Error: ${err.message}`));
      process.exit(1);
    }
    throw err;
  }
  if (desiredPort) {
    progress(colors.green(`-- Using port ${port} (fixed)`));
  } else if (allocation.strategy === "random") {
    progress(colors.green(`-- Using port ${port}`));
  } else {
    progress(
      colors.green(
        `-- Using port ${port} (${allocation.strategy} in ${allocation.range[0]}-${allocation.range[1]})`
      )
    );
  }

  await reportHostsSyncHere(hostnames, proxyPort, tls, lanMode);
  for (const killedPid of killedPids) {
    progress(colors.yellow(`Killed existing process (PID ${killedPid})`));
  }

  const finalUrl = formatUrl(hostname, proxyPort, tls, routePathPrefix);
  progress(chalk.accent.bold(`\n  -> ${finalUrl}\n`));
  for (const secondaryHostname of hostnames.slice(1)) {
    progress(chalk.accent(`  -> ${formatUrl(secondaryHostname, proxyPort, tls, routePathPrefix)}`));
  }
  if (lanIp) {
    progress(chalk.green(`  LAN -> ${finalUrl}`));
    progress(chalk.gray("  (accessible from other devices on the same WiFi network)\n"));
  }

  // Tailscale sharing: register with tailscale serve (or funnel).
  // Readiness was already checked at the top of runApp().
  let tailscaleHttpsPort: number | undefined;
  let tailscaleUrl: string | undefined;
  let tailscaleServiceName: string | undefined;
  let tailscaleServiceUrl: string | undefined;
  let tailscaleServicePending: boolean | undefined;
  let netbirdUrl: string | undefined;
  let netbirdProcess: Awaited<ReturnType<typeof startNetbirdExpose>> | undefined;
  let ngrokUrl: string | undefined;
  let ngrokProcess: Awaited<ReturnType<typeof startNgrok>> | undefined;
  let tunnelUrl: string | undefined;
  let managedTunnel: TunnelInstance | undefined;
  let stoppingNetbird = false;
  let netbirdRouteReady = false;
  let netbirdExitHandled = false;
  let pendingNetbirdExit: { code: number | null; signal: NodeJS.Signals | null } | undefined;
  let stoppingNgrok = false;
  let ngrokRouteReady = false;
  let ngrokExitHandled = false;
  let pendingNgrokExit: { code: number | null; signal: NodeJS.Signals | null } | undefined;
  let stoppingTunnel = false;
  let tunnelRouteReady = false;
  let tunnelExitHandled = false;
  let pendingTunnelExit: { code: number | null; signal: NodeJS.Signals | null } | undefined;

  const handleNetbirdExit = (code: number | null, signal: NodeJS.Signals | null) => {
    if (stoppingNetbird || netbirdExitHandled) return;
    if (!netbirdRouteReady) {
      pendingNetbirdExit = { code, signal };
      return;
    }
    netbirdExitHandled = true;
    netbirdUrl = undefined;
    console.warn(
      colors.yellow(
        `Warning: NetBird expose for ${routeDisplayLabel} stopped${formatProcessExitSuffix(
          code,
          signal
        )}. Removing its public URL from the route list.`
      )
    );
    try {
      store.updateRoute(
        hostname,
        {
          netbirdUrl: null,
          netbirdPid: null,
        },
        { pathPrefix: routePathPrefix, ownerPid: process.pid, label: multiplexLabelFromEnv() }
      );
    } catch {
      // Best-effort cleanup; non-fatal
    }
  };

  const handleNgrokExit = (code: number | null, signal: NodeJS.Signals | null) => {
    if (stoppingNgrok || ngrokExitHandled) return;
    if (!ngrokRouteReady) {
      pendingNgrokExit = { code, signal };
      return;
    }
    ngrokExitHandled = true;
    ngrokUrl = undefined;
    console.warn(
      colors.yellow(
        `Warning: ngrok tunnel for ${routeDisplayLabel} stopped${formatProcessExitSuffix(
          code,
          signal
        )}. Removing its public URL from the route list.`
      )
    );
    try {
      store.updateRoute(
        hostname,
        {
          ngrokUrl: null,
          ngrokPid: null,
        },
        { pathPrefix: routePathPrefix, ownerPid: process.pid, label: multiplexLabelFromEnv() }
      );
    } catch {
      // Best-effort cleanup; non-fatal
    }
  };

  const handleTunnelExit = (code: number | null, signal: NodeJS.Signals | null) => {
    if (stoppingTunnel || tunnelExitHandled) return;
    if (!tunnelRouteReady) {
      pendingTunnelExit = { code, signal };
      return;
    }
    tunnelExitHandled = true;
    tunnelUrl = undefined;
    console.warn(
      colors.yellow(
        `Warning: tunnel for ${routeDisplayLabel} stopped${formatProcessExitSuffix(
          code,
          signal
        )}. Removing its public URL from the route list.`
      )
    );
    try {
      store.updateRoute(
        hostname,
        {
          tunnelProvider: null,
          tunnelUrl: null,
          tunnelExternalHostname: null,
          tunnelPid: null,
        },
        { pathPrefix: routePathPrefix, ownerPid: process.pid, label: multiplexLabelFromEnv() }
      );
    } catch {
      // Best-effort cleanup; non-fatal
    }
  };

  const routeKey = { pathPrefix: routePathPrefix, label: multiplexLabelFromEnv() };
  let released: boolean | undefined;
  // A transfer clears sharing metadata. Release providers first so a failure
  // can still be retried by prune against the original owner.
  function releaseShares(): boolean {
    if (released !== undefined) return released;
    stoppingNetbird = stoppingNgrok = stoppingTunnel = true;
    stopNetbirdExpose(netbirdProcess);
    stopNgrokProcess(ngrokProcess?.child);
    stopTunnelProcess(managedTunnel?.child);
    try {
      unregisterTailscale({
        tailscaleHttpsPort,
        tailscaleFunnel: wantsFunnel || undefined,
        tailscaleHttp: wantsTailscaleHttp || undefined,
        tailscaleServiceName,
      });
      released = true;
    } catch (error) {
      released = false;
      process.exitCode = 1;
      console.warn(
        colors.yellow(`Sharing cleanup failed. Retaining the route for prune: ${String(error)}`)
      );
      for (const name of hostnames) store.retireRoute(name, process.pid, routeKey);
    }
    return released;
  }

  function cleanupApp() {
    if (releaseShares()) removeRoutes(store, hostnames, process.pid, routeKey);
  }

  function recordShare(fields: Parameters<RouteStore["updateRoute"]>[1]) {
    try {
      if (store.updateRoute(hostname, fields, { ...routeKey, ownerPid: process.pid })) return;
      throw new Error("The route owner changed during provider startup.");
    } catch (error) {
      // The record is needed to recover an active share after an abrupt exit.
      cleanupApp();
      throw error;
    }
  }

  if (wantsTailscaleService && tsTailnetDnsSuffix) {
    tailscaleServiceName = buildTailscaleServiceName(
      process.env.PORTLESS_TAILSCALE_SERVICE_NAME || name
    );
    try {
      const service = registerService(port, tailscaleServiceName, tsTailnetDnsSuffix);
      tailscaleServiceName = service.serviceName;
      tailscaleServiceUrl = service.serviceUrl;
      tailscaleServicePending = service.pendingApproval;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(colors.red(`Error: ${message}`));
      try {
        removeRoutes(store, hostnames, process.pid, { pathPrefix: routePathPrefix });
      } catch {
        // Best-effort cleanup; non-fatal
      }
      process.exit(1);
    }

    const pending = tailscaleServicePending ? " (pending admin approval)" : "";
    progress(
      chalk.green(
        `  Tailscale Service -> ${formatSharedUrl(tailscaleServiceUrl, routePathPrefix)}${pending}`
      )
    );
    progress(chalk.gray("  (accessible from your tailnet after service approval)\n"));

    recordShare({
      tailscaleServiceName,
      tailscaleServiceUrl,
      tailscaleServicePending,
    });
  } else if (wantsTailscale && tsBaseUrl) {
    const maxAttempts = 3;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const usedPorts = getUsedServePorts();
      tailscaleHttpsPort = findAvailableServePort(
        usedPorts,
        wantsFunnel ? "funnel" : "serve",
        tailscaleScheme
      );
      try {
        if (wantsFunnel) {
          registerFunnel(port, tailscaleHttpsPort);
        } else {
          registerServe(port, tailscaleHttpsPort, { scheme: tailscaleScheme });
        }
        break;
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        const isConflict = message.includes("already in use");
        if (isConflict && attempt < maxAttempts) continue;
        console.error(colors.red(`Error: ${message}`));
        process.exit(1);
      }
    }

    // tailscaleHttpsPort is always assigned: the loop either breaks after
    // a successful register or exits the process on final failure.
    tailscaleUrl = formatTailscaleUrl(tsBaseUrl, tailscaleHttpsPort!);
    const label = wantsFunnel
      ? "Funnel (public)"
      : wantsTailscaleHttp
        ? "Tailscale (HTTP)"
        : "Tailscale";
    progress(chalk.green(`  ${label} -> ${formatSharedUrl(tailscaleUrl, routePathPrefix)}`));
    if (wantsFunnel) {
      progress(chalk.gray("  (accessible from the public internet via Tailscale Funnel)\n"));
    } else {
      progress(chalk.gray("  (accessible from your tailnet)\n"));
    }

    recordShare({
      tailscaleUrl: tailscaleUrl,
      tailscaleHttpsPort,
      tailscaleFunnel: wantsFunnel || undefined,
      tailscaleHttp: wantsTailscaleHttp || undefined,
    });
  }

  if (wantsNetbird) {
    const netbirdGroups = parseCsvEnv(process.env.PORTLESS_NETBIRD_GROUPS);
    if (
      !process.env.PORTLESS_NETBIRD_PASSWORD &&
      !process.env.PORTLESS_NETBIRD_PIN &&
      netbirdGroups.length === 0
    ) {
      console.warn(
        colors.yellow(
          "Warning: NetBird will expose this app through a public reverse proxy without NetBird auth restrictions. Use --netbird-password, --netbird-pin, or --netbird-groups to restrict access."
        )
      );
    }
    try {
      netbirdProcess = await startNetbirdExpose(port, {
        namePrefix: buildNetbirdNamePrefix(hostname),
        password: process.env.PORTLESS_NETBIRD_PASSWORD,
        pin: process.env.PORTLESS_NETBIRD_PIN,
        groups: netbirdGroups,
        onExit: handleNetbirdExit,
      });
      netbirdUrl = netbirdProcess.info.url;
      progress(chalk.green(`  NetBird -> ${formatSharedUrl(netbirdUrl, routePathPrefix)}`));
      progress(chalk.gray("  (accessible from the public internet via NetBird)\n"));

      try {
        recordShare({
          netbirdUrl,
          netbirdPid: netbirdProcess.pid,
        });
      } finally {
        netbirdRouteReady = true;
        if (pendingNetbirdExit) {
          handleNetbirdExit(pendingNetbirdExit.code, pendingNetbirdExit.signal);
          pendingNetbirdExit = undefined;
        }
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(colors.red(`Error: ${message}`));
      if (message.includes("not found")) {
        console.error(colors.blue("Install NetBird: https://netbird.io/download"));
      } else if (message.includes("Peer Expose")) {
        console.error(
          colors.blue("Check that NetBird Peer Expose is enabled and allowed for this peer.")
        );
      }
      cleanupApp();
      process.exit(1);
    }
  }

  if (wantsNgrok) {
    try {
      ngrokProcess = await startNgrok(port, {
        hostHeader: hostname,
        onExit: handleNgrokExit,
      });
      ngrokUrl = ngrokProcess.url;
      if (routePathPrefix !== "/")
        (quiet ? console.warn : progress)(colors.yellow(WHOLE_APP_TUNNEL_NOTICE));
      progress(chalk.green(`  ngrok -> ${formatSharedUrl(ngrokUrl, routePathPrefix)}`));
      progress(chalk.gray("  (accessible from the public internet via ngrok)\n"));

      try {
        recordShare({
          ngrokUrl,
          ngrokPid: ngrokProcess.pid,
        });
      } finally {
        ngrokRouteReady = true;
        if (pendingNgrokExit) {
          handleNgrokExit(pendingNgrokExit.code, pendingNgrokExit.signal);
          pendingNgrokExit = undefined;
        }
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(colors.red(`Error: ${message}`));
      if (message.includes("not found")) {
        console.error(colors.blue("Install ngrok: https://ngrok.com/download"));
      }
      cleanupApp();
      process.exit(1);
    }
  }

  if (requestedTunnel) {
    try {
      const provider = getTunnelProvider(requestedTunnel.provider);
      managedTunnel = await provider.start(port, {
        hostHeader: hostname,
        configPath: path.join(stateDir, "cloudflared.yml"),
        hostname: requestedTunnel.hostname,
        onExit: handleTunnelExit,
      });
      tunnelUrl = managedTunnel.url;
      if (routePathPrefix !== "/")
        (quiet ? console.warn : progress)(colors.yellow(WHOLE_APP_TUNNEL_NOTICE));
      const label = managedTunnel.provider === "cloudflare" ? "Cloudflare Tunnel" : "ngrok tunnel";
      progress(chalk.green(`  ${label} -> ${formatSharedUrl(tunnelUrl, routePathPrefix)}`));
      progress(chalk.gray("  (accessible from the public internet directly at the app)\n"));

      try {
        recordShare({
          tunnelProvider: managedTunnel.provider,
          tunnelUrl,
          tunnelExternalHostname: managedTunnel.hostname,
          tunnelPid: managedTunnel.pid,
        });
      } finally {
        tunnelRouteReady = true;
        if (pendingTunnelExit) {
          handleTunnelExit(pendingTunnelExit.code, pendingTunnelExit.signal);
          pendingTunnelExit = undefined;
        }
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(colors.red(`Error: ${message}`));
      cleanupApp();
      process.exit(1);
    }
  }

  const bgId = process.env[PORTLESS_BG_ID_ENV];
  const bgReadyPath = process.env[PORTLESS_BG_READY_PATH_ENV];
  if (bgId && bgReadyPath) {
    try {
      writeBgReadyFile(bgReadyPath, {
        version: 1,
        bgId,
        pid: process.pid,
        hostname,
        pathPrefix: routePathPrefix,
        url: finalUrl,
        stateDir,
        appPort: port,
        proxyPort,
        tls,
        sharing: {
          ...(tailscaleUrl ? { tailscaleUrl } : {}),
          ...(tailscaleServiceUrl ? { tailscaleServiceUrl } : {}),
          ...(ngrokUrl ? { ngrokUrl } : {}),
          ...(tunnelUrl ? { tunnelUrl } : {}),
          ...(netbirdUrl ? { netbirdUrl } : {}),
        },
      });
    } catch (err) {
      console.warn(
        colors.yellow(`Warning: Could not write background ready file: ${(err as Error).message}`)
      );
    }
  }

  // Child servers always bind to localhost; the proxy handles cross-device LAN access.
  // Exception: Expo in LAN mode — Metro defaults to LAN and setting HOST=127.0.0.1
  // conflicts with its internal networking, causing HMR WebSocket degradation.
  // Exception: bun --bun — Bun's native runtime uses HOST for WebSocket origin
  // validation, which breaks Next.js fast refresh behind the proxy hostname.
  const framework = resolveFrameworkBasename(
    commandArgs,
    scriptContext?.packageDir ?? process.cwd()
  );
  const isExpoLan = framework === "expo" && (lanMode || isLanEnvEnabled());
  const basename = path.basename(commandArgs[0] ?? "");
  const isBunNativeRuntime = basename === "bun" && commandArgs.includes("--bun");
  const hostBind = isExpoLan || isBunNativeRuntime ? undefined : "127.0.0.1";

  // Ensure PORTLESS_LAN is propagated to child processes when the proxy
  // was started with --lan separately and discovered from the state marker,
  // not from the env var.
  if (lanMode && !process.env.PORTLESS_LAN) {
    process.env.PORTLESS_LAN = "1";
  }

  const usedPlaceholders = hasPlaceholders(commandArgs);
  replacePlaceholders(commandArgs, {
    PORT: port.toString(),
    HOST: hostBind ?? childEnv.HOST ?? "127.0.0.1",
    PORTLESS_URL: finalUrl,
  });

  if (!usedPlaceholders) {
    // Inject --port for frameworks that ignore the PORT env var (e.g. Vite)
    injectPackageScriptFrameworkFlags(commandArgs, port, scriptContext?.packageDir);
    injectFrameworkFlags(commandArgs, port, scriptContext?.packageDir);
  }

  // Point Node.js at the portless CA so server-side fetches (e.g. Next.js
  // Server Components) trust portless-proxied HTTPS services. Node.js does
  // not use the system trust store, so without this env var it rejects the
  // portless CA as "self-signed certificate in certificate chain".
  // Respect any value the user already set, including leading child env
  // assignments such as NODE_EXTRA_CA_CERTS=/custom.pem.
  const baseChildEnv: NodeJS.ProcessEnv = { ...process.env };
  delete baseChildEnv[PORTLESS_BG_ID_ENV];
  delete baseChildEnv[PORTLESS_BG_READY_PATH_ENV];
  if (!hostBind && childEnv.HOST === undefined) {
    delete baseChildEnv.HOST;
  }
  const inheritedChildEnv = { ...baseChildEnv, ...childEnv };
  const ca = tls ? childCaBundle(stateDir, inheritedChildEnv.NODE_EXTRA_CA_CERTS) : undefined;
  const caEnv = ca ? { NODE_EXTRA_CA_CERTS: ca } : {};

  const viteRouteMetadata = loadViteRouteMetadata(store, hostnames, routePathPrefix);

  // Run the command
  const caFragment = caEnv.NODE_EXTRA_CA_CERTS
    ? ` NODE_EXTRA_CA_CERTS="${caEnv.NODE_EXTRA_CA_CERTS}"`
    : "";
  progress(
    chalk.gray(
      `Running: PORT=${port}${hostBind ? ` HOST=${hostBind}` : ""} PORTLESS_URL=${finalUrl}${caFragment} ${commandArgs.join(" ")}\n`
    )
  );

  // A background entry is supervised by `portless bg`, which cleans up the
  // exact route its `portless run` registered, so it keeps that route.
  const preexistingListeners = bgId && bgReadyPath ? [] : await findPreexistingListeners(port);
  spawnCommand(commandArgs, {
    noStdin,
    onSpawn: (pid) =>
      recordChildProcessGroup(store, hostnames, pid, {
        pathPrefix: routePathPrefix,
        label: multiplexLabelFromEnv(),
      }),
    onExit:
      bgId && bgReadyPath
        ? undefined
        : async (childPid, code) => {
            if (!releaseShares()) return;
            await transferRoutesToDaemon(
              store,
              hostnames,
              port,
              childPid,
              preexistingListeners,
              code === 0,
              routeKey
            );
          },
    env: {
      ...baseChildEnv,
      ...childEnv,
      PORT: port.toString(),
      ...(hostBind ? { HOST: hostBind } : {}),
      PORTLESS_URL: finalUrl,
      __VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS: formatViteAllowedHosts(tlds, viteRouteMetadata, {
        packageDir: scriptContext?.packageDir ?? process.cwd(),
        onNotice: (message) => progress(chalk.gray(message)),
      }),
      // Note: EXPO_PACKAGER_PROXY_URL is not used — expo-dev-client removed
      // baked-in pinging, making this env var ineffective. Expo handles its
      // own LAN discovery natively.
      ...(lanMode ? { PORTLESS_LAN: "1" } : {}),
      ...(tailscaleUrl ? { PORTLESS_TAILSCALE_URL: tailscaleUrl } : {}),
      ...(tailscaleServiceUrl ? { PORTLESS_TAILSCALE_SERVICE_URL: tailscaleServiceUrl } : {}),
      ...(ngrokUrl ? { PORTLESS_NGROK_URL: ngrokUrl } : {}),
      ...(tunnelUrl
        ? {
            PORTLESS_TUNNEL_URL: tunnelUrl,
            ...(managedTunnel?.provider === "cloudflare"
              ? { PORTLESS_CLOUDFLARE_URL: tunnelUrl }
              : {}),
          }
        : {}),
      ...(netbirdUrl ? { PORTLESS_NETBIRD_URL: netbirdUrl } : {}),
      ...caEnv,
    },
    onCleanup: cleanupApp,
  });
}

// ---------------------------------------------------------------------------
// Argument parsing
// ---------------------------------------------------------------------------

interface ParsedRunArgs {
  force: boolean;
  /** Fixed app port (overrides automatic assignment). */
  appPort?: number;
  /** Override the inferred base name (from --name flag). */
  name?: string;
  /** Leading KEY=value assignments that apply only to the child process. */
  childEnv: Record<string, string>;
  /** Upstream protocol for this route. */
  protocol?: RouteProtocol;
  /** Optional route path prefix. */
  pathPrefix?: string;
  /** Optional managed public tunnel provider. */
  tunnel?: ManagedTunnelOptions;
  /** Worktree prefix flags (`--worktree-prefix`, `--no-worktree`). */
  worktreeFlags?: WorktreeFlagState;
  /** The child command and its arguments, passed through untouched. */
  commandArgs: string[];
}

interface ParsedAppArgs extends ParsedRunArgs {
  /** App name. */
  name: string;
}

interface ManagedTunnelOptions {
  provider: TunnelProviderName;
  hostname?: string;
}

function parseAppPort(value: string | undefined): number {
  if (!value || value.startsWith("--")) {
    console.error(colors.red("Error: --app-port requires a port number."));
    process.exit(1);
  }
  const port = parsePort(value);
  if (port === null) {
    console.error(colors.red(`Error: Invalid app port "${value}". Must be 1-65535.`));
    process.exit(1);
  }
  rejectBlockedAppPort(port, "--app-port");
  return port;
}

/**
 * Resolve the app port strategy and range from the environment and the app's
 * config, or exit with the error. Done before anything starts so a typo in
 * `PORTLESS_APP_PORT_STRATEGY` fails fast.
 */
function appPortAllocationOrExit(config: AppConfig | null | undefined): AppPortAllocation {
  try {
    return resolveAppPortAllocation(config);
  } catch (err) {
    console.error(colors.red(`Error: ${(err as Error).message}`));
    process.exit(1);
  }
}

function appPortFromEnv(): number | undefined {
  const envVal = process.env.PORTLESS_APP_PORT;
  if (!envVal) return undefined;
  const port = parsePort(envVal);
  if (port === null) {
    console.error(colors.red(`Error: Invalid PORTLESS_APP_PORT="${envVal}". Must be 1-65535.`));
    process.exit(1);
  }
  rejectBlockedAppPort(port, "PORTLESS_APP_PORT");
  return port;
}

function routeProtocolFromEnv(): RouteProtocol | undefined {
  return isEnabledEnv(process.env.PORTLESS_H2C) ? "h2c" : undefined;
}

function parseTunnelProvider(value: string | undefined, source: string): TunnelProviderName {
  if (!value || value.startsWith("--")) {
    console.error(colors.red(`Error: ${source} requires a tunnel provider.`));
    console.error(colors.accent(`  ${source} cloudflare`));
    process.exit(1);
  }
  try {
    return getTunnelProvider(value).name;
  } catch (err) {
    console.error(colors.red(`Error: ${(err as Error).message}`));
    process.exit(1);
  }
}

function parseTunnelHostname(value: string | undefined, source: string): string {
  if (!value || value.startsWith("--")) {
    console.error(colors.red(`Error: ${source} requires a hostname.`));
    console.error(colors.accent(`  ${source} example.ngrok-free.dev`));
    process.exit(1);
  }
  try {
    return normalizeTunnelHostname(value);
  } catch (err) {
    console.error(colors.red(`Error: ${(err as Error).message}`));
    process.exit(1);
  }
}

function tunnelFromEnv(): ManagedTunnelOptions | undefined {
  if (process.env.PORTLESS_TUNNEL === undefined && !isEnabledEnv(process.env.PORTLESS_CLOUDFLARE))
    return undefined;
  return {
    provider: parseTunnelProvider(
      process.env.PORTLESS_TUNNEL ??
        (isEnabledEnv(process.env.PORTLESS_CLOUDFLARE) ? "cloudflare" : undefined),
      "PORTLESS_TUNNEL"
    ),
    ...(process.env.PORTLESS_TUNNEL_HOSTNAME !== undefined
      ? {
          hostname: parseTunnelHostname(
            process.env.PORTLESS_TUNNEL_HOSTNAME,
            "PORTLESS_TUNNEL_HOSTNAME"
          ),
        }
      : {}),
  };
}

function parsePathPrefix(value: string | undefined, source: string): string {
  if (!value || value.startsWith("--")) {
    console.error(colors.red(`Error: ${source} requires a path prefix.`));
    console.error(colors.accent(`  ${source} /api`));
    process.exit(1);
  }
  try {
    return normalizePathPrefix(value);
  } catch (err) {
    console.error(colors.red(`Error: ${source}: ${(err as Error).message}`));
    process.exit(1);
  }
}

/** Worktree prefix decision from `--worktree-prefix` / `--no-worktree`. */
interface WorktreeFlagState {
  /** Explicit prefix value. */
  prefix?: string;
  /** Skip worktree prefixing entirely. */
  disabled?: boolean;
}

/**
 * Worktree flags given before the subcommand, e.g. `portless --no-worktree`
 * (bare mode) or `portless --worktree-prefix qa run next dev`. Run and get
 * start from these and add their own.
 */
let globalWorktreeFlags: WorktreeFlagState = {};

/**
 * Consume `--worktree-prefix <value>` or `--no-worktree` at `args[i]` into
 * `state`. Returns the index of the last consumed token, or null when
 * `args[i]` is neither flag.
 */
function consumeWorktreeFlag(args: string[], i: number, state: WorktreeFlagState): number | null {
  if (args[i] === "--no-worktree") {
    state.disabled = true;
    return i;
  }
  if (args[i] !== "--worktree-prefix") return null;
  const value = args[i + 1];
  if (value === undefined || (value !== "" && value.startsWith("-"))) {
    console.error(colors.red("Error: --worktree-prefix requires a value."));
    console.error(colors.accent("  portless run --worktree-prefix <prefix> <command...>"));
    process.exit(1);
  }
  if (!value.trim()) {
    console.error(colors.red("Error: --worktree-prefix requires a non-empty value."));
    console.error(colors.blue("To turn the worktree prefix off, use --no-worktree."));
    process.exit(1);
  }
  state.prefix = value;
  return i + 1;
}

/**
 * Resolve the worktree prefix (flags, then PORTLESS_WORKTREE_PREFIX, then git
 * detection), exiting with a readable error for a bad or conflicting setting.
 */
function resolveWorktree(
  cwd: string,
  flags: WorktreeFlagState,
  branch?: WorktreeBranchMode
): WorktreePrefix | null {
  try {
    return detectWorktreePrefix(cwd, { prefix: flags.prefix, disabled: flags.disabled, branch });
  } catch (err) {
    if (err instanceof WorktreePrefixError) {
      console.error(colors.red(`Error: ${err.message}`));
      process.exit(1);
    }
    throw err;
  }
}

function pathPrefixFromEnv(): string | undefined {
  if (process.env.PORTLESS_PATH === undefined) return undefined;
  return parsePathPrefix(process.env.PORTLESS_PATH, "PORTLESS_PATH");
}

/**
 * Resolve the multiplex label for this registration, or undefined for a normal
 * sole-owner route. Multiplex mode is on when `--multiplex`/PORTLESS_MULTIPLEX
 * is set or an explicit `--label`/PORTLESS_LABEL is provided. The default label
 * is the current directory name, which is stable and meaningful per worktree.
 */
function multiplexLabelFromEnv(): string | undefined {
  const explicit = process.env.PORTLESS_LABEL?.trim();
  const enabled = isEnabledEnv(process.env.PORTLESS_MULTIPLEX) || !!explicit;
  if (!enabled) return undefined;
  return explicit || path.basename(process.cwd()) || undefined;
}

/**
 * portless reserves `portless.<suffix>` (dashboard) and `cert.<suffix>`
 * (certificate trust page) for its own UI. Reject app names that would collide
 * with them so a confusing dead route is never written to disk; the proxy also
 * intercepts these hostnames before route dispatch as a runtime backstop.
 */
function assertNotReservedHostname(hostname: string, tld: string): void {
  if (hostname === `portless.${tld}` || hostname === `cert.${tld}`) {
    console.error(colors.red(`Error: "${hostname}" is reserved by portless.`));
    console.error(
      colors.blue("It serves the portless dashboard and certificate pages. Pick another name:")
    );
    console.error(colors.accent("  portless myapp -- <command>"));
    process.exit(1);
  }
}

function rejectBlockedAppPort(port: number, source: string): void {
  if (!BLOCKED_PORTS.has(port)) return;
  console.error(
    colors.red(`Error: ${source} ${port} is blocked by browsers and cannot be used as an app port.`)
  );
  console.error(colors.blue("Choose another port or let portless select one automatically."));
  process.exit(1);
}

const NETBIRD_VALUE_FLAGS: ReadonlyMap<string, string> = new Map([
  ["--netbird-password", "PORTLESS_NETBIRD_PASSWORD"],
  ["--netbird-pin", "PORTLESS_NETBIRD_PIN"],
  ["--netbird-groups", "PORTLESS_NETBIRD_GROUPS"],
] as const);

const TAILSCALE_SERVICE_VALUE_FLAGS: ReadonlyMap<string, string> = new Map([
  ["--tailscale-service-name", "PORTLESS_TAILSCALE_SERVICE_NAME"],
] as const);

function applySharingFlag(flag: string): boolean {
  if (flag === "--tailscale") {
    process.env.PORTLESS_TAILSCALE = "1";
    return true;
  }
  if (flag === "--tailscale-service") {
    process.env.PORTLESS_TAILSCALE_SERVICE = "1";
    return true;
  }
  if (flag === "--tailscale-http") {
    process.env.PORTLESS_TAILSCALE_HTTP = "1";
    return true;
  }
  if (flag === "--funnel") {
    process.env.PORTLESS_FUNNEL = "1";
    process.env.PORTLESS_TAILSCALE = "1";
    return true;
  }
  if (flag === "--ngrok") {
    process.env.PORTLESS_NGROK = "1";
    return true;
  }
  if (flag === "--netbird") {
    process.env.PORTLESS_NETBIRD = "1";
    return true;
  }
  return false;
}

function applyTailscaleServiceValueFlag(args: string[], index: number): number | null {
  const envKey = TAILSCALE_SERVICE_VALUE_FLAGS.get(args[index]);
  if (!envKey) return null;
  const value = args[index + 1];
  if (!value || value.startsWith("-")) {
    console.error(colors.red(`Error: ${args[index]} requires a value.`));
    process.exit(1);
  }
  process.env.PORTLESS_TAILSCALE_SERVICE = "1";
  process.env[envKey] = value;
  return index + 1;
}

function applyNetbirdValueFlag(args: string[], index: number): number | null {
  const envKey = NETBIRD_VALUE_FLAGS.get(args[index]);
  if (!envKey) return null;
  const value = args[index + 1];
  if (!value || value.startsWith("-")) {
    console.error(colors.red(`Error: ${args[index]} requires a value.`));
    process.exit(1);
  }
  process.env.PORTLESS_NETBIRD = "1";
  process.env[envKey] = value;
  return index + 1;
}

function parseEnvAssignment(token: string): [string, string] | null {
  const match = token.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
  if (!match) return null;
  return [match[1], match[2]];
}

function splitLeadingChildEnv(commandArgs: string[]): {
  childEnv: Record<string, string>;
  commandArgs: string[];
} {
  const childEnv: Record<string, string> = {};
  let i = 0;

  while (i < commandArgs.length) {
    const parsed = parseEnvAssignment(commandArgs[i]);
    if (!parsed) break;
    const [key, value] = parsed;
    childEnv[key] = value;
    i++;
  }

  return { childEnv, commandArgs: commandArgs.slice(i) };
}

function rejectMisplacedWildcardFlag(): never {
  console.error(colors.red("Error: --wildcard is a proxy-level flag."));
  console.error(colors.blue("Restart the proxy with wildcard routing enabled:"));
  console.error(colors.accent("  portless proxy stop && portless proxy start --wildcard"));
  process.exit(1);
}

/**
 * Parse `run` subcommand arguments: `[--name <name>] [--force] [--] <command...>`
 *
 * `--name`, `--force`, and `--app-port` are recognized. `--` stops flag
 * parsing. Everything after the flag region is the child command, passed
 * through untouched.
 */
function parseRunArgs(args: string[]): ParsedRunArgs {
  let force = false;
  let appPort: number | undefined;
  let name: string | undefined;
  let protocol = routeProtocolFromEnv();
  let pathPrefix = pathPrefixFromEnv();
  let tunnel = tunnelFromEnv();
  const worktreeFlags: WorktreeFlagState = { ...globalWorktreeFlags };
  let allowChildEnv = true;
  let i = 0;

  while (i < args.length && args[i].startsWith("-")) {
    if (args[i] === "--") {
      i++;
      allowChildEnv = false;
      break;
    } else if (args[i] === "--help" || args[i] === "-h") {
      console.log(`
${colors.bold("portless run")} - Infer project name and run through the proxy.

${colors.bold("Usage:")}
  ${colors.accent("portless run [options] [command...]")}

  When no command is given, runs the configured script (default: "dev")
  from package.json.

${colors.bold("Options:")}
  --quiet                Hide launcher progress, preserving child output and warnings
  --no-stdin             Disconnect the child from terminal input
  --name <name>          Override the inferred base name (worktree prefix still applies)
  --force                Kill the existing process and take over its route
  --app-port <number>    Use a fixed app port; browser-blocked ports are rejected
  --h2c                  Forward this route to an HTTP/2 cleartext upstream
  --path <prefix>        Scope the route to a path prefix, e.g. /api
  --worktree-prefix <p>  Use this worktree prefix instead of the branch name
  --no-worktree          Skip the worktree prefix
  --cloudflare           Alias of --tunnel cloudflare
  --tunnel <provider>    Share publicly via a managed tunnel: cloudflare or ngrok
  --tunnel-hostname <h>  Request a provider-specific stable tunnel hostname
  --tailscale            Share the app on your Tailscale network (tailnet)
  --tailscale-http       Share on the tailnet over plain HTTP (no MagicDNS needed)
  --tailscale-service    Share the app as a stable Tailscale Service
  --tailscale-service-name <name>
                         Use an explicit Tailscale Service name
  --funnel               Share the app publicly via Tailscale Funnel
  --ngrok                Share the app publicly via ngrok
  --netbird              Share the app publicly via NetBird Peer Expose
  --netbird-password <s> Require a password for the NetBird public URL
  --netbird-pin <code>   Require a PIN for the NetBird public URL
  --netbird-groups <csv> Restrict the NetBird URL to user groups
  --help, -h             Show this help

${colors.bold("Name inference (in order):")}
  1. portless config "name" field
  2. package.json "name" field (walks up directories)
  3. Git repo root directory name
  4. Current directory basename

  Use --name to override the inferred name while keeping worktree prefixes.
  In git worktrees, the branch name is prepended as a subdomain prefix
  (e.g. feature-auth.myapp.localhost).
  Set PORTLESS_WORKTREE_FLAT=1 to join worktree and app names into one label
  (e.g. feature-auth-myapp.localhost). Use 0 to override a project setting.

${colors.bold("Worktree prefix (flag, then environment, then git):")}
  --worktree-prefix <p>  Use <p> as the prefix, in a linked worktree or not
                         (e.g. qa.myapp.localhost). Empty values are rejected.
  --no-worktree          Skip the prefix for this run
  PORTLESS_WORKTREE_PREFIX=<p>  Same as --worktree-prefix for this shell
  PORTLESS_WORKTREE_PREFIX=     (empty) turns the prefix off for this shell
  "worktreeBranch": "full" in portless.json uses the whole branch name
  (team-a/login becomes team-a-login) instead of the last segment.

${colors.bold("App port (fixed port, then strategy):")}
  --app-port, PORTLESS_APP_PORT or "appPort" fix the port. Otherwise it is picked
  by PORTLESS_APP_PORT_STRATEGY (random, stable, sequential) and
  PORTLESS_APP_PORT_RANGE (e.g. 4200-4999), which override "appPortStrategy"
  and "appPortRange" in config. stable keys the port by app name and path.
  If a concurrent launch claims the same automatic port, another is tried.

${colors.bold("Command placeholders:")}
  {PORT}                 Assigned app port
  {HOST}                 Usually 127.0.0.1
  {PORTLESS_URL}         Public URL of the app

  Placeholders are replaced only when they are whole arguments.
  When a placeholder is used, automatic framework flag injection is skipped.

${colors.bold("Self-daemonizing commands:")}
  If the command exits (without a signal) while a new server keeps listening
  on the assigned port, as astro dev does when it detects an agent, the route
  stays and follows that server's PID until it stops. A clean exit waits up to
  2 seconds for a late bind. Sharing ends with the command; stop the server
  with kill <pid>.

${colors.bold("Examples:")}
  portless run                        # Run dev script through proxy
  portless run next dev               # -> https://<project>.localhost
  portless run --name myapp next dev  # -> https://myapp.localhost
  portless run vite dev               # -> https://<project>.localhost
  portless run --h2c grpc-server      # h2c or gRPC upstream
  portless run --path /api api-server # -> https://<project>.localhost/api
  portless run --worktree-prefix qa next dev
                                      # -> https://qa.<project>.localhost
  portless run --no-worktree next dev # -> https://<project>.localhost (skip prefix)
  portless run --tunnel cloudflare next dev
                                      # -> also https://<random>.trycloudflare.com
  portless run my-server --port {PORT}
  portless run --app-port 3000 bun start
`);
      process.exit(0);
    } else if (args[i] === "--force") {
      force = true;
    } else if (args[i] === "--app-port") {
      i++;
      appPort = parseAppPort(args[i]);
    } else if (args[i] === "--h2c") {
      protocol = "h2c";
    } else if (args[i] === "--path") {
      i++;
      pathPrefix = parsePathPrefix(args[i], "--path");
    } else if (args[i] === "--cloudflare") {
      tunnel = { provider: "cloudflare" };
    } else if (args[i] === "--tunnel") {
      i++;
      tunnel = { ...(tunnel ?? {}), provider: parseTunnelProvider(args[i], "--tunnel") };
    } else if (args[i] === "--tunnel-hostname") {
      i++;
      tunnel = {
        provider:
          tunnel?.provider ??
          parseTunnelProvider(
            process.env.PORTLESS_TUNNEL ??
              (isEnabledEnv(process.env.PORTLESS_CLOUDFLARE) ? "cloudflare" : undefined),
            "PORTLESS_TUNNEL"
          ),
        hostname: parseTunnelHostname(args[i], "--tunnel-hostname"),
      };
    } else if (args[i] === "--name") {
      i++;
      if (!args[i] || args[i].startsWith("-")) {
        console.error(colors.red("Error: --name requires a name value."));
        console.error(colors.accent("  portless run --name <name> <command...>"));
        process.exit(1);
      }
      name = args[i];
    } else if (args[i] === "--wildcard") {
      rejectMisplacedWildcardFlag();
    } else if (applySharingFlag(args[i])) {
      // handled
    } else {
      const consumedIndex =
        applyTailscaleServiceValueFlag(args, i) ??
        applyNetbirdValueFlag(args, i) ??
        consumeWorktreeFlag(args, i, worktreeFlags);
      if (consumedIndex !== null) {
        i = consumedIndex;
      } else {
        console.error(colors.red(`Error: Unknown flag "${args[i]}".`));
        console.error(
          colors.blue(
            "Known flags: --name, --force, --app-port, --h2c, --path, --worktree-prefix, --no-worktree, --cloudflare, --tunnel, --tunnel-hostname, --tailscale, --tailscale-http, --tailscale-service, --tailscale-service-name, --funnel, --ngrok, --netbird, --netbird-password, --netbird-pin, --netbird-groups, --help"
          )
        );
        process.exit(1);
      }
    }
    i++;
  }

  if (!appPort) appPort = appPortFromEnv();

  const parsedChild = allowChildEnv
    ? splitLeadingChildEnv(args.slice(i))
    : { childEnv: {}, commandArgs: args.slice(i) };

  return { force, appPort, name, protocol, pathPrefix, tunnel, worktreeFlags, ...parsedChild };
}

/**
 * Parse named-mode arguments: `[--force] <name> [--force] [--] <command...>`
 *
 * `--force` is recognized before and after the name. `--` stops flag
 * parsing. Everything after the flag region is the child command.
 * Unrecognized `--` flags are rejected to catch typos.
 */
function parseAppArgs(args: string[]): ParsedAppArgs {
  let force = false;
  let appPort: number | undefined;
  let protocol = routeProtocolFromEnv();
  let pathPrefix = pathPrefixFromEnv();
  let tunnel = tunnelFromEnv();
  let allowChildEnv = true;
  let i = 0;

  // Consume leading flags before name
  while (i < args.length && args[i].startsWith("-")) {
    if (args[i] === "--") {
      i++;
      allowChildEnv = false;
      break;
    } else if (args[i] === "--force") {
      force = true;
    } else if (args[i] === "--app-port") {
      i++;
      appPort = parseAppPort(args[i]);
    } else if (args[i] === "--h2c") {
      protocol = "h2c";
    } else if (args[i] === "--path") {
      i++;
      pathPrefix = parsePathPrefix(args[i], "--path");
    } else if (args[i] === "--cloudflare") {
      tunnel = { provider: "cloudflare" };
    } else if (args[i] === "--tunnel") {
      i++;
      tunnel = { ...(tunnel ?? {}), provider: parseTunnelProvider(args[i], "--tunnel") };
    } else if (args[i] === "--tunnel-hostname") {
      i++;
      tunnel = {
        provider:
          tunnel?.provider ??
          parseTunnelProvider(
            process.env.PORTLESS_TUNNEL ??
              (isEnabledEnv(process.env.PORTLESS_CLOUDFLARE) ? "cloudflare" : undefined),
            "PORTLESS_TUNNEL"
          ),
        hostname: parseTunnelHostname(args[i], "--tunnel-hostname"),
      };
    } else if (args[i] === "--wildcard") {
      rejectMisplacedWildcardFlag();
    } else if (applySharingFlag(args[i])) {
      // handled
    } else {
      const consumedIndex =
        applyTailscaleServiceValueFlag(args, i) ?? applyNetbirdValueFlag(args, i);
      if (consumedIndex !== null) {
        i = consumedIndex;
      } else {
        console.error(colors.red(`Error: Unknown flag "${args[i]}".`));
        console.error(
          colors.blue(
            "Known flags: --force, --app-port, --h2c, --path, --cloudflare, --tunnel, --tunnel-hostname, --tailscale, --tailscale-http, --tailscale-service, --tailscale-service-name, --funnel, --ngrok, --netbird, --netbird-password, --netbird-pin, --netbird-groups"
          )
        );
        process.exit(1);
      }
    }
    i++;
  }

  // Next token is the app name
  const name = args[i];
  i++;

  // Allow flags immediately after name (e.g. `portless myapp --force next dev`)
  while (i < args.length && args[i].startsWith("--")) {
    if (args[i] === "--") {
      i++;
      allowChildEnv = false;
      break;
    } else if (args[i] === "--force") {
      force = true;
    } else if (args[i] === "--app-port") {
      i++;
      appPort = parseAppPort(args[i]);
    } else if (args[i] === "--h2c") {
      protocol = "h2c";
    } else if (args[i] === "--path") {
      i++;
      pathPrefix = parsePathPrefix(args[i], "--path");
    } else if (args[i] === "--cloudflare") {
      tunnel = { provider: "cloudflare" };
    } else if (args[i] === "--tunnel") {
      i++;
      tunnel = { ...(tunnel ?? {}), provider: parseTunnelProvider(args[i], "--tunnel") };
    } else if (args[i] === "--tunnel-hostname") {
      i++;
      tunnel = {
        provider:
          tunnel?.provider ??
          parseTunnelProvider(
            process.env.PORTLESS_TUNNEL ??
              (isEnabledEnv(process.env.PORTLESS_CLOUDFLARE) ? "cloudflare" : undefined),
            "PORTLESS_TUNNEL"
          ),
        hostname: parseTunnelHostname(args[i], "--tunnel-hostname"),
      };
    } else if (args[i] === "--wildcard") {
      rejectMisplacedWildcardFlag();
    } else if (applySharingFlag(args[i])) {
      // handled
    } else {
      const consumedIndex =
        applyTailscaleServiceValueFlag(args, i) ?? applyNetbirdValueFlag(args, i);
      if (consumedIndex !== null) {
        i = consumedIndex;
      } else {
        console.error(colors.red(`Error: Unknown flag "${args[i]}".`));
        console.error(
          colors.blue(
            "Known flags: --force, --app-port, --h2c, --path, --cloudflare, --tunnel, --tunnel-hostname, --tailscale, --tailscale-http, --tailscale-service, --tailscale-service-name, --funnel, --ngrok, --netbird, --netbird-password, --netbird-pin, --netbird-groups"
          )
        );
        process.exit(1);
      }
    }
    i++;
  }

  if (!appPort) appPort = appPortFromEnv();

  const parsedChild = allowChildEnv
    ? splitLeadingChildEnv(args.slice(i))
    : { childEnv: {}, commandArgs: args.slice(i) };

  return { force, appPort, name, protocol, pathPrefix, tunnel, ...parsedChild };
}

// ---------------------------------------------------------------------------
// Shell completions
// ---------------------------------------------------------------------------

const COMPLETION_SHELLS = ["bash", "zsh", "fish"] as const;
type CompletionShell = (typeof COMPLETION_SHELLS)[number];

interface Command {
  name: string;
  description: string;
  usage: string[];
  dispatch: (args: string[], script?: string) => Promise<void> | void;
}

interface CompletionFlag {
  name: string;
  description: string;
  value?: string;
  short?: string;
}

const COMMANDS: Command[] = [
  {
    name: "run",
    description: "Infer project name and run through the proxy",
    dispatch: (args, script) => handleRunMode(args.slice(1), script),
    usage: [
      `  ${colors.accent("portless run")}                     Same as above`,
      `  ${colors.accent("portless run <cmd>")}               Run a command through the proxy`,
    ],
  },
  {
    name: "compose",
    description: "Run Docker Compose behind the proxy",
    dispatch: handleCompose,
    usage: [
      `  ${colors.accent("portless compose <command>")}       Route Docker Compose services with up or down`,
    ],
  },
  {
    name: "get",
    description: "Print URL for a service",
    dispatch: handleGet,
    usage: [
      `  ${colors.accent("portless get <name>")}              Print URL for a service (for cross-service refs)`,
      `  ${colors.accent("portless get <name> --json")}       Print service info as JSON`,
    ],
  },
  {
    name: "url",
    description: "Alias for get",
    dispatch: (args) => handleGet(["get", ...args.slice(1)]),
    usage: [`  ${colors.accent("portless url <name>")}              Alias for portless get`],
  },
  {
    name: "alias",
    description: "Register or remove a static route",
    dispatch: handleAlias,
    usage: [
      `  ${colors.accent("portless alias <name> <port>")}     Register a static route (e.g. for Docker)`,
      `  ${colors.accent("portless alias --remove <name>")}   Remove a static route`,
    ],
  },
  {
    name: "tunnel",
    description: "Manage public tunnel aliases",
    dispatch: handleTunnel,
    usage: [
      `  ${colors.accent("portless tunnel map <route> <host>")} Manage exact public tunnel aliases`,
    ],
  },
  {
    name: "hosts",
    description: "Manage hosts file entries",
    dispatch: handleHosts,
    usage: [
      `  ${colors.accent("portless hosts sync")}              Add routes to ${HOSTS_DISPLAY} (fixes Safari)`,
      `  ${colors.accent("portless hosts clean")}             Remove portless entries from ${HOSTS_DISPLAY}`,
    ],
  },
  {
    name: "list",
    description: "Show active routes",
    dispatch: handleList,
    usage: [
      `  ${colors.accent("portless list")}                    Show active routes and uptime`,
      `  ${colors.accent("portless list --json")}             Show active routes as JSON`,
    ],
  },
  {
    name: "ls",
    description: "Alias for list",
    dispatch: (args) => handleList(["list", ...args.slice(1)]),
    usage: [
      `  ${colors.accent("portless ls")} / ${colors.accent("portless status")}   Aliases for portless list`,
    ],
  },
  {
    name: "status",
    description: "Alias for list",
    dispatch: (args) => handleList(["list", ...args.slice(1)]),
    usage: [],
  },
  {
    name: "doctor",
    description: "Check local portless health",
    dispatch: handleDoctor,
    usage: [`  ${colors.accent("portless doctor")}                  Check local portless health`],
  },
  {
    name: "trust",
    description: "Add local CA to system trust store",
    dispatch: (args) => {
      if (args.length > 1) throw new Error("Unexpected argument to trust: " + args[1]);
      return handleTrust();
    },
    usage: [
      `  ${colors.accent("portless trust")}                   Add local CA to system trust store`,
    ],
  },
  {
    name: "clean",
    description: "Remove portless artifacts from this machine",
    dispatch: handleClean,
    usage: [
      `  ${colors.accent("portless clean")}                   Remove portless state, trust entry, and hosts block`,
    ],
  },
  {
    name: "prune",
    description: "Kill orphaned dev servers from crashed sessions",
    dispatch: handlePrune,
    usage: [
      `  ${colors.accent("portless prune")}                   Kill orphaned dev servers from crashed sessions`,
    ],
  },
  {
    name: "proxy",
    description: "Manage proxy lifecycle",
    dispatch: handleProxy,
    usage: [
      `  ${colors.accent("portless proxy start")}             Start the proxy (HTTPS on port 443, daemon); rarely needed since it auto-starts on first run`,
      `  ${colors.accent("portless proxy stop")}              Stop the proxy`,
      `  ${colors.accent("portless proxy status [--json]")}   Show whether the proxy is running and its settings`,
    ],
  },
  {
    name: "bg",
    description: "Manage portless apps running in the background",
    dispatch: (args) => handleBg(args, { entryScript: getEntryScript() }),
    usage: [
      `  ${colors.accent("portless bg start")}                Start an app in the background`,
      `  ${colors.accent("portless bg status [name]")}        Show background app status`,
      `  ${colors.accent("portless bg list")}                 List background apps`,
      `  ${colors.accent("portless bg logs [name]")}          Print background app logs`,
      `  ${colors.accent("portless bg stop [name]")}          Stop a background app`,
      `  ${colors.accent("portless bg restart [name]")}       Restart a background app`,
      `  ${colors.accent("portless bg clean [name]")}         Remove dead background entries`,
    ],
  },
  {
    name: "service",
    description: "Manage startup service",
    dispatch: (args) => handleService(args, { entryScript: getEntryScript() }),
    usage: [
      `  ${colors.accent("portless service install")}         Start proxy automatically when the OS starts`,
    ],
  },
  {
    name: "mcp",
    description: "Start a stdio MCP server for agents",
    dispatch: (args) => runMcp(args.slice(1)),
    usage: [
      `  ${colors.accent("portless mcp")}                     Start a stdio MCP server for agents`,
    ],
  },
  {
    name: "completion",
    description: "Generate shell completion script",
    dispatch: handleCompletion,
    usage: [`  ${colors.accent("portless completion <shell>")}      Print shell completion script`],
  },
];
const byName = new Map(COMMANDS.map((command) => [command.name, command]));
function commandFor(args: string[]): Command | undefined {
  const [name, next] = args;
  if ((name === "status" || name === "ls") && next && !next.startsWith("-")) return undefined;
  if (name === "url" && next && commandExists(next)) return undefined;
  return byName.get(name);
}

const GLOBAL_COMPLETION_FLAGS: CompletionFlag[] = [
  { name: "--help", short: "-h", description: "Show help" },
  { name: "--version", short: "-v", description: "Show version" },
  { name: "--name", description: "Use an explicit app name", value: "name" },
  { name: "--script", description: "Run a specific package.json script", value: "script" },
  { name: "--port", short: "-p", description: "Proxy port", value: "port" },
  { name: "--no-tls", description: "Disable HTTPS" },
  {
    name: "--unprivileged",
    description: "Bind without sudo, accepting loopback peers only unless LAN mode is enabled",
  },
  { name: "--https", description: "Enable HTTPS" },
  { name: "--lan", description: "Enable LAN mode" },
  { name: "--ip", description: "Pin a specific LAN IP", value: "address" },
  { name: "--cert", description: "TLS certificate path", value: "path" },
  { name: "--key", description: "TLS private key path", value: "path" },
  { name: "--skip-trust", description: "Skip local CA trust installation" },
  { name: "--foreground", description: "Run proxy in foreground" },
  { name: "--suffix", description: "Add a custom suffix (repeatable)", value: "suffix" },
  { name: "--tld", description: "Compatibility alias for suffix", value: "suffix" },
  {
    name: "--idle-exit",
    description: "Stop after the last app exits (0 disables)",
    value: "seconds",
  },
  { name: "--wildcard", description: "Enable wildcard routing" },
  {
    name: "--routes-cleanup-interval",
    description: "Sweep dead routes at this interval in seconds (0 disables)",
    value: "seconds",
  },
  { name: "--state-dir", description: "Use a custom state directory", value: "path" },
  { name: "--app-port", description: "Use a fixed app port", value: "port" },
  { name: "--h2c", description: "Forward to an HTTP/2 cleartext upstream" },
  { name: "--multiplex", description: "Share the hostname with other apps (app picker)" },
  { name: "--label", description: "Label for this multiplexed app", value: "label" },
  { name: "--path", description: "Scope route to a path prefix", value: "prefix" },
  { name: "--worktree-prefix", description: "Use this worktree prefix", value: "prefix" },
  { name: "--no-worktree", description: "Skip the worktree prefix" },
  { name: "--cloudflare", description: "Alias of --tunnel cloudflare" },
  { name: "--tunnel", description: "Share publicly via tunnel provider", value: "provider" },
  { name: "--tunnel-hostname", description: "Request stable tunnel hostname", value: "hostname" },
  { name: "--tailscale", description: "Share on Tailscale" },
  { name: "--tailscale-http", description: "Share on Tailscale over plain HTTP" },
  { name: "--tailscale-service", description: "Share as a Tailscale Service" },
  {
    name: "--tailscale-service-name",
    description: "Use an explicit Tailscale Service name",
    value: "name",
  },
  { name: "--funnel", description: "Share publicly via Tailscale Funnel" },
  { name: "--ngrok", description: "Share publicly via ngrok" },
  { name: "--netbird", description: "Share publicly via NetBird Peer Expose" },
  { name: "--netbird-password", description: "Require NetBird password", value: "password" },
  { name: "--netbird-pin", description: "Require NetBird PIN", value: "pin" },
  { name: "--netbird-groups", description: "Restrict NetBird user groups", value: "groups" },
  { name: "--quiet", description: "Hide launcher progress" },
  { name: "--no-stdin", description: "Detach child standard input" },
  { name: "--force", description: "Kill existing process and take over route" },
];

const RUN_COMPLETION_FLAGS = GLOBAL_COMPLETION_FLAGS.filter((flag) =>
  [
    "--help",
    "--name",
    "--quiet",
    "--no-stdin",
    "--force",
    "--app-port",
    "--h2c",
    "--multiplex",
    "--label",
    "--path",
    "--worktree-prefix",
    "--no-worktree",
    "--cloudflare",
    "--tunnel",
    "--tunnel-hostname",
    "--tailscale",
    "--tailscale-http",
    "--tailscale-service",
    "--tailscale-service-name",
    "--funnel",
    "--ngrok",
    "--netbird",
    "--netbird-password",
    "--netbird-pin",
    "--netbird-groups",
  ].includes(flag.name)
);

const APP_COMPLETION_FLAGS = GLOBAL_COMPLETION_FLAGS.filter((flag) =>
  [
    "--quiet",
    "--no-stdin",
    "--force",
    "--app-port",
    "--h2c",
    "--multiplex",
    "--label",
    "--path",
    "--cloudflare",
    "--tunnel",
    "--tunnel-hostname",
    "--tailscale",
    "--tailscale-http",
    "--tailscale-service",
    "--tailscale-service-name",
    "--funnel",
    "--ngrok",
    "--netbird",
    "--netbird-password",
    "--netbird-pin",
    "--netbird-groups",
  ].includes(flag.name)
);

const PROXY_START_COMPLETION_FLAGS = GLOBAL_COMPLETION_FLAGS.filter((flag) =>
  [
    "--help",
    "--port",
    "--no-tls",
    "--https",
    "--unprivileged",
    "--lan",
    "--ip",
    "--cert",
    "--key",
    "--foreground",
    "--suffix",
    "--tld",
    "--wildcard",
    "--idle-exit",
    "--routes-cleanup-interval",
    "--skip-trust",
  ].includes(flag.name)
);

const SERVICE_INSTALL_COMPLETION_FLAGS = GLOBAL_COMPLETION_FLAGS.filter((flag) =>
  [
    "--help",
    "--port",
    "--no-tls",
    "--https",
    "--unprivileged",
    "--lan",
    "--ip",
    "--suffix",
    "--tld",
    "--wildcard",
    "--state-dir",
  ].includes(flag.name)
);

const BG_START_COMPLETION_FLAGS: CompletionFlag[] = [
  ...RUN_COMPLETION_FLAGS,
  { name: "--wait", description: "Wait for readiness", value: "seconds" },
  { name: "--no-wait", description: "Return immediately after spawning" },
  { name: "--keep", description: "Keep a timed-out child running" },
  { name: "--json", description: "Print JSON" },
];

function completionFlagWords(flags: CompletionFlag[]): string {
  return flags.flatMap((flag) => [flag.name, ...(flag.short ? [flag.short] : [])]).join(" ");
}

function completionCommandWords(commands = COMMANDS): string {
  return commands.map((command) => command.name).join(" ");
}

function completionShellWords(): string {
  return COMPLETION_SHELLS.join(" ");
}

function zshFlag(flag: CompletionFlag): string {
  const value = flag.value ? `:${flag.value}:` : "";
  const short = flag.short ? `${flag.short}[${flag.description}] ` : "";
  return `${short}'${flag.name}[${flag.description}]${value}'`;
}

function fishFlagLines(flags: CompletionFlag[], condition = ""): string {
  const prefix = condition ? ` -n "${condition}"` : "";
  return flags
    .map((flag) => {
      const short = flag.short ? ` -s ${flag.short.slice(1)}` : "";
      const requiresValue = flag.value ? " -r" : "";
      return `complete -c portless${prefix}${short} -l ${flag.name.slice(2)}${requiresValue} -d "${flag.description}"`;
    })
    .join("\n");
}

function printCompletionHelp(): void {
  console.log(`
${colors.bold("portless completion <shell>")} - Print a shell completion script.

${colors.bold("Usage:")}
  ${colors.accent("portless completion <shell>")}

${colors.bold("Shells:")}
  bash
  zsh
  fish

${colors.bold("Examples:")}
  ${colors.accent("source <(portless completion bash)")}
  ${colors.accent('eval "$(portless completion zsh)"')}
  ${colors.accent("portless completion fish > ~/.config/fish/completions/portless.fish")}
`);
}

function getBashCompletionScript(): string {
  const topWords = `${completionCommandWords()} ${completionFlagWords(GLOBAL_COMPLETION_FLAGS)}`;
  return `# bash completion for portless
_portless_completions() {
  local cur cmd subcmd
  COMPREPLY=()
  cur="\${COMP_WORDS[COMP_CWORD]}"
  cmd="\${COMP_WORDS[1]}"
  subcmd="\${COMP_WORDS[2]}"

  if [[ $COMP_CWORD -eq 1 ]]; then
    COMPREPLY=( $(compgen -W "${topWords}" -- "$cur") )
    return 0
  fi

  case "$cmd" in
    run)
      COMPREPLY=( $(compgen -W "${completionFlagWords(RUN_COMPLETION_FLAGS)} --" -- "$cur") )
      ;;
    get|url)
      COMPREPLY=( $(compgen -W "--json --active --port --path --worktree-prefix --no-worktree --help -h" -- "$cur") )
      ;;
    list|ls|status)
      COMPREPLY=( $(compgen -W "--json --help -h" -- "$cur") )
      ;;
    alias)
      COMPREPLY=( $(compgen -W "--remove --force --https --h2c --path --help -h" -- "$cur") )
      ;;
    tunnel)
      if [[ $COMP_CWORD -eq 2 ]]; then
        COMPREPLY=( $(compgen -W "map unmap list --help -h" -- "$cur") )
      else
        COMPREPLY=( $(compgen -W "--path --json --help -h" -- "$cur") )
      fi
      ;;
    hosts)
      if [[ $COMP_CWORD -eq 2 ]]; then
        COMPREPLY=( $(compgen -W "sync clean --help -h" -- "$cur") )
      else
        COMPREPLY=( $(compgen -W "--help -h" -- "$cur") )
      fi
      ;;
    doctor)
      COMPREPLY=( $(compgen -W "--json --help -h" -- "$cur") )
      ;;
    clean)
      COMPREPLY=( $(compgen -W "--dry-run --help -h" -- "$cur") )
      ;;
    compose)
      COMPREPLY=( $(compgen -W "up down ps logs -f -p --profile --env-file --project-directory --wait -d --help -h" -- "$cur") )
      ;;
    mcp)
      COMPREPLY=( $(compgen -W "--tools --elicit --require-elicitation --help -h" -- "$cur") )
      ;;
    prune)
      COMPREPLY=( $(compgen -W "--force --help -h" -- "$cur") )
      ;;
    proxy)
      if [[ $COMP_CWORD -eq 2 ]]; then
        COMPREPLY=( $(compgen -W "start stop status --help -h" -- "$cur") )
      elif [[ "$subcmd" == "start" ]]; then
        COMPREPLY=( $(compgen -W "${completionFlagWords(PROXY_START_COMPLETION_FLAGS)}" -- "$cur") )
      elif [[ "$subcmd" == "status" ]]; then
        COMPREPLY=( $(compgen -W "--json --help -h" -- "$cur") )
      else
        COMPREPLY=( $(compgen -W "--help -h" -- "$cur") )
      fi
      ;;
    bg)
      if [[ $COMP_CWORD -eq 2 ]]; then
        COMPREPLY=( $(compgen -W "start stop restart status list logs clean --help -h" -- "$cur") )
      elif [[ "$subcmd" == "start" ]]; then
        COMPREPLY=( $(compgen -W "${completionFlagWords(BG_START_COMPLETION_FLAGS)} --" -- "$cur") )
      else
        COMPREPLY=( $(compgen -W "--path --json --tail --all --follow --errors --bg --force --help -h" -- "$cur") )
      fi
      ;;
    service)
      if [[ $COMP_CWORD -eq 2 ]]; then
        COMPREPLY=( $(compgen -W "install status uninstall --help -h" -- "$cur") )
      elif [[ "$subcmd" == "install" ]]; then
        COMPREPLY=( $(compgen -W "${completionFlagWords(SERVICE_INSTALL_COMPLETION_FLAGS)}" -- "$cur") )
      else
        COMPREPLY=( $(compgen -W "--help -h" -- "$cur") )
      fi
      ;;
    completion)
      COMPREPLY=( $(compgen -W "${completionShellWords()} --help -h" -- "$cur") )
      ;;
    *)
      COMPREPLY=( $(compgen -W "${completionFlagWords(APP_COMPLETION_FLAGS)} --" -- "$cur") )
      ;;
  esac
}

complete -F _portless_completions portless
`;
}

function getZshCompletionScript(): string {
  const commands = COMMANDS.map((command) => `'${command.name}:${command.description}'`).join(
    "\n    "
  );
  return `#compdef portless

_portless() {
  local -a commands
  commands=(
    ${commands}
  )

  _arguments -C \\
    ${GLOBAL_COMPLETION_FLAGS.map(zshFlag).join(" \\\n    ")} \\
    '1:command:->command' \\
    '*::arg:->args'

  case $state in
    command)
      _describe 'command' commands
      ;;
    args)
      case $words[2] in
        run)
          _arguments ${RUN_COMPLETION_FLAGS.map(zshFlag).join(" ")}
          ;;
        get|url)
          _arguments '--port[Print backend port]' '--active[Require active route]' '--json[Print JSON]' '--path[Scope URL to path prefix]:prefix' '--worktree-prefix[Use this worktree prefix]:prefix' '--no-worktree[Skip the worktree prefix]' '--help[Show help]' '-h[Show help]'
          ;;
        list|ls|status)
          _arguments '--json[Print JSON]' '--help[Show help]' '-h[Show help]'
          ;;
        alias)
          _arguments '--https[Verify TLS backend]' '--remove[Remove route]' '--force[Override existing route]' '--h2c[Forward to HTTP/2 cleartext upstream]' '--path[Scope route to path prefix]:prefix' '--help[Show help]' '-h[Show help]'
          ;;
        tunnel)
          if (( CURRENT == 3 )); then
            _values 'tunnel command' map unmap list
          else
            _arguments '--path[Scope target route to path prefix]:prefix' '--json[Print JSON]' '--help[Show help]' '-h[Show help]'
          fi
          ;;
        hosts)
          _values 'hosts command' sync clean
          ;;
        doctor)
          _arguments '--json[Print JSON]' '--help[Show help]' '-h[Show help]'
          ;;
        clean)
          _arguments '--dry-run[Preview cleanup]' '--help[Show help]' '-h[Show help]'
          ;;
        compose)
          _values 'compose command' up down ps logs
          ;;
        mcp)
          _arguments '--elicit[Confirmation categories]:categories:' '--require-elicitation[Require client confirmations]' '--tools[Tool profiles to expose]:profiles:' '--help[Show help]' '-h[Show help]'
          ;;
        prune)
          _arguments '--force[Send SIGKILL]' '--help[Show help]' '-h[Show help]'
          ;;
        proxy)
          if (( CURRENT == 3 )); then
            _values 'proxy command' start stop status
          elif [[ $words[3] == status ]]; then
            _arguments '--json[Print JSON]' '--help[Show help]' '-h[Show help]'
          else
            _arguments ${PROXY_START_COMPLETION_FLAGS.map(zshFlag).join(" ")}
          fi
          ;;
        bg)
          if (( CURRENT == 3 )); then
            _values 'bg command' start stop restart status list logs clean
          elif [[ $words[3] == start ]]; then
            _arguments ${BG_START_COMPLETION_FLAGS.map(zshFlag).join(" ")}
          else
            _arguments '--path[Scope route to path prefix]:prefix' '--json[Print JSON]' '--tail[Number of log lines]:lines' '--all[Apply to all matching entries]' '--follow[Follow logs]' '--errors[Print stderr logs]' '--bg[Print lifecycle logs]' '--force[Force lifecycle action]' '--help[Show help]' '-h[Show help]'
          fi
          ;;
        service)
          if (( CURRENT == 3 )); then
            _values 'service command' install status uninstall
          elif [[ $words[3] == install ]]; then
            _arguments ${SERVICE_INSTALL_COMPLETION_FLAGS.map(zshFlag).join(" ")}
          else
            _arguments '--help[Show help]' '-h[Show help]'
          fi
          ;;
        completion)
          _values 'shell' ${completionShellWords()}
          ;;
        *)
          _arguments ${APP_COMPLETION_FLAGS.map(zshFlag).join(" ")}
          ;;
      esac
      ;;
  esac
}

compdef _portless portless
`;
}

function getFishCompletionScript(): string {
  const commandLines = COMMANDS.map(
    (command) =>
      `complete -c portless -n "__fish_is_nth_token 1" -a "${command.name}" -d "${command.description}"`
  ).join("\n");

  return `# fish completion for portless
complete -c portless -n "__fish_is_nth_token 1" -f
${commandLines}

${fishFlagLines(GLOBAL_COMPLETION_FLAGS)}
${fishFlagLines(RUN_COMPLETION_FLAGS, "__fish_seen_subcommand_from run")}
${fishFlagLines(APP_COMPLETION_FLAGS, "not __fish_seen_subcommand_from run compose get url list ls status doctor alias tunnel hosts clean prune proxy bg service mcp completion")}
complete -c portless -n "__fish_seen_subcommand_from get url" -l active -d "Require active route"
complete -c portless -n "__fish_seen_subcommand_from get url" -l port -d "Print backend port"
complete -c portless -n "__fish_seen_subcommand_from alias" -l https -d "Verify TLS backend"
complete -c portless -n "__fish_seen_subcommand_from clean" -l dry-run -d "Preview cleanup"
complete -c portless -n "__fish_seen_subcommand_from get url list ls status doctor" -l json -d "Print JSON"
complete -c portless -n "__fish_seen_subcommand_from get url" -l path -d "Scope URL to path prefix" -r
complete -c portless -n "__fish_seen_subcommand_from get url" -l worktree-prefix -d "Use this worktree prefix" -r
complete -c portless -n "__fish_seen_subcommand_from get url" -l no-worktree -d "Skip the worktree prefix"
complete -c portless -n "__fish_seen_subcommand_from alias" -l remove -d "Remove route"
complete -c portless -n "__fish_seen_subcommand_from alias" -l force -d "Override existing route"
complete -c portless -n "__fish_seen_subcommand_from alias" -l h2c -d "Forward to HTTP/2 cleartext upstream"
complete -c portless -n "__fish_seen_subcommand_from alias" -l path -d "Scope route to path prefix" -r
complete -c portless -n "__fish_seen_subcommand_from tunnel; and __fish_is_nth_token 2" -a "map unmap list"
complete -c portless -n "__fish_seen_subcommand_from tunnel" -l path -d "Scope target route to path prefix" -r
complete -c portless -n "__fish_seen_subcommand_from tunnel" -l json -d "Print JSON"
complete -c portless -n "__fish_seen_subcommand_from hosts; and __fish_is_nth_token 2" -a "sync clean"
complete -c portless -n "__fish_seen_subcommand_from doctor" -l help -s h -d "Show help"
complete -c portless -n "__fish_seen_subcommand_from clean" -l help -s h -d "Show help"
complete -c portless -n "__fish_seen_subcommand_from prune" -l force -d "Send SIGKILL"
complete -c portless -n "__fish_seen_subcommand_from prune" -l help -s h -d "Show help"
complete -c portless -n "__fish_seen_subcommand_from compose" -a "up down ps logs"
complete -c portless -n "__fish_seen_subcommand_from mcp" -l elicit -d "Confirmation categories" -r
complete -c portless -n "__fish_seen_subcommand_from mcp" -l require-elicitation -d "Require client confirmations"
complete -c portless -n "__fish_seen_subcommand_from mcp" -l tools -d "Tool profiles to expose" -r
complete -c portless -n "__fish_seen_subcommand_from mcp" -l help -s h -d "Show help"
complete -c portless -n "__fish_seen_subcommand_from proxy; and __fish_is_nth_token 2" -a "start stop status"
${fishFlagLines(PROXY_START_COMPLETION_FLAGS, "__fish_seen_subcommand_from proxy")}
complete -c portless -n "__fish_seen_subcommand_from proxy; and __fish_seen_subcommand_from status" -l json -d "Print JSON"
complete -c portless -n "__fish_seen_subcommand_from bg; and __fish_is_nth_token 2" -a "start stop restart status list logs clean"
${fishFlagLines(BG_START_COMPLETION_FLAGS, "__fish_seen_subcommand_from bg")}
complete -c portless -n "__fish_seen_subcommand_from bg" -l tail -d "Number of log lines" -r
complete -c portless -n "__fish_seen_subcommand_from bg" -l all -d "Apply to all matching entries"
complete -c portless -n "__fish_seen_subcommand_from bg" -l follow -d "Follow logs"
complete -c portless -n "__fish_seen_subcommand_from bg" -l errors -d "Print stderr logs"
complete -c portless -n "__fish_seen_subcommand_from bg" -l bg -d "Print lifecycle logs"
complete -c portless -n "__fish_seen_subcommand_from service; and __fish_is_nth_token 2" -a "install status uninstall"
${fishFlagLines(SERVICE_INSTALL_COMPLETION_FLAGS, "__fish_seen_subcommand_from service")}
complete -c portless -n "__fish_seen_subcommand_from completion; and __fish_is_nth_token 2" -a "${completionShellWords()}"
`;
}

function getCompletionScript(shell: CompletionShell): string {
  if (shell === "bash") return getBashCompletionScript();
  if (shell === "zsh") return getZshCompletionScript();
  return getFishCompletionScript();
}

function handleCompletion(args: string[]): void {
  if (args[1] === "--help" || args[1] === "-h" || !args[1]) {
    printCompletionHelp();
    process.exit(0);
  }

  const shell = args[1];
  if (!COMPLETION_SHELLS.includes(shell as CompletionShell)) {
    console.error(colors.red(`Unknown shell "${shell}".`));
    console.error(colors.blue(`Supported shells: ${completionShellWords()}`));
    process.exit(1);
  }

  process.stdout.write(getCompletionScript(shell as CompletionShell));
}

// ---------------------------------------------------------------------------
// Subcommand handlers
// ---------------------------------------------------------------------------

function printHelp(): void {
  console.log(`
${colors.bold("portless")} - Replace port numbers with stable, named .localhost URLs. For humans and agents.

Eliminates port conflicts, memorizing port numbers, and cookie/storage
clashes by giving each dev server a stable .localhost URL.
Browser pages for unknown local routes (404) and starting apps (503) reload when ready.
The MCP server bundles the portless and oauth skills. See portless mcp --help
for --elicit and --require-elicitation. Confirmations expire after 60 seconds.
Event subscriptions report changes. Check current readiness with wait_for_app.

${colors.bold("Install:")}
  ${colors.accent("npm install -g @enk0ded/portless")} Global (recommended)
  ${colors.accent("npm install -D @enk0ded/portless")} Project dev dependency

${colors.bold("Requirements:")}
  Node.js 24+

${colors.bold("Usage:")}
  ${colors.accent("portless")}                         Run dev script through proxy
  ${colors.accent("portless")}                         From monorepo root: run all workspace packages
  ${colors.accent("portless <name> <cmd>")}            Run with an explicit app name
${COMMANDS.flatMap((command) => command.usage).join("\n")}

${colors.bold("Examples:")}
  portless                            # Run dev script through proxy
  portless                            # From monorepo root: start all apps
  portless                            # in worktree -> https://<worktree>.<app>.<project>.localhost
  portless --script start             # Run "start" script instead of "dev"
  portless myapp next dev             # -> https://myapp.localhost
  portless run next dev               # -> https://<project>.localhost
  portless run next dev               # in worktree -> https://<worktree>.<project>.localhost
  portless service install            # Start HTTPS proxy on OS startup
  portless service install --lan      # Persist LAN mode in the startup service
  portless service install --wildcard # Persist wildcard routing in the startup service
  portless get backend                # -> https://backend.localhost
  portless get backend --json         # Service info for scripts and agents
  portless url backend                # Alias for get
  portless run --worktree-prefix qa next dev
                                      # -> https://qa.<project>.localhost
  portless --no-worktree              # Bare mode without the worktree prefix
  portless doctor                     # Run read-only diagnostics
  portless myapp API_URL=1 next dev   # Pass API_URL only to the child command
  portless myapp --h2c grpc-server    # Proxy to an h2c or gRPC upstream
  portless myapp --path /api api-dev  # -> https://myapp.localhost/api
  portless myapp --tunnel cloudflare next dev
                                     # -> also https://<random>.trycloudflare.com (public)
  portless myapp --tailscale next dev # -> also https://<node>.ts.net (tailnet)
  portless myapp --tailscale-http next dev # -> also http://<node ip> (tailnet, no MagicDNS)
  portless myapp --tailscale-service next dev
                                     # -> also https://<service>.<tailnet>.ts.net
  portless myapp --funnel next dev    # -> also https://<node>.ts.net (public)
  portless myapp --ngrok next dev     # -> also https://<random>.ngrok.app (public)
  portless myapp --netbird next dev   # -> also https://<name>.netbird.cloud (public)

${colors.bold("Configuration (portless.json or .config/portless.json):")}
  Optional. Portless works out of the box by running the "dev" script
  from package.json. Use a portless config file to override defaults.
  Set "proxy": false to skip proxy setup in default mode and run.
  Each Turbo run has a private loader. Pass NODE_OPTIONS through Turbo.

  Override name:   { "name": "myapp" }
  Override script: { "name": "myapp", "script": "start" }
  Route path:      { "name": "myapp", "path": "/api" }
  Flat worktree:   { "worktreeFlat": true }
  Directory:       { "worktreeBranch": "directory" } uses the linked checkout folder
  Whole branch:    { "worktreeBranch": "full" }  (team-a/login -> team-a-login)
  Monorepo split:  { "apps": { "apps/web": { "name": "myapp", "path": "/" },
                                "apps/api": { "name": "myapp", "path": "/api" } } }
  Path precedence: --path, then PORTLESS_PATH, then config
  Worktree prefix: --worktree-prefix or --no-worktree, then PORTLESS_WORKTREE_PREFIX,
                   then git detection (worktreeBranch picks last segment, full branch or directory)

${colors.bold("In package.json:")}
  {
    "scripts": {
      "dev": "next dev"
    }
  }
  Then run: portless
  Or:       portless run
  Or:       portless run next dev

${colors.bold("How it works:")}
  1. Start the proxy once (HTTPS on port 443 by default, auto-elevates with sudo)
  2. Run your apps - they auto-start the proxy and register automatically
     (apps get a random port in the 4000 to 4999 range that is free on 127.0.0.1 via PORT)
  3. Access via https://<name>.localhost
  4. .localhost domains auto-resolve to 127.0.0.1
  5. Frameworks that ignore PORT (Vite, VitePlus, VitePress, Rsbuild, Astro,
     React Router, Angular, Laravel, Expo, React Native, Wrangler, vinext) get --port and, when needed,
     --host, --hostname or --ip flags injected automatically; safe bun run, npm run, pnpm run, or yarn run
     scripts resolving directly to those server commands receive the same injection
     Package runners are looked through too; npm exec and npm x get the flags
     after a -- so npm does not read them. Commands run with your PATH first and
     portless's own node directory last, so a version-manager node is not shadowed
  6. The proxy listens only on 127.0.0.1 and ::1 unless LAN mode is enabled
  7. Errors from portless itself are HTML for browsers and JSON
     {"error","upstream","message"} for other clients; hosts outside your suffixes get 421
  8. Backend pooling permits 16 simultaneous dials per app and 64 idle sockets.
     Connects time out after 10 seconds; established streams have no proxy timeout.
     Queued requests receive 503 when the proxy shuts down

${colors.bold("Background apps:")}
  Use portless bg start for long-lived local servers that should keep running
  after the command returns. macOS and Linux are supported in this release.
  It waits up to 30 seconds for route readiness by default. Use --wait <seconds>
  to customize that timeout or --no-wait to return immediately after spawning.
  Normal run flags are preserved, including --path, --h2c, --tunnel,
  --tailscale-service, --ngrok, and --netbird.
  Background mode does not widen child app binds or enable public sharing by
  itself. Public exposure still requires explicit sharing flags.
  Private stdout, stderr, and lifecycle logs are stored under
  PORTLESS_STATE_DIR/bg/logs with owner-only permissions.
  ${colors.accent("portless bg start --name web bun run dev")}
  ${colors.accent("portless bg status web")}
  ${colors.accent("portless bg logs web --tail 100")}
  ${colors.accent("portless bg stop web")}
  Elevated proxy processes keep the invoking user's ~/.portless state directory.

${colors.bold("HTTP/2 + HTTPS (default):")}
  HTTPS with HTTP/2 multiplexing is enabled by default (faster page loads).
  Modern HMR WebSockets over HTTP/2 are supported via Extended CONNECT,
  including negotiated subprotocols such as vite-hmr.
  On first use, portless generates a local CA and adds it to your
  system trust store. Generated certs are stored in the state directory
  and reused across restarts. In WSL, the CA is also added to the Windows
  user trust store for Windows browsers. Linux containers on a WSL2 host use
  only the Linux trust store. On NixOS and unrecognized Linux
  distributions, portless prints manual CA setup guidance instead of using
  an unsupported trust-store layout. No browser warnings.
  On Linux the CA also goes into the invoking user's existing Chrome/Chromium
  NSS database (~/.pki/nssdb if present, else ~/.local/share/pki/nssdb), even
  under sudo. This needs NSS certutil (Debian/Ubuntu: libnss3-tools). No
  database is created: if neither exists, open Chrome once and rerun
  portless trust. If NSS registration fails, system trust still succeeds with
  a warning and Chrome may stay untrusted; install the tools and rerun
  portless trust. Restart the browser afterwards. NSS entries under any
  nickname count if the SHA-256 fingerprint matches and TLS CA trust is set.
  portless clean removes only the matching CA under the Portless nickname.
  Rerun portless trust to retry a failed Linux trust-store refresh, even
  when Windows trust succeeded on WSL.
  portless trust does nothing when every store it writes already has the CA
  (both stores on WSL, plus NSS), so setup scripts can run it every time.
  Use --skip-trust to skip adding the CA to the trust store.
  Disable with --no-tls.

${colors.bold("LAN mode:")}
  Use --lan to make services accessible from other devices (phones,
  tablets) on the same WiFi network via mDNS (.local domains).
  Normal mode binds only to 127.0.0.1 and ::1.
  LAN mode binds to 0.0.0.0 and ::.
  Useful for testing React Native / Expo apps on real devices.
  Expo keeps Metro's default LAN host behavior in this mode.
  Auto-detected LAN IPs follow network changes automatically.
  Idle exit preserves LAN mode. An explicit stop clears the LAN session.
  All proxy settings are persisted and reused on auto-start unless
  overridden by explicit flags or env vars.
  Use PORTLESS_LAN=0 for one start to switch back to .localhost mode.
  If a proxy is already running with different explicit LAN/TLS/suffix settings,
  stop it first.
  ${colors.accent("portless proxy start --lan")}
  ${colors.accent("portless proxy start --lan --https")}
  ${colors.accent("portless proxy start --lan --ip 192.168.1.42")}

${colors.bold("Tailscale sharing:")}
  Use --tailscale to share your dev server with teammates on your tailnet.
  Each app is root-mounted on its own Tailscale HTTPS port (443, then 8443,
  8444, etc.) so no basePath configuration is needed.
  Requests for a route's persisted Serve, Funnel, or Service hostname resolve
  to that route. Matching is exact; unrelated public Host values are rejected.
  Use --tailscale-service for a stable Tailscale Service MagicDNS name.
  Tailscale Services require tagged device identity and may need admin approval
  before the service name resolves.
  Use --funnel to expose your dev server to the public internet via
  Tailscale Funnel. Requires Tailscale CLI to be installed and connected,
  with MagicDNS and Tailscale HTTPS certificates enabled on the active tailnet.
  Funnel must also be enabled on your tailnet.
  --tailscale, --tailscale-service, and --funnel exit early when the tailnet
  reports MagicDNS as off, since no certificate can be issued.
  Use --tailscale-http on tailnets without MagicDNS. It forwards a plain TCP
  port (80, then 8080, 8081, etc.) straight to the app, addressed by the
  node's tailnet IP (or its MagicDNS name when the tailnet has one), so no
  certificate is needed. WireGuard still encrypts the traffic, but browsers
  treat a plain-HTTP URL as an insecure context. It cannot be combined with
  --funnel or --tailscale-service.
  ${colors.accent("portless myapp --tailscale next dev")}
  ${colors.accent("portless myapp --tailscale-http next dev")}
  ${colors.accent("portless myapp --tailscale-service next dev")}
  ${colors.accent("portless myapp --tailscale-service --tailscale-service-name api next dev")}
  ${colors.accent("portless myapp --funnel next dev")}

${colors.bold("Public tunnel sharing:")}
  Use --tunnel cloudflare or --tunnel ngrok to expose your dev server to
  the public internet directly at the app, with the route hostname as Host.
  A path-prefixed route still exposes the whole app. --cloudflare aliases --tunnel cloudflare.
  Use portless tunnel map when you already have an external tunnel hostname.
  Requires cloudflared or ngrok to be installed.
  ${colors.accent("portless myapp --tunnel cloudflare next dev")}

${colors.bold("ngrok direct sharing:")}
  Use --ngrok to expose your dev server directly with ngrok.
  Requires the ngrok CLI to be installed and authenticated.
  ${colors.accent("portless myapp --ngrok next dev")}

${colors.bold("NetBird sharing:")}
  Use --netbird to expose your dev server to the public internet with
  NetBird Peer Expose. Requires the NetBird CLI to be installed, connected,
  and allowed to expose services.
  NetBird URLs are public reverse-proxy URLs. Use --netbird-password,
  --netbird-pin, or --netbird-groups to restrict access.
  Portless keeps the child app bound to 127.0.0.1 by default.
  ${colors.accent("portless myapp --netbird --netbird-groups team next dev")}

${colors.bold("Multiplexed hostnames:")}
  Use --multiplex to let several apps share one hostname (e.g. two worktrees
  of the same app on https://myapp.localhost). Each app gets a --label (default:
  the current directory name). Opening the shared hostname shows a small picker;
  your choice is remembered per hostname until you switch at /__portless/switch.
  Portless never modifies your app's HTML or headers - the selection lives only
  in portless's own pages.
  ${colors.accent("portless myapp --multiplex -- npm run dev          # from worktree A")}
  ${colors.accent("portless myapp --multiplex --label hotfix -- npm run dev  # from worktree B")}

${colors.bold("Local pages:")}
  While the proxy runs it serves two of its own pages, reachable in the browser:
  ${colors.accent("https://portless.localhost")}      Dashboard: every running app and its status
  ${colors.accent("https://cert.localhost")}          Download and trust the local CA on any device
  These hostnames are reserved; disable the dashboard with PORTLESS_DASHBOARD=0.

${colors.bold("Options:")}
  run [--name <name>] <cmd>      Infer project name (or override with --name)
                                Adds worktree prefix in git worktrees
  --script <name>               Run a specific package.json script (default: dev)
  -p, --port <number>           Port for the proxy (default: 443, or 80 with --no-tls)
                                Probe before sudo; failed sudo exits without changing ports
  --no-tls                      Disable HTTPS (use plain HTTP on port 80)
  --unprivileged                Bind without sudo; HTTP by default, hosts sync off
                                Wildcard listeners accept loopback peers only unless --lan
  --https                       Enable HTTPS (default, accepted for compatibility)
  --skip-trust                  Generate or reuse certs without adding the CA to trust
  --lan                         Enable LAN mode (mDNS .local, for real device testing)
  --ip <address>                Pin a specific LAN IP (disables auto-follow; use with --lan)
  --cert <path>                 Use a custom TLS certificate
  --key <path>                  Use a custom TLS private key
  --foreground                  Run proxy in foreground (for debugging)
  --suffix <suffix>             Add a custom suffix; repeat for multiple suffixes
  --tld <tld>                   Repeatable compatibility alias for --suffix
                                 DNS limits: 63 characters per label, 253 total
  --wildcard                    Allow unregistered subdomains to fall back to parent route
                                Local proxy mode only; mDNS LAN mode cannot resolve wildcards
                                Proxy-level only; restart proxy to change this mode
  --idle-exit [seconds]         Stop after the last app exits (5s if omitted, 0 disables)
  --quiet, --no-stdin           Hide launch progress or detach child input
  --active, --port              Require an active route or print its port with get
  --dry-run                     Preview clean without changing state
  --routes-cleanup-interval <s> Sweep dead routes every <s> seconds (default 300, 0 disables)
  --state-dir <path>            Use a custom state directory with service install
  --app-port <number>           Use a fixed app port; browser-blocked ports are rejected
  --h2c                         Forward this route to an HTTP/2 cleartext upstream
  --multiplex                   Share this hostname with other apps (shows an app picker)
  --label <label>               Label for this multiplexed app (default: directory name)
  --path <prefix>               Scope this route to a path prefix, e.g. /api
  --worktree-prefix <prefix>    Use this worktree prefix, in a linked worktree or not
                                Works with run, get, bg start, and bare portless
  --no-worktree                 Skip the worktree prefix (run, get, bg start, bare portless)
  --cloudflare                  Alias of --tunnel cloudflare
  --tunnel <provider>           Share publicly via a managed tunnel: cloudflare or ngrok
  --tunnel-hostname <hostname>  Request a provider-specific stable tunnel hostname
  --tailscale                   Share the app on your Tailscale network (tailnet)
  --tailscale-http              Share on the tailnet over plain HTTP (no MagicDNS needed)
  --tailscale-service           Share the app as a stable Tailscale Service
  --tailscale-service-name <n>  Use an explicit Tailscale Service name
  --funnel                      Share the app publicly via Tailscale Funnel
  --ngrok                       Share the app publicly via ngrok
  --netbird                     Share the app publicly via NetBird Peer Expose
  --netbird-password <string>   Require a password for the NetBird public URL
  --netbird-pin <code>          Require a PIN for the NetBird public URL
  --netbird-groups <csv>        Restrict the NetBird URL to user groups
  bg start --wait [seconds]     Wait for background readiness (default: 30)
  bg start --no-wait            Return after spawning a background app
  bg start --keep               Keep a timed-out background app running
  bg logs --tail <lines>        Print the last N background log lines
  bg stop --force               Force-stop the registered app and kill its recorded command group
  --force                       Kill the existing process and take over its route
  --name <name>                 Use <name> as the app name (bypasses subcommand dispatch)
  --                            Stop flag parsing; everything after is passed to the child

${colors.bold("Environment variables:")}
  NO_COLOR=1                    Disable terminal colors and emphasis
  PORTLESS_PORT=<number>        Override the default proxy port (e.g. in .bashrc)
  PORTLESS_APP_PORT=<number>    Use a fixed app port (same as --app-port)
  PORTLESS_APP_PORT_STRATEGY=<s>
                                How to pick an app port: random (default), stable (same
                                name and path, same port), sequential (lowest free port)
  PORTLESS_APP_PORT_RANGE=<a>-<b>
                                Range to pick from, e.g. 4200-4999 (default 4000-4999,
                                lowest allowed port 1024)
  PORTLESS_H2C=1                Forward app routes to HTTP/2 cleartext upstreams
  PORTLESS_MULTIPLEX=1          Share the hostname with other apps (same as --multiplex)
  PORTLESS_LABEL=<label>        Label for this multiplexed app (same as --label)
  PORTLESS_DASHBOARD=0          Disable the dashboard at portless.<suffix>
  PORTLESS_PATH=<prefix>        Scope app routes to a path prefix
  PORTLESS_CLOUDFLARE=1         Alias of PORTLESS_TUNNEL=cloudflare
  PORTLESS_TUNNEL=<provider>    Share publicly via a managed tunnel provider
  PORTLESS_TUNNEL_HOSTNAME=<h>  Request a provider-specific stable tunnel hostname
  PORTLESS_UNPRIVILEGED=1       Bind without sudo (0 disables); LAN mode permits remote peers
  PORTLESS_HTTPS=0              Disable HTTPS (same as --no-tls)
  PORTLESS_LAN=1                Enable LAN mode when set to 1 (set in .bashrc / .zshrc)
  PORTLESS_LAN_IP=<address>     Pin a specific LAN IP for LAN mode
  PORTLESS_SUFFIX=<list>        Use comma-separated suffixes (e.g. test,acme.com)
  PORTLESS_TLD=<tld>            Compatibility alias for PORTLESS_SUFFIX
  PORTLESS_WILDCARD=1           Allow unregistered subdomains to fall back to parent route
                                Local proxy mode only; mDNS LAN mode cannot resolve wildcards
  PORTLESS_IDLE_EXIT             Idle exit delay in seconds (0 disables)
  PORTLESS_ROUTES_CLEANUP_INTERVAL=<s>
                                Sweep dead routes every <s> seconds (default 300, 0 disables)
  PORTLESS_SYNC_HOSTS=0         Disable auto-sync of ${HOSTS_DISPLAY} (on by default)
  PORTLESS_WORKTREE_FLAT=1      Join worktree and app names into one DNS label
                                Set to 0 to override worktreeFlat in project config
  PORTLESS_WORKTREE_PREFIX=<p>  Use <p> as the worktree prefix (same as --worktree-prefix)
                                Set to an empty value to turn the prefix off for the shell
  PORTLESS_TAILSCALE=1          Share apps on your Tailscale network (same as --tailscale)
  PORTLESS_TAILSCALE_HTTP=1     Share on the tailnet over plain HTTP (same as --tailscale-http)
  PORTLESS_TAILSCALE_SERVICE=1  Share apps as Tailscale Services
  PORTLESS_TAILSCALE_SERVICE_NAME=<n>
                                Use an explicit Tailscale Service name
  PORTLESS_FUNNEL=1             Share apps publicly via Tailscale Funnel (same as --funnel)
  PORTLESS_NGROK=1              Share apps publicly via ngrok (same as --ngrok)
  PORTLESS_NETBIRD=1            Share apps publicly via NetBird (same as --netbird)
  PORTLESS_NETBIRD_PASSWORD=<s> Require a password for the NetBird public URL
  PORTLESS_NETBIRD_PIN=<code>   Require a PIN for the NetBird public URL
  PORTLESS_NETBIRD_GROUPS=<csv> Restrict the NetBird URL to user groups
  PORTLESS_STATE_DIR=<path>     Override the state directory (no port file there means no
                                proxy; the default port is not probed).
                                One state dir tracks one proxy: proxy start on another
                                port fails while that proxy is live
  PORTLESS=0                    Run command directly without proxy

${colors.bold("Child process environment:")}
  KEY=value before <cmd>         Adds an env var only to the child command
                                Example: portless myapp NODE_ENV=test next dev
  PORT                          Ephemeral port the child should listen on
  HOST                          Usually 127.0.0.1 (omitted for Expo in LAN mode)
  PORTLESS_URL                  Public URL of the app (e.g. https://myapp.localhost)
  PORTLESS_URL_<APP>            URL of each app in a monorepo run (see below)
  PORTLESS_CLOUDFLARE_URL       Public URL from a managed Cloudflare tunnel
  PORTLESS_TUNNEL_URL           Public URL from a managed tunnel provider
  PORTLESS_LAN                  Set to 1 when proxy is in LAN mode
  PORTLESS_TAILSCALE_URL        Tailscale URL of the app (when --tailscale is active)
  PORTLESS_TAILSCALE_SERVICE_URL
                                Tailscale Service URL of the app
  PORTLESS_NGROK_URL            ngrok URL of the app (when --ngrok is active)
  PORTLESS_NETBIRD_URL          NetBird URL of the app (when --netbird is active)
  NODE_EXTRA_CA_CERTS           Path to the portless CA (set when HTTPS is active)

${colors.bold("Referencing another app (monorepo run):")}
  A monorepo run gives every proxied app the URL of every other proxied app, and
  its own, as PORTLESS_URL_<APP>. The name is the app name before any worktree
  prefix, uppercased with dots and dashes as underscores (api.myrepo gives
  PORTLESS_URL_API_MYREPO), so it is the same in every worktree while the URL
  it holds carries the branch prefix. When several apps share one hostname at
  different paths, the path is appended to all but the root one (an app at /api
  on myrepo.localhost gives PORTLESS_URL_MYREPO_API, and the value includes
  /api). Names that still collide keep the first app and warn about the rest.
  Apps whose command is itself portless get none. Outside a monorepo run,
  "portless get <name>" prints the same URL.

${colors.bold("App port strategy:")}
  The port an app gets is random in 4000-4999 unless a strategy says otherwise.
  Set "appPortStrategy" (random, stable or sequential) and "appPortRange" ([min, max])
  in portless.json or the package.json "portless" key, per app or at the top level,
  or export PORTLESS_APP_PORT_STRATEGY and PORTLESS_APP_PORT_RANGE, which win over
  the files. stable derives the port from the app name (worktree prefix included)
  and path, so a checkout keeps its port; sequential takes the lowest free port.
  A fixed port (--app-port, PORTLESS_APP_PORT or "appPort") always wins; "appPort"
  next to "appPortStrategy" in one object is rejected. bg start saves the exported
  values and bg restart replays them.
  Concurrent launches in one state directory claim automatic ports during
  route registration and retry if another launch claimed the same port.

${colors.bold("Command placeholders:")}
  {PORT}                        Assigned app port
  {HOST}                        Usually 127.0.0.1
  {PORTLESS_URL}                Public URL of the app
                                Example: portless run my-server --port {PORT}
                                Whole-argument matches only; --port={PORT} is unchanged

${colors.bold("Programmatic API:")}
  import { getUrl } from "@enk0ded/portless"
  const backend = await getUrl("backend")
  String(backend)                Same URL string as "portless get backend"

${colors.bold("Safari / DNS:")}
  .localhost subdomains auto-resolve in Chrome, Firefox, and Edge.
  Safari relies on the system DNS resolver, which may not handle them.
  Auto-syncs ${HOSTS_DISPLAY} for route hostnames by default (including .localhost,
  custom suffixes, and LAN .local). Set PORTLESS_SYNC_HOSTS=0 to disable. To manually sync:
    ${colors.accent("portless hosts sync")}
  If a route hostname will not resolve, the command that registered it warns instead
  of failing silently and points you to the same command.
  Clean up later with:
    ${colors.accent("portless hosts clean")}

${colors.bold("Skip portless:")}
  PORTLESS=0 bun dev            # Runs command directly without proxy

${colors.bold("Reserved names:")}
  run, compose, get, url, alias, tunnel, hosts, list, ls, status, doctor, trust, clean, prune, proxy, bg, service, mcp, completion are subcommands and
  cannot be used as app names directly. Use "portless run" to infer the name,
  or "portless --name <name>" to force any name including reserved ones.
`);
  process.exit(0);
}

function printVersion(): void {
  console.log(__VERSION__);
  process.exit(0);
}

async function handleTrust(): Promise<void> {
  const { dir, port, tls, tlds } = await discoverState();
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  const { caGenerated } = ensureCerts(dir, hasConfiguredTldEnv() ? getDefaultTlds() : tlds);
  if (caGenerated) {
    console.log(colors.gray("Generated local CA certificate."));
    // A running proxy keeps the previous CA and the TLS contexts it already
    // built in memory, so it presents the old chain until it restarts.
    // An isolated state dir without a port file has no proxy to restart; never
    // probe the default port on its behalf.
    if (await isStateDirProxyRunning(port, tls)) {
      const [notice, restart] = caRegeneratedRestartHint(port, tls);
      console.log(colors.yellow(notice));
      console.log(colors.blue(restart));
    }
  }
  // Adding a CA that every store already holds asks for authorization again
  // (a Keychain dialog on macOS, sudo on Linux), so scripts that run `trust`
  // to be sure would prompt on every run. Ask the OS, not the marker: `trust`
  // also repairs trust after the CA was removed from a store. On WSL both the
  // Linux and the Windows store must have it, plus the NSS database on Linux.
  if (isCATrusted(dir, { useMarker: false, everyStore: true })) {
    console.log(colors.green("Local CA is already in the system trust store."));
    // A Chrome NSS database without certutil counts as trusted (so this skip
    // and `proxy start` do not retry every time) but is worth one warning.
    const nssWarning = nssCertutilMissingWarning();
    if (nssWarning) console.warn(colors.yellow(nssWarning));
    return;
  }
  const result = trustCA(dir);
  if (result.trusted) {
    console.log(colors.green("Local CA added to system trust store."));
    if (result.warning) {
      console.warn(colors.yellow(result.warning));
    } else {
      console.log(
        colors.gray(
          "Browsers will now trust portless HTTPS certificates. Restart your browser to pick up the change."
        )
      );
    }
    return;
  }

  // Auto-elevate with sudo on macOS/Linux, but only for permission errors.
  // Non-permission failures (missing cert, unsupported platform, timeout) skip sudo.
  const isPermissionError =
    result.error?.includes("Permission denied") || result.error?.includes("EACCES");
  if (isPermissionError && !isWindows && process.getuid?.() !== 0) {
    console.log(colors.yellow("Trusting the CA requires elevated privileges. Requesting sudo..."));
    const sudoResult = spawnSync(
      "sudo",
      [
        "env",
        ...collectPortlessEnvArgs(),
        `PORTLESS_STATE_DIR=${dir}`,
        process.execPath,
        getEntryScript(),
        "trust",
      ],
      {
        stdio: "inherit",
        timeout: SUDO_SPAWN_TIMEOUT_MS,
      }
    );
    if (sudoResult.status === 0) return;
    console.error(colors.red("sudo elevation also failed."));
  }

  console.error(colors.red(`Failed to trust CA: ${result.error}`));
  process.exit(1);
}

async function handleClean(args: string[]): Promise<void> {
  if (args[1] === "--help" || args[1] === "-h") {
    console.log(`
${colors.bold("portless clean [--dry-run]")} - Remove portless artifacts from this machine.

Stops the proxy if it is running, uninstalls the startup service if installed,
removes the local CA from the OS trust store when it was installed by portless,
deletes known files under state directories (~/.portless, the system state
directory, and PORTLESS_STATE_DIR when set), and removes the portless block
from ${HOSTS_DISPLAY}.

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
  if (dryRun) {
    console.log("Dry run. No changes will be made.");
    console.log(
      "Would remove any installed startup service, stop tracked proxies, background apps and shares, remove local CA trust if present and clean the managed hosts block."
    );
    for (const filename of plan.files) console.log(`Would remove ${filename}`);
    if (!plan.files.length) console.log("No state files selected.");
  }
  if (plan.failures.length) {
    for (const file of plan.failures)
      console.error(
        colors.red(`Cannot safely clean ${file}. Check ownership, permissions and active locks.`)
      );
    process.exitCode = 1;
    return;
  }
  if (dryRun) return;

  const serviceResult = tryUninstallService(getEntryScript());
  if (serviceResult.removed) {
    console.log(colors.green("Removed startup service."));
  } else if (serviceResult.needsElevation && !isWindows && (process.getuid?.() ?? -1) !== 0) {
    if (
      !runServiceUninstallWithSudo("Removing the startup service requires elevated privileges.")
    ) {
      console.error(colors.red("Failed to remove startup service with sudo."));
      process.exit(1);
    }
  } else if (serviceResult.error) {
    const adminHint = isWindows ? " Run as Administrator and try again." : "";
    const message = `Could not remove startup service: ${serviceResult.error}${adminHint}`;
    console.error(colors.red(message));
    process.exitCode = 1;
    return;
  }

  let failed = false;
  function reportFailure(message: string) {
    failed = true;
    console.error(colors.red(message));
  }

  for (const dir of plan.dirs) {
    try {
      const store = new RouteStore(dir);
      const state = new ProxyState(dir).read();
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
            await stopProxy(store, state.port, state.tls);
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

      const tunnelAliasStore = new TunnelAliasStore(dir);
      const aliases = tunnelAliasStore.loadAliases(true);
      const stopped = new Set<number>();
      for (const route of store.loadRoutesRaw(true)) {
        cleanupRouteSharing(route, { tunnelAliasStore, stoppedPids: stopped });
      }
      for (const alias of aliases) {
        if (alias.managed && alias.tunnelPid && !stopped.has(alias.tunnelPid)) {
          stopTunnelPid(alias.tunnelPid);
          stopped.add(alias.tunnelPid);
        }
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

  if (cleanHostsFile()) {
    console.log(colors.green(`Removed portless entries from ${HOSTS_DISPLAY}.`));
  } else if (!failed && !isWindows && process.getuid?.() !== 0) {
    if (!runCleanWithSudo(`Updating ${HOSTS_DISPLAY} requires elevated privileges.`)) {
      reportFailure(`Failed to update ${HOSTS_DISPLAY}. Run: sudo portless clean`);
    }
  } else {
    reportFailure(
      `Could not remove portless entries from ${HOSTS_DISPLAY}${isWindows ? " (run as Administrator)." : "."}`
    );
  }

  if (failed) process.exitCode = 1;
  else console.log(colors.green("Clean finished."));
}

async function handlePrune(args: string[]): Promise<void> {
  if (args[1] === "--help" || args[1] === "-h") {
    console.log(`
${colors.bold("portless prune")} - Kill orphaned dev servers left behind by crashed portless sessions.

When portless is killed with SIGKILL (kill -9) or crashes, child dev servers
may survive and continue holding their ports. This command finds those orphans
by checking routes whose owning CLI process is dead but whose port is still in
use, then terminates them and cleans up the stale route entries. When the route
recorded the command's process group and start time, the whole group is stopped
(only while its leader still has that start time); otherwise the process on the
route port is stopped. portless run does the same for orphans before it starts.
The proxy never kills orphans: it keeps their routes, and portless list shows
them as orphaned until you run or prune. It stops serving an orphaned route
within about a second of its owner dying (404) and writes nothing to do so.

${colors.bold("Usage:")}
  ${colors.accent("portless prune")}
  ${colors.accent("portless prune --force")}     Send SIGKILL instead of SIGTERM

${colors.bold("Options:")}
  --force                Send SIGKILL instead of SIGTERM
  --help, -h             Show this help
`);
    process.exit(0);
  }

  for (const arg of args.slice(1)) {
    if (arg !== "--force") throw new Error(`Unknown prune argument "${arg}".`);
  }
  const forceKill = args.includes("--force");

  const { dir } = await discoverState();
  const store = new RouteStore(dir, {
    onWarning: (msg) => console.warn(colors.yellow(msg)),
  });
  const tunnelAliasStore = new TunnelAliasStore(dir, {
    onWarning: (msg) => console.warn(colors.yellow(msg)),
  });

  const stoppedPids = new Set<number>();
  let failedShares = 0;
  const stale = store.pruneStaleRoutes({
    cleanupSharing(route) {
      try {
        cleanupRouteSharing(route, { tunnelAliasStore, stoppedPids });
        return true;
      } catch (error) {
        failedShares++;
        console.warn(colors.yellow(`Retaining ${route.hostname} for retry: ${String(error)}`));
        return false;
      }
    },
  });
  if (failedShares) process.exitCode = 1;
  const staleAliases = tunnelAliasStore.pruneManagedAliases();
  const bgPruned = await pruneBgEntriesForState(dir);
  if (stale.length === 0 && staleAliases.length === 0 && bgPruned.removed === 0) {
    console.log(colors.gray("No orphaned routes found."));
    return;
  }
  if (bgPruned.removed > 0) {
    const bgWord = bgPruned.removed === 1 ? "entry" : "entries";
    console.log(colors.gray(`  removed ${bgPruned.removed} dead background app ${bgWord}`));
  }

  for (const alias of staleAliases) {
    if (alias.tunnelPid && !stoppedPids.has(alias.tunnelPid)) {
      stoppedPids.add(alias.tunnelPid);
      stopTunnelPid(alias.tunnelPid);
      console.log(colors.gray(`  ${alias.externalHostname} - stopped managed tunnel alias`));
    }
  }

  let killed = 0;
  const signal = forceKill ? "SIGKILL" : "SIGTERM";
  const killedGroups = new Set<number>();
  const activePorts = new Set(store.loadRoutesRaw(true).map((route) => route.port));
  for (const route of stale) {
    if (route.retired || activePorts.has(route.port)) continue;
    const pgid = route.childPgid;
    if (!pgid || killedGroups.has(pgid)) continue;
    if (killOrphanedProcessGroup(pgid, route.childStartTime, signal)) {
      killedGroups.add(pgid);
      killed++;
      console.log(
        colors.gray(`  ${formatRouteLabel(route)} - killed process group ${pgid} (${signal})`)
      );
    }
  }

  for (const route of stale) {
    const routeLabel = formatRouteLabel(route);
    if (
      route.retired ||
      activePorts.has(route.port) ||
      (route.childPgid && killedGroups.has(route.childPgid))
    )
      continue;
    const pids = findPidsOnPort(route.port);
    if (pids.length === 0) {
      console.log(
        colors.gray(`  ${routeLabel} :${route.port} - route removed (port already free)`)
      );
      continue;
    }
    for (const pid of pids) {
      try {
        process.kill(pid, signal);
        killed++;
        console.log(colors.gray(`  ${routeLabel} :${route.port} - killed PID ${pid} (${signal})`));
      } catch {
        console.log(colors.gray(`  ${routeLabel} :${route.port} - PID ${pid} already exited`));
      }
    }
  }

  const routeWord = stale.length === 1 ? "route" : "routes";
  const aliasWord = staleAliases.length === 1 ? "alias" : "aliases";
  const procWord = killed === 1 ? "process" : "processes";
  console.log(
    colors.green(
      `\nPruned ${stale.length} stale ${routeWord} and ${staleAliases.length} tunnel ${aliasWord}, killed ${killed} orphaned ${procWord}.`
    )
  );
}

function doctorStatusColor(status: DoctorStatus): (value: string) => string {
  if (status === "fail") return colors.red;
  if (status === "warn") return colors.yellow;
  if (status === "ok") return colors.green;
  return colors.gray;
}

function printDoctorFinding(finding: DoctorFinding): void {
  console.log(`${doctorStatusColor(finding.status)(finding.status.padEnd(5))} ${finding.message}`);
  if (finding.hint) console.log(colors.gray(`      ${finding.hint}`));
}

async function handleDoctor(args: string[]): Promise<void> {
  if (args[1] === "--help" || args[1] === "-h") {
    console.log(`
${colors.bold("portless doctor")} - Run read-only diagnostics for the local portless installation.

${colors.bold("Usage:")}
  ${colors.accent("portless doctor")}

Checks Node.js, state and sudo handoff, ordered and dotted suffixes, proxy bind
mode, routes, generated or custom certificates, cert.<suffix> pages, hosts sync,
mDNS tooling, background apps, the Node binary pinned by an installed
startup service, tunnel providers, Tailscale, and NetBird.

Doctor never starts, stops, trusts, syncs, prunes, cleans, or modifies portless
state.

${colors.bold("Options:")}
  --json                 Write the diagnostic report as JSON
  --help, -h             Show this help
`);
    process.exit(0);
  }

  if (args.length > 1 && !(args.length === 2 && args[1] === "--json")) {
    console.error(colors.red(`Error: Unknown argument "${args[1]}".`));
    console.error(colors.accent("  portless doctor --help"));
    process.exit(1);
  }

  const report = evaluateDoctor(await collectDoctorSnapshot({ version: __VERSION__ }));
  if (args[1] === "--json") {
    process.stdout.write(JSON.stringify(report) + "\n");
    process.exitCode = report.exitCode;
    return;
  }
  const { snapshot } = report;
  console.log(colors.blue.bold("\nportless doctor\n"));
  console.log(`Version: ${snapshot.version}`);
  console.log(`Node.js: ${snapshot.nodeVersion}`);
  console.log(`Platform: ${snapshot.platform} ${snapshot.arch}`);
  console.log(`State dir: ${snapshot.state.path}`);
  console.log(
    `Proxy: ${snapshot.proxy.tls ? "HTTPS" : "HTTP"} on port ${snapshot.proxy.port}, ${
      snapshot.proxy.lanMode ? "LAN" : "local"
    } mode`
  );
  console.log("");

  for (const finding of report.findings) printDoctorFinding(finding);

  const failures = report.findings.filter((finding) => finding.status === "fail").length;
  const warnings = report.findings.filter((finding) => finding.status === "warn").length;
  console.log("");
  console.log(
    (failures > 0 ? colors.red : colors.green)(
      `Summary: ${failures} ${failures === 1 ? "failure" : "failures"}, ${warnings} ${
        warnings === 1 ? "warning" : "warnings"
      }.`
    )
  );
  if (report.exitCode !== 0) process.exit(report.exitCode);
}

async function handleList(args: string[] = []): Promise<void> {
  let asJson = false;
  for (let i = 1; i < args.length; i++) {
    if (args[i] === "--json") {
      asJson = true;
    } else if (args[i] === "--help" || args[i] === "-h") {
      console.log(`
${colors.bold("portless list")} - Show active routes.

${colors.bold("Usage:")}
  ${colors.accent("portless list")}              Show active routes (human-readable)
  ${colors.accent("portless list --json")}       Output routes as JSON for scripts and agents

${colors.bold("Options:")}
  --json                 Output a JSON array to stdout
  --help, -h             Show this help

${colors.bold("JSON fields:")}
  hostname               Route hostname (e.g. myapp.localhost)
  url                    Full URL served by the proxy
  target_port            Local port the app listens on
  path_prefix            Route path prefix
  upstream_protocol      "http1", "https" or "h2c"
  pid                    Owning process PID (0 for alias)
  kind                   "app", "alias", or "orphan"
  orphaned               true on orphan entries: the owner exited but its dev server
                         still runs; "portless prune" stops it
  providers              Tunnel and NetBird provider names and URLs, when shared
  registered_at          Epoch milliseconds when the route was registered (absent on routes from older versions)
`);
      process.exit(0);
    } else {
      console.error(colors.red(`Error: Unknown flag "${args[i]}".`));
      console.error(colors.blue("Known flags: --json, --help"));
      process.exit(1);
    }
  }

  const { dir, port, tls } = await discoverState();
  const store = new RouteStore(dir, {
    onWarning: (msg) => console.warn(colors.yellow(msg)),
  });
  const tunnelAliasStore = new TunnelAliasStore(dir, {
    onWarning: (msg) => console.warn(colors.yellow(msg)),
  });
  listRoutes(store, port, tls, asJson, tunnelAliasStore.loadAliases());
}

async function handleGet(args: string[]): Promise<void> {
  if (hasHelpFlag(args.slice(1))) {
    console.log(`
${colors.bold("portless get")} - Print the URL for a service.

${colors.bold("Usage:")}
  ${colors.accent("portless get <name>")}
  ${colors.accent("portless url <name>")}
  ${colors.accent("portless get <name> --json")}
  ${colors.accent("portless get <name> --worktree-prefix <prefix>")}

Constructs the URL using the same hostname and worktree logic as
"portless run", then prints it to stdout. Useful for wiring services
together:

  BACKEND_URL=$(portless get backend)

With --json, prints a JSON object suitable for scripts and agents.

The worktree prefix is chosen by flag, then PORTLESS_WORKTREE_PREFIX (empty
turns it off), then git detection, the same as "portless run".

${colors.bold("Options:")}
  --worktree-prefix <p>  Use <p> as the worktree prefix, in a linked worktree or not
  --no-worktree          Skip worktree prefix detection
  --path <prefix>        Append a route path prefix, e.g. /api
  --active               Require one current registration for this name and path
  --port                 Print its backend port (implies --active)
  --json                 Output a JSON object to stdout
  --help, -h             Show this help

${colors.bold("Examples:")}
  portless get backend                  # -> https://backend.localhost
  portless url backend                  # -> https://backend.localhost
  portless get backend                  # in worktree -> https://auth.backend.localhost
  portless get backend --no-worktree    # -> https://backend.localhost (skip worktree)
  portless get backend --worktree-prefix qa
                                        # -> https://qa.backend.localhost
  portless get backend --path /api      # -> https://backend.localhost/api
  portless get backend --json           # -> {"name":"backend",...}

${colors.bold("JSON fields:")}
  name                   Requested service name
  hostname               Resolved hostname (with any worktree prefix)
  url                    Full URL served by the proxy
  path_prefix            Route path prefix
  target_port            Backend port with --active or --port
  proxy_port             Proxy port
  tls                    Whether HTTPS is enabled
  tld                    Configured suffix
`);
    process.exit(0);
  }

  const worktreeFlags: WorktreeFlagState = { ...globalWorktreeFlags };
  let asJson = false;
  let active = false,
    portOnly = false;
  let pathPrefix = pathPrefixFromEnv();
  const positional: string[] = [];

  for (let i = 1; i < args.length; i++) {
    const consumedWorktree = consumeWorktreeFlag(args, i, worktreeFlags);
    if (consumedWorktree !== null) {
      i = consumedWorktree;
    } else if (args[i] === "--active") {
      active = true;
    } else if (args[i] === "--port") {
      portOnly = true;
      active = true;
    } else if (args[i] === "--json") {
      asJson = true;
    } else if (args[i] === "--path") {
      i++;
      pathPrefix = parsePathPrefix(args[i], "--path");
    } else if (args[i].startsWith("-")) {
      console.error(colors.red(`Error: Unknown flag "${args[i]}".`));
      console.error(
        colors.blue(
          "Known flags: --worktree-prefix, --no-worktree, --path, --active, --port, --json, --help"
        )
      );
      process.exit(1);
    } else {
      positional.push(args[i]);
    }
  }

  if (positional.length === 0) {
    console.error(colors.red("Error: Missing service name."));
    console.error(colors.blue("Usage:"));
    console.error(colors.accent("  portless get <name>"));
    console.error(colors.blue("Example:"));
    console.error(colors.accent("  portless get backend"));
    process.exit(1);
  }

  if (positional.length !== 1) throw new Error("Expected one service name.");
  const name = positional[0];
  const normalizedPathPrefix = normalizePathPrefix(pathPrefix);
  if (worktreeFlags.disabled && worktreeFlags.prefix !== undefined) {
    console.error(colors.red("Error: --no-worktree cannot be combined with --worktree-prefix."));
    process.exit(1);
  }
  let serviceUrl: Awaited<ReturnType<typeof getUrl>>;
  try {
    serviceUrl = await getUrl(name, {
      worktree: !worktreeFlags.disabled,
      worktreePrefix: worktreeFlags.prefix,
      pathPrefix: normalizedPathPrefix,
    });
  } catch (err) {
    if (err instanceof WorktreePrefixError || err instanceof ConfigValidationError) {
      console.error(colors.red(`Error: ${err.message}`));
      process.exit(1);
    }
    throw err;
  }
  let backend: number | undefined;
  if (active) {
    const state = await discoverState();
    const matches = new RouteStore(state.dir)
      .loadRoutes(false, true)
      .filter(
        (route) =>
          route.hostname === serviceUrl.hostname &&
          normalizePathPrefix(route.pathPrefix) === normalizedPathPrefix
      );
    if (!matches.length)
      throw new Error(`No active route for ${serviceUrl.hostname}${normalizedPathPrefix}.`);
    if (matches.length > 1)
      throw new Error("Multiple active routes match. Select a unique app name or path.");
    backend = matches[0]!.port;
    if (portOnly && !asJson) {
      process.stdout.write(String(backend) + "\n");
      return;
    }
  }
  if (asJson) {
    process.stdout.write(
      JSON.stringify(
        {
          name,
          hostname: serviceUrl.hostname,
          url: serviceUrl.url,
          path_prefix: normalizedPathPrefix,
          proxy_port: serviceUrl.port,
          ...(active ? { target_port: backend } : {}),
          tls: serviceUrl.tls,
          tld: serviceUrl.tld,
        },
        null,
        2
      ) + "\n"
    );
    return;
  }

  // Print bare URL to stdout so it works in $(portless get <name>)
  process.stdout.write(serviceUrl.url + "\n");
}

async function handleTunnel(args: string[]): Promise<void> {
  if (args[1] === "--help" || args[1] === "-h" || args.length === 1) {
    console.log(`
${colors.bold("portless tunnel")} - Manage exact public tunnel aliases.

Tunnel aliases let public tunnel hostnames route through the portless proxy
without allowing arbitrary public Host headers to reach local apps.

${colors.bold("Usage:")}
  ${colors.accent("portless tunnel map <route> <external-host>")}
  ${colors.accent("portless tunnel map <route> <external-host> --path /api")}
  ${colors.accent("portless tunnel unmap <external-host>")}
  ${colors.accent("portless tunnel list")}
  ${colors.accent("portless tunnel list --json")}

${colors.bold("Examples:")}
  portless tunnel map myapp abc.trycloudflare.com
  portless tunnel map myapp public.example.com --path /api
  portless tunnel unmap abc.trycloudflare.com
`);
    process.exit(0);
  }

  const { dir, tlds } = await discoverState();
  const store = new TunnelAliasStore(dir, {
    onWarning: (msg) => console.warn(colors.yellow(msg)),
  });
  const command = args[1];

  if (command === "map") {
    const routeName = args[2];
    const externalHostname = args[3];
    if (!routeName || !externalHostname) {
      console.error(colors.red("Error: Missing tunnel map arguments."));
      console.error(colors.accent("  portless tunnel map <route> <external-host>"));
      process.exit(1);
    }
    let pathPrefix = pathPrefixFromEnv();
    for (let i = 4; i < args.length; i++) {
      if (args[i] === "--path") {
        i++;
        pathPrefix = parsePathPrefix(args[i], "--path");
      } else {
        console.error(colors.red(`Error: Unknown flag "${args[i]}".`));
        console.error(colors.blue("Known flags: --path, --help"));
        process.exit(1);
      }
    }
    const targetHostname = parseHostname(routeName, primaryTld(tlds));
    const targetPathPrefix = normalizePathPrefix(pathPrefix);
    try {
      store.setAlias({
        externalHostname,
        targetHostname,
        targetPathPrefix,
      });
    } catch (err) {
      console.error(colors.red(`Error: ${(err as Error).message}`));
      process.exit(1);
    }
    const label = tunnelAliasLabel({
      targetHostname,
      targetPathPrefix,
    });
    console.log(colors.green(`Mapped tunnel alias: ${externalHostname} -> ${label}`));
    return;
  }

  if (command === "unmap") {
    const externalHostname = args[2];
    if (!externalHostname) {
      console.error(colors.red("Error: Missing external tunnel hostname."));
      console.error(colors.accent("  portless tunnel unmap <external-host>"));
      process.exit(1);
    }
    for (let i = 3; i < args.length; i++) {
      console.error(colors.red(`Error: Unknown flag "${args[i]}".`));
      console.error(colors.blue("Known flags: --help"));
      process.exit(1);
    }
    try {
      if (!store.removeAlias(externalHostname)) {
        console.error(colors.red(`Error: No tunnel alias found for "${externalHostname}".`));
        process.exit(1);
      }
    } catch (err) {
      console.error(colors.red(`Error: ${(err as Error).message}`));
      process.exit(1);
    }
    console.log(colors.green(`Removed tunnel alias: ${externalHostname}`));
    return;
  }

  if (command === "list") {
    let asJson = false;
    for (let i = 2; i < args.length; i++) {
      if (args[i] === "--json") {
        asJson = true;
      } else {
        console.error(colors.red(`Error: Unknown flag "${args[i]}".`));
        console.error(colors.blue("Known flags: --json, --help"));
        process.exit(1);
      }
    }
    const aliases = store.loadAliases();
    if (asJson) {
      process.stdout.write(JSON.stringify(aliases, null, 2) + "\n");
      return;
    }
    if (aliases.length === 0) {
      console.log(colors.yellow("No tunnel aliases configured."));
      return;
    }
    console.log(colors.blue.bold("\nTunnel aliases:\n"));
    for (const alias of aliases) {
      console.log(
        `  ${colors.accent(alias.externalHostname)}  ${colors.gray("->")}  ${colors.white(tunnelAliasLabel(alias))}`
      );
    }
    console.log();
    return;
  }

  console.error(colors.red(`Error: Unknown tunnel subcommand "${command}".`));
  console.error(colors.accent("  portless tunnel --help"));
  process.exit(1);
}

async function handleAlias(args: string[]): Promise<void> {
  if (hasHelpFlag(args.slice(1))) {
    console.log(`
${colors.bold("portless alias")} - Register a static route for services not managed by portless.

${colors.bold("Usage:")}
  ${colors.accent("portless alias <name> <port>")}        Register a route
  ${colors.accent("portless alias <name> <port> --https")} Verify a localhost HTTPS backend
  ${colors.accent("portless alias <name> <port> --h2c")}  Register an h2c route
  ${colors.accent("portless alias <name> <port> --path /api")}
                         Register a route at a path prefix
  ${colors.accent("portless alias --remove <name>")}      Remove a route
  ${colors.accent("portless alias <name> <port> --force")} Override existing route

${colors.bold("Examples:")}
  portless alias admin 8081     # -> https://admin.localhost
  portless alias api 4100           # -> https://api.localhost
  portless alias grpc 50051 --h2c     # HTTP/2 cleartext upstream
  portless alias api 4100 --path /v1  # Path-scoped route
  portless alias --remove admin # Remove the alias
`);
    process.exit(0);
  }

  const { dir, port: proxyPort, tls, tlds, lanMode } = await discoverState();
  const store = new RouteStore(dir, {
    onWarning: (msg) => console.warn(colors.yellow(msg)),
  });

  if (args[1] === "--remove") {
    const aliasName = args[2];
    if (!aliasName) {
      console.error(colors.red("Error: No alias name provided."));
      console.error(colors.accent("  portless alias --remove <name>"));
      process.exit(1);
    }
    const hostnames = buildHostnames(aliasName, tlds);
    const hostname = hostnames[0]!;
    let pathPrefix = pathPrefixFromEnv();
    for (let i = 3; i < args.length; i++) {
      if (args[i] === "--path") {
        i++;
        pathPrefix = parsePathPrefix(args[i], "--path");
      } else {
        console.error(colors.red(`Error: Unknown flag "${args[i]}".`));
        console.error(colors.blue("Known flags: --path, --help"));
        process.exit(1);
      }
    }
    const normalizedPathPrefix = normalizePathPrefix(pathPrefix);
    const removed = store.removeStaticAliases(aliasName, hostnames, normalizedPathPrefix);
    if (!removed.length) {
      const label = normalizedPathPrefix === "/" ? hostname : `${hostname}${normalizedPathPrefix}`;
      console.error(colors.red(`Error: No alias found for "${label}".`));
      process.exit(1);
    }
    const removedName = removed[0]!;
    const label =
      normalizedPathPrefix === "/" ? removedName : `${removedName}${normalizedPathPrefix}`;
    console.log(colors.green(`Removed alias: ${label}`));
    return;
  }

  const aliasName = args[1];
  const aliasPort = args[2];
  if (!aliasName || !aliasPort) {
    console.error(colors.red("Error: Missing arguments."));
    console.error(colors.blue("Usage:"));
    console.error(colors.accent("  portless alias <name> <port>"));
    console.error(colors.accent("  portless alias --remove <name>"));
    console.error(colors.blue("Example:"));
    console.error(colors.accent("  portless alias admin 8081"));
    process.exit(1);
  }

  const hostnames = buildHostnames(aliasName, tlds);
  const hostname = hostnames[0]!;
  const port = parsePort(aliasPort);
  if (port === null) {
    console.error(colors.red(`Error: Invalid port "${aliasPort}". Must be 1-65535.`));
    process.exit(1);
  }

  let force = false;
  let protocol = routeProtocolFromEnv();
  let pathPrefix = pathPrefixFromEnv();
  for (let i = 3; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--force") {
      force = true;
    } else if (arg === "--h2c") {
      if (protocol === "https") throw new Error("--h2c and --https cannot be combined.");
      protocol = "h2c";
    } else if (arg === "--https") {
      if (protocol === "h2c") throw new Error("--h2c and --https cannot be combined.");
      protocol = "https";
    } else if (arg === "--path") {
      i++;
      pathPrefix = parsePathPrefix(args[i], "--path");
    } else {
      console.error(colors.red(`Error: Unknown flag "${arg}".`));
      console.error(colors.blue("Known flags: --force, --h2c, --https, --path, --help"));
      process.exit(1);
    }
  }

  const normalizedPathPrefix = normalizePathPrefix(pathPrefix);
  await store.registerRoutes(hostnames, port, 0, force, {
    protocol,
    pathPrefix: normalizedPathPrefix,
  });
  await reportHostsSyncHere(hostnames, proxyPort, tls, lanMode);
  const suffix = protocol && protocol !== "http1" ? ` (${protocol})` : "";
  const label = normalizedPathPrefix === "/" ? hostname : `${hostname}${normalizedPathPrefix}`;
  console.log(
    colors.green(
      `Alias registered: ${label} (${hostnames.length} suffix${hostnames.length === 1 ? "" : "es"}) -> 127.0.0.1:${port}${suffix}`
    )
  );
}

async function handleHosts(args: string[]): Promise<void> {
  if (args[1] === "--help" || args[1] === "-h") {
    console.log(`
${colors.bold("portless hosts")} - Manage ${HOSTS_DISPLAY} entries for .localhost subdomains.

Safari relies on the system DNS resolver, which may not handle .localhost
subdomains. This command adds entries to ${HOSTS_DISPLAY} as a workaround.

${colors.bold("Usage:")}
  ${colors.accent("portless hosts sync")}    Add current routes to ${HOSTS_DISPLAY}
                         (removes stale entries; with no routes it clears them)
  ${colors.accent("portless hosts clean")}   Remove portless entries from ${HOSTS_DISPLAY}

${colors.bold("Auto-sync:")}
  The proxy updates ${HOSTS_DISPLAY} for route hostnames by default. Disable with
  PORTLESS_SYNC_HOSTS=0. If a route hostname will not resolve, the command that
  registered it warns instead of failing silently and points you to:
    ${colors.accent("portless hosts sync")}
`);
    process.exit(0);
  }

  if (args[1] === "clean") {
    if (cleanHostsFile()) {
      console.log(colors.green(`Removed portless entries from ${HOSTS_DISPLAY}.`));
      return;
    }

    if (!isWindows && process.getuid?.() !== 0) {
      console.log(
        colors.yellow(
          `Writing to ${HOSTS_DISPLAY} requires elevated privileges. Requesting sudo...`
        )
      );
      const result = spawnSync(
        "sudo",
        ["env", ...collectPortlessEnvArgs(), process.execPath, getEntryScript(), "hosts", "clean"],
        {
          stdio: "inherit",
          timeout: SUDO_SPAWN_TIMEOUT_MS,
        }
      );
      if (result.status === 0) return;
    }

    console.error(
      colors.red(`Failed to update ${HOSTS_DISPLAY}${isWindows ? " (run as Administrator)." : "."}`)
    );
    process.exit(1);
    return;
  }

  if (!args[1]) {
    console.log(`
${colors.bold("Usage: portless hosts <command>")}

  ${colors.accent("portless hosts sync")}    Add current routes to ${HOSTS_DISPLAY}
  ${colors.accent("portless hosts clean")}   Remove portless entries from ${HOSTS_DISPLAY}
`);
    process.exit(0);
  }

  if (args[1] !== "sync") {
    console.error(colors.red(`Error: Unknown hosts subcommand "${args[1]}".`));
    console.error(colors.blue("Usage:"));
    console.error(colors.accent(`  portless hosts sync    # Add routes to ${HOSTS_DISPLAY}`));
    console.error(colors.accent("  portless hosts clean   # Remove portless entries"));
    process.exit(1);
  }

  const { dir } = await discoverState();
  const store = new RouteStore(dir, {
    onWarning: (msg) => console.warn(colors.yellow(msg)),
  });

  const routes = store.loadRoutes();
  const hostnames = deduplicateHostnames(routes.map((route) => route.hostname));
  // With no routes, syncing clears a stale managed block left by a proxy that
  // was killed before it could clean up. It is a no-op when none exists.
  if (syncHostsFile(hostnames)) {
    if (hostnames.length === 0) {
      console.log(colors.yellow(`No active routes. ${HOSTS_DISPLAY} has no portless entries.`));
      return;
    }
    console.log(colors.green(`Synced ${hostnames.length} hostname(s) to ${HOSTS_DISPLAY}:`));
    for (const h of hostnames) {
      console.log(colors.accent(`  127.0.0.1 ${h}`));
    }
    return;
  }

  if (!isWindows && process.getuid?.() !== 0) {
    console.log(
      colors.yellow(`Writing to ${HOSTS_DISPLAY} requires elevated privileges. Requesting sudo...`)
    );
    const result = spawnSync(
      "sudo",
      ["env", ...collectPortlessEnvArgs(), process.execPath, getEntryScript(), "hosts", "sync"],
      {
        stdio: "inherit",
        timeout: SUDO_SPAWN_TIMEOUT_MS,
      }
    );
    if (result.status === 0) return;
  }

  console.error(
    colors.red(`Failed to update ${HOSTS_DISPLAY}${isWindows ? " (run as Administrator)." : "."}`)
  );
  process.exit(1);
}

function resolveRoutesCleanupIntervalSeconds(args: string[]): number {
  const flagIndex = args.indexOf("--routes-cleanup-interval");
  let raw: string | undefined;
  let source: string;

  if (flagIndex !== -1) {
    raw = args[flagIndex + 1];
    source = "--routes-cleanup-interval";
  } else if (process.env.PORTLESS_ROUTES_CLEANUP_INTERVAL !== undefined) {
    raw = process.env.PORTLESS_ROUTES_CLEANUP_INTERVAL;
    source = "PORTLESS_ROUTES_CLEANUP_INTERVAL";
  } else {
    return DEFAULT_ROUTES_CLEANUP_INTERVAL_SECONDS;
  }

  if (!raw || raw.startsWith("--")) {
    console.error(colors.red(`Error: ${source} requires a number of seconds.`));
    process.exit(1);
  }

  const seconds = Number(raw);
  if (!Number.isFinite(seconds) || !Number.isInteger(seconds) || seconds < 0) {
    console.error(
      colors.red(`Error: Invalid ${source}="${raw}". Must be a non-negative integer (0 disables).`)
    );
    process.exit(1);
  }
  return seconds;
}

/** `portless proxy status [--json]`: report the proxy without starting, stopping, or elevating anything. */
async function handleProxyStatus(args: string[]): Promise<void> {
  const rest = args.slice(2);
  if (hasHelpFlag(rest)) {
    console.log(`
${colors.bold("portless proxy status")} - Show whether the proxy is running and how it is configured.

Read-only: it never starts, stops, or elevates the proxy. This is not
${colors.accent("portless status")}, which is an alias of ${colors.accent("portless list")} and shows routes.

${colors.bold("Usage:")}
  ${colors.accent("portless proxy status")}           Human-readable summary
  ${colors.accent("portless proxy status --json")}    One line of JSON for scripts and launchers

${colors.bold("JSON fields:")}
  running        true when a portless proxy answers on its port
  pid            Proxy process id, or null when unreadable
  port           Proxy port
  tls            true when the proxy serves HTTPS
  tlds           Suffixes the proxy serves, e.g. ["localhost"]
  lan            true in LAN mode
  unprivileged   true when started with --unprivileged
  stateDir       State directory (holds ca.pem when HTTPS is on)
  wildcard       true when unregistered subdomains fall back to the parent (fork field)
  idleExit       Idle exit seconds or null when off
  lanIp          LAN IP recorded for LAN mode, or null (fork field)

Every field is always present. While the proxy is not running, everything
except running and stateDir is null. The command exits 0 either way; read
running.

${colors.bold("Options:")}
  --json                 Print JSON instead of text
  --help, -h             Show this help
`);
    process.exit(0);
  }

  const unknown = rest.find((arg) => arg !== "--json");
  if (unknown !== undefined) {
    console.error(colors.red(`Error: Unknown argument "${unknown}".`));
    console.error(colors.accent("  portless proxy status --help"));
    process.exit(1);
  }

  const status = await getProxyStatus();
  if (rest.includes("--json")) {
    console.log(JSON.stringify(status));
    return;
  }

  console.log(colors.bold("portless proxy"));
  console.log(`  Running: ${status.running ? "yes" : "no"}`);
  if (status.running) {
    if (status.pid !== null) console.log(`  PID: ${status.pid}`);
    console.log(`  Port: ${status.port}`);
    console.log(`  HTTPS: ${status.tls ? "yes" : "no"}`);
    console.log(`  Suffixes: ${formatTldList(status.tlds ?? [])}`);
    console.log(`  LAN mode: ${status.lan ? "yes" : "no"}`);
    if (status.lanIp !== null) console.log(`  LAN IP: ${status.lanIp}`);
    console.log(`  Unprivileged: ${status.unprivileged ? "yes" : "no"}`);
    console.log(`  Idle exit: ${status.idleExit ? status.idleExit + "s" : "off"}`);
    console.log(`  Wildcard: ${status.wildcard ? "yes" : "no"}`);
  }
  console.log(`  State directory: ${status.stateDir}`);
}

async function handleProxy(args: string[]): Promise<void> {
  if (args[1] === "status") {
    await handleProxyStatus(args);
    return;
  }

  if (args[1] === "stop") {
    if (hasHelpFlag(args.slice(2))) {
      console.log(`
${colors.bold("portless proxy stop")} - Stop the proxy.

${colors.bold("Usage:")}
  ${colors.accent("portless proxy stop")}             Stop the discovered proxy
  ${colors.accent("portless proxy stop -p 1355")}     Stop the proxy on a specific port

${colors.bold("Options:")}
  --port, -p <port>      Port of the proxy to stop
  --help, -h             Show this help
`);
      process.exit(0);
    }

    let explicitPort: number | undefined;
    for (let i = 2; i < args.length; i++) {
      const arg = args[i]!;
      if (arg === "--port" || arg === "-p") {
        const portValue = args[i + 1];
        if (portValue === undefined || portValue.startsWith("-")) {
          console.error(colors.red(`Error: ${arg} requires a port number.`));
          process.exit(1);
        }
        const parsed = parsePort(portValue);
        if (parsed === null) {
          console.error(colors.red(`Error: Invalid port number: ${portValue}`));
          console.error(colors.blue("Port must be between 1 and 65535."));
          process.exit(1);
        }
        explicitPort = parsed;
        i++;
      } else {
        // Refuse anything else instead of stopping the proxy: a mistyped flag
        // or a probe such as `--help` must never take the proxy down.
        console.error(colors.red(`Error: Unknown argument "${arg}".`));
        console.error(colors.blue("Known flags: --port, -p, --help"));
        process.exit(1);
      }
    }

    if (explicitPort !== undefined) {
      const dir = resolveStateDir(explicitPort);
      const store = new RouteStore(dir, {
        onWarning: (msg) => console.warn(colors.yellow(msg)),
      });
      await stopProxy(store, explicitPort, false);
    } else if (isExplicitStateDirEmpty()) {
      // An isolated state dir without a port file has no proxy of its own.
      // Probing the default port would reach (and could stop) another proxy
      // on this machine, so report it as not running.
      console.log(colors.yellow("Proxy is not running."));
    } else {
      const { dir, port, tls } = await discoverState();
      const store = new RouteStore(dir, {
        onWarning: (msg) => console.warn(colors.yellow(msg)),
      });
      await stopProxy(store, port, tls);
    }
    return;
  }

  const isProxyHelp = args[1] === "--help" || args[1] === "-h";
  if (isProxyHelp || args[1] !== "start") {
    console.log(`
${colors.bold("portless proxy")} - Manage the portless proxy server.

${colors.bold("Usage:")}
  ${colors.accent("portless proxy start")}                Start the HTTPS proxy on port 443 (daemon)
  ${colors.accent("portless proxy start --no-tls")}       Start without HTTPS (port 80)
  ${colors.accent("portless proxy start --lan")}          Enable LAN mode (mDNS, .local suffix)
  ${colors.accent("portless proxy start --skip-trust")}   Skip adding the generated CA to trust
  ${colors.accent("portless proxy start --foreground")}   Start in foreground (for debugging)
  ${colors.accent("portless proxy start -p 1355")}        Start on a custom port (no sudo)
  ${colors.accent("portless proxy start --suffix test")}  Use .test instead of .localhost
  ${colors.accent("portless proxy start --suffix test --suffix local.example.com")}
                         Serve every app under both suffixes
  ${colors.accent("portless proxy start --tld test")}     Compatibility alias for --suffix
  ${colors.accent("portless proxy start --unprivileged")} Bind without sudo; HTTP by default, hosts sync off
  ${colors.accent("portless proxy start --wildcard")}     Allow unregistered subdomains to fall back to parent (local only)
  ${colors.accent("portless proxy start --idle-exit 60")} Stop 60s after the last app, 0 disables
  ${colors.accent("portless proxy start --routes-cleanup-interval 60")}  Sweep dead routes every 60s (default 300, 0 disables)
  ${colors.accent("portless proxy status")}               Show whether the proxy is running and its settings
  ${colors.accent("portless proxy status --json")}        The same as one line of JSON, for scripts
  ${colors.accent("portless proxy stop")}                 Stop the proxy
  ${colors.accent("portless proxy stop -p 1355")}         Stop the proxy on a specific port

${colors.bold("LAN mode (--lan):")}
  Without LAN mode, the proxy listens only on 127.0.0.1 and ::1.
  LAN mode explicitly binds the proxy to 0.0.0.0 and ::.
  Makes services accessible from other devices on the same WiFi network
  via mDNS (.local domains). Useful for testing on real mobile devices.
  Auto-detects your LAN IP and follows changes automatically, or use
  --ip to pin one.
  Idle exit preserves LAN mode. An explicit stop clears the LAN session.
  Use PORTLESS_LAN=0 for one start to switch back to .localhost mode.
  Note: --wildcard is not supported in LAN mode. mDNS does not resolve
  wildcard subdomains, so only explicitly registered routes work on other devices.
`);
    process.exit(isProxyHelp || !args[1] ? 0 : 1);
  }

  for (let i = 2; i < args.length; i++) {
    const arg = args[i]!;
    const flag = PROXY_START_COMPLETION_FLAGS.find(
      (entry) => entry.name === arg || entry.short === arg
    );
    if (!flag) throw new Error(`Unknown proxy start argument "${arg}".`);
    if (flag.value && args[i + 1] && !args[i + 1]!.startsWith("-")) i++;
  }
  const isForeground = args.includes("--foreground");
  const skipTrust = args.includes("--skip-trust");
  const routesCleanupIntervalSeconds = resolveRoutesCleanupIntervalSeconds(args);

  // HTTPS is on by default. Disable with --no-tls or PORTLESS_HTTPS=0.
  const hasHttpsFlag = args.includes("--https");
  const hasNoTls = args.includes("--no-tls") || isHttpsEnvDisabled();
  const wantHttps = !hasNoTls;

  // Parse optional --cert / --key for custom certificates
  let customCertPath: string | null = null;
  let customKeyPath: string | null = null;
  const certIdx = args.indexOf("--cert");
  if (certIdx !== -1) {
    customCertPath = args[certIdx + 1] || null;
    if (!customCertPath || customCertPath.startsWith("-")) {
      console.error(colors.red("Error: --cert requires a file path."));
      process.exit(1);
    }
  }
  const keyIdx = args.indexOf("--key");
  if (keyIdx !== -1) {
    customKeyPath = args[keyIdx + 1] || null;
    if (!customKeyPath || customKeyPath.startsWith("-")) {
      console.error(colors.red("Error: --key requires a file path."));
      process.exit(1);
    }
  }
  if ((customCertPath && !customKeyPath) || (!customCertPath && customKeyPath)) {
    console.error(colors.red("Error: --cert and --key must be used together."));
    process.exit(1);
  }

  // Custom cert/key implies HTTPS
  let useHttps = wantHttps || !!(customCertPath && customKeyPath);

  // Parse --port / -p flag. When not set, default to the protocol-standard
  // port (443 for HTTPS, 80 for HTTP) so URLs are clean.
  let hasExplicitPort = false;
  let proxyPort = getDefaultPort(useHttps);
  let portFlagIndex = args.indexOf("--port");
  if (portFlagIndex === -1) portFlagIndex = args.indexOf("-p");
  if (portFlagIndex !== -1) {
    const portValue = args[portFlagIndex + 1];
    if (!portValue || portValue.startsWith("-")) {
      console.error(colors.red("Error: --port / -p requires a port number."));
      console.error(colors.blue("Usage:"));
      console.error(colors.accent("  portless proxy start -p 8080"));
      process.exit(1);
    }
    const parsedPort = parsePort(portValue);
    if (parsedPort === null) {
      console.error(colors.red(`Error: Invalid port number: ${portValue}`));
      console.error(colors.blue("Port must be between 1 and 65535."));
      process.exit(1);
    }
    proxyPort = parsedPort;
    hasExplicitPort = true;
  }

  // Parse repeatable --suffix / --tld flags. Preferred --suffix values win
  // over compatibility --tld values when both forms are present.
  let tlds: string[];
  try {
    tlds = getDefaultTlds();
  } catch (err) {
    console.error(colors.red(`Error: ${(err as Error).message}`));
    process.exit(1);
  }
  const collectTldFlags = (flag: "--suffix" | "--tld"): string[] => {
    const values: string[] = [];
    for (let i = 0; i < args.length; i++) {
      if (args[i] !== flag) continue;
      const value = args[i + 1];
      if (!value || value.startsWith("-")) {
        console.error(colors.red(`Error: ${flag} requires a suffix value (e.g. test, localhost).`));
        process.exit(1);
      }
      values.push(value);
    }
    return values;
  };
  const suffixValues = collectTldFlags("--suffix");
  const legacyTldValues = collectTldFlags("--tld");
  const tldFlagValues = suffixValues.length > 0 ? suffixValues : legacyTldValues;
  if (tldFlagValues.length > 0) {
    try {
      tlds = normalizeTlds(tldFlagValues.flatMap((value) => parseTldList(value, "suffix flag")));
    } catch (err) {
      console.error(colors.red(`Error: ${(err as Error).message}`));
      process.exit(1);
    }
  }
  // Parse --wildcard flag (disables the default strict subdomain matching)
  const useWildcard = args.includes("--wildcard") || isWildcardEnvEnabled();

  const explicit: ProxyConfigExplicitness = {
    useHttps:
      hasHttpsFlag ||
      hasNoTls ||
      customCertPath !== null ||
      customKeyPath !== null ||
      process.env.PORTLESS_HTTPS !== undefined,
    customCert: customCertPath !== null || customKeyPath !== null,
    lanMode: process.env.PORTLESS_LAN !== undefined,
    lanIp: process.env.PORTLESS_LAN_IP !== undefined,
    tld: tldFlagValues.length > 0 || hasConfiguredTldEnv(),
    useWildcard: args.includes("--wildcard") || process.env.PORTLESS_WILDCARD !== undefined,
    unprivileged:
      args.includes("--unprivileged") || process.env.PORTLESS_UNPRIVILEGED !== undefined,
  };

  // Resolve state directory based on the port
  let stateDir = resolveStateDir(proxyPort);
  let persistedLanMode = hasLanMarker(stateDir);
  let runningPort: number | null = null;
  if (!hasExplicitPort) {
    const currentState = await discoverState();
    persistedLanMode = currentState.lanMode;
    if (
      !isExplicitStateDirEmpty() &&
      ((await isProxyRunning(currentState.port)) ||
        (!!process.env.PORTLESS_STATE_DIR && (await isPortListening(currentState.port))))
    ) {
      runningPort = currentState.port;
      proxyPort = currentState.port;
      stateDir = currentState.dir;
    }
  }
  const idleIndex = args.indexOf("--idle-exit");
  if (idleIndex >= 0 && args[idleIndex + 1]?.match(/^-\d/))
    throw new Error("Invalid idle exit delay.");
  const idleRaw =
    idleIndex < 0
      ? process.env.PORTLESS_IDLE_EXIT
      : args[idleIndex + 1] && !args[idleIndex + 1].startsWith("-")
        ? args[idleIndex + 1]
        : String(DEFAULT_IDLE_EXIT_SECONDS);
  const idleSeconds =
    idleRaw === undefined
      ? new ProxyState(stateDir).read().idleExit
      : idleRaw === "0"
        ? 0
        : parseIdleExitSeconds(idleRaw);
  if (idleSeconds === null)
    throw new Error("Invalid idle exit delay. Use whole seconds, or 0 to disable.");
  const desiredConfig = resolveProxyConfig({
    persistedLanMode,
    persistedUseWildcard: readWildcardMarker(stateDir),
    persistedTls: new ProxyState(stateDir).read().tls,
    explicit,
    defaultTlds: getDefaultTlds(),
    useHttps: wantHttps || !!(customCertPath && customKeyPath),
    customCertPath,
    customKeyPath,
    lanMode: isLanEnvEnabled(),
    lanIp: process.env.PORTLESS_LAN_IP || null,
    tlds,
    useWildcard,
    unprivileged:
      args.includes("--unprivileged") ||
      (process.env.PORTLESS_UNPRIVILEGED !== undefined
        ? isUnprivilegedEnvEnabled()
        : readUnprivilegedMarker(stateDir)),
  });
  const lanMode = desiredConfig.lanMode;
  useHttps = desiredConfig.useHttps;
  customCertPath = desiredConfig.customCertPath;
  customKeyPath = desiredConfig.customKeyPath;
  const tld = desiredConfig.tld;
  tlds = desiredConfig.tlds;
  const desiredWildcard = desiredConfig.useWildcard;
  const unprivileged = desiredConfig.unprivileged;
  if (
    unprivileged &&
    (process.env.PORTLESS_SYNC_HOSTS === "1" || process.env.PORTLESS_SYNC_HOSTS === "true")
  ) {
    console.error(
      colors.red("Error: --unprivileged cannot be combined with PORTLESS_SYNC_HOSTS=1.")
    );
    process.exit(1);
  }

  if (!hasExplicitPort && runningPort === null) {
    proxyPort = getDefaultPort(useHttps);
    stateDir = resolveStateDir(proxyPort);
  }

  if (unprivileged) {
    const permission = canBindWithoutRoot(proxyPort);
    if (!permission.ok) {
      console.error(colors.red(permission.reason));
      console.error(
        colors.accent(`  sudo sysctl -w net.ipv4.ip_unprivileged_port_start=${proxyPort}`)
      );
      process.exit(1);
    }
  }
  let lanIp: string | null = desiredConfig.lanIpExplicit ? desiredConfig.lanIp : null;

  if (lanMode && desiredWildcard) {
    console.warn(
      chalk.yellow(
        "Warning: --wildcard has no effect in LAN mode. mDNS does not support wildcard records, " +
          "so only explicitly registered routes resolve on other devices."
      )
    );
  }

  for (const configuredTld of tlds) {
    if (lanMode && configuredTld === "local") continue;
    const riskyReason = getRiskyTldReason(configuredTld);
    if (riskyReason) {
      console.warn(colors.yellow(`Warning: .${configuredTld}: ${riskyReason}`));
    }
  }

  const syncDisabled =
    process.env.PORTLESS_SYNC_HOSTS === "0" || process.env.PORTLESS_SYNC_HOSTS === "false";
  const nonDefaultTlds = tlds.filter(
    (configuredTld) => configuredTld !== DEFAULT_TLD && !(lanMode && configuredTld === "local")
  );
  if (nonDefaultTlds.length > 0 && (unprivileged || (!lanMode && syncDisabled))) {
    console.warn(
      colors.yellow(
        `Warning: ${formatTldList(nonDefaultTlds)} domains require ${HOSTS_DISPLAY} entries to resolve to 127.0.0.1.`
      )
    );
    console.warn(colors.yellow("Hosts sync is disabled. To add entries manually, run:"));
    console.warn(colors.accent("  sudo portless hosts sync"));
  }

  const store = new RouteStore(stateDir, {
    onWarning: (msg) => console.warn(colors.yellow(msg)),
  });

  // Check if already running. Plain HTTP check detects both TLS and non-TLS
  // proxies because the TLS-enabled proxy accepts plain HTTP via byte-peeking.
  // Without --port, an explicit state dir that has no port file never means the
  // default port's proxy; probing it could reach an unrelated system proxy.
  const proxyRunning =
    runningPort !== null ||
    (!(!hasExplicitPort && isExplicitStateDirEmpty()) && (await isProxyRunning(proxyPort)));
  if (proxyRunning) {
    const runningConfig = readCurrentProxyConfig(stateDir);
    const mismatchMessages = getProxyConfigMismatchMessages(desiredConfig, runningConfig, explicit);
    if (idleRaw !== undefined && new ProxyState(stateDir).read().idleExit !== idleSeconds) {
      mismatchMessages.push(
        `Idle exit was requested with ${idleSeconds}s. Stop the proxy before changing it.`
      );
    }
    if (mismatchMessages.length > 0) {
      printProxyConfigMismatch(proxyPort, desiredConfig, mismatchMessages);
    }
    if (isForeground) {
      return;
    }
    const portFlag = proxyPort !== getDefaultPort(useHttps) ? ` -p ${proxyPort}` : "";
    console.log(colors.yellow(`Proxy is already running on port ${proxyPort}.`));
    console.log(
      colors.blue(`To restart: portless proxy stop${portFlag} && portless proxy start${portFlag}`)
    );
    return;
  }

  // One state directory tracks one proxy. Starting a second would overwrite
  // proxy.pid and proxy.port and leave the first running untracked.
  const otherTrackedPort = await findOtherTrackedProxyPort(store, proxyPort);
  if (otherTrackedPort !== null) {
    console.error(colors.red(`Error: A proxy is already running on port ${otherTrackedPort}.`));
    console.error(colors.blue("To move it, stop it first:"));
    console.error(
      colors.accent(
        `  portless proxy stop -p ${otherTrackedPort} && portless proxy start -p ${proxyPort}`
      )
    );
    console.error(colors.blue("To run a second proxy, give it its own PORTLESS_STATE_DIR."));
    process.exit(1);
  }

  if (lanMode) {
    const mdnsSupport = isMdnsSupported();
    if (!mdnsSupport.supported) {
      console.error(
        colors.red(
          "Error: LAN mode requires mDNS publishing, which is not supported on this platform."
        )
      );
      if (mdnsSupport.reason) {
        console.error(colors.gray(mdnsSupport.reason));
      }
      process.exit(1);
    }

    const inheritedLanIp = process.env[INTERNAL_LAN_IP_ENV] || null;
    delete process.env[INTERNAL_LAN_IP_ENV];

    // Use an explicit pinned IP if configured, otherwise reuse the parent
    // daemon's auto-detected value for the first boot and fall back to a fresh
    // network probe.
    if (!lanIp) {
      lanIp = inheritedLanIp || (await getLocalNetworkIp());
    }

    if (!lanIp) {
      console.error(colors.red("Error: Could not detect LAN IP. Are you connected to a network?"));
      console.error(colors.blue("Specify manually:"));
      console.error(colors.accent("  portless proxy start --lan --ip 192.168.1.42"));
      process.exit(1);
    }
  } else {
    delete process.env[INTERNAL_LAN_IP_ENV];
  }

  const resolvedConfig: ProxyConfig = {
    ...desiredConfig,
    useHttps,
    customCertPath,
    customKeyPath,
    lanMode,
    lanIp: desiredConfig.lanIpExplicit ? lanIp : null,
    lanIpExplicit: desiredConfig.lanIpExplicit,
    tld,
    tlds,
    tldsExplicit: desiredConfig.tldsExplicit,
    useWildcard: desiredWildcard,
    unprivileged,
  };

  // Probe the selected listeners; hosts synchronization can also require root.
  const canElevate = !unprivileged && !isWindows && (process.getuid?.() ?? -1) !== 0;
  const hostsNeedRoot = canElevate && needsHostsPrivileges(resolvedConfig);
  const portNeedsRoot =
    canElevate && !(await canBindProxyPort(proxyPort, getProxyBindTargets(lanMode)));
  if (hostsNeedRoot || portNeedsRoot) {
    const startArgs = [
      process.execPath,
      getEntryScript(),
      "proxy",
      "start",
      ...buildProxyStartConfig({
        useHttps,
        customCertPath,
        customKeyPath,
        lanMode,
        lanIp: desiredConfig.lanIpExplicit ? lanIp : null,
        lanIpExplicit: desiredConfig.lanIpExplicit,
        tld,
        tlds,
        tldsExplicit: desiredConfig.tldsExplicit,
        useWildcard: desiredWildcard,
        unprivileged,
        foreground: isForeground,
        includePort: true,
        proxyPort,
        skipTrust,
        routesCleanupIntervalSeconds,
      }).args,
      "--idle-exit",
      String(idleSeconds),
    ];
    const fallbackCommand = formatProxyStartCommand(FALLBACK_PROXY_PORT, resolvedConfig);
    const currentCommand = formatProxyStartCommand(proxyPort, resolvedConfig);

    if (portNeedsRoot) {
      console.log(
        colors.yellow(`Port ${proxyPort} requires elevated privileges. Requesting sudo...`)
      );
      if (!hasExplicitPort) {
        console.log(
          colors.gray(
            `(To skip sudo, use an unprivileged port: ${fallbackCommand}, or pass --unprivileged)`
          )
        );
      }
    } else {
      const hostsSuffixes = resolvedConfig.tlds
        .filter((suffix) => suffix !== DEFAULT_TLD && !(lanMode && suffix === "local"))
        .map((suffix) => `.${suffix}`)
        .join(", ");
      console.log(
        colors.yellow(
          `Syncing ${HOSTS_DISPLAY} entries for ${hostsSuffixes} requires elevated privileges. Requesting sudo...`
        )
      );
      console.log(colors.gray(formatRootSkipHint(proxyPort)));
    }
    const result = spawnSync(
      "sudo",
      ["env", ...buildSudoEnvArgs(process.env, { PORTLESS_STATE_DIR: stateDir }), ...startArgs],
      {
        stdio: "inherit",
        timeout: SUDO_SPAWN_TIMEOUT_MS,
      }
    );

    if (result.status === 0) {
      if (!isForeground) {
        if (await waitForProxy(proxyPort)) {
          console.log(colors.green(`Proxy started on port ${proxyPort}.`));
        } else {
          console.error(colors.red("Proxy process started but is not responding."));
          const logPath = path.join(resolveStateDir(proxyPort), "proxy.log");
          if (fs.existsSync(logPath)) {
            console.error(colors.gray(`Logs: ${logPath}`));
          }
        }
      }
      return;
    }

    if (result.signal) {
      process.exit(1);
    }

    console.error(colors.red("Error: sudo failed. The proxy was not started."));
    console.error(colors.blue("Try again in a terminal:"));
    console.error(colors.accent(`  ${currentCommand}`));
    process.exit(1);
  }

  // Prepare TLS options if HTTPS is requested
  let tlsOptions: import("./types.js").ProxyServerOptions["tls"];
  if (useHttps) {
    store.ensureDir();
    if (customCertPath && customKeyPath) {
      try {
        const cert = fs.readFileSync(customCertPath);
        const key = fs.readFileSync(customKeyPath);

        const certStr = cert.toString("utf-8");
        const keyStr = key.toString("utf-8");
        if (!certStr.includes("-----BEGIN CERTIFICATE-----")) {
          console.error(colors.red(`Error: ${customCertPath} is not a valid PEM certificate.`));
          console.error(colors.gray("Expected a file starting with -----BEGIN CERTIFICATE-----"));
          process.exit(1);
        }
        if (!keyStr.match(/-----BEGIN [\w\s]*PRIVATE KEY-----/)) {
          console.error(colors.red(`Error: ${customKeyPath} is not a valid PEM private key.`));
          console.error(
            colors.gray("Expected a file starting with -----BEGIN ...PRIVATE KEY-----")
          );
          process.exit(1);
        }

        tlsOptions = { cert, key };
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        console.error(colors.red(`Error reading certificate files: ${message}`));
        process.exit(1);
      }
    } else {
      console.log(colors.gray("Ensuring TLS certificates..."));
      const certs = ensureCerts(stateDir, tlds);
      if (certs.caGenerated) {
        console.log(colors.green("Generated local CA certificate."));
      }

      if (!unprivileged && !skipTrust && !isCATrusted(stateDir)) {
        console.log(colors.yellow("Adding CA to system trust store..."));
        const trustResult = trustCA(stateDir);
        if (trustResult.trusted) {
          if (trustResult.warning) {
            console.log(colors.green("CA added to system trust store."));
            console.warn(colors.yellow(trustResult.warning));
          } else {
            console.log(
              colors.green("CA added to system trust store. Browsers will trust portless certs.")
            );
          }
        } else {
          console.warn(colors.yellow("Could not add CA to system trust store."));
          if (trustResult.error) {
            console.warn(colors.gray(trustResult.error));
          }
          console.warn(
            colors.yellow("Browsers will show certificate warnings. To fix this later, run:")
          );
          console.warn(colors.accent("  portless trust"));
        }
      }

      const cert = fs.readFileSync(certs.certPath);
      const key = fs.readFileSync(certs.keyPath);
      const ca = fs.readFileSync(certs.caPath);
      tlsOptions = {
        cert,
        key,
        ca,
      };
    }
  }

  // Foreground mode: run the proxy directly in this process
  if (isForeground) {
    console.log(chalk.blue.bold("\nportless proxy\n"));
    startProxyServer(
      store,
      proxyPort,
      tld,
      tlds,
      tlsOptions,
      lanIp,
      desiredWildcard ? false : undefined,
      {
        lanMode,
        unprivileged,
        customCert: !!(customCertPath && customKeyPath),
        idleSeconds,
        routesCleanupIntervalSeconds,
      }
    );
    return;
  }

  // Daemon mode (default): fork and detach, logging to file
  store.ensureDir();
  const logPath = path.join(stateDir, "proxy.log");
  const logFd = withEnsuredStateDir(stateDir, (handle) =>
    handle.openAppendFile("proxy.log", FILE_MODE)
  );
  try {
    const daemonArgs = [
      getEntryScript(),
      "proxy",
      "start",
      ...buildProxyStartConfig({
        useHttps,
        customCertPath,
        customKeyPath,
        lanMode,
        lanIp: desiredConfig.lanIpExplicit ? lanIp : null,
        lanIpExplicit: desiredConfig.lanIpExplicit,
        tld,
        tlds,
        tldsExplicit: desiredConfig.tldsExplicit,
        useWildcard: desiredWildcard,
        unprivileged,
        foreground: true,
        includePort: true,
        proxyPort,
        skipTrust: true,
        routesCleanupIntervalSeconds,
      }).args,
      "--idle-exit",
      String(idleSeconds),
    ];

    const child = spawn(process.execPath, daemonArgs, {
      detached: true,
      stdio: ["ignore", logFd, logFd],
      env: process.env,
      windowsHide: true,
    });
    child.unref();
  } finally {
    fs.closeSync(logFd);
  }

  // Wait for proxy to be ready
  if (!(await waitForProxy(proxyPort, undefined, undefined, useHttps))) {
    console.error(colors.red("Proxy failed to start (timed out waiting for it to listen)."));
    console.error(colors.blue("Try starting the proxy in the foreground to see the error:"));
    console.error(colors.accent("  portless proxy start --foreground"));
    if (fs.existsSync(logPath)) {
      console.error(colors.gray(`Logs: ${logPath}`));
    }
    process.exit(1);
  }

  const proto = useHttps ? "HTTPS/2" : "HTTP";
  console.log(chalk.green(`${proto} proxy started on port ${proxyPort}`));
  if (lanMode && lanIp) {
    console.log(chalk.green(`LAN mode active. IP: ${lanIp}`));
    console.log(chalk.gray("Services will be discoverable as <name>.local on your network."));
  }
}

/**
 * Load the effective AppConfig for the current directory from portless config.
 * Handles both single-app (top-level fields) and monorepo (apps map) configs.
 */
function configSourceLabel(sourcePath: string, cwd: string): string {
  const relative = path.relative(cwd, sourcePath).split(path.sep).join("/");
  if (relative === "package.json") return "package.json";
  if (relative === "portless.json") return "portless.json";
  if (relative === ".config/portless.json") return ".config/portless.json";
  return path.basename(sourcePath);
}

function loadAppConfig(cwd: string = process.cwd()): LoadedAppConfig | null {
  try {
    const loaded = loadConfig(cwd);
    if (!loaded) return null;
    const config = withRootAppPortDefaults(
      resolveAppConfig(loaded.config, loaded.configDir, cwd),
      loaded.config
    );
    return {
      config,
      sourceLabel: configSourceLabel(loaded.sourcePath, cwd),
      worktreeFlat: config.worktreeFlat ?? loaded.config.worktreeFlat,
      worktreeBranch: config.worktreeBranch ?? loaded.config.worktreeBranch,
    };
  } catch (err) {
    if (err instanceof ConfigValidationError) {
      console.error(colors.red(`Error: ${err.message}`));
      process.exit(1);
    }
    throw err;
  }
}

/**
 * Zero-arg dispatch: `portless` with no arguments.
 * Returns true if handled, false to fall through to help text.
 *
 * Activates when:
 * - At a workspace root (pnpm, npm, yarn, or bun) -> multi-app mode
 * - In any directory with a package.json that has the target script -> single-app mode
 * Config (portless.json / .config/portless.json / package.json "portless" key)
 * is loaded for overrides but is not required.
 */
async function handleDefaultMode(
  globalScript?: string,
  extraArgs: string[] = []
): Promise<boolean> {
  const cwd = process.cwd();

  // Workspace root: multi-app mode, but only when at least one package
  // has the target script. Otherwise fall through to single-app mode so
  // a workspace root with its own dev script still works.
  const wsRoot = findWorkspaceRoot(cwd);
  if (wsRoot === cwd) {
    const packages = discoverWorkspacePackages(cwd);
    let wsScriptName: string;
    try {
      wsScriptName = globalScript ?? loadConfig(cwd)?.config.script ?? "dev";
    } catch (err) {
      if (err instanceof ConfigValidationError) {
        console.error(colors.red(`Error: ${err.message}`));
        process.exit(1);
      }
      throw err;
    }
    const hasMatchingPackages = packages.some((p) => p.scripts[wsScriptName]);
    if (hasMatchingPackages) {
      await handleDefaultMulti(cwd, globalScript, extraArgs);
      return true;
    }
  }

  const appConfig = loadAppConfig(cwd);
  const scriptName = globalScript ?? appConfig?.config.script ?? "dev";
  if (hasScript(scriptName, cwd)) {
    await handleDefaultSingle(cwd, scriptName, appConfig);
    return true;
  }

  return false;
}

/**
 * Single-app mode: run one package through the proxy.
 */
async function handleDefaultSingle(
  cwd: string,
  scriptName: string,
  appConfig: LoadedAppConfig | null
): Promise<void> {
  const resolved = resolveScriptCommand(scriptName, cwd);
  if (!resolved) {
    console.error(colors.red(`Error: No "${scriptName}" script found in package.json.`));
    process.exit(1);
  }

  if (appConfig?.config.proxy === false) {
    spawnCommand(resolved, { noStdin, env: process.env });
    return;
  }
  let baseName: string;
  let nameSource: string;

  if (appConfig?.config.name) {
    baseName = appConfig.config.name
      .split(".")
      .map((label) => truncateLabel(label))
      .join(".");
    nameSource = appConfig.sourceLabel;
  } else {
    const inferred = inferProjectName(cwd);
    baseName = inferred.name;
    nameSource = inferred.source;
  }

  const worktree = resolveWorktree(cwd, globalWorktreeFlags, appConfig?.worktreeBranch);
  const effectiveName = applyWorktreePrefix(
    baseName,
    worktree,
    resolveWorktreeFlat(appConfig?.worktreeFlat)
  );

  const { dir, port, tls, tlds, lanMode, lanIp } = await discoverState();
  const store = new RouteStore(dir, {
    onWarning: (msg) => console.warn(colors.yellow(msg)),
  });
  await runApp(
    store,
    port,
    dir,
    effectiveName,
    resolved,
    tls,
    tlds,
    false,
    { nameSource, prefix: worktree?.prefix, prefixSource: worktree?.source },
    appConfig?.config.appPort,
    lanMode,
    lanIp,
    { scriptName, packageDir: cwd },
    {},
    undefined,
    pathPrefixFromEnv() ?? appConfig?.config.path,
    undefined,
    appPortAllocationOrExit(appConfig?.config)
  );
}

/**
 * Multi-app mode: discover workspace packages and run all that have
 * the target script through the proxy concurrently.
 */
interface MultiAppEntry {
  pkg: WorkspacePackage;
  /** Portless hostname (e.g. "web.json-render") */
  name: string;
  /** Hostname before any worktree prefix, which names this app's peer URL variable */
  baseName: string;
  /** Human-readable package label for display (e.g. "web") */
  label: string;
  commandArgs: string[];
  appPort?: number;
  allocation: AppPortAllocation;
  path?: string;
  proxied: boolean;
}

/**
 * Peer URLs handed to every proxied app in a multi-app run. An app URL depends
 * only on its name, path prefix, the proxy port and the TLDs, never on the
 * app's own port, so the whole map is known before the first app is spawned.
 *
 * Apps that run their own `portless` are left out: they register their own
 * routes, so this process does not own their URL.
 */
function buildPeerUrls(
  proxiedApps: MultiAppEntry[],
  proxyPort: number,
  tls: boolean,
  tlds: string[]
): Record<string, string> {
  const peers = proxiedApps
    .filter((app) => app.commandArgs[0] !== "portless")
    .map((app) => {
      const pathPrefix = normalizePathPrefix(pathPrefixFromEnv() ?? app.path);
      return {
        baseName: app.baseName,
        hostname: app.name,
        pathPrefix,
        url: formatUrl(buildHostnames(app.name, tlds)[0]!, proxyPort, tls, pathPrefix),
      };
    });

  return buildPeerUrlEnv(peers, (msg) => console.warn(colors.yellow(msg)));
}

function spawnChildProcess(
  commandArgs: string[],
  env: Record<string, string | undefined>,
  cwd: string
): ReturnType<typeof spawn> {
  const spawnedAt = Date.now();
  const child = spawnUnguardedChildProcess(commandArgs, env, cwd);
  child.once("error", (err) =>
    console.error(colors.red(`Failed to run ${commandArgs[0]}: ${err.message}`))
  );
  guardWindowsOrphans(child, spawnedAt);
  return child;
}

function spawnUnguardedChildProcess(
  commandArgs: string[],
  env: Record<string, string | undefined>,
  cwd: string,
  inherit = false
): ReturnType<typeof spawn> {
  const stdio: ["ignore" | "inherit", "pipe" | "inherit", "pipe" | "inherit"] = inherit
    ? [noStdin ? "ignore" : "inherit", "inherit", "inherit"]
    : ["ignore", "pipe", "pipe"];
  if (isWindows) {
    const resolved = resolveWindowsExecutable(commandArgs[0], env.PATH ?? env.Path ?? "");
    if (resolved) {
      const ext = path.extname(resolved).toLowerCase();
      if (ext === ".cmd" || ext === ".bat") {
        const cmdline =
          '"' +
          [cmdEscapeCommand(resolved), ...commandArgs.slice(1).map(cmdEscape)].join(" ") +
          '"';
        return spawn("cmd.exe", ["/d", "/v:off", "/s", "/c", cmdline], {
          stdio,
          env,
          cwd,
          windowsVerbatimArguments: true,
        });
      }

      return spawn(resolved, commandArgs.slice(1), {
        stdio,
        env,
        cwd,
      });
    }
  }

  return spawn(commandArgs[0], commandArgs.slice(1), {
    stdio,
    env,
    cwd,
    ...(isWindows ? {} : { detached: true }),
  });
}

function prefixStream(
  stream: NodeJS.ReadableStream | null,
  output: NodeJS.WritableStream,
  prefix: string
): void {
  if (!stream) return;
  const decoder = new StringDecoder("utf8");
  let buffer = "";
  stream.on("data", (data: Buffer) => {
    buffer += decoder.write(data);
    let idx: number;
    while ((idx = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, idx).replace(/\r$/, "");
      buffer = buffer.slice(idx + 1);
      output.write(`${prefix} ${line}\n`);
    }
  });
  stream.on("end", () => {
    buffer += decoder.end();
    if (buffer) output.write(`${prefix} ${buffer}\n`);
  });
}

function pipeOutput(child: ReturnType<typeof spawn>, prefix: string): void {
  prefixStream(child.stdout, process.stdout, prefix);
  prefixStream(child.stderr, process.stderr, prefix);
}

async function spawnProxiedApp(
  app: MultiAppEntry,
  stateDir: string,
  proxyPort: number,
  tls: boolean,
  tlds: string[],
  lanMode: boolean,
  exitCodes: Map<string, number | null>,
  lifecycle: { stopping: boolean },
  peerUrls: Record<string, string>
): Promise<{
  child: ReturnType<typeof spawn>;
  displayUrl: string;
  route: { store: RouteStore; hostnames: string[]; pathPrefix: string } | null;
  /** Resolves once the app exited and its route was kept or removed. */
  settled: Promise<void>;
}> {
  const usesPortless = app.commandArgs[0] === "portless";

  const pkgEnv: Record<string, string | undefined> = { ...process.env };
  pkgEnv.PATH = augmentedPath(pkgEnv, app.pkg.dir);

  let env: Record<string, string | undefined>;
  let store: RouteStore | null = null;
  let hostnames: string[] | null = null;
  let routePathPrefix: string | null = null;
  let assignedAppPort: number | undefined;
  let displayUrl: string;

  if (usesPortless) {
    env = pkgEnv;
    displayUrl = "(managed by portless)";
  } else {
    store = new RouteStore(stateDir, {
      onWarning: (msg) => console.warn(colors.yellow(`[${app.name}] ${msg}`)),
    });

    routePathPrefix = normalizePathPrefix(pathPrefixFromEnv() ?? app.path);
    hostnames = buildHostnames(app.name, tlds);
    const url = formatUrl(hostnames[0]!, proxyPort, tls, routePathPrefix);
    displayUrl = url;

    for (const [index, hostname] of hostnames.entries()) {
      assertNotReservedHostname(hostname, tlds[index]!);
    }
    stopOrphanedProcessGroups(store);
    const { port: appPort } = await registerAppRoutes(
      store,
      hostnames,
      app.name,
      app.appPort,
      app.allocation,
      false,
      {
        protocol: routeProtocolFromEnv(),
        pathPrefix: routePathPrefix,
        label: multiplexLabelFromEnv(),
      }
    );
    assignedAppPort = appPort;
    await reportHostsSyncHere(hostnames, proxyPort, tls, lanMode);
    const viteRouteMetadata = loadViteRouteMetadata(store, hostnames, routePathPrefix);

    env = {
      ...pkgEnv,
      ...peerUrls,
      PORT: String(appPort),
      HOST: "127.0.0.1",
      PORTLESS_URL: url,
      __VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS: formatViteAllowedHosts(tlds, viteRouteMetadata, {
        packageDir: app.pkg.dir,
        onNotice: (message) => console.log(colors.gray(`[${app.name}] ${message}`)),
      }),
    };

    if (tls) {
      const ca = childCaBundle(stateDir, env.NODE_EXTRA_CA_CERTS);
      if (ca) env.NODE_EXTRA_CA_CERTS = ca;
    }
  }

  if (assignedAppPort !== undefined) {
    injectPackageScriptFrameworkFlags(app.commandArgs, assignedAppPort, app.pkg.dir);
    injectFrameworkFlags(app.commandArgs, assignedAppPort, app.pkg.dir);
  }

  const preexistingListeners =
    assignedAppPort === undefined ? [] : await findPreexistingListeners(assignedAppPort);
  const child = spawnChildProcess(app.commandArgs, env, app.pkg.dir);
  pipeOutput(child, chalk.accent(`[${app.name}]`));
  if (store && hostnames && routePathPrefix && child.pid) {
    recordChildProcessGroup(store, hostnames, child.pid, {
      pathPrefix: routePathPrefix,
      label: multiplexLabelFromEnv(),
    });
  }

  const capturedStore = store;
  const capturedHostnames = hostnames;
  const capturedPathPrefix = routePathPrefix;
  const settled = new Promise<void>((resolve) => {
    child.once(child.pid ? "exit" : "close", (code, signal) => {
      exitCodes.set(app.name, signal ? 128 + (SIGNAL_CODES[signal] ?? 15) : code);
      if (code !== 0 && code !== null) {
        console.error(colors.red(`[${app.name}] exited with code ${code}`));
      } else if (signal) {
        console.error(colors.yellow(`[${app.name}] killed by ${signal}`));
      }
      if (!capturedStore || !capturedHostnames || assignedAppPort === undefined) {
        resolve();
        return;
      }
      const routeOptions = {
        pathPrefix: capturedPathPrefix ?? undefined,
        label: multiplexLabelFromEnv(),
      };
      // A signal or a shutdown in progress means the app was stopped on
      // purpose, so its route is removed rather than handed to a survivor.
      const transfer =
        signal || lifecycle.stopping
          ? Promise.resolve()
          : transferRoutesToDaemon(
              capturedStore,
              capturedHostnames,
              assignedAppPort,
              child.pid,
              preexistingListeners,
              code === 0,
              routeOptions
            );
      transfer
        .catch(() => {
          // Best-effort; the routes are removed below when still ours.
        })
        .finally(() => {
          removeRoutes(capturedStore, capturedHostnames, process.pid, routeOptions);
          resolve();
        });
    });
  });

  const route =
    store && hostnames && routePathPrefix
      ? { store, hostnames, pathPrefix: routePathPrefix }
      : null;
  return { child, displayUrl, route, settled };
}

function spawnTaskApp(
  app: MultiAppEntry,
  exitCodes: Map<string, number | null>
): { child: ReturnType<typeof spawn>; settled: Promise<void> } {
  const pkgEnv: Record<string, string | undefined> = { ...process.env };
  pkgEnv.PATH = augmentedPath(pkgEnv, app.pkg.dir);

  const child = spawnChildProcess(app.commandArgs, pkgEnv, app.pkg.dir);
  pipeOutput(child, chalk.gray(`[${app.name}]`));

  const settled = new Promise<void>((resolve) =>
    child.once(child.pid ? "exit" : "close", (code, signal) => {
      exitCodes.set(app.name, signal ? 128 + (SIGNAL_CODES[signal] ?? 15) : code);
      if (code !== 0 && code !== null) {
        console.error(colors.red(`[${app.name}] exited with code ${code}`));
      } else if (signal) {
        console.error(colors.yellow(`[${app.name}] killed by ${signal}`));
      }
      resolve();
    })
  );

  return { child, settled };
}

async function handleDefaultMulti(
  wsRoot: string,
  globalScript?: string,
  extraArgs: string[] = []
): Promise<void> {
  let loaded: ReturnType<typeof loadConfig>;
  try {
    loaded = loadConfig(wsRoot);
  } catch (err) {
    if (err instanceof ConfigValidationError) {
      console.error(colors.red(`Error: ${err.message}`));
      process.exit(1);
    }
    throw err;
  }
  const packages = discoverWorkspacePackages(wsRoot);

  if (packages.length === 0) {
    console.error(colors.red("Error: No workspace packages found."));
    process.exit(1);
  }

  const scriptName = globalScript ?? loaded?.config.script ?? "dev";

  // Infer the monorepo project name for use as the base domain.
  // Config name > common npm scope > workspace root inference.
  let projectName: string;
  if (loaded?.config.name) {
    projectName = loaded.config.name
      .split(".")
      .map((label) => truncateLabel(label))
      .join(".");
  } else {
    const scopeCounts = new Map<string, number>();
    for (const p of packages) {
      if (p.scope) scopeCounts.set(p.scope, (scopeCounts.get(p.scope) ?? 0) + 1);
    }
    let commonScope: string | undefined;
    let maxCount = 0;
    for (const [scope, count] of scopeCounts) {
      if (count > maxCount) {
        commonScope = scope;
        maxCount = count;
      }
    }
    if (commonScope) {
      projectName = sanitizeForHostname(commonScope) || inferProjectName(wsRoot).name;
    } else {
      projectName = inferProjectName(wsRoot).name;
    }
  }

  // Detection runs once per branch derivation mode; a package or app entry may
  // override the top-level worktreeBranch.
  const worktreeByMode = new Map<WorktreeBranchMode | undefined, WorktreePrefix | null>();
  const worktreeFor = (mode: WorktreeBranchMode | undefined): WorktreePrefix | null => {
    if (!worktreeByMode.has(mode)) {
      worktreeByMode.set(mode, resolveWorktree(wsRoot, globalWorktreeFlags, mode));
    }
    return worktreeByMode.get(mode) ?? null;
  };
  worktreeFor(loaded?.config.worktreeBranch);
  const worktreeFlat = resolveWorktreeFlat(loaded?.config.worktreeFlat);
  const apps: MultiAppEntry[] = [];

  for (const pkg of packages) {
    const rel = path.relative(wsRoot, pkg.dir).replace(/\\/g, "/");
    const rootOverride = loaded ? resolveAppConfig(loaded.config, loaded.configDir, pkg.dir) : null;
    let pkgConfig: AppConfig | null;
    try {
      pkgConfig = loadPackagePortlessConfig(pkg.dir);
    } catch (err) {
      if (err instanceof ConfigValidationError) {
        console.error(colors.red(`Error: ${err.message}`));
        process.exit(1);
      }
      throw err;
    }

    // Merge (closest wins): package.json "portless" > portless config app entry > defaults
    const appOverride: AppConfig = {
      ...Object.fromEntries(Object.entries(rootOverride ?? {}).filter(([, v]) => v !== undefined)),
      ...Object.fromEntries(Object.entries(pkgConfig ?? {}).filter(([, v]) => v !== undefined)),
    };
    // A top-level port strategy is the repo-wide default for apps that do not fix a port.
    const portConfig = loaded ? withRootAppPortDefaults(appOverride, loaded.config) : appOverride;

    const worktree = worktreeFor(appOverride.worktreeBranch ?? loaded?.config.worktreeBranch);
    const effectiveScript = appOverride.script ?? scriptName;
    const scriptValue = pkg.scripts[effectiveScript];
    if (!scriptValue) continue;

    const rawScript = splitCommand(scriptValue);
    if (rawScript.length === 0) continue;

    const pm = detectPackageManager(pkg.dir);
    const commandArgs = [pm, "run", effectiveScript];

    const proxied = appOverride.proxy ?? isServerCommand(rawScript);

    let name: string;
    let baseName: string;
    let label: string;
    if (appOverride.name) {
      baseName = appOverride.name
        .split(".")
        .map((l) => truncateLabel(l))
        .join(".");
      name = applyWorktreePrefix(baseName, worktree, worktreeFlat);
      label = appOverride.name;
    } else {
      let pkgLabel: string;
      if (pkg.name) {
        const sanitized = sanitizeForHostname(pkg.name);
        pkgLabel = sanitized || rel.replace(/\//g, "-");
      } else {
        pkgLabel = rel.replace(/\//g, "-");
      }
      baseName = pkgLabel === projectName ? projectName : `${pkgLabel}.${projectName}`;
      name = applyWorktreePrefix(baseName, worktree, worktreeFlat);
      label = pkg.scope ? `@${pkg.scope}/${pkg.name}` : (pkg.name ?? rel);
    }

    apps.push({
      pkg,
      name,
      baseName,
      label,
      commandArgs,
      appPort: appOverride.appPort,
      allocation: appPortAllocationOrExit(portConfig),
      path: appOverride.path,
      proxied,
    });
  }

  if (apps.length === 0) {
    console.error(colors.yellow(`No workspace packages have a "${scriptName}" script.`));
    process.exit(1);
  }

  apps.sort((a, b) => a.label.localeCompare(b.label));
  const proxiedApps = apps.filter((a) => a.proxied);
  const taskApps = apps.filter((a) => !a.proxied);

  progress(chalk.blue.bold(`\nportless\n`));

  let { dir, port, tls, tlds, lanMode } = await discoverState();

  if (proxiedApps.length > 0) {
    let multiDesired: ProxyDesiredState;
    try {
      multiDesired = resolveProxyDesiredState(false);
    } catch (err) {
      console.error(colors.red(`Error: ${(err as Error).message}`));
      process.exit(1);
    }
    const ensureResult = await ensureProxyRunning(port, tls, multiDesired);
    if (ensureResult.started) {
      dir = ensureResult.state.dir;
      port = ensureResult.state.port;
      tls = ensureResult.state.tls;
      tlds = ensureResult.state.tlds;
      lanMode = ensureResult.state.lanMode;
    } else {
      // Proxy was already running; re-discover to pick up current state.
      ({ dir, port, tls, tlds, lanMode } = await discoverState());
    }

    if (tls && !isCATrusted(dir)) {
      await handleTrust();
    }
  }

  if (proxiedApps.length) await leaseRunningProxy(dir, port, tls);
  const useTurbo = loaded?.config.turbo !== false && hasTurboConfig(wsRoot);

  if (useTurbo) {
    await runWithTurbo(
      wsRoot,
      dir,
      port,
      tls,
      tlds,
      lanMode,
      scriptName,
      proxiedApps,
      taskApps,
      extraArgs
    );
  } else {
    await runWithDirectSpawn(dir, port, tls, tlds, lanMode, proxiedApps, taskApps);
  }
}

/** Forward the first signal once and keep the handlers until workspace cleanup settles. */
function watchWorkspaceSignals(children: ReturnType<typeof spawn>[], onStop: () => void) {
  let exitCode: number | undefined;
  let timer: NodeJS.Timeout | undefined;
  const forward = (signal: NodeJS.Signals) => {
    for (const child of children) {
      if (child.pid && child.exitCode === null && child.signalCode === null)
        killTree(child, signal);
    }
  };
  const handlers = (["SIGHUP", "SIGINT", "SIGTERM"] as const).map((signal) => {
    const handler = () => {
      if (exitCode !== undefined) return;
      exitCode = 128 + SIGNAL_CODES[signal]!;
      forward(signal);
      timer = setTimeout(() => forward("SIGKILL"), 5000).unref();
      onStop();
    };
    process.on(signal, handler);
    return { signal, handler };
  });
  return () => {
    if (timer) clearTimeout(timer);
    for (const { signal, handler } of handlers) process.removeListener(signal, handler);
    if (exitCode !== undefined) process.exit(exitCode);
  };
}

async function runWithTurbo(
  wsRoot: string,
  stateDir: string,
  proxyPort: number,
  tls: boolean,
  tlds: string[],
  lanMode: boolean,
  scriptName: string,
  proxiedApps: MultiAppEntry[],
  taskApps: MultiAppEntry[],
  extraArgs: string[] = []
): Promise<void> {
  const store = new RouteStore(stateDir, {
    onWarning: (msg: string) => console.warn(colors.yellow(msg)),
  });

  const ca = tls ? childCaBundle(stateDir) : undefined;
  const manifest: Record<string, ManifestEntry> = {};
  const routes: { hostnames: string[]; pathPrefix: string }[] = [];
  const appUrls: { label: string; url: string }[] = [];
  const peerUrls = buildPeerUrls(proxiedApps, proxyPort, tls, tlds);

  for (const app of proxiedApps) {
    const usesPortless = app.commandArgs[0] === "portless";
    if (usesPortless) {
      appUrls.push({ label: app.label, url: "(managed by portless)" });
      continue;
    }

    const routePathPrefix = normalizePathPrefix(pathPrefixFromEnv() ?? app.path);
    const hostnames = buildHostnames(app.name, tlds);
    const url = formatUrl(hostnames[0]!, proxyPort, tls, routePathPrefix);
    appUrls.push({ label: app.label, url });

    for (const [index, hostname] of hostnames.entries()) {
      assertNotReservedHostname(hostname, tlds[index]!);
    }
    stopOrphanedProcessGroups(store);
    const { port: appPort } = await registerAppRoutes(
      store,
      hostnames,
      app.name,
      app.appPort,
      app.allocation,
      false,
      {
        protocol: routeProtocolFromEnv(),
        pathPrefix: routePathPrefix,
        label: multiplexLabelFromEnv(),
      }
    );
    await reportHostsSyncHere(hostnames, proxyPort, tls, lanMode);
    const viteRouteMetadata = loadViteRouteMetadata(store, hostnames, routePathPrefix);
    routes.push({ hostnames, pathPrefix: routePathPrefix });

    const entry: ManifestEntry = {
      ...peerUrls,
      PORT: String(appPort),
      HOST: "127.0.0.1",
      PORTLESS_URL: url,
      __VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS: formatViteAllowedHosts(tlds, viteRouteMetadata, {
        packageDir: app.pkg.dir,
        onNotice: (message) => progress(colors.gray(`[${app.name}] ${message}`)),
      }),
    };
    if (ca) entry.NODE_EXTRA_CA_CERTS = ca;
    manifest[app.pkg.dir] = entry;
  }

  const publication = publishTurboEnv(stateDir, manifest);
  const retire = () => {
    try {
      publication.dispose();
    } catch {
      /* State already removed. */
    }
  };
  process.once("exit", retire);

  if (appUrls.length > 0) {
    const maxLabel = Math.max(...appUrls.map((a) => a.label.length));
    for (const { label, url } of appUrls) {
      const pad = " ".repeat(maxLabel - label.length);
      progress(`  ${label}${pad}  ${chalk.dim(url)}`);
    }
  }
  progress("");

  const pm = detectPackageManager(wsRoot);
  const useRootScript = canRunRootScript(scriptName, wsRoot);
  const turboArgs = useRootScript
    ? [pm, "run", scriptName, ...extraArgs]
    : pm === "npm"
      ? ["npx", "turbo", "run", scriptName, ...extraArgs]
      : pm === "bun"
        ? ["bunx", "turbo", "run", scriptName, ...extraArgs]
        : [pm, "exec", "turbo", "run", scriptName, ...extraArgs];

  const turboSpawnedAt = Date.now();
  const turboChild = spawnUnguardedChildProcess(
    turboArgs,
    {
      ...process.env,
      PATH: augmentedPath(process.env, wsRoot),
      NODE_OPTIONS: publication.nodeOptions,
      ...(ca ? { NODE_EXTRA_CA_CERTS: ca } : {}),
    },
    wsRoot,
    true
  );
  guardWindowsOrphans(turboChild, turboSpawnedAt);
  if (turboChild.pid) {
    // Turbo's apps share its process group, so one record covers every route.
    for (const { hostnames, pathPrefix } of routes) {
      recordChildProcessGroup(store, hostnames, turboChild.pid, {
        pathPrefix,
        label: multiplexLabelFromEnv(),
      });
    }
  }

  let cleanedUp = false;
  const cleanup = () => {
    if (cleanedUp) return;
    cleanedUp = true;
    for (const { hostnames, pathPrefix } of routes) {
      removeRoutes(store, hostnames, process.pid, { pathPrefix });
    }
    process.removeListener("exit", retire);
    retire();
  };

  const finishSignals = watchWorkspaceSignals([turboChild], cleanup);

  const exitCode = await new Promise<number | null>((resolve) => {
    turboChild.once("error", (err) => {
      console.error(colors.red(`Failed to run ${turboArgs[0]}: ${err.message}`));
      resolve(1);
    });
    turboChild.once("exit", (code, signal) =>
      resolve(signal ? 128 + (SIGNAL_CODES[signal] ?? 15) : code)
    );
  });

  cleanup();
  finishSignals();

  if (exitCode !== 0 && exitCode !== null) {
    process.exit(exitCode);
  }
}

async function runWithDirectSpawn(
  stateDir: string,
  proxyPort: number,
  tls: boolean,
  tlds: string[],
  lanMode: boolean,
  proxiedApps: MultiAppEntry[],
  taskApps: MultiAppEntry[]
): Promise<void> {
  const children: ReturnType<typeof spawn>[] = [];
  const exitCodes = new Map<string, number | null>();
  const appUrls: { label: string; url: string }[] = [];
  const routeEntries: { store: RouteStore; hostnames: string[]; pathPrefix: string }[] = [];
  const routeSettlements: Promise<void>[] = [];
  const lifecycle = { stopping: false };
  const peerUrls = buildPeerUrls(proxiedApps, proxyPort, tls, tlds);

  // Keep workspace startup and sequential port assignment in manifest order.
  for (const app of proxiedApps) {
    const { child, displayUrl, route, settled } = await spawnProxiedApp(
      app,
      stateDir,
      proxyPort,
      tls,
      tlds,
      lanMode,
      exitCodes,
      lifecycle,
      peerUrls
    );
    children.push(child);
    routeSettlements.push(settled);
    if (route) routeEntries.push(route);
    appUrls.push({ label: app.label, url: displayUrl });
  }

  for (const app of taskApps) {
    const { child, settled } = spawnTaskApp(app, exitCodes);
    children.push(child);
    routeSettlements.push(settled);
  }

  // Print a clean summary after all processes are spawned.
  if (appUrls.length > 0) {
    const maxLabel = Math.max(...appUrls.map((a) => a.label.length));
    for (const { label, url } of appUrls) {
      const pad = " ".repeat(maxLabel - label.length);
      progress(`  ${label}${pad}  ${chalk.dim(url)}`);
    }
  }
  progress("");

  const finishSignals = watchWorkspaceSignals(children, () => {
    lifecycle.stopping = true;
    for (const { store, hostnames, pathPrefix } of routeEntries) {
      removeRoutes(store, hostnames, process.pid, { pathPrefix });
    }
  });

  await Promise.all(routeSettlements);
  finishSignals();

  const failed = [...exitCodes.entries()].filter(([, code]) => code !== 0 && code !== null);
  if (failed.length > 0) {
    console.error(
      colors.red(
        `\n${failed.length} app${failed.length === 1 ? "" : "s"} exited with errors: ${failed.map(([name, code]) => `${name} (${code})`).join(", ")}`
      )
    );
    process.exit(1);
  }
}

async function handleRunMode(args: string[], globalScript?: string): Promise<void> {
  const parsed = parseRunArgs(args);
  if (globalScript && parsed.commandArgs.length)
    throw new Error("--script applies to run without a child command.");

  const appConfig = loadAppConfig();
  let scriptContext: { scriptName: string; packageDir: string } | undefined;

  if (parsed.commandArgs.length === 0) {
    const scriptName = globalScript ?? appConfig?.config.script ?? "dev";
    const resolved = resolveScriptCommand(scriptName, process.cwd());
    if (resolved) {
      parsed.commandArgs = resolved;
      scriptContext = { scriptName, packageDir: process.cwd() };
    }
  }

  if (parsed.commandArgs.length === 0) {
    console.error(colors.red("Error: No command provided."));
    console.error(colors.blue("Usage:"));
    console.error(colors.accent("  portless run <command...>"));
    console.error(colors.blue("Example:"));
    console.error(colors.accent("  portless run next dev"));
    process.exit(1);
  }

  if (appConfig?.config.proxy === false) {
    spawnCommand(parsed.commandArgs, { noStdin, env: { ...process.env, ...parsed.childEnv } });
    return;
  }
  let baseName: string;
  let nameSource: string;

  if (parsed.name) {
    // Truncate individual labels that exceed the DNS limit. Dots are preserved
    // as intentional subdomain separators (e.g. --name local.myapp).
    baseName = parsed.name
      .split(".")
      .map((label) => truncateLabel(label))
      .join(".");
    nameSource = "--name flag";
  } else if (appConfig?.config.name) {
    baseName = appConfig.config.name
      .split(".")
      .map((label) => truncateLabel(label))
      .join(".");
    nameSource = appConfig.sourceLabel;
  } else {
    const inferred = inferProjectName();
    baseName = inferred.name;
    nameSource = inferred.source;
  }

  if (!parsed.appPort && appConfig?.config.appPort) {
    parsed.appPort = appConfig.config.appPort;
  }
  parsed.pathPrefix ??= appConfig?.config.path;

  const worktree = resolveWorktree(
    process.cwd(),
    parsed.worktreeFlags ?? globalWorktreeFlags,
    appConfig?.worktreeBranch
  );
  const effectiveName = applyWorktreePrefix(
    baseName,
    worktree,
    resolveWorktreeFlat(appConfig?.worktreeFlat)
  );

  const { dir, port, tls, tlds, lanMode, lanIp } = await discoverState();
  const store = new RouteStore(dir, {
    onWarning: (msg) => console.warn(colors.yellow(msg)),
  });
  await runApp(
    store,
    port,
    dir,
    effectiveName,
    parsed.commandArgs,
    tls,
    tlds,
    parsed.force,
    { nameSource, prefix: worktree?.prefix, prefixSource: worktree?.source },
    parsed.appPort,
    lanMode,
    lanIp,
    scriptContext,
    parsed.childEnv,
    parsed.protocol,
    parsed.pathPrefix,
    parsed.tunnel,
    appPortAllocationOrExit(appConfig?.config)
  );
}

async function handleNamedMode(args: string[]): Promise<void> {
  const parsed = parseAppArgs(args);

  if (parsed.commandArgs.length === 0) {
    console.error(colors.red("Error: No command provided."));
    console.error(colors.blue("Usage:"));
    console.error(colors.accent("  portless <name> <command...>"));
    console.error(colors.blue("Example:"));
    console.error(colors.accent("  portless myapp next dev"));
    process.exit(1);
  }

  const appConfig = loadAppConfig();
  if (!parsed.appPort && appConfig?.config.appPort) {
    parsed.appPort = appConfig.config.appPort;
  }
  parsed.pathPrefix ??= appConfig?.config.path;

  // Truncate individual labels that exceed the DNS limit, same as handleRunMode.
  const safeName = parsed.name
    .split(".")
    .map((label) => truncateLabel(label))
    .join(".");
  parseHostname(safeName, DEFAULT_TLD);

  const { dir, port, tls, tlds, lanMode, lanIp } = await discoverState();
  const store = new RouteStore(dir, {
    onWarning: (msg) => console.warn(colors.yellow(msg)),
  });
  await runApp(
    store,
    port,
    dir,
    safeName,
    parsed.commandArgs,
    tls,
    tlds,
    parsed.force,
    undefined,
    parsed.appPort,
    lanMode,
    lanIp,
    undefined,
    parsed.childEnv,
    parsed.protocol,
    parsed.pathPrefix,
    parsed.tunnel,
    appPortAllocationOrExit(appConfig?.config)
  );
}

// ---------------------------------------------------------------------------
// Docker Compose
// ---------------------------------------------------------------------------

function printComposeHelp(): void {
  console.log(`
${colors.bold("portless compose")} - Run a Docker Compose project behind portless.

Each service that publishes an HTTP port gets ${colors.accent("<service>.<project>.localhost")}.
Database and cache ports such as 5432, 3306, 6379, and 27017 keep their
published port.

${colors.bold("Usage:")}
  ${colors.accent("portless compose up [args...]")}       Start the project and register routes
  ${colors.accent("portless compose up -d [args...]")}    Keep routes until down
  ${colors.accent("portless compose down [args...]")}     Stop the project and remove its routes
  ${colors.accent("portless compose <command> [args]")}   Any other compose command, unchanged

Global compose flags (-f, -p, --profile, --env-file, --project-directory) go
before the command, as with docker compose.

${colors.bold("Examples:")}
  portless compose up                  # -> https://web.myapp.localhost
  portless compose -f compose.dev.yml up -d
  portless compose down

${colors.bold("Service labels:")}
  portless.enable: "0"         Leave the service and its ports unchanged
  portless.name: <name>        Use <name> instead of the service name
  portless.ports: 3000,9229    Route only these container ports

${colors.bold("Notes:")}
  portless picks a free port on 127.0.0.1 for each HTTP port and reuses it,
  so routes keep working after restart, after stop and start, and when Docker
  restarts the container. A routed service can't scale past one container.
  A service with several HTTP ports also gets <port>.<service>.<project>.
  Each routed service gets __VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS, so a Vite
  dev server in a container accepts its portless hostname.
  Set PORTLESS=0 to run Docker Compose unchanged. The resolved model is
  piped to up on stdin so environment values are never saved in portless state.
  Start the project with portless compose up, because a plain docker compose
  up recreates the containers with their original ports.
`);
}

/** Run docker compose and capture its output. */
function dockerCompose(
  args: string[],
  input?: string
): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync("docker", ["compose", ...args], {
    encoding: "utf8",
    timeout: 30000,
    maxBuffer: 64 * 1024 * 1024,
    ...(input === undefined ? {} : { input }),
  });
  if (result.error) throw new Error(`could not run docker compose: ${result.error.message}`);
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

/** Run docker compose attached to this terminal. */
function spawnDockerCompose(
  args: string[],
  input?: string
): {
  child: ReturnType<typeof spawn>;
  exited: Promise<number>;
} {
  const child = spawn("docker", ["compose", ...args], {
    stdio: [input === undefined ? "inherit" : "pipe", "inherit", "inherit"],
  });
  if (input !== undefined) {
    // Docker can reject arguments and close stdin before reading the model.
    child.stdin?.on("error", (error) => {
      if (!isErrnoException(error) || error.code !== "EPIPE") console.error(error.message);
    });
    child.stdin?.end(input);
  }
  const exited = new Promise<number>((resolve) => {
    child.on("error", (err) => {
      console.error(colors.red(`Error: could not run docker compose: ${err.message}`));
      resolve(1);
    });
    child.on("exit", (code, signal) => resolve(code ?? (signal ? 1 : 0)));
  });
  return { child, exited };
}

/** Running containers of a compose invocation, or null when `ps` fails. */
function readComposeContainers(
  globals: string[],
  opts: { all?: boolean; input?: string } = {}
): ComposeContainers | null {
  const result = dockerCompose(
    [...globals, "ps", "--format", "json", ...(opts.all ? ["--all"] : [])],
    opts.input
  );
  if (result.status !== 0) return null;
  try {
    return parseContainers(result.stdout);
  } catch {
    return null;
  }
}

/** Project name from the compose file, or undefined when there is none to read. */
function readComposeProjectName(globals: string[], input?: string): string | undefined {
  const config = dockerCompose([...globals, "config", "--format", "json"], input);
  if (config.status !== 0) return undefined;
  try {
    return (JSON.parse(config.stdout) as ComposeModel).name;
  } catch {
    return undefined;
  }
}

async function composeDown(args: string[], globals: string[], input?: string): Promise<never> {
  // An explicit name wins. Otherwise read it from the containers, so down
  // works without the compose file and after services were renamed, and
  // fall back to the file when no container is left.
  const project =
    explicitProject(globals) ??
    process.env.COMPOSE_PROJECT_NAME ??
    readComposeContainers(globals, { all: true, input })?.projects[0] ??
    readComposeProjectName(globals, input);
  const code = await spawnDockerCompose(args, input).exited;
  // A failed down leaves the containers running, so their routes stay.
  if (code !== 0 || !project) process.exit(code);
  const after = readComposeContainers(["-p", project]);
  if (!after) {
    console.warn(
      colors.yellow("Could not read the project's containers. Routes were left in place.")
    );
    process.exit(code);
  }
  const { dir } = await discoverState();
  if (fs.existsSync(dir)) {
    const store = new RouteStore(dir);
    store.removeInactiveComposeRoutes(project, new Set(after.ports.values()));
    if (after.ports.size === 0) await releaseComposePorts(dir, project);
  }
  process.exit(code);
}

async function handleCompose(args: string[]): Promise<void> {
  const composeArgs = args.slice(1);
  const { globals, subcommand, rest, dockerArgs } = splitComposeArgs(composeArgs);
  const childHelp = rest.includes("--help") || rest.includes("-h");
  const globalHelp = isGlobalFlagSet(globals, ["--help", "-h"]);

  if (["0", "false", "skip"].includes(process.env.PORTLESS ?? "")) {
    process.exit(await spawnDockerCompose(dockerArgs).exited);
  }
  const error = composeGlobalError(globals);
  if (!globalHelp && error) throw new Error(error);
  if (!subcommand) {
    printComposeHelp();
    process.exit(0);
  }

  if (
    globalHelp ||
    childHelp ||
    isGlobalFlagSet(globals, ["--dry-run"]) ||
    (subcommand !== "up" && subcommand !== "down")
  ) {
    process.exit(await spawnDockerCompose(dockerArgs).exited);
  }

  // stdin can be read once; keep it for every compose call that needs the file.
  const input = readsComposeFromStdin(globals) ? fs.readFileSync(0, "utf8") : undefined;
  if (subcommand === "down") await composeDown(dockerArgs, globals, input);

  // Include every profile so `up <service>` can start a service from an
  // inactive profile; compose still applies the user's --profile flags at up.
  const config = dockerCompose([...globals, "--profile", "*", "config", "--format", "json"], input);
  if (config.status !== 0) {
    process.stderr.write(config.stderr);
    throw new Error("docker compose config failed.");
  }
  await composeUp(JSON.parse(config.stdout) as ComposeModel, globals, rest);
}

async function composeUp(source: ComposeModel, globals: string[], rest: string[]): Promise<never> {
  const project = source.name;
  if (!project || !/^[a-z0-9][a-z0-9_-]*$/.test(project)) {
    throw new Error("Missing or invalid Docker Compose project name. Specify one with -p.");
  }
  let state = await discoverState();
  const ensured = await ensureProxyRunning(
    state.port,
    state.tls,
    resolveProxyDesiredState(state.lanMode)
  );
  if (ensured.started) {
    state = ensured.state;
    if (state.tls && !isCATrusted(state.dir)) await handleTrust();
  }
  const { dir, port: proxyPort, tls } = state;
  const { tlds, lanMode } = readCurrentProxyConfig(dir);
  await leaseRunningProxy(dir, proxyPort, tls);
  const store = new RouteStore(dir);
  const planOpts = {
    hostnamesFor: (name: string) => {
      const hostnames = buildHostnames(name, tlds);
      hostnames.forEach((hostname, index) => assertNotReservedHostname(hostname, tlds[index]!));
      return hostnames;
    },
    urlFor: (hostname: string) => formatUrl(hostname, proxyPort, tls),
    viteAllowedHosts: formatViteAllowedHosts(tlds),
  };
  const preliminary = planCompose(source, planOpts);
  const keyOf = (service: string, target: number): string => `${service}:${target}`;
  const keys = [...new Set(preliminary.routes.map((r) => keyOf(r.service, r.target)))];
  const reserved = new Set(
    store
      .loadRoutesRaw(true)
      .filter((route) => route.composeProject !== project)
      .map((route) => route.port)
  );
  for (const binding of preliminary.kept) {
    if (!binding.dropped && binding.published) reserved.add(Number(binding.published));
  }
  const ports = await reserveComposePorts(
    dir,
    project,
    keys,
    new Set(readComposeContainers(["-p", project])?.ports.values()),
    reserved
  );
  const plan = planCompose(source, {
    ...planOpts,
    portFor: (service, target) => ports.get(keyOf(service, target)),
  });

  console.error(colors.bold(`\nportless compose ${plan.project}\n`));
  for (const k of plan.kept) {
    const where = k.published ? `host port ${k.published}` : "an ephemeral port";
    const verb = k.dropped ? "drops" : "keeps";
    console.error(colors.gray(`  ${k.service}:${k.target} ${verb} ${where} (${k.reason})`));
  }
  if (plan.routes.length === 0) {
    console.error(colors.yellow("No published HTTP ports found. Nothing to route."));
  }

  const upArgs = buildUpArgs({
    globals,
    rest,
    project: plan.project,
    modelPath: "-",
    cwd: process.cwd(),
    composeFileEnv: process.env.COMPOSE_FILE,
    pathSeparator: process.env.COMPOSE_PATH_SEPARATOR,
  });
  const detached = isDetachedUp(rest);
  const ownerPid = detached ? 0 : process.pid;
  const registered = new Map<string, number>();
  // Conflicts are retried on every sync (the owner may exit) but reported once.
  const conflicts = new Set<string>();

  // Compose interpolates string values on input. Escape dollars in the
  // resolved model so an environment variable is never expanded twice.
  const input = JSON.stringify(plan.model, (_, value) =>
    typeof value === "string" ? value.replaceAll("$", () => "$$") : value
  );
  const sync = async (): Promise<boolean> => {
    const containers = readComposeContainers(["-p", project]);
    if (!containers) return false;
    const added: string[] = [];
    for (const route of plan.routes) {
      const port = routePort(route, containers);
      const primary = route.hostnames[0]!;
      if (port === undefined || registered.get(primary) === port) continue;
      if (port !== ports.get(keyOf(route.service, route.target))) {
        if (detached) {
          console.warn(
            colors.yellow(
              `Skipped ${primary}: Docker did not apply the planned loopback port. Recreate the service with portless compose up -d.`
            )
          );
          conflicts.add(primary);
        }
        continue;
      }
      try {
        await store.registerRoutes(route.hostnames, port, ownerPid, false, {
          composeProject: project,
        });
      } catch (err) {
        if (!(err instanceof RouteConflictError)) throw err;
        if (!conflicts.has(primary)) console.error(colors.red(err.message));
        conflicts.add(primary);
        continue;
      }
      conflicts.delete(primary);
      registered.set(primary, port);
      added.push(...route.hostnames);
      console.error(colors.accent(`  -> ${route.url}  (${route.service}:${route.target})`));
    }
    if (added.length) await reportHostsSyncHere(added, proxyPort, tls, lanMode);
    return true;
  };

  const { child, exited } = spawnDockerCompose(upArgs, input);
  if (detached) {
    const code = await exited;
    if (code !== 0) process.exit(code);
    if (!(await sync()))
      throw new Error("Cannot read running containers. Retry portless compose up -d.");
    process.exit(conflicts.size ? 1 : 0);
  }

  // Register foreground services as they start. Wait for in-flight work to
  // finish before dropping only routes still owned by this invocation.
  let pending: Promise<boolean | void> | undefined;
  const timer = setInterval(() => {
    if (pending) return;
    pending = sync()
      .catch((error: Error) => {
        console.warn(colors.yellow(error.message));
      })
      .finally(() => {
        pending = undefined;
      });
  }, 1000);
  process.on("SIGINT", () => child.kill("SIGINT"));
  process.on("SIGTERM", () => child.kill("SIGTERM"));
  const code = await exited;
  clearInterval(timer);
  await pending;
  for (const route of plan.routes) {
    for (const hostname of route.hostnames) store.removeRoute(hostname, process.pid);
  }
  process.exit(code);
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

let quiet = false;
let noStdin = false;
function progress(...values: unknown[]) {
  if (!quiet) console.log(...values);
}

/** Expand value flags only in the portless option region. Child argv is opaque. */
function normalizeOptions(raw: string[]) {
  // Docker owns the entire option region following compose.
  if (raw[0] === "compose") return { args: raw, optionEnd: 1, command: "compose" };
  const values = new Set([
    ...GLOBAL_COMPLETION_FLAGS.filter((flag) => flag.value).map((flag) => flag.name),
    "-p",
    "--wait",
    "--tail",
    "--tools",
    "--elicit",
    INTERNAL_LAN_IP_FLAG,
  ]);
  const args: string[] = [];
  let command: string | undefined;
  let named = false;
  let optionEnd = 0;
  let bgStart = false;
  for (let i = 0; i < raw.length; i++) {
    const token = raw[i]!;
    if (token === "--") {
      args.push(...raw.slice(i));
      break;
    }
    if (!token.startsWith("-")) {
      if (named || command === "run" || bgStart) {
        args.push(...raw.slice(i));
        break;
      }
      if (!command) {
        command = commandFor(raw.slice(i))?.name;
        named = command === undefined;
      } else if (command === "bg" && token === "start") bgStart = true;
      args.push(token);
    } else {
      const equals = token.indexOf("=");
      const flag = equals > 0 ? token.slice(0, equals) : token;
      if (!named && !command && flag === "--name") named = true;
      if (equals > 0) {
        if (!values.has(flag)) throw new Error(`Unknown flag or unexpected value for "${flag}".`);
        const value = token.slice(equals + 1);
        if (!value) throw new Error(`${flag} requires a value.`);
        args.push(flag, value);
      } else {
        args.push(token);
        if (
          values.has(flag) &&
          raw[i + 1] !== undefined &&
          !raw[i + 1]!.startsWith("-") &&
          (!(flag === "--wait" || flag === "--idle-exit") || /^\d+$/.test(raw[i + 1]!))
        )
          args.push(raw[++i]!);
      }
    }
    optionEnd = args.length;
  }
  return { args, command, optionEnd };
}

async function main() {
  if (process.stdin.isTTY) {
    process.on("exit", () => {
      try {
        process.stdin.setRawMode(false);
      } catch {
        // stdin may already be destroyed; non-fatal
      }
    });
  }

  const { args, optionEnd, command } = normalizeOptions(process.argv.slice(2));
  if (args[0] === "mcp") {
    await byName.get("mcp")!.dispatch(args);
    return;
  }

  // Block one-off npx / pnpm dlx downloads. Running "sudo npx" is unsafe
  // because it performs package resolution and downloads as root. When
  // portless is installed as a project dependency the env vars still fire,
  // so skip the block if we can find a local installation.
  const isNpx = process.env.npm_command === "exec" && !process.env.npm_lifecycle_event;
  const isPnpmDlx = !!process.env.PNPM_SCRIPT_SRC_DIR && !process.env.npm_lifecycle_event;
  if ((isNpx || isPnpmDlx) && !isLocallyInstalled()) {
    console.error(colors.red("Error: portless should not be run via npx or pnpm dlx."));
    console.error(colors.blue("Install globally or as a project dependency:"));
    console.error(colors.accent("  npm install -g @enk0ded/portless"));
    console.error(colors.accent("  npm install -D @enk0ded/portless"));
    process.exit(1);
  }

  let boundary = optionEnd;
  const stripGlobalFlag = (flag: string, hasValue: boolean): string | boolean | null => {
    const idx = args.indexOf(flag);
    if (idx < 0 || idx >= boundary) return null;
    const allowed =
      command === undefined ||
      command === "run" ||
      (command === "alias" && ["--path", "--h2c"].includes(flag)) ||
      (["get", "url", "tunnel"].includes(command) && flag === "--path") ||
      (command === "proxy" &&
        args.includes("start") &&
        ["--lan", "--ip", INTERNAL_LAN_IP_FLAG].includes(flag));
    // Background and service commands parse their own options.
    if (command === "bg" || command === "service") {
      if (idx > args.indexOf(command)) return null;
    }
    if (!allowed) throw new Error(`${flag} does not apply to ${command}.`);
    boundary -= hasValue ? 2 : 1;
    if (!hasValue) {
      args.splice(idx, 1);
      return true;
    }
    const value = args[idx + 1];
    if (!value || value.startsWith("-")) return false; // present but missing value
    args.splice(idx, 2);
    return value;
  };

  quiet = !!stripGlobalFlag("--quiet", false);
  noStdin = !!stripGlobalFlag("--no-stdin", false);

  if (stripGlobalFlag("--lan", false)) {
    process.env.PORTLESS_LAN = "1";
  }

  const ipResult = stripGlobalFlag("--ip", true);
  if (ipResult === false) {
    console.error(chalk.red("Error: --ip requires an IP address."));
    console.error(chalk.accent("  portless --lan --ip 192.168.1.42 run <command>"));
    process.exit(1);
  } else if (typeof ipResult === "string") {
    process.env.PORTLESS_LAN_IP = ipResult;
    process.env.PORTLESS_LAN = "1";
  }

  const autoIpResult = stripGlobalFlag(INTERNAL_LAN_IP_FLAG, true);
  if (autoIpResult === false) {
    console.error(chalk.red(`Error: ${INTERNAL_LAN_IP_FLAG} requires an IP address.`));
    process.exit(1);
  } else if (typeof autoIpResult === "string") {
    process.env[INTERNAL_LAN_IP_ENV] = autoIpResult;
    process.env.PORTLESS_LAN = "1";
  }

  if (stripGlobalFlag("--tailscale", false)) {
    process.env.PORTLESS_TAILSCALE = "1";
  }
  if (stripGlobalFlag("--tailscale-http", false)) {
    process.env.PORTLESS_TAILSCALE_HTTP = "1";
  }
  if (stripGlobalFlag("--tailscale-service", false)) {
    process.env.PORTLESS_TAILSCALE_SERVICE = "1";
  }
  if (stripGlobalFlag("--funnel", false)) {
    process.env.PORTLESS_FUNNEL = "1";
    process.env.PORTLESS_TAILSCALE = "1";
  }
  if (stripGlobalFlag("--ngrok", false)) {
    process.env.PORTLESS_NGROK = "1";
  }
  if (stripGlobalFlag("--netbird", false)) {
    process.env.PORTLESS_NETBIRD = "1";
  }
  if (stripGlobalFlag("--h2c", false)) {
    process.env.PORTLESS_H2C = "1";
  }
  if (stripGlobalFlag("--multiplex", false)) {
    process.env.PORTLESS_MULTIPLEX = "1";
  }
  const labelResult = stripGlobalFlag("--label", true);
  if (labelResult === false) {
    console.error(colors.red("Error: --label requires a value."));
    console.error(colors.accent("  portless myapp --label feature -- npm run dev"));
    process.exit(1);
  } else if (typeof labelResult === "string") {
    process.env.PORTLESS_LABEL = labelResult;
    process.env.PORTLESS_MULTIPLEX = "1";
  }
  const pathResult = stripGlobalFlag("--path", true);
  if (pathResult === false) {
    console.error(colors.red("Error: --path requires a path prefix."));
    console.error(colors.accent("  portless --path /api run <command>"));
    process.exit(1);
  } else if (typeof pathResult === "string") {
    process.env.PORTLESS_PATH = parsePathPrefix(pathResult, "--path");
  }
  if (stripGlobalFlag("--cloudflare", false)) process.env.PORTLESS_TUNNEL = "cloudflare";
  const tunnelResult = stripGlobalFlag("--tunnel", true);
  if (tunnelResult === false) {
    console.error(colors.red("Error: --tunnel requires a tunnel provider."));
    console.error(colors.accent("  portless --tunnel cloudflare run <command>"));
    process.exit(1);
  } else if (typeof tunnelResult === "string") {
    process.env.PORTLESS_TUNNEL = parseTunnelProvider(tunnelResult, "--tunnel");
  }
  const tunnelHostnameResult = stripGlobalFlag("--tunnel-hostname", true);
  if (tunnelHostnameResult === false) {
    console.error(colors.red("Error: --tunnel-hostname requires a hostname."));
    console.error(
      colors.accent("  portless --tunnel-hostname example.ngrok-free.dev run <command>")
    );
    process.exit(1);
  } else if (typeof tunnelHostnameResult === "string") {
    process.env.PORTLESS_TUNNEL_HOSTNAME = parseTunnelHostname(
      tunnelHostnameResult,
      "--tunnel-hostname"
    );
  }
  for (const [flag, envKey] of TAILSCALE_SERVICE_VALUE_FLAGS) {
    const value = stripGlobalFlag(flag, true);
    if (value === false) {
      console.error(colors.red(`Error: ${flag} requires a value.`));
      process.exit(1);
    }
    if (typeof value === "string") {
      process.env.PORTLESS_TAILSCALE_SERVICE = "1";
      process.env[envKey] = value;
    }
  }
  for (const [flag, envKey] of NETBIRD_VALUE_FLAGS) {
    const value = stripGlobalFlag(flag, true);
    if (value === false) {
      console.error(colors.red(`Error: ${flag} requires a value.`));
      process.exit(1);
    }
    if (typeof value === "string") {
      process.env.PORTLESS_NETBIRD = "1";
      process.env[envKey] = value;
    }
  }

  // --script flag: override the default "dev" script for zero-arg mode.
  const scriptResult = stripGlobalFlag("--script", true);
  if (scriptResult === false) {
    console.error(colors.red("Error: --script requires a script name."));
    console.error(colors.accent("  portless --script start"));
    process.exit(1);
  }
  const globalScript = typeof scriptResult === "string" ? scriptResult : undefined;

  // Leading --worktree-prefix / --no-worktree apply to whatever follows
  // (bare mode, run, get): `portless --no-worktree`.
  {
    const leading: WorktreeFlagState = {};
    let consumed = 0;
    for (;;) {
      const next = consumeWorktreeFlag(args, consumed, leading);
      if (next === null) break;
      consumed = next + 1;
    }
    if (consumed > 0) {
      const rest = args[consumed];
      const accepts =
        rest === undefined || rest === "--" || rest === "run" || rest === "get" || rest === "url";
      if (!accepts) {
        console.error(
          colors.red("Error: --worktree-prefix and --no-worktree apply to run, get, and bare mode.")
        );
        process.exit(1);
      }
      args.splice(0, consumed);
      globalWorktreeFlags = leading;
    }
  }

  if (globalScript && !command && args.length && args[0] !== "--")
    throw new Error("--script applies to bare mode or run without a child command.");

  // --name flag: treat the next arg as an explicit app name, bypassing
  // subcommand dispatch. Useful when the app name collides with a reserved
  // subcommand (run, compose, alias, tunnel, hosts, list, doctor, trust, clean, prune, proxy, bg, service, completion).
  if (args[0] === "--name") {
    args.shift();
    if (!args[0]) {
      console.error(colors.red("Error: --name requires an app name."));
      console.error(colors.accent("  portless --name <name> <command...>"));
      process.exit(1);
    }
    const skipPortless =
      process.env.PORTLESS === "0" ||
      process.env.PORTLESS === "false" ||
      process.env.PORTLESS === "skip";
    if (skipPortless) {
      const { commandArgs, childEnv } = parseAppArgs(args);
      if (commandArgs.length === 0) {
        console.error(colors.red("Error: No command provided."));
        process.exit(1);
      }
      spawnCommand(commandArgs, { noStdin, env: { ...process.env, ...childEnv } });
      return;
    }
    await handleNamedMode(args);
    return;
  }

  // `run` subcommand: strip it, rest is parsed as run-mode args
  const isRunCommand = args[0] === "run";
  if (isRunCommand) {
    args.shift();
  }

  const skipPortless =
    process.env.PORTLESS === "0" ||
    process.env.PORTLESS === "false" ||
    process.env.PORTLESS === "skip";
  if (
    skipPortless &&
    (isRunCommand ||
      args.length === 0 ||
      (args.length >= 2 &&
        args[0] !== "compose" &&
        args[0] !== "proxy" &&
        args[0] !== "clean" &&
        args[0] !== "doctor" &&
        args[0] !== "bg" &&
        args[0] !== "service" &&
        args[0] !== "tunnel"))
  ) {
    const parsed = isRunCommand ? parseRunArgs(args) : parseAppArgs(args);
    let commandArgs = parsed.commandArgs;
    if (commandArgs.length === 0 && (isRunCommand || args.length === 0)) {
      const appConfig = loadAppConfig();
      const scriptName = globalScript ?? appConfig?.config.script ?? "dev";
      const resolved = resolveScriptCommand(scriptName, process.cwd());
      if (resolved) commandArgs = resolved;
    }
    if (commandArgs.length === 0) {
      console.error(colors.red("Error: No command provided."));
      process.exit(1);
    }
    spawnCommand(commandArgs, { noStdin, env: { ...process.env, ...parsed.childEnv } });
    return;
  }

  // Global dispatch: help, version, trust, clean, prune, list, doctor, alias, compose, tunnel, hosts, proxy, bg, service, completion
  // When `run` is used, skip these so args like "list" or "--help" are treated
  // as child-command tokens, not portless subcommands.
  if (!isRunCommand) {
    if (args[0] === "--help" || args[0] === "-h") {
      printHelp();
      return;
    }
    if (args.length === 0 || args[0] === "--") {
      const extraArgs = args[0] === "--" ? args.slice(1) : [];
      const handled = await handleDefaultMode(globalScript, extraArgs);
      if (handled) return;
      printHelp();
      return;
    }
    if (args[0] === "--version" || args[0] === "-v") {
      printVersion();
      return;
    }
    const command = commandFor(args);
    if (command) {
      await command.dispatch(args, globalScript);
      return;
    }
  }

  // Run app (either `portless run <cmd>` or `portless <name> <cmd>`)
  if (isRunCommand) {
    await byName.get("run")!.dispatch(["run", ...args], globalScript);
  } else {
    await handleNamedMode(args);
  }
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  console.error(colors.red("Error:"), message);
  process.exit(1);
});
