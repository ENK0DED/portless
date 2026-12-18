import { routeProviders } from "./route-providers.js";
import { stopNgrok } from "./ngrok.js";
import { stopNetbird } from "./netbird.js";
import { unregisterTailscale } from "./tailscale.js";
import { stopTunnelPid } from "./tunnel.js";
import { isRouteOwnerAlive, type RouteMapping } from "./routes.js";
import type { TunnelAliasStore } from "./tunnel-aliases.js";

export interface CleanupRouteSharingActions {
  unregisterTailscale(route: RouteMapping): void;
  stopNgrok(route: RouteMapping): void;
  stopTunnelPid(pid: number | undefined): void;
  stopNetbird(route: RouteMapping): void;
  removeManagedAlias(externalHostname: string, routeOwnerPid?: number): void;
}

export interface CleanupRouteSharingOptions {
  stopTunnels?: boolean;
  /** Shared by a batch to avoid signaling one helper through multiple aliases. */
  stoppedPids?: Set<number>;
  tunnelAliasStore?: TunnelAliasStore;
  actions?: CleanupRouteSharingActions;
}

function defaultActions(
  stopped: ReadonlySet<number>,
  tunnelAliasStore?: TunnelAliasStore
): CleanupRouteSharingActions {
  return {
    unregisterTailscale,
    stopNgrok,
    stopTunnelPid,
    stopNetbird,
    removeManagedAlias(externalHostname, routeOwnerPid) {
      tunnelAliasStore?.removeManagedAlias(externalHostname, routeOwnerPid, stopped);
    },
  };
}

/** On partial failure, leave only outstanding work on the route for the next prune. */
export function cleanupRouteSharing(
  route: RouteMapping,
  options: CleanupRouteSharingOptions = {}
): void {
  const stopped = options.stoppedPids ?? new Set<number>();
  const actions = options.actions ?? defaultActions(stopped, options.tunnelAliasStore);
  const failures: unknown[] = [];
  function attempt(action: () => void): boolean {
    try {
      action();
      return true;
    } catch (error) {
      failures.push(error);
      return false;
    }
  }

  const removedTailscale =
    (route.tailscaleHttpsPort || route.tailscaleServiceName) &&
    attempt(() => actions.unregisterTailscale(route));
  let removedAlias = false;
  for (const { source, pid, externalHostname } of routeProviders(route)) {
    const managed = source === "tunnel" || source === "cloudflare";
    if (managed && options.stopTunnels === false) continue;
    if (pid && !stopped.has(pid)) {
      const success = attempt(() => {
        if (source === "ngrok") actions.stopNgrok(route);
        else if (source === "netbird") actions.stopNetbird(route);
        else actions.stopTunnelPid(pid);
      });
      if (!success) continue;
      stopped.add(pid);
    }
    if (externalHostname)
      removedAlias = attempt(() => actions.removeManagedAlias(externalHostname, route.pid));
  }
  if (!failures.length) return;

  // Never send a second signal to an old PID or remove a newly reassigned share on retry.
  if (removedTailscale) {
    delete route.tailscaleUrl;
    delete route.tailscaleHttpsPort;
    delete route.tailscaleFunnel;
    delete route.tailscaleHttp;
    delete route.tailscaleServiceName;
    delete route.tailscaleServiceUrl;
    delete route.tailscaleServicePending;
  }
  for (const provider of ["ngrok", "cloudflare", "tunnel", "netbird"] as const) {
    const pid = route[`${provider}Pid`];
    if (!pid || !stopped.has(pid)) continue;
    delete route[`${provider}Pid`];
    delete route[`${provider}Url`];
    if (provider === "tunnel") delete route.tunnelProvider;
  }
  if (removedAlias) delete route.tunnelExternalHostname;
  if (failures.length === 1) throw failures[0];
  throw new AggregateError(failures, failures.map(String).join(". "));
}

function routeDeathKey(route: RouteMapping): string {
  return `${route.hostname}\0${route.pathPrefix ?? ""}\0${route.label ?? ""}\0${route.pid}\0${route.port}`;
}

/**
 * Stops a route's sharing once when its owner dies without cleaning up (a
 * SIGKILL): the tunnel, Tailscale serve and NetBird helpers it started would
 * otherwise keep the route public until the next sweep. It only signals
 * sharing helpers, never the dev server, and each death is handled once, so a
 * helper pid that the OS has since reused is not signaled again.
 */
export class DeadOwnerSharingStopper {
  // Null means complete. For partial stops, remember just the cleared fields
  // until the locked sweep can persist the remaining work.
  private readonly handled = new Map<string, Partial<RouteMapping> | null>();

  constructor(
    private readonly cleanup: (route: RouteMapping) => void,
    private readonly isOwnerAlive: (route: Pick<RouteMapping, "pid">) => boolean = isRouteOwnerAlive
  ) {}

  /** Stop sharing for every route whose owner is dead and not handled yet. */
  stopForDeadOwners(routes: readonly RouteMapping[]): RouteMapping[] {
    const stopped: RouteMapping[] = [];
    for (const route of routes) {
      if (this.isOwnerAlive(route)) continue;
      const key = routeDeathKey(route);
      if (this.handled.has(key)) continue;
      const pending = { ...route };
      try {
        this.cleanup(pending);
        this.handled.set(key, null);
      } catch {
        const cleared: Partial<RouteMapping> = { ...route };
        for (const field of Object.keys(pending)) delete cleared[field as keyof RouteMapping];
        if (Object.keys(cleared).length) this.handled.set(key, cleared);
        continue;
      }
      stopped.push(route);
    }
    return stopped;
  }

  /**
   * Apply completed stops before the sweep retries a partially handled death.
   * Return true to skip cleanup entirely if all providers were handled.
   */
  consume(route: RouteMapping): boolean {
    const key = routeDeathKey(route);
    const cleared = this.handled.get(key);
    this.handled.delete(key);
    if (cleared) {
      for (const field of Object.keys(cleared) as (keyof RouteMapping)[]) {
        if (route[field] === cleared[field]) delete route[field];
      }
    }
    return cleared === null;
  }
}
