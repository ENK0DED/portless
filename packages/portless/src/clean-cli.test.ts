import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { stopTunnelPid } from "./tunnel.js";
import { cleanupRouteSharing } from "./route-cleanup.js";
import { handleClean } from "./clean-cli.js";
import { updateHosts } from "./hosts-cli.js";
import type { ServiceUninstallResult } from "./service.js";

// Keep both default locations and all machine operations inside the fixture.
const dirs = vi.hoisted(() => ({ home: "", legacy: "" }));
vi.mock("./cli-utils.js", () => ({
  get USER_STATE_DIR() {
    return dirs.home;
  },
  get LEGACY_SYSTEM_STATE_DIR() {
    return dirs.legacy;
  },
  isWindows: process.platform === "win32",
  isProxyRunning: vi.fn().mockResolvedValue(false),
}));
vi.mock("./bg.js", () => ({
  stopBgEntriesForState: vi.fn().mockResolvedValue({ stopped: 0, failed: 0 }),
}));
vi.mock("./certs.js", () => ({ untrustCA: vi.fn() }));
vi.mock("./tunnel.js", () => ({ stopTunnelPid: vi.fn() }));
vi.mock("./route-cleanup.js", () => ({ cleanupRouteSharing: vi.fn() }));

function dependencies() {
  return {
    stopProxy: vi.fn().mockResolvedValue(undefined),
    uninstallService: vi.fn<() => ServiceUninstallResult>(() => ({
      installed: false,
      removed: false,
    })),
    uninstallWithSudo: vi.fn().mockReturnValue(false),
    cleanHosts: vi.fn().mockReturnValue(true),
  };
}

describe("isolated cleanup", () => {
  let tmp: string;
  let previousExitCode: typeof process.exitCode;

  beforeEach(() => {
    previousExitCode = process.exitCode;
    process.exitCode = undefined;
    vi.stubEnv("PORTLESS_STATE_DIR", undefined);
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "portless-clean-cli-")));
    dirs.home = path.join(tmp, "user");
    dirs.legacy = path.join(tmp, "legacy");
    for (const dir of [dirs.home, dirs.legacy]) {
      fs.mkdirSync(dir, { mode: 0o700 });
      fs.writeFileSync(path.join(dir, "routes.json"), "[]", { mode: 0o600 });
    }
  });

  afterEach(() => {
    process.exitCode = previousExitCode;
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it.each([["typo"], ["--dry-run", "typo"]])(
    "rejects extra arguments starting with %s",
    async (...extra) => {
      const deps = dependencies();
      const exit = vi.spyOn(process, "exit").mockImplementation(() => {
        throw new Error("exit");
      });
      await expect(handleClean(["clean", ...extra], deps)).rejects.toThrow("exit");
      expect(exit).toHaveBeenCalledWith(1);
      expect(console.error).toHaveBeenCalledWith(expect.stringContaining("Unknown argument"));
      for (const operation of Object.values(deps)) expect(operation).not.toHaveBeenCalled();
    }
  );

  it.each([true, false])(
    "skips a locked directory but selects independent user files (preview %s)",
    async (preview) => {
      const deps = dependencies();
      const lock = path.join(dirs.legacy, "bg", "registry.lock");
      fs.mkdirSync(lock, { recursive: true, mode: 0o700 });
      const good = path.join(dirs.home, "routes.json");
      const skipped = path.join(dirs.legacy, "routes.json");

      await handleClean(preview ? ["clean", "--dry-run"] : ["clean"], deps);

      expect(process.exitCode).toBe(1);
      expect(console.error).toHaveBeenCalledWith(expect.stringContaining(lock));
      expect(fs.existsSync(good)).toBe(preview);
      expect(fs.readFileSync(skipped, "utf8")).toBe("[]");
      expect(fs.existsSync(lock)).toBe(true);
      if (preview) {
        expect(console.log).toHaveBeenCalledWith(`Would remove ${good}`);
        expect(console.log).not.toHaveBeenCalledWith(`Would remove ${skipped}`);
      }
      for (const operation of Object.values(deps)) expect(operation).not.toHaveBeenCalled();
    }
  );

  it("keeps live proxy state when the service cannot be removed safely", async () => {
    const deps = dependencies();
    fs.mkdirSync(path.join(dirs.legacy, "routes.lock"), { mode: 0o700 });
    fs.writeFileSync(path.join(dirs.home, "proxy.pid"), String(process.pid), { mode: 0o600 });
    fs.writeFileSync(path.join(dirs.home, "proxy.port"), "8080", { mode: 0o600 });
    await handleClean(["clean"], deps);
    expect(process.exitCode).toBe(1);
    expect(deps.stopProxy).not.toHaveBeenCalled();
    expect(fs.existsSync(path.join(dirs.home, "routes.json"))).toBe(true);
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining("is active"));
  });

  it("cleans both directories when the service is known to be absent", async () => {
    const deps = dependencies();
    await handleClean(["clean"], deps);
    expect(process.exitCode).toBeUndefined();
    expect(deps.uninstallService).toHaveBeenCalledOnce();
    expect(deps.cleanHosts).toHaveBeenCalledOnce();
    for (const dir of [dirs.home, dirs.legacy])
      expect(fs.existsSync(path.join(dir, "routes.json"))).toBe(false);
  });

  it("retries only outstanding shares after independent route and legacy alias failures", async () => {
    const deps = dependencies();
    const routes = path.join(dirs.home, "routes.json");
    const aliases = path.join(dirs.home, "tunnel-aliases.json");
    const app = { hostname: "app.localhost", port: 4000, pid: process.pid };
    fs.writeFileSync(
      routes,
      JSON.stringify([
        { ...app, tailscaleHttpsPort: 443, ngrokPid: 42001 },
        { ...app, hostname: "other.localhost", ngrokPid: 42002 },
      ])
    );
    fs.writeFileSync(
      aliases,
      JSON.stringify(
        [42003, 42004].map((tunnelPid) => ({
          externalHostname: `helper-${tunnelPid}.example.org`,
          targetHostname: app.hostname,
          managed: true,
          tunnelPid,
          routeOwnerPid: process.pid,
        }))
      ),
      { mode: 0o600 }
    );
    vi.mocked(cleanupRouteSharing).mockImplementationOnce((route) => {
      delete route.ngrokPid;
      throw new Error("Cannot unregister Tailscale");
    });
    vi.mocked(stopTunnelPid).mockImplementationOnce(() => {
      throw new Error("Cannot stop helper");
    });
    await handleClean(["clean"], deps);
    expect(process.exitCode).toBe(1);
    expect(deps.cleanHosts).not.toHaveBeenCalled();
    expect(cleanupRouteSharing).toHaveBeenCalledTimes(2);
    expect(stopTunnelPid).toHaveBeenCalledTimes(2);
    expect(JSON.parse(fs.readFileSync(routes, "utf8"))).toEqual([
      { ...app, tailscaleHttpsPort: 443 },
      { ...app, hostname: "other.localhost" },
    ]);
    expect(JSON.parse(fs.readFileSync(aliases, "utf8"))).toMatchObject([{ tunnelPid: 42003 }]);

    vi.clearAllMocks();
    process.exitCode = undefined;
    await handleClean(["clean"], deps);
    expect(process.exitCode).toBeUndefined();
    expect(cleanupRouteSharing).toHaveBeenCalledExactlyOnceWith(
      { ...app, tailscaleHttpsPort: 443 },
      expect.anything()
    );
    expect(stopTunnelPid).toHaveBeenCalledExactlyOnceWith(42003);
    expect(fs.existsSync(routes)).toBe(false);
    expect(fs.existsSync(aliases)).toBe(false);
  });

  it("preserves state when service discovery fails", async () => {
    const deps = dependencies();
    deps.uninstallService.mockReturnValue({
      installed: false,
      removed: false,
      error: "lookup failed",
    });
    await handleClean(["clean"], deps);
    expect(process.exitCode).toBe(1);
    expect(deps.cleanHosts).not.toHaveBeenCalled();
    expect(fs.existsSync(path.join(dirs.home, "routes.json"))).toBe(true);
  });

  it.each(["clean", "sync"] as const)(
    "never elevates hosts %s for ambiguous markers",
    (command) => {
      const hosts = path.join(tmp, "hosts");
      const content = "127.0.0.1 localhost\n# portless-start\n";
      fs.writeFileSync(hosts, content);
      const elevate = vi.fn();
      expect(updateHosts(command, [], elevate, hosts)).toBe(false);
      expect(elevate).not.toHaveBeenCalled();
      expect(console.error).toHaveBeenCalledWith(expect.stringContaining("# portless-end"));
      expect(fs.readFileSync(hosts, "utf8")).toBe(content);
    }
  );
});
