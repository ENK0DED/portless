import { describe, expect, it } from "vitest";
import { routeProviders } from "./route-providers.js";

describe("routeProviders", () => {
  it("reads legacy and managed providers without inventing aliases or replacing fields", () => {
    const route = Object.freeze({
      ngrokUrl: "https://ngrok.example",
      ngrokPid: 121,
      cloudflareUrl: "https://cloud.example",
      cloudflarePid: 122,
      netbirdUrl: "https://peer.example",
      netbirdPid: 123,
    });
    expect(routeProviders(route)).toEqual([
      { provider: "ngrok", source: "ngrok", url: route.ngrokUrl, pid: 121 },
      { provider: "cloudflare", source: "cloudflare", url: route.cloudflareUrl, pid: 122 },
      { provider: "netbird", source: "netbird", url: route.netbirdUrl, pid: 123 },
    ]);
  });

  it("prefers the managed URL and explicit alias for a duplicate helper", () => {
    const providers = routeProviders({
      ngrokUrl: "https://old.example",
      ngrokPid: 234,
      tunnelUrl: "https://new.example",
      tunnelPid: 234,
      tunnelExternalHostname: "new.example",
    });
    expect(providers).toEqual([
      {
        provider: "ngrok",
        source: "tunnel",
        url: "https://new.example",
        pid: 234,
        externalHostname: "new.example",
      },
    ]);
  });

  it("merges partial legacy fields while keeping independently owned helpers separate", () => {
    const url = "https://shared.example";
    expect(routeProviders({ tunnelUrl: url, ngrokUrl: url, ngrokPid: 100 })).toMatchObject([
      { provider: "ngrok", url, pid: 100 },
    ]);
    expect(
      routeProviders({ tunnelUrl: url, ngrokUrl: url, ngrokPid: 100, tunnelPid: 101 })
    ).toHaveLength(2);
  });

  it("ignores invalid helper PIDs and does not infer a process from a URL", () => {
    expect(
      routeProviders({ cloudflarePid: -5, netbirdPid: 1, tunnelPid: 1.2, ngrokPid: 0x80000000 })
    ).toEqual([]);
    expect(routeProviders({ ngrokUrl: "https://app.example" })[0].pid).toBeUndefined();
  });
});
