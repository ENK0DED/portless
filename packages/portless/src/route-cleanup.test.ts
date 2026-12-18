import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { DeadOwnerSharingStopper, cleanupRouteSharing } from "./route-cleanup.js";
import { RouteStore, type RouteMapping } from "./routes.js";

function route(overrides: Partial<RouteMapping> = {}): RouteMapping {
  return {
    hostname: "web.localhost",
    port: 4100,
    pid: 12345,
    ...overrides,
  };
}

describe("cleanupRouteSharing", () => {
  it("cleans sharing metadata for one exact route", () => {
    const actions = {
      unregisterTailscale: vi.fn(),
      stopNgrok: vi.fn(),
      stopTunnelPid: vi.fn(),
      stopNetbird: vi.fn(),
      removeManagedAlias: vi.fn(),
    };
    const target = route({
      tailscaleHttpsPort: 8443,
      ngrokPid: 23456,
      tunnelPid: 34567,
      tunnelExternalHostname: "public.example.com",
      netbirdPid: 45678,
    });

    cleanupRouteSharing(target, { actions });

    expect(actions.unregisterTailscale).toHaveBeenCalledWith(target);
    expect(actions.stopNgrok).toHaveBeenCalledWith(target);
    expect(actions.stopTunnelPid).toHaveBeenCalledWith(34567);
    expect(actions.stopNetbird).toHaveBeenCalledWith(target);
    expect(actions.removeManagedAlias).toHaveBeenCalledWith("public.example.com", 12345);
  });

  it("cleans shared process IDs once across all records while retaining exact alias ownership", () => {
    const actions = {
      unregisterTailscale: vi.fn(),
      stopNgrok: vi.fn(),
      stopTunnelPid: vi.fn(),
      stopNetbird: vi.fn(),
      removeManagedAlias: vi.fn(),
    };
    const stoppedPids = new Set<number>();
    const first = route({
      tunnelPid: 243,
      ngrokPid: 243,
      netbirdPid: 243,
      tunnelExternalHostname: "a.example",
    });
    const second = route({
      ngrokPid: 243,
      cloudflarePid: 244,
      tunnelExternalHostname: "b.example",
    });
    cleanupRouteSharing(first, { actions, stoppedPids });
    cleanupRouteSharing(second, { actions, stoppedPids });
    expect(actions.stopTunnelPid.mock.calls).toEqual([[243], [244]]);
    expect(actions.stopNgrok).not.toHaveBeenCalled();
    expect(actions.stopNetbird).not.toHaveBeenCalled();
    expect(actions.removeManagedAlias.mock.calls).toEqual([
      ["a.example", first.pid],
      ["b.example", second.pid],
    ]);
    expect(stoppedPids).toEqual(new Set([243, 244]));
  });

  it("retains a failed helper for a retry without signaling helpers that already stopped", () => {
    const actions = {
      unregisterTailscale: vi.fn(),
      stopNgrok: vi.fn(),
      stopTunnelPid: vi.fn(),
      stopNetbird: vi.fn().mockImplementationOnce(() => {
        throw new Error("permission denied");
      }),
      removeManagedAlias: vi.fn(),
    };
    const stoppedPids = new Set<number>();
    const target = route({ ngrokPid: 789, netbirdPid: 790 });
    expect(() => cleanupRouteSharing(target, { actions, stoppedPids })).toThrow(
      "permission denied"
    );
    expect(stoppedPids).toEqual(new Set([789]));
    cleanupRouteSharing(target, { actions, stoppedPids });
    expect(actions.stopNgrok).toHaveBeenCalledOnce();
    expect(actions.stopNetbird).toHaveBeenCalledTimes(2);
  });

  it("tries independent providers after an error and keeps the failed tunnel's alias", () => {
    const actions = {
      unregisterTailscale: vi.fn(() => {
        throw new Error("Tailscale unavailable");
      }),
      stopTunnelPid: vi.fn(() => {
        throw new Error("tunnel denied");
      }),
      stopNetbird: vi.fn(),
      stopNgrok: vi.fn(),
      removeManagedAlias: vi.fn(),
    };
    const target = route({
      tailscaleHttpsPort: 443,
      ngrokPid: 902,
      netbirdPid: 903,
      tunnelPid: 904,
      tunnelExternalHostname: "blocked.example",
    });
    expect(() => cleanupRouteSharing(target, { actions })).toThrow(
      /Tailscale unavailable.*tunnel denied/
    );
    expect(actions.stopNgrok).toHaveBeenCalledOnce();
    expect(actions.stopNetbird).toHaveBeenCalledOnce();
    expect(actions.removeManagedAlias).not.toHaveBeenCalled();
    expect(target).toEqual(
      route({
        tailscaleHttpsPort: 443,
        tunnelPid: 904,
        tunnelExternalHostname: "blocked.example",
      })
    );
  });

  it("persists only remaining cleanup even on an already retired route", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "portless-share-retry-"));
    try {
      const store = new RouteStore(dir);
      const target = route({
        retired: true,
        tailscaleHttpsPort: 443,
        tailscaleFunnel: true,
        tunnelPid: 915,
        tunnelProvider: "ngrok",
        tunnelUrl: "https://public.example",
        tunnelExternalHostname: "public.example",
        ngrokPid: 915,
        netbirdPid: 916,
      });
      fs.writeFileSync(store.getRoutesPath(), JSON.stringify([target]), { mode: 0o600 });
      const actions = {
        unregisterTailscale: vi.fn().mockImplementationOnce(() => {
          throw new Error("offline");
        }),
        stopTunnelPid: vi.fn(),
        stopNetbird: vi.fn().mockImplementation(() => {
          throw new Error("blocked");
        }),
        stopNgrok: vi.fn(),
        removeManagedAlias: vi.fn(),
      };
      const prune = () =>
        store.pruneStaleRoutes({
          cleanupSharing(pending) {
            cleanupRouteSharing(pending, { actions });
            return true;
          },
        });

      expect(prune()).toEqual([]);
      expect(store.loadRoutesRaw()).toEqual([
        route({
          retired: true,
          tailscaleHttpsPort: 443,
          tailscaleFunnel: true,
          netbirdPid: 916,
        }),
      ]);
      expect(prune()).toEqual([]);
      expect(store.loadRoutesRaw()).toEqual([route({ retired: true, netbirdPid: 916 })]);
      actions.stopNetbird.mockReset();
      expect(prune()).toHaveLength(1);
      expect(store.loadRoutesRaw()).toEqual([]);
      expect(actions.stopNetbird).toHaveBeenCalledOnce();
      expect(actions.unregisterTailscale).toHaveBeenCalledTimes(2);
      expect(actions.stopTunnelPid).toHaveBeenCalledOnce();
      expect(actions.stopNgrok).not.toHaveBeenCalled();
      expect(actions.removeManagedAlias).toHaveBeenCalledOnce();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("passes the plain-HTTP flag through to Tailscale cleanup", () => {
    const actions = {
      unregisterTailscale: vi.fn(),
      stopNgrok: vi.fn(),
      stopTunnelPid: vi.fn(),
      stopNetbird: vi.fn(),
      removeManagedAlias: vi.fn(),
    };
    const target = route({ tailscaleHttpsPort: 80, tailscaleHttp: true });

    cleanupRouteSharing(target, { actions });

    expect(actions.unregisterTailscale).toHaveBeenCalledWith(
      expect.objectContaining({ tailscaleHttpsPort: 80, tailscaleHttp: true })
    );
  });

  it("does not stop managed tunnel processes when stopTunnels is false", () => {
    const actions = {
      unregisterTailscale: vi.fn(),
      stopNgrok: vi.fn(),
      stopTunnelPid: vi.fn(),
      stopNetbird: vi.fn(),
      removeManagedAlias: vi.fn(),
    };

    cleanupRouteSharing(route({ tunnelPid: 34567 }), { actions, stopTunnels: false });

    expect(actions.stopTunnelPid).not.toHaveBeenCalled();
  });

  it("does nothing for routes without sharing metadata", () => {
    const actions = {
      unregisterTailscale: vi.fn(),
      stopNgrok: vi.fn(),
      stopTunnelPid: vi.fn(),
      stopNetbird: vi.fn(),
      removeManagedAlias: vi.fn(),
    };

    cleanupRouteSharing(route(), { actions });

    expect(actions.unregisterTailscale).not.toHaveBeenCalled();
    expect(actions.stopNgrok).not.toHaveBeenCalled();
    expect(actions.stopTunnelPid).not.toHaveBeenCalled();
    expect(actions.stopNetbird).not.toHaveBeenCalled();
    expect(actions.removeManagedAlias).not.toHaveBeenCalled();
  });
});

describe("DeadOwnerSharingStopper", () => {
  const alive = new Set<number>();
  const isOwnerAlive = (r: { pid: number }) => r.pid === 0 || alive.has(r.pid);

  it("stops sharing once for a route whose owner died, and not for live owners", () => {
    alive.clear();
    alive.add(2);
    const cleanup = vi.fn();
    const stopper = new DeadOwnerSharingStopper(cleanup, isOwnerAlive);
    const dead = route({ hostname: "dead.localhost", pid: 1, tunnelPid: 99 });
    const live = route({ hostname: "live.localhost", pid: 2, tunnelPid: 98 });
    const unowned = route({ hostname: "static.localhost", pid: 0 });

    expect(stopper.stopForDeadOwners([dead, live, unowned])).toEqual([dead]);
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(cleanup).toHaveBeenCalledWith(dead);

    // The same death is not handled again on later checks.
    expect(stopper.stopForDeadOwners([dead, live, unowned])).toEqual([]);
    expect(cleanup).toHaveBeenCalledTimes(1);
  });

  it("lets the sweep skip a death it already handled, once", () => {
    alive.clear();
    const cleanup = vi.fn();
    const stopper = new DeadOwnerSharingStopper(cleanup, isOwnerAlive);
    const dead = route({ pid: 1, tunnelPid: 99 });
    stopper.stopForDeadOwners([dead]);
    expect(stopper.consume(dead)).toBe(true);
    expect(stopper.consume(dead)).toBe(false);
    expect(stopper.consume(route({ hostname: "other.localhost", pid: 1 }))).toBe(false);
  });

  it("passes completed stops to the sweep after a partial dead-owner cleanup", () => {
    const actions = {
      unregisterTailscale: vi.fn().mockImplementationOnce(() => {
        throw new Error("offline");
      }),
      stopTunnelPid: vi.fn(),
      stopNetbird: vi.fn(),
      stopNgrok: vi.fn(),
      removeManagedAlias: vi.fn(),
    };
    const cleanup = (pending: RouteMapping) => cleanupRouteSharing(pending, { actions });
    const stopper = new DeadOwnerSharingStopper(cleanup, () => false);
    const cached = route({ tailscaleHttpsPort: 443, ngrokPid: 1234 });
    expect(stopper.stopForDeadOwners([cached])).toEqual([]);
    expect(cached.ngrokPid).toBe(1234);

    const swept = { ...cached };
    expect(stopper.consume(swept)).toBe(false);
    expect(swept).toEqual(route({ tailscaleHttpsPort: 443 }));
    cleanup(swept);
    expect(actions.unregisterTailscale).toHaveBeenCalledTimes(2);
    expect(actions.stopNgrok).toHaveBeenCalledOnce();
  });

  it("keeps going when one cleanup throws", () => {
    alive.clear();
    const cleanup = vi
      .fn()
      .mockImplementationOnce(() => {
        throw new Error("boom");
      })
      .mockImplementation(() => undefined);
    const stopper = new DeadOwnerSharingStopper(cleanup, isOwnerAlive);
    const a = route({ hostname: "a.localhost", pid: 1 });
    const b = route({ hostname: "b.localhost", pid: 3 });
    expect(stopper.stopForDeadOwners([a, b])).toEqual([b]);
    expect(stopper.consume(a)).toBe(false);
    expect(cleanup).toHaveBeenCalledTimes(2);
  });

  it("treats a live process owned by another user (EPERM) as alive by default", () => {
    const kill = vi.spyOn(process, "kill").mockImplementation(() => {
      throw Object.assign(new Error("EPERM"), { code: "EPERM" });
    });
    try {
      const cleanup = vi.fn();
      const stopper = new DeadOwnerSharingStopper(cleanup);
      expect(stopper.stopForDeadOwners([route({ pid: 4242 })])).toEqual([]);
      expect(cleanup).not.toHaveBeenCalled();
      kill.mockImplementation(() => {
        throw Object.assign(new Error("ESRCH"), { code: "ESRCH" });
      });
      expect(stopper.stopForDeadOwners([route({ pid: 4242 })])).toHaveLength(1);
      expect(cleanup).toHaveBeenCalledTimes(1);
    } finally {
      kill.mockRestore();
    }
  });
});
