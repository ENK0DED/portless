import { describe, it, expect } from "vitest";
import {
  buildTailscaleServiceName,
  ensureTailscaleReady,
  findAvailableServePort,
  formatTailscaleUrl,
  getUsedServePorts,
  registerService,
  registerFunnel,
  registerServe,
  unregisterService,
  unregisterFunnel,
  unregisterServe,
  unregisterTailscale,
  type TailscaleCommandRunner,
} from "./tailscale.js";

interface MockResult {
  status?: number | null;
  stdout?: string;
  stderr?: string;
  error?: Error;
}

function createRunner(
  results: Record<string, MockResult>,
  calls: string[][] = []
): TailscaleCommandRunner {
  return (args: string[]) => {
    calls.push(args);
    const key = args.join(" ");
    const result = results[key];
    if (!result) {
      throw new Error(`Unexpected tailscale call: ${key}`);
    }
    return {
      status: result.status ?? 0,
      stdout: result.stdout ?? "",
      stderr: result.stderr ?? "",
      ...(result.error ? { error: result.error } : {}),
    };
  };
}

describe("tailscale", () => {
  // -----------------------------------------------------------------------
  // ensureTailscaleReady
  // -----------------------------------------------------------------------

  describe("ensureTailscaleReady", () => {
    it("resolves base URL from Self.DNSName", () => {
      const runner = createRunner({
        version: { status: 0 },
        "status --json": {
          status: 0,
          stdout: JSON.stringify({
            Self: { DNSName: "devbox.example.ts.net." },
          }),
        },
      });
      const ready = ensureTailscaleReady({ runner });
      expect(ready.dnsName).toBe("devbox.example.ts.net");
      expect(ready.baseUrl).toBe("https://devbox.example.ts.net");
      expect(ready.tailnetDnsSuffix).toBe("example.ts.net");
    });

    it("falls back to HostName and MagicDNSSuffix", () => {
      const runner = createRunner({
        version: { status: 0 },
        "status --json": {
          status: 0,
          stdout: JSON.stringify({
            Self: { HostName: "devbox" },
            CurrentTailnet: { MagicDNSSuffix: "example.ts.net." },
          }),
        },
      });
      const ready = ensureTailscaleReady({ runner });
      expect(ready.dnsName).toBe("devbox.example.ts.net");
      expect(ready.tailnetDnsSuffix).toBe("example.ts.net");
    });

    it("throws when Funnel is required but not enabled on the tailnet", () => {
      const runner = createRunner({
        version: { status: 0 },
        "status --json": {
          status: 0,
          stdout: JSON.stringify({
            Self: {
              ID: "nMNPgMjBts11CNTRL",
              DNSName: "devbox.example.ts.net.",
              Capabilities: ["https"],
            },
          }),
        },
      });
      expect(() => ensureTailscaleReady({ runner, requireFunnel: true })).toThrow(
        "https://login.tailscale.com/f/funnel?node=nMNPgMjBts11CNTRL"
      );
    });

    it("validates node DNS before checking required capabilities", () => {
      const runner = createRunner({
        version: { status: 0 },
        "status --json": {
          status: 0,
          stdout: JSON.stringify({
            Self: {},
          }),
        },
      });
      expect(() =>
        ensureTailscaleReady({ runner, requireFunnel: true, requireHttps: true })
      ).toThrow("Could not determine Tailscale node DNS name");
    });

    it("throws when HTTPS is required but not enabled on the tailnet", () => {
      const runner = createRunner({
        version: { status: 0 },
        "status --json": {
          status: 0,
          stdout: JSON.stringify({
            Self: {
              DNSName: "devbox.example.ts.net.",
              Capabilities: ["funnel"],
            },
          }),
        },
      });
      expect(() => ensureTailscaleReady({ runner, requireHttps: true })).toThrow(
        "Tailscale HTTPS is not enabled on your tailnet"
      );
    });

    it("allows HTTPS when the node has an HTTPS capability", () => {
      const runner = createRunner({
        version: { status: 0 },
        "status --json": {
          status: 0,
          stdout: JSON.stringify({
            Self: {
              DNSName: "devbox.example.ts.net.",
              CapMap: {
                https: null,
              },
            },
          }),
        },
      });
      const ready = ensureTailscaleReady({ runner, requireHttps: true });
      expect(ready.baseUrl).toBe("https://devbox.example.ts.net");
    });

    it("allows Funnel when the node has a Funnel capability", () => {
      const runner = createRunner({
        version: { status: 0 },
        "status --json": {
          status: 0,
          stdout: JSON.stringify({
            Self: {
              DNSName: "devbox.example.ts.net.",
              Capabilities: ["https", "https://tailscale.com/cap/funnel"],
            },
          }),
        },
      });
      const ready = ensureTailscaleReady({ runner, requireFunnel: true });
      expect(ready.baseUrl).toBe("https://devbox.example.ts.net");
    });

    it("fails fast when MagicDNS is disabled, pointing at --tailscale-http", () => {
      const runner = createRunner({
        version: { status: 0 },
        "status --json": {
          status: 0,
          stdout: JSON.stringify({
            Self: { DNSName: "devbox.example.ts.net.", Capabilities: ["https"] },
            CurrentTailnet: { MagicDNSEnabled: false },
          }),
        },
      });
      expect(() => ensureTailscaleReady({ requireHttps: true, runner })).toThrow(
        /MagicDNS is disabled.*--tailscale-http/
      );
    });

    it("does not suggest --tailscale-http for Funnel or Service when MagicDNS is disabled", () => {
      const runner = createRunner({
        version: { status: 0 },
        "status --json": {
          status: 0,
          stdout: JSON.stringify({
            Self: { DNSName: "devbox.example.ts.net." },
            CurrentTailnet: { MagicDNSEnabled: false },
          }),
        },
      });
      expect(() => ensureTailscaleReady({ requireFunnel: true, runner })).toThrow(
        /MagicDNS is disabled.*Enable MagicDNS/
      );
      expect(() => ensureTailscaleReady({ requireService: true, runner })).toThrow(
        /MagicDNS is disabled.*Enable MagicDNS/
      );
      try {
        ensureTailscaleReady({ requireFunnel: true, runner });
      } catch (err) {
        expect((err as Error).message).not.toContain("--tailscale-http");
      }
    });

    it("ignores an absent MagicDNSEnabled field from an older tailscaled", () => {
      const runner = createRunner({
        version: { status: 0 },
        "status --json": {
          status: 0,
          stdout: JSON.stringify({
            Self: { DNSName: "devbox.example.ts.net." },
            CurrentTailnet: { MagicDNSSuffix: "example.ts.net" },
          }),
        },
      });
      expect(ensureTailscaleReady({ runner }).baseUrl).toBe("https://devbox.example.ts.net");
    });

    it("plain HTTP uses the tailnet IP when MagicDNS is disabled", () => {
      const runner = createRunner({
        version: { status: 0 },
        "status --json": {
          status: 0,
          stdout: JSON.stringify({
            Self: {
              DNSName: "devbox.example.ts.net.",
              TailscaleIPs: ["fd7a:115c:a1e0::1", "100.101.102.103"],
            },
            CurrentTailnet: { MagicDNSEnabled: false },
          }),
        },
      });
      const ready = ensureTailscaleReady({ scheme: "http", runner });
      expect(ready.host).toBe("100.101.102.103");
      expect(ready.baseUrl).toBe("http://100.101.102.103");
      expect(ready.dnsName).toBeUndefined();
    });

    it("plain HTTP brackets an IPv6-only tailnet address", () => {
      const runner = createRunner({
        version: { status: 0 },
        "status --json": {
          status: 0,
          stdout: JSON.stringify({ Self: { TailscaleIPs: ["fd7a:115c:a1e0::1"] } }),
        },
      });
      expect(ensureTailscaleReady({ scheme: "http", runner }).baseUrl).toBe(
        "http://[fd7a:115c:a1e0::1]"
      );
    });

    it("plain HTTP uses the MagicDNS name when the tailnet has MagicDNS", () => {
      const runner = createRunner({
        version: { status: 0 },
        "status --json": {
          status: 0,
          stdout: JSON.stringify({
            Self: { DNSName: "devbox.example.ts.net.", TailscaleIPs: ["100.101.102.103"] },
            CurrentTailnet: { MagicDNSEnabled: true },
          }),
        },
      });
      const ready = ensureTailscaleReady({ scheme: "http", runner });
      expect(ready.baseUrl).toBe("http://devbox.example.ts.net");
      expect(ready.host).toBe("devbox.example.ts.net");
    });

    it("plain HTTP needs neither HTTPS capability nor MagicDNS", () => {
      const runner = createRunner({
        version: { status: 0 },
        "status --json": {
          status: 0,
          stdout: JSON.stringify({ Self: { TailscaleIPs: ["100.64.0.5"] } }),
        },
      });
      expect(() =>
        ensureTailscaleReady({ scheme: "http", requireHttps: false, runner })
      ).not.toThrow();
    });

    it("plain HTTP fails when the node has no tailnet address", () => {
      const runner = createRunner({
        version: { status: 0 },
        "status --json": { status: 0, stdout: JSON.stringify({ Self: {} }) },
      });
      expect(() => ensureTailscaleReady({ scheme: "http", runner })).toThrow(
        "Could not determine this node's Tailscale IP"
      );
    });

    it("throws when tailscale CLI is missing", () => {
      const enoent = Object.assign(new Error("spawn tailscale ENOENT"), {
        code: "ENOENT",
      });
      const runner = createRunner({
        version: { status: null, error: enoent },
      });
      expect(() => ensureTailscaleReady({ runner })).toThrow("Tailscale CLI not found");
    });

    it("throws when tailscale is not connected", () => {
      const runner = createRunner({
        version: { status: 0 },
        "status --json": {
          status: 0,
          stdout: JSON.stringify({ Self: {} }),
        },
      });
      expect(() => ensureTailscaleReady({ runner })).toThrow("Could not determine");
    });

    it("throws on version check failure", () => {
      const runner = createRunner({
        version: { status: 1, stderr: "not found" },
      });
      expect(() => ensureTailscaleReady({ runner })).toThrow("Failed to check tailscale version");
    });

    it("throws on invalid status JSON", () => {
      const runner = createRunner({
        version: { status: 0 },
        "status --json": {
          status: 0,
          stdout: "not json",
        },
      });
      expect(() => ensureTailscaleReady({ runner })).toThrow("Failed to parse");
    });
  });

  // -----------------------------------------------------------------------
  // getUsedServePorts
  // -----------------------------------------------------------------------

  describe("getUsedServePorts", () => {
    it("parses Web ports from serve status JSON", () => {
      const runner = createRunner({
        "serve status --json": {
          status: 0,
          stdout: JSON.stringify({
            Web: {
              "devbox.example.ts.net:443": { Handlers: {} },
              "devbox.example.ts.net:8443": { Handlers: {} },
            },
          }),
        },
      });
      const ports = getUsedServePorts(runner);
      expect(ports).toEqual(new Set([443, 8443]));
    });

    it("parses TCP ports", () => {
      const runner = createRunner({
        "serve status --json": {
          status: 0,
          stdout: JSON.stringify({
            TCP: { "22": { HTTPS: true }, "443": {} },
          }),
        },
      });
      const ports = getUsedServePorts(runner);
      expect(ports).toEqual(new Set([22, 443]));
    });

    it("includes ports held by foreground serve or funnel sessions", () => {
      const runner = createRunner({
        "serve status --json": {
          status: 0,
          stdout: JSON.stringify({
            TCP: { "8443": { HTTPS: true } },
            Web: { "devbox.example.ts.net:8443": { Handlers: {} } },
            Foreground: {
              df16b397a48601e8: {
                TCP: { "443": { HTTPS: true } },
                Web: { "devbox.example.ts.net:443": { Handlers: {} } },
                AllowFunnel: { "devbox.example.ts.net:443": true },
              },
            },
          }),
        },
      });
      const ports = getUsedServePorts(runner);
      expect(ports).toEqual(new Set([443, 8443]));
    });

    it("returns empty set on command failure", () => {
      const runner = createRunner({
        "serve status --json": { status: 1, stderr: "error" },
      });
      const ports = getUsedServePorts(runner);
      expect(ports).toEqual(new Set());
    });

    it("returns empty set on invalid JSON", () => {
      const runner = createRunner({
        "serve status --json": { status: 0, stdout: "not json" },
      });
      const ports = getUsedServePorts(runner);
      expect(ports).toEqual(new Set());
    });

    it("returns empty set on empty config", () => {
      const runner = createRunner({
        "serve status --json": { status: 0, stdout: "{}" },
      });
      const ports = getUsedServePorts(runner);
      expect(ports).toEqual(new Set());
    });
  });

  // -----------------------------------------------------------------------
  // findAvailableServePort
  // -----------------------------------------------------------------------

  describe("findAvailableServePort", () => {
    it("returns 443 when nothing is in use", () => {
      expect(findAvailableServePort(new Set())).toBe(443);
    });

    it("returns 8443 when 443 is taken", () => {
      expect(findAvailableServePort(new Set([443]))).toBe(8443);
    });

    it("skips to 8444 when 443 and 8443 are taken", () => {
      expect(findAvailableServePort(new Set([443, 8443]))).toBe(8444);
    });

    it("goes beyond preferred list when all are taken", () => {
      const all = new Set([443, 8443, 8444, 8445, 8446, 8447, 8448, 8449, 8450]);
      expect(findAvailableServePort(all)).toBe(8451);
    });

    it("plain HTTP starts at port 80, then 8080", () => {
      expect(findAvailableServePort(new Set(), "serve", "http")).toBe(80);
      expect(findAvailableServePort(new Set([80]), "serve", "http")).toBe(8080);
      expect(findAvailableServePort(new Set([80, 8080]), "serve", "http")).toBe(8081);
    });

    it("plain HTTP extends past its preferred list", () => {
      const used = new Set([80, 8080, 8081, 8082, 8083, 8084, 8085, 8086, 8087]);
      expect(findAvailableServePort(used, "serve", "http")).toBe(8088);
    });

    it("returns 443 for funnel when nothing is in use", () => {
      expect(findAvailableServePort(new Set(), "funnel")).toBe(443);
    });

    it("returns 8443 for funnel when 443 is taken", () => {
      expect(findAvailableServePort(new Set([443]), "funnel")).toBe(8443);
    });

    it("returns 10000 for funnel when 443 and 8443 are taken", () => {
      expect(findAvailableServePort(new Set([443, 8443]), "funnel")).toBe(10000);
    });

    it("throws when all funnel ports are taken", () => {
      expect(() => findAvailableServePort(new Set([443, 8443, 10000]), "funnel")).toThrow(
        "All Tailscale Funnel ports are in use"
      );
    });
  });

  // -----------------------------------------------------------------------
  // registerServe / unregisterServe
  // -----------------------------------------------------------------------

  describe("registerServe", () => {
    it("calls tailscale serve with correct args", () => {
      const calls: string[][] = [];
      const runner = createRunner(
        {
          "serve --bg --yes --https=443 http://127.0.0.1:4123": { status: 0 },
        },
        calls
      );
      registerServe(4123, 443, { runner });
      expect(calls).toHaveLength(1);
      expect(calls[0]).toEqual(["serve", "--bg", "--yes", "--https=443", "http://127.0.0.1:4123"]);
    });

    it("registers plain HTTP as a raw TCP forward to 127.0.0.1", () => {
      const calls: string[][] = [];
      const runner = createRunner(
        { "serve --bg --yes --tcp=80 tcp://127.0.0.1:4123": { status: 0 } },
        calls
      );
      registerServe(4123, 80, { scheme: "http", runner });
      expect(calls).toEqual([["serve", "--bg", "--yes", "--tcp=80", "tcp://127.0.0.1:4123"]]);
    });

    it("reports a plain HTTP port conflict as HTTP", () => {
      const runner = createRunner({
        "serve --bg --yes --tcp=80 tcp://127.0.0.1:4123": {
          status: 1,
          stderr: "port already in use",
        },
      });
      expect(() => registerServe(4123, 80, { scheme: "http", runner })).toThrow(
        "HTTP port 80 is already in use"
      );
    });

    it("uses custom HTTPS port", () => {
      const calls: string[][] = [];
      const runner = createRunner(
        {
          "serve --bg --yes --https=8443 http://127.0.0.1:4456": { status: 0 },
        },
        calls
      );
      registerServe(4456, 8443, { runner });
      expect(calls[0]).toContain("--https=8443");
    });

    it("throws on conflict", () => {
      const runner = createRunner({
        "serve --bg --yes --https=443 http://127.0.0.1:4123": {
          status: 1,
          stderr: "port already in use",
        },
      });
      expect(() => registerServe(4123, 443, { runner })).toThrow("already in use");
    });

    it("throws on ENOENT", () => {
      const enoent = Object.assign(new Error("spawn tailscale ENOENT"), {
        code: "ENOENT",
      });
      const runner = createRunner({
        "serve --bg --yes --https=443 http://127.0.0.1:4123": {
          status: null,
          error: enoent,
        },
      });
      expect(() => registerServe(4123, 443, { runner })).toThrow("Tailscale CLI not found");
    });

    it("throws generic error on non-conflict failure", () => {
      const runner = createRunner({
        "serve --bg --yes --https=443 http://127.0.0.1:4123": {
          status: 1,
          stderr: "some unknown problem",
        },
      });
      expect(() => registerServe(4123, 443, { runner })).toThrow("some unknown problem");
    });
  });

  describe("unregisterServe", () => {
    it("calls tailscale serve off with correct args", () => {
      const calls: string[][] = [];
      const runner = createRunner({ "serve --yes --https=443 off": { status: 0 } }, calls);
      unregisterServe(443, { runner });
      expect(calls[0]).toEqual(["serve", "--yes", "--https=443", "off"]);
    });

    it("ignores missing when requested", () => {
      const runner = createRunner({
        "serve --yes --https=443 off": {
          status: 1,
          stderr: "nothing to remove",
        },
      });
      expect(() => unregisterServe(443, { ignoreMissing: true, runner })).not.toThrow();
    });

    it("throws on unexpected failure", () => {
      const runner = createRunner({
        "serve --yes --https=443 off": {
          status: 1,
          stderr: "permission denied",
        },
      });
      expect(() => unregisterServe(443, { runner })).toThrow("permission denied");
    });

    it("silently returns on ENOENT", () => {
      const enoent = Object.assign(new Error("spawn tailscale ENOENT"), {
        code: "ENOENT",
      });
      const runner = createRunner({
        "serve --yes --https=443 off": { status: null, error: enoent },
      });
      expect(() => unregisterServe(443, { runner })).not.toThrow();
    });
  });

  // -----------------------------------------------------------------------
  // registerFunnel / unregisterFunnel
  // -----------------------------------------------------------------------

  describe("registerFunnel", () => {
    it("calls tailscale funnel with correct args", () => {
      const calls: string[][] = [];
      const runner = createRunner(
        {
          "funnel --bg --yes --https=443 http://127.0.0.1:4123": { status: 0 },
        },
        calls
      );
      registerFunnel(4123, 443, { runner });
      expect(calls[0]).toEqual(["funnel", "--bg", "--yes", "--https=443", "http://127.0.0.1:4123"]);
    });

    it("throws on conflict with funnel port info", () => {
      const runner = createRunner({
        "funnel --bg --yes --https=443 http://127.0.0.1:4123": {
          status: 1,
          stderr: "port already in use",
        },
      });
      expect(() => registerFunnel(4123, 443, { runner })).toThrow(
        "Tailscale Funnel supports ports 443, 8443, and 10000"
      );
    });

    it("throws an actionable error when Funnel is not enabled on the tailnet", () => {
      const runner = createRunner({
        "funnel --bg --yes --https=443 http://127.0.0.1:4123": {
          status: 1,
          stderr: [
            "Funnel is not enabled on your tailnet.",
            "To enable, visit:",
            "",
            "https://login.tailscale.com/f/funnel?node=nMNPgMjBts11CNTRL",
          ].join("\n"),
        },
      });
      expect(() => registerFunnel(4123, 443, { runner })).toThrow(
        "Tailscale Funnel is not enabled on your tailnet"
      );
    });

    it("throws an actionable error when Funnel registration times out", () => {
      const timeout = Object.assign(new Error("spawnSync tailscale ETIMEDOUT"), {
        code: "ETIMEDOUT",
      });
      const runner = createRunner({
        "funnel --bg --yes --https=443 http://127.0.0.1:4123": {
          status: null,
          error: timeout,
        },
      });
      expect(() => registerFunnel(4123, 443, { runner })).toThrow(
        "Tailscale Funnel registration timed out"
      );
    });
  });

  describe("Tailscale Service", () => {
    it("normalizes inferred service names", () => {
      expect(buildTailscaleServiceName("feature.auth.My App")).toBe("feature-auth-my-app");
      expect(buildTailscaleServiceName("---")).toBe("portless");
      expect(buildTailscaleServiceName("a".repeat(80))).toBe("a".repeat(63));
    });

    it("registers a service with structured tailscale args", () => {
      const calls: string[][] = [];
      const runner = createRunner(
        {
          "serve --yes --service=svc:api --https=443 http://127.0.0.1:4123": {
            status: 0,
            stdout: [
              "Available within your tailnet:",
              "https://api.example.ts.net/",
              "|-- proxy http://127.0.0.1:4123",
            ].join("\n"),
          },
        },
        calls
      );

      const service = registerService(4123, "api", "example.ts.net", { runner });

      expect(calls).toEqual([
        ["serve", "--yes", "--service=svc:api", "--https=443", "http://127.0.0.1:4123"],
      ]);
      expect(service).toEqual({
        serviceName: "api",
        serviceUrl: "https://api.example.ts.net",
        pendingApproval: false,
      });
    });

    it("surfaces pending approval when service registration succeeds but needs approval", () => {
      const runner = createRunner({
        "serve --yes --service=svc:api --https=443 http://127.0.0.1:4123": {
          status: 0,
          stdout: [
            "This machine is configured as a service host for `svc:api`, but approval from an admin is required.",
            "Once approved, it will be available in your tailnet as:",
            "https://api.example.ts.net:443/",
          ].join("\n"),
        },
      });

      const service = registerService(4123, "api", "example.ts.net", { runner });

      expect(service.pendingApproval).toBe(true);
      expect(service.serviceUrl).toBe("https://api.example.ts.net");
    });

    it("cleans up a service by exact service name", () => {
      const calls: string[][] = [];
      const runner = createRunner({ "serve clear svc:api": { status: 0 } }, calls);

      unregisterService("api", { runner });

      expect(calls).toEqual([["serve", "clear", "svc:api"]]);
    });

    it("ignores missing service cleanup when requested", () => {
      const runner = createRunner({
        "serve clear svc:missing": { status: 1, stderr: "not found" },
      });

      expect(() => unregisterService("missing", { ignoreMissing: true, runner })).not.toThrow();
    });
  });

  describe("unregisterFunnel", () => {
    it("calls tailscale funnel off with correct args", () => {
      const calls: string[][] = [];
      const runner = createRunner({ "funnel --yes --https=443 off": { status: 0 } }, calls);
      unregisterFunnel(443, { runner });
      expect(calls[0]).toEqual(["funnel", "--yes", "--https=443", "off"]);
    });

    it("ignores missing when requested", () => {
      const runner = createRunner({
        "funnel --yes --https=8443 off": {
          status: 1,
          stderr: "does not exist",
        },
      });
      expect(() => unregisterFunnel(8443, { ignoreMissing: true, runner })).not.toThrow();
    });
  });

  // -----------------------------------------------------------------------
  // unregisterTailscale
  // -----------------------------------------------------------------------

  describe("unregisterTailscale", () => {
    it.each([
      { tailscaleHttpsPort: 443 },
      { tailscaleHttpsPort: 8443, tailscaleFunnel: true },
      { tailscaleServiceName: "api" },
    ])("explains how to retry route cleanup when the CLI is unavailable: %j", (route) => {
      const error = Object.assign(new Error("spawn tailscale ENOENT"), { code: "ENOENT" });
      const runner = () => ({ status: null, stdout: "", stderr: "", error });
      expect(() => unregisterTailscale(route, { runner })).toThrow(
        /Restore the Tailscale CLI on PATH and run portless prune/
      );
    });

    it("calls serve off for non-funnel route", () => {
      const calls: string[][] = [];
      const runner = createRunner({ "serve --yes --https=443 off": { status: 0 } }, calls);
      unregisterServe(443, { runner });
      expect(calls[0]).toEqual(["serve", "--yes", "--https=443", "off"]);
    });

    it("calls funnel off for funnel route", () => {
      const calls: string[][] = [];
      const runner = createRunner({ "funnel --yes --https=8443 off": { status: 0 } }, calls);
      unregisterFunnel(8443, { runner });
      expect(calls[0]).toEqual(["funnel", "--yes", "--https=8443", "off"]);
    });

    it("removes a plain HTTP route with --tcp", () => {
      const calls: string[][] = [];
      const runner = createRunner({ "serve --yes --tcp=8080 off": { status: 0 } }, calls);
      unregisterTailscale({ tailscaleHttpsPort: 8080, tailscaleHttp: true }, { runner });
      expect(calls).toEqual([["serve", "--yes", "--tcp=8080", "off"]]);
    });

    it("keeps https cleanup when tailscaleHttp is absent", () => {
      const calls: string[][] = [];
      const runner = createRunner({ "serve --yes --https=443 off": { status: 0 } }, calls);
      unregisterTailscale({ tailscaleHttpsPort: 443 }, { runner });
      expect(calls).toEqual([["serve", "--yes", "--https=443", "off"]]);
    });

    it("never uses --tcp for a funnel route", () => {
      const calls: string[][] = [];
      const runner = createRunner({ "funnel --yes --https=443 off": { status: 0 } }, calls);
      unregisterTailscale(
        { tailscaleHttpsPort: 443, tailscaleFunnel: true, tailscaleHttp: true },
        { runner }
      );
      expect(calls).toEqual([["funnel", "--yes", "--https=443", "off"]]);
    });

    it("is a no-op when tailscaleHttpsPort is undefined", () => {
      expect(() => unregisterTailscale({})).not.toThrow();
    });

    it("is a no-op when tailscaleHttpsPort is missing", () => {
      expect(() => unregisterTailscale({ tailscaleFunnel: true })).not.toThrow();
    });

    it("cleans up a service route by service name", () => {
      const calls: string[][] = [];
      const runner = createRunner({ "serve clear svc:api": { status: 0 } }, calls);
      unregisterTailscale({ tailscaleServiceName: "api" }, { runner });
      expect(calls).toEqual([["serve", "clear", "svc:api"]]);
    });
  });

  // -----------------------------------------------------------------------
  // formatTailscaleUrl
  // -----------------------------------------------------------------------

  describe("formatTailscaleUrl", () => {
    it("omits port for 443", () => {
      expect(formatTailscaleUrl("https://devbox.example.ts.net", 443)).toBe(
        "https://devbox.example.ts.net"
      );
    });

    it("omits port 80 for plain HTTP", () => {
      expect(formatTailscaleUrl("http://100.101.102.103", 80)).toBe("http://100.101.102.103");
    });

    it("includes a non-default plain HTTP port", () => {
      expect(formatTailscaleUrl("http://100.101.102.103", 8080)).toBe(
        "http://100.101.102.103:8080"
      );
    });

    it("includes non-default port", () => {
      expect(formatTailscaleUrl("https://devbox.example.ts.net", 8443)).toBe(
        "https://devbox.example.ts.net:8443"
      );
    });

    it("trims trailing slash from base URL", () => {
      expect(formatTailscaleUrl("https://devbox.example.ts.net/", 443)).toBe(
        "https://devbox.example.ts.net"
      );
    });
  });
});
