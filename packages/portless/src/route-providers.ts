import type { RouteMapping } from "./routes.js";
import type { TunnelProviderName } from "./types.js";

export interface RouteProvider {
  provider: TunnelProviderName | "netbird" | "tunnel";
  /** Which persisted fields describe this helper, independent of its public name. */
  source: TunnelProviderName | "netbird" | "tunnel";
  url?: string;
  pid?: number;
  externalHostname?: string;
}

/**
 * Read both the provider-neutral tunnel fields and older provider-specific ones.
 * Do not turn a URL into a managed alias or infer a process owner from a URL.
 * Multiple providers can share a route, and their helper PIDs can be distinct.
 */
export function routeProviders(route: Partial<RouteMapping>): RouteProvider[] {
  const providers: RouteProvider[] = [];
  function add(
    source: RouteProvider["source"],
    url?: string,
    pid?: number,
    externalHostname?: string
  ): void {
    if (typeof url !== "string" || !url) url = undefined;
    if (pid === undefined || !Number.isInteger(pid) || pid <= 1 || pid > 0x7fffffff)
      pid = undefined;
    if (typeof externalHostname !== "string" || !externalHostname) externalHostname = undefined;
    if (!url && !pid && !externalHostname) return;
    const provider = source === "tunnel" ? (route.tunnelProvider ?? "tunnel") : source;
    const match = providers.find((entry) =>
      entry.pid && pid ? entry.pid === pid : url && entry.url === url
    );
    if (match) {
      match.url ??= url;
      if (!match.pid && pid) {
        match.pid = pid;
        match.source = source;
      }
      if (match.provider === "tunnel") match.provider = provider;
      return;
    }
    providers.push({ source, provider, url, pid, externalHostname });
  }
  add("tunnel", route.tunnelUrl, route.tunnelPid, route.tunnelExternalHostname);
  add("ngrok", route.ngrokUrl, route.ngrokPid);
  add("cloudflare", route.cloudflareUrl, route.cloudflarePid);
  add("netbird", route.netbirdUrl, route.netbirdPid);
  return providers;
}
