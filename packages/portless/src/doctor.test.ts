import { afterEach, describe, expect, it } from "vitest";
import * as fs from "node:fs";
import * as http from "node:http";
import type * as net from "node:net";
import * as https from "node:https";
import * as os from "node:os";
import * as path from "node:path";
import { ensureCerts } from "./certs.js";
import {
  collectDoctorSnapshot,
  evaluateDoctor,
  modeAllowsIdentityAccess,
  probeDoctorTool,
  requestCertPage,
  resolveDoctorCommandInvocation,
  type DoctorSnapshot,
  type DoctorToolStatus,
} from "./doctor.js";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function writeFixture(filename: string, content: string): void {
  fs.writeFileSync(filename, content, { mode: 0o600 });
}

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "portless-doctor-"));
  tempDirs.push(dir);
  return dir;
}

function tool(status: DoctorToolStatus["status"]): DoctorToolStatus {
  return { status };
}

function healthySnapshot(): DoctorSnapshot {
  return {
    version: "0.15.6000",
    nodeVersion: "24.7.0",
    platform: "linux",
    arch: "x64",
    state: {
      path: "/home/dev/.portless",
      source: "default",
      status: "writable",
    },
    proxy: {
      port: 443,
      tls: true,
      running: true,
      portListening: true,
      pid: 42,
      pidAlive: true,
      portPid: 42,
      lanMode: false,
      unprivileged: false,
      lanIp: null,
      configuredBindTargets: ["127.0.0.1", "::1"],
    },
    suffixes: {
      configured: ["localhost", "server01.acme.com"],
      invalidPersisted: [],
    },
    certificates: {
      custom: false,
      internalPages: true,
      ca: true,
      caKey: true,
      serverCert: true,
      serverKey: true,
      trusted: true,
      certPages: {
        localhost: true,
        "server01.acme.com": true,
      },
    },
    routes: [
      {
        hostname: "app.localhost",
        port: 4173,
        pid: 51,
        pidAlive: true,
        portListening: true,
        resolves: true,
        managedHost: true,
      },
      {
        hostname: "app.server01.acme.com",
        port: 4173,
        pid: 51,
        pidAlive: true,
        portListening: true,
        resolves: true,
        managedHost: true,
      },
    ],
    background: [
      {
        label: "web",
        pid: 51,
        pidAlive: true,
        state: "ready",
        routePresent: true,
        sharing: [],
      },
    ],
    mdns: { available: false, reason: "avahi-publish-address not found" },
    tools: {
      openssl: tool("ready"),
      cloudflared: tool("unavailable"),
      ngrok: tool("unavailable"),
      tailscale: tool("unavailable"),
      netbird: tool("unavailable"),
    },
    warnings: [],
  };
}

describe("evaluateDoctor", () => {
  it("recognizes guarded wildcard binds in unprivileged mode", () => {
    const snapshot = healthySnapshot();
    snapshot.proxy.unprivileged = true;
    snapshot.proxy.configuredBindTargets = ["0.0.0.0", "::"];
    const report = evaluateDoctor(snapshot);
    expect(
      report.findings.some((finding) => finding.message.includes("loopback-only peer guard"))
    ).toBe(true);
    expect(report.findings.some((finding) => finding.status === "fail")).toBe(false);
  });

  it("reports whether the installed service's pinned Node binary exists", () => {
    const missing = healthySnapshot();
    missing.service = {
      nodePath: "/home/dev/.nvm/versions/node/v24.0.0/bin/node",
      nodeExists: false,
    };
    const report = evaluateDoctor(missing);
    expect(report.findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          status: "warn",
          message: expect.stringContaining(
            "pins a Node binary that no longer exists: /home/dev/.nvm/versions/node/v24.0.0/bin/node"
          ),
          hint: expect.stringContaining("portless service install"),
        }),
      ])
    );
    expect(report.exitCode).toBe(0);

    const present = healthySnapshot();
    present.service = { nodePath: "/usr/bin/node", nodeExists: true };
    expect(evaluateDoctor(present).findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          status: "ok",
          message: "Installed service Node binary exists: /usr/bin/node.",
        }),
      ])
    );

    expect(evaluateDoctor(healthySnapshot()).findings.some((f) => /service/i.test(f.message))).toBe(
      false
    );
  });

  it("recognizes healthy ordered suffixes, dotted certificate pages, loopback bind, hosts, and background state", () => {
    const report = evaluateDoctor(healthySnapshot());

    expect(report.exitCode).toBe(0);
    expect(report.findings.filter((finding) => finding.status === "fail")).toEqual([]);
    expect(report.findings.filter((finding) => finding.status === "warn")).toEqual([]);
    expect(report.findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          message: "Configured suffixes: .localhost, .server01.acme.com.",
        }),
        expect.objectContaining({
          message: "Configured local mode binds only to 127.0.0.1 and ::1.",
        }),
        expect.objectContaining({
          message: "Certificate pages are available at cert.localhost and cert.server01.acme.com.",
        }),
        expect.objectContaining({ message: "Hosts sync covers 2 registered hostnames." }),
        expect.objectContaining({ message: "Background apps: 1 healthy entry." }),
      ])
    );
  });

  it("reports LAN widening, an incomplete LAN suffix list, and missing mDNS tooling", () => {
    const snapshot = healthySnapshot();
    snapshot.proxy.lanMode = true;
    snapshot.proxy.lanIp = "192.168.1.20";
    snapshot.proxy.configuredBindTargets = ["0.0.0.0", "::"];
    snapshot.suffixes.configured = ["server01.acme.com"];
    snapshot.routes = [];
    snapshot.background = [];

    const report = evaluateDoctor(snapshot);

    expect(report.exitCode).toBe(1);
    expect(report.findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          status: "ok",
          message: "Configured LAN mode widens the proxy bind to 0.0.0.0 and ::.",
        }),
        expect.objectContaining({
          status: "warn",
          message: "LAN mode is active, but the persisted suffix list does not include .local.",
        }),
        expect.objectContaining({
          status: "fail",
          message: expect.stringContaining("mDNS tooling is unavailable"),
        }),
      ])
    );
  });

  it("checks hosts sync for non-local suffixes in mixed LAN mode", () => {
    const snapshot = healthySnapshot();
    snapshot.proxy.lanMode = true;
    snapshot.proxy.lanIp = "192.168.1.20";
    snapshot.proxy.configuredBindTargets = ["0.0.0.0", "::"];
    snapshot.suffixes.configured = ["acme.com", "local"];
    snapshot.mdns.available = true;
    snapshot.routes = [
      {
        hostname: "app.local",
        port: 4173,
        pid: 51,
        pidAlive: true,
        portListening: true,
        resolves: true,
        managedHost: false,
      },
      {
        hostname: "app.acme.com",
        port: 4173,
        pid: 51,
        pidAlive: true,
        portListening: true,
        resolves: false,
        managedHost: false,
      },
    ];

    const report = evaluateDoctor(snapshot);

    expect(report.findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          status: "warn",
          message: "app.acme.com does not resolve and is missing from the managed hosts block.",
        }),
        expect.objectContaining({
          status: "warn",
          message: "Hosts sync covers 0 of 1 registered hostnames.",
        }),
      ])
    );
    expect(
      report.findings.some((finding) => finding.message.includes("app.local does not resolve"))
    ).toBe(false);
  });

  it("reports state handoff, stale routes, certificate gaps, and hosts drift without repairing them", () => {
    const snapshot = healthySnapshot();
    snapshot.state = {
      path: "/home/alice/.portless",
      source: "sudo-user",
      status: "unwritable",
      sudoUser: "alice",
      expectedPath: "/home/alice/.portless",
      handoffValid: true,
    };
    snapshot.certificates.caKey = false;
    snapshot.certificates.certPages["server01.acme.com"] = false;
    snapshot.routes[0] = {
      ...snapshot.routes[0]!,
      pidAlive: false,
      portListening: false,
      resolves: false,
      managedHost: false,
    };
    snapshot.background[0] = {
      ...snapshot.background[0]!,
      pidAlive: false,
      state: "ready",
      routePresent: false,
    };

    const report = evaluateDoctor(snapshot);

    expect(report.exitCode).toBe(1);
    expect(report.findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          message: "Sudo state handoff resolves alice to /home/alice/.portless.",
        }),
        expect.objectContaining({
          status: "fail",
          message: "State directory is not writable: /home/alice/.portless.",
        }),
        expect.objectContaining({
          status: "warn",
          message: "Generated CA certificate exists without its private key.",
        }),
        expect.objectContaining({
          status: "warn",
          message: "Certificate page is not responding: cert.server01.acme.com.",
        }),
        expect.objectContaining({
          status: "warn",
          message: expect.stringContaining("stale route"),
        }),
        expect.objectContaining({
          status: "warn",
          message: "app.localhost does not resolve and is missing from the managed hosts block.",
        }),
        expect.objectContaining({
          status: "warn",
          message: "Background app web records PID 51, but that process is not running.",
        }),
      ])
    );
  });

  it("requires provider and mesh binaries only when persisted state uses them", () => {
    const unused = evaluateDoctor(healthySnapshot());
    expect(
      unused.findings.some(
        (finding) => finding.status === "warn" && finding.message.includes("cloudflared")
      )
    ).toBe(false);
    expect(unused.findings).toContainEqual({
      status: "info",
      message: "cloudflared is not installed; no persisted feature requires it.",
    });

    const snapshot = healthySnapshot();
    snapshot.routes[0] = {
      ...snapshot.routes[0]!,
      tunnelProvider: "cloudflare",
      tailscale: true,
      netbird: true,
    };
    snapshot.background[0]!.sharing = ["ngrok"];

    const report = evaluateDoctor(snapshot);

    expect(report.findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ status: "warn", message: "cloudflared is not available." }),
        expect.objectContaining({ status: "warn", message: "ngrok is not available." }),
        expect.objectContaining({ status: "warn", message: "Tailscale is not available." }),
        expect.objectContaining({ status: "warn", message: "NetBird is not available." }),
      ])
    );
  });

  it("reports invalid persisted suffixes and hostnames outside the configured suffix list", () => {
    const snapshot = healthySnapshot();
    snapshot.suffixes.invalidPersisted = ["bad..suffix"];
    snapshot.routes[0] = { ...snapshot.routes[0]!, hostname: "app.other.test" };

    const report = evaluateDoctor(snapshot);

    expect(report.findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          status: "warn",
          message: 'Ignored invalid persisted suffix "bad..suffix".',
        }),
        expect.objectContaining({
          status: "warn",
          message: "Route app.other.test does not match any configured suffix.",
        }),
      ])
    );
  });

  it("reports corrupt persisted suffix-list state", () => {
    const snapshot = healthySnapshot();
    snapshot.suffixes.persistedError = "proxy.tlds contains malformed JSON.";

    const report = evaluateDoctor(snapshot);

    expect(report.findings).toContainEqual({
      status: "warn",
      message: "proxy.tlds contains malformed JSON.",
    });
  });

  it("does not claim an invalid sudo state handoff succeeded", () => {
    const snapshot = healthySnapshot();
    snapshot.state = {
      path: "/root/.portless",
      source: "sudo-user",
      status: "writable",
      sudoUser: "alice",
      expectedPath: "/home/alice/.portless",
      handoffValid: false,
    };

    const report = evaluateDoctor(snapshot);

    expect(report.exitCode).toBe(1);
    expect(report.findings).toContainEqual({
      status: "fail",
      message: "Sudo state handoff resolved to /root/.portless instead of /home/alice/.portless.",
    });
  });

  it("probes certificate pages with custom TLS and respects intentionally disabled pages", () => {
    const custom = healthySnapshot();
    custom.certificates.custom = true;

    expect(evaluateDoctor(custom).findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          status: "ok",
          message: "Certificate pages are available at cert.localhost and cert.server01.acme.com.",
        }),
      ])
    );

    const disabled = healthySnapshot();
    disabled.certificates.internalPages = false;
    disabled.certificates.certPages = { localhost: false, "server01.acme.com": false };
    const disabledReport = evaluateDoctor(disabled);
    expect(disabledReport.findings).toContainEqual({
      status: "info",
      message: "Internal dashboard and certificate pages are intentionally disabled.",
    });
    expect(
      disabledReport.findings.some((finding) =>
        finding.message.includes("Certificate page is not responding")
      )
    ).toBe(false);
  });
});

describe("doctor probes", () => {
  it("checks sudo state permissions as the invoking identity", () => {
    expect(modeAllowsIdentityAccess({ uid: 0, gid: 0, mode: 0o700 }, 1000, 1000, 0b111)).toBe(
      false
    );
    expect(modeAllowsIdentityAccess({ uid: 1000, gid: 1000, mode: 0o700 }, 1000, 1000, 0b111)).toBe(
      true
    );
    expect(modeAllowsIdentityAccess({ uid: 0, gid: 20, mode: 0o770 }, 1000, 20, 0b111)).toBe(true);
  });

  it("uses a Windows command shim invocation", () => {
    const binDir = makeTempDir();
    writeFixture(path.join(binDir, "ngrok.cmd"), "@echo off\n");

    expect(resolveDoctorCommandInvocation("ngrok", ["version"], "win32", binDir)).toEqual({
      command: "cmd.exe",
      args: ["/d", "/v:off", "/s", "/c", `"${path.join(binDir, "ngrok.cmd")} version"`],
      windowsVerbatimArguments: true,
    });
  });

  it("rejects disconnected or malformed mesh status despite successful commands", () => {
    const tailscale = probeDoctorTool("tailscale", true, {
      runner: (_command, args) => ({
        status: 0,
        stdout: args[0] === "status" ? "{}" : "1.80.0",
        stderr: "",
      }),
    });
    const netbird = probeDoctorTool("netbird", true, {
      runner: () => ({
        status: 0,
        stdout: JSON.stringify({ daemonStatus: "NeedsLogin" }),
        stderr: "",
      }),
    });

    expect(tailscale).toMatchObject({ status: "error" });
    expect(netbird).toMatchObject({
      status: "error",
      detail: expect.stringContaining("NeedsLogin"),
    });
  });

  // 30s timeout: OpenSSL certificate generation is slow on Windows CI hosts.
  it(
    "probes a live HTTPS certificate page without SNI or state mutation",
    { timeout: 30_000 },
    async () => {
      const stateDir = makeTempDir();
      const certs = ensureCerts(stateDir);
      let serverName: string | false | null = false;
      const server = https.createServer(
        {
          key: fs.readFileSync(certs.keyPath),
          cert: fs.readFileSync(certs.certPath),
        },
        (request, response) => {
          expect(request.headers.host).toBe("cert.server01.acme.com");
          response.writeHead(200).end("certificate page");
        }
      );
      server.on("secureConnection", (socket) => {
        serverName = socket.servername;
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const address = server.address();
      if (!address || typeof address === "string")
        throw new Error("Expected a TCP server address.");
      const before = new Map(
        fs.readdirSync(stateDir).map((name) => [name, fs.readFileSync(path.join(stateDir, name))])
      );

      try {
        await expect(requestCertPage(address.port, true, "server01.acme.com")).resolves.toBe(true);
      } finally {
        await new Promise<void>((resolve, reject) =>
          server.close((error) => (error ? reject(error) : resolve()))
        );
      }

      const after = new Map(
        fs.readdirSync(stateDir).map((name) => [name, fs.readFileSync(path.join(stateDir, name))])
      );
      expect(serverName).toBe(false);
      expect(after).toEqual(before);
    }
  );
});

describe("collectDoctorSnapshot", () => {
  async function inspectFixture(dir: string) {
    const snapshot = await collectDoctorSnapshot({
      version: "1.0.0",
      state: {
        dir,
        port: 1355,
        tls: false,
        tld: "localhost",
        tlds: ["localhost"],
        lanMode: false,
        lanIp: null,
      },
      dependencies: {
        isProxyRunning: async () => false,
        isPortListening: async () => false,
        managedHostnames: () => [],
        resolvesHostname: async () => true,
        isCATrusted: () => {
          throw new Error("Unexpected CA inspection");
        },
        nssCertutilMissingWarning: () => undefined,
        mdnsSupport: () => ({ supported: false }),
        probeTool: () => tool("ready"),
        installedServiceNode: () => undefined,
        trustCapabilities: () => ({
          automatic: true,
          systemStore: "test-store",
          windowsStore: false,
        }),
      },
    });
    return evaluateDoctor(snapshot);
  }

  it.skipIf(process.platform === "win32")(
    "returns a JSON report without reading or changing an unsafe state directory",
    async () => {
      const dir = makeTempDir();
      writeFixture(path.join(dir, "ca.pem"), "untrusted");
      writeFixture(path.join(dir, "routes.json"), "invalid");
      fs.chmodSync(dir, 0o770);
      const report = await inspectFixture(dir);
      expect(JSON.parse(JSON.stringify(report))).toMatchObject({
        exitCode: 1,
        snapshot: {
          state: { status: "unreadable" },
          routes: [],
          background: [],
          certificates: { trusted: null },
          warnings: [expect.stringContaining("other users can write")],
        },
      });
      expect(
        report.findings.some((f) =>
          /are registered|is not running|has not been created/.test(f.message)
        )
      ).toBe(false);
      expect(fs.statSync(dir).mode & 0o777).toBe(0o770);
      expect(fs.readdirSync(dir).sort()).toEqual(["ca.pem", "routes.json"]);
      expect(fs.readFileSync(path.join(dir, "routes.json"), "utf8")).toBe("invalid");
    }
  );

  it("reports an unreadable background registry and still inspects routes", async () => {
    const dir = makeTempDir();
    writeFixture(path.join(dir, "bg"), "not a directory");
    writeFixture(
      path.join(dir, "routes.json"),
      JSON.stringify([{ hostname: "app.localhost", port: 4173, pid: 0 }])
    );
    const report = await inspectFixture(dir);
    expect(report.snapshot.routes[0]?.hostname).toBe("app.localhost");
    expect(report.findings).toContainEqual(
      expect.objectContaining({
        message: expect.stringContaining("Cannot read background registry"),
      })
    );
    expect(report.findings.some((f) => f.message.includes("No background apps"))).toBe(false);
    expect(fs.readFileSync(path.join(dir, "bg"), "utf8")).toBe("not a directory");
  });

  it("reports an unreadable route file and still inspects background apps", async () => {
    const dir = makeTempDir();
    fs.mkdirSync(path.join(dir, "routes.json"), { mode: 0o700 });
    const report = await inspectFixture(dir);
    expect(report.findings).toContainEqual(
      expect.objectContaining({ message: expect.stringContaining("Cannot read route registry") })
    );
    expect(report.findings.some((f) => f.message.includes("No routes"))).toBe(false);
    expect(report.findings.some((f) => f.message.includes("No background apps"))).toBe(true);
    expect(fs.statSync(path.join(dir, "routes.json")).isDirectory()).toBe(true);
  });

  it("distinguishes malformed registries from empty ones", async () => {
    const dir = makeTempDir();
    fs.mkdirSync(path.join(dir, "bg"), { mode: 0o700 });
    writeFixture(path.join(dir, "bg", "registry.json"), "invalid");
    writeFixture(path.join(dir, "routes.json"), "invalid");
    const report = await inspectFixture(dir);
    expect(report.snapshot.state.unavailableRegistries).toEqual(["route", "background"]);
    expect(report.snapshot.warnings).toHaveLength(2);
    expect(report.findings.some((f) => f.message.includes("are registered"))).toBe(false);
  });

  it("uses the HTTPS port default when no persisted proxy state exists", async () => {
    const stateDir = makeTempDir();
    const previousHttps = process.env.PORTLESS_HTTPS;
    delete process.env.PORTLESS_HTTPS;
    try {
      const snapshot = await collectDoctorSnapshot({
        version: "0.15.6000",
        state: {
          dir: stateDir,
          port: 1355,
          tls: false,
          tld: "localhost",
          tlds: ["localhost"],
          lanMode: false,
          lanIp: null,
        },
        dependencies: {
          isProxyRunning: async () => false,
          isPortListening: async () => false,
          managedHostnames: () => [],
          mdnsSupport: () => ({ supported: false }),
          probeTool: () => ({ status: "unavailable" }),
        },
      });

      expect(snapshot.proxy).toMatchObject({ port: 443, tls: true, running: false });
    } finally {
      if (previousHttps === undefined) delete process.env.PORTLESS_HTTPS;
      else process.env.PORTLESS_HTTPS = previousHttps;
    }
  });

  it("never probes the default port from an explicit state dir without a port file", async () => {
    // A stub that answers like a portless proxy, on a free non-default port
    // that stands in for the default port through PORTLESS_PORT.
    let connections = 0;
    const stub = http.createServer((_req, res) => {
      res.setHeader("X-Portless", "1");
      res.end();
    });
    stub.on("connection", () => {
      connections += 1;
    });
    await new Promise<void>((resolve) => stub.listen(0, "127.0.0.1", resolve));
    const stubPort = (stub.address() as net.AddressInfo).port;
    const stateDir = makeTempDir();
    const saved = {
      dir: process.env.PORTLESS_STATE_DIR,
      port: process.env.PORTLESS_PORT,
      https: process.env.PORTLESS_HTTPS,
    };
    process.env.PORTLESS_STATE_DIR = stateDir;
    process.env.PORTLESS_PORT = String(stubPort);
    delete process.env.PORTLESS_HTTPS;
    try {
      // The real discoverState and probes run: only the unrelated lookups are
      // stubbed, so any probe of the stub port would be counted.
      const snapshot = await collectDoctorSnapshot({
        version: "0.15.6000",
        dependencies: {
          managedHostnames: () => [],
          mdnsSupport: () => ({ supported: false }),
          probeTool: () => ({ status: "unavailable" }),
          nssCertutilMissingWarning: () => undefined,
        },
      });
      expect(snapshot.proxy).toMatchObject({ running: false, portListening: false });
      expect(snapshot.proxy.portPid).toBeNull();
      expect(connections).toBe(0);
    } finally {
      for (const [key, value] of [
        ["PORTLESS_STATE_DIR", saved.dir],
        ["PORTLESS_PORT", saved.port],
        ["PORTLESS_HTTPS", saved.https],
      ] as const) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      await new Promise<void>((resolve) => stub.close(() => resolve()));
    }
  });

  it("warns, without marking trust incomplete, when an NSS database has no certutil", async () => {
    const stateDir = makeTempDir();
    writeFixture(path.join(stateDir, "ca.pem"), "public ca\n");
    const snapshot = await collectDoctorSnapshot({
      version: "0.15.6000",
      state: {
        dir: stateDir,
        port: 1355,
        tls: false,
        tld: "localhost",
        tlds: ["localhost"],
        lanMode: false,
        lanIp: null,
      },
      dependencies: {
        isProxyRunning: async () => false,
        isPortListening: async () => false,
        managedHostnames: () => [],
        mdnsSupport: () => ({ supported: false }),
        probeTool: () => ({ status: "unavailable" }),
        isCATrusted: () => true,
        nssCertutilMissingWarning: () => "Chrome needs certutil to trust the portless CA.",
      },
    });
    expect(snapshot.certificates.trusted).toBe(true);
    expect(snapshot.warnings).toContain("Chrome needs certutil to trust the portless CA.");
  });

  it("records the installed service's pinned Node binary when one is installed", async () => {
    const stateDir = makeTempDir();
    const base = {
      version: "0.15.6000",
      state: {
        dir: stateDir,
        port: 1355,
        tls: false,
        tld: "localhost",
        tlds: ["localhost"],
        lanMode: false,
        lanIp: null,
      },
    };
    const dependencies = {
      isProxyRunning: async () => false,
      isPortListening: async () => false,
      managedHostnames: () => [],
      mdnsSupport: () => ({ supported: false }),
      probeTool: () => ({ status: "unavailable" as const }),
    };

    const installed = await collectDoctorSnapshot({
      ...base,
      dependencies: {
        ...dependencies,
        installedServiceNode: () => ({ path: "/gone/node", exists: false }),
      },
    });
    expect(installed.service).toEqual({ nodePath: "/gone/node", nodeExists: false });

    const none = await collectDoctorSnapshot({
      ...base,
      dependencies: { ...dependencies, installedServiceNode: () => undefined },
    });
    expect(none.service).toBeUndefined();
  });

  it("reads multi-suffix, certificate, route, hosts, and background state without changing files", async () => {
    const stateDir = makeTempDir();
    writeFixture(path.join(stateDir, "proxy.port"), "443\n");
    writeFixture(path.join(stateDir, "proxy.tls"), "1\n");
    writeFixture(
      path.join(stateDir, "proxy.tlds"),
      JSON.stringify(["localhost", "server01.acme.com", "bad..suffix"])
    );
    writeFixture(path.join(stateDir, "proxy.tld"), "localhost\n");
    writeFixture(path.join(stateDir, "proxy.pid"), "4242\n");
    writeFixture(path.join(stateDir, "proxy.internal-pages-disabled"), "1\n");
    writeFixture(path.join(stateDir, "ca.pem"), "public ca\n");
    writeFixture(path.join(stateDir, "ca-key.pem"), "private ca\n");
    writeFixture(path.join(stateDir, "server.pem"), "server cert\n");
    writeFixture(path.join(stateDir, "server-key.pem"), "server key\n");
    writeFixture(
      path.join(stateDir, "routes.json"),
      JSON.stringify([
        {
          hostname: "app.server01.acme.com",
          port: 4173,
          pid: 5151,
          tunnelProvider: "cloudflare",
          ngrokUrl: "https://abc123.ngrok.app",
          tailscaleUrl: "https://dev.example.ts.net",
          netbirdUrl: "https://app.netbird.cloud",
        },
      ])
    );
    fs.mkdirSync(path.join(stateDir, "bg"), { mode: 0o700 });
    writeFixture(
      path.join(stateDir, "bg", "registry.json"),
      JSON.stringify([
        {
          version: 1,
          id: "web-1",
          label: "web",
          pid: 5151,
          cwd: stateDir,
          startedAt: "2026-08-14T00:00:00.000Z",
          readyAt: "2026-08-14T00:00:01.000Z",
          route: { hostname: "app.server01.acme.com", pathPrefix: "/" },
          state: "ready",
          intent: {
            cwd: stateDir,
            commandArgs: ["bun", "run", "dev"],
            explicitCommand: true,
            force: false,
            pathPrefix: "/",
            tunnel: { provider: "cloudflare" },
            sharing: {
              tailscale: true,
              tailscaleService: false,
              funnel: false,
              ngrok: false,
              netbird: true,
            },
          },
        },
      ])
    );

    const before = new Map(
      fs
        .readdirSync(stateDir, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => {
          const filePath = path.join(entry.parentPath, entry.name);
          return [path.relative(stateDir, filePath), fs.readFileSync(filePath, "utf-8")];
        })
    );

    const snapshot = await collectDoctorSnapshot({
      version: "0.15.6000",
      state: {
        dir: stateDir,
        port: 443,
        tls: true,
        tld: "localhost",
        tlds: ["localhost", "server01.acme.com"],
        lanMode: false,
        lanIp: null,
      },
      dependencies: {
        isProxyRunning: async () => true,
        isPortListening: async (port) => port === 443 || port === 4173,
        findPidOnPort: () => 4242,
        isProcessAlive: (pid) => pid === 4242 || pid === 5151,
        managedHostnames: () => ["app.server01.acme.com"],
        resolvesHostname: async () => true,
        isCATrusted: () => true,
        nssCertutilMissingWarning: () => undefined,
        certPageResponds: async (_port, _tls, suffix) => suffix === "localhost",
        mdnsSupport: () => ({ supported: false, reason: "not needed" }),
        probeTool: (name) => ({
          status: name === "cloudflared" ? "available" : "unavailable",
        }),
      },
    });

    const after = new Map(
      fs
        .readdirSync(stateDir, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => {
          const filePath = path.join(entry.parentPath, entry.name);
          return [path.relative(stateDir, filePath), fs.readFileSync(filePath, "utf-8")];
        })
    );

    expect(after).toEqual(before);
    expect(snapshot.suffixes).toEqual({
      configured: ["localhost", "server01.acme.com"],
      invalidPersisted: ["bad..suffix"],
    });
    expect(snapshot.certificates.certPages).toEqual({
      localhost: false,
      "server01.acme.com": false,
    });
    expect(snapshot.certificates.internalPages).toBe(false);
    expect(snapshot.routes[0]).toEqual(
      expect.objectContaining({
        hostname: "app.server01.acme.com",
        tunnelProvider: "cloudflare",
        tailscale: true,
        netbird: true,
        managedHost: true,
      })
    );
    expect(snapshot.background[0]).toEqual(
      expect.objectContaining({
        label: "web",
        pidAlive: true,
        routePresent: true,
        sharing: ["cloudflare", "tailscale", "netbird"],
      })
    );
  });

  it("recognizes direct ngrok metadata and malformed suffix JSON", async () => {
    const stateDir = makeTempDir();
    writeFixture(path.join(stateDir, "proxy.tlds"), "[not-json");
    writeFixture(
      path.join(stateDir, "routes.json"),
      JSON.stringify([{ hostname: "app.localhost", port: 4173, pid: 0, ngrokPid: 99 }])
    );

    const snapshot = await collectDoctorSnapshot({
      version: "0.15.6000",
      state: {
        dir: stateDir,
        port: 443,
        tls: true,
        tld: "localhost",
        tlds: ["localhost"],
        lanMode: false,
        lanIp: null,
      },
      dependencies: {
        isProxyRunning: async () => false,
        isPortListening: async () => false,
        managedHostnames: () => [],
        mdnsSupport: () => ({ supported: false }),
        probeTool: (_name, required) => ({ status: required ? "ready" : "unavailable" }),
      },
    });

    expect(snapshot.routes[0]?.tunnelProvider).toBe("ngrok");
    expect(snapshot.tools.ngrok.status).toBe("ready");
    expect(snapshot.suffixes.persistedError).toBe("proxy.tlds contains malformed JSON.");
  });

  it("probes enabled certificate pages when the proxy uses custom TLS", async () => {
    const stateDir = makeTempDir();
    writeFixture(path.join(stateDir, "proxy.port"), "443\n");
    writeFixture(path.join(stateDir, "proxy.custom-cert"), "1\n");
    const probed: string[] = [];

    const snapshot = await collectDoctorSnapshot({
      version: "0.15.6000",
      state: {
        dir: stateDir,
        port: 443,
        tls: true,
        tld: "localhost",
        tlds: ["localhost", "server01.acme.com"],
        lanMode: false,
        lanIp: null,
      },
      dependencies: {
        isProxyRunning: async () => true,
        isPortListening: async () => true,
        managedHostnames: () => [],
        certPageResponds: async (_port, _tls, suffix) => {
          probed.push(suffix);
          return true;
        },
        mdnsSupport: () => ({ supported: false }),
        probeTool: () => ({ status: "unavailable" }),
      },
    });

    expect(snapshot.certificates).toMatchObject({
      custom: true,
      internalPages: true,
      certPages: { localhost: true, "server01.acme.com": true },
    });
    expect(probed).toEqual(["localhost", "server01.acme.com"]);
  });

  it.each([
    [true, true],
    [true, false],
    [false, true],
  ])(
    "reports an mDNS failure only on an active LAN proxy (running %s, LAN %s)",
    async (running, lanMode) => {
      const stateDir = makeTempDir();
      writeFixture(path.join(stateDir, "mdns.error"), "registration failed\n");
      writeFixture(
        path.join(stateDir, "proxy.state.json"),
        JSON.stringify({ format: "portless-fork", version: 1, pid: 4242, port: 8443, tls: true })
      );
      const snapshot = await collectDoctorSnapshot({
        version: "1.0.0",
        state: {
          dir: stateDir,
          port: 8443,
          tls: true,
          tld: "local",
          tlds: ["local"],
          lanMode,
          lanIp: null,
        },
        dependencies: {
          isProxyRunning: async () => running,
          isPortListening: async () => running,
          isProcessAlive: () => true,
          findPidOnPort: () => 4242,
          managedHostnames: () => [],
          certPageResponds: async () => true,
          mdnsSupport: () => ({ supported: true }),
          probeTool: () => ({ status: "available" }),
          installedServiceNode: () => undefined,
          trustCapabilities: () => ({
            automatic: true,
            systemStore: "test-store",
            bundlePath: "/test/root.pem",
            windowsStore: false,
          }),
        },
      });
      expect(snapshot.proxy.pid).toBe(4242);
      const { findings } = evaluateDoctor(snapshot);
      expect(
        findings.some((f) => f.status === "warn" && f.message.includes("registration failed"))
      ).toBe(running && lanMode);
      expect(findings.some((f) => f.message.includes("test-store, /test/root.pem"))).toBe(true);
    }
  );

  it("checks resolver state only for non-local routes in mixed LAN mode", async () => {
    const stateDir = makeTempDir();
    writeFixture(
      path.join(stateDir, "routes.json"),
      JSON.stringify([
        { hostname: "app.local", port: 4173, pid: 0 },
        { hostname: "app.acme.com", port: 4173, pid: 0 },
      ])
    );
    const resolved: string[] = [];

    const snapshot = await collectDoctorSnapshot({
      version: "0.15.6000",
      state: {
        dir: stateDir,
        port: 443,
        tls: true,
        tld: "acme.com",
        tlds: ["acme.com", "local"],
        lanMode: true,
        lanIp: "192.168.1.20",
      },
      dependencies: {
        isProxyRunning: async () => false,
        isPortListening: async () => false,
        managedHostnames: () => [],
        resolvesHostname: async (hostname) => {
          resolved.push(hostname);
          return false;
        },
        mdnsSupport: () => ({ supported: true }),
        probeTool: () => ({ status: "unavailable" }),
      },
    });

    expect(resolved).toEqual(["app.acme.com"]);
    expect(snapshot.routes.map((route) => [route.hostname, route.resolves])).toEqual([
      ["app.local", true],
      ["app.acme.com", false],
    ]);
  });

  // Sudo state handoff is POSIX-only: SUDO_USER cannot be set by a real
  // Windows environment, and resolveUserHome intentionally short-circuits
  // to USERPROFILE on win32.
  it.skipIf(process.platform === "win32")(
    "distinguishes inbound and outbound sudo state handoff",
    async () => {
      const previous = {
        sudoUser: process.env.SUDO_USER,
        home: process.env.HOME,
        stateDir: process.env.PORTLESS_STATE_DIR,
      };
      const dependencies = {
        isProxyRunning: async () => false,
        isPortListening: async () => false,
        managedHostnames: () => [],
        mdnsSupport: () => ({ supported: false }),
        probeTool: () => ({ status: "unavailable" as const }),
      };
      try {
        process.env.SUDO_USER = "alice";
        process.env.HOME = "/root";
        delete process.env.PORTLESS_STATE_DIR;
        const inbound = await collectDoctorSnapshot({
          version: "0.15.6000",
          state: {
            dir: "/home/alice/.portless",
            port: 443,
            tls: true,
            tld: "localhost",
            tlds: ["localhost"],
            lanMode: false,
            lanIp: null,
          },
          dependencies,
        });

        const outboundDir = makeTempDir();
        process.env.PORTLESS_STATE_DIR = outboundDir;
        const outbound = await collectDoctorSnapshot({
          version: "0.15.6000",
          state: {
            dir: outboundDir,
            port: 443,
            tls: true,
            tld: "localhost",
            tlds: ["localhost"],
            lanMode: false,
            lanIp: null,
          },
          dependencies,
        });

        expect(inbound.state).toMatchObject({
          source: "sudo-user",
          expectedPath: "/home/alice/.portless",
          handoffValid: true,
        });
        expect(outbound.state).toMatchObject({
          source: "sudo-environment",
          expectedPath: outboundDir,
          handoffValid: true,
        });
      } finally {
        if (previous.sudoUser === undefined) delete process.env.SUDO_USER;
        else process.env.SUDO_USER = previous.sudoUser;
        if (previous.home === undefined) delete process.env.HOME;
        else process.env.HOME = previous.home;
        if (previous.stateDir === undefined) delete process.env.PORTLESS_STATE_DIR;
        else process.env.PORTLESS_STATE_DIR = previous.stateDir;
      }
    }
  );
});
