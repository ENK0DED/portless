import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as path from "node:path";
import {
  buildServiceSpec,
  buildServiceUninstallSudoArgs,
  handleService,
  inspectInstalledServiceNode,
  tryUninstallService,
} from "./service.js";

vi.mock("node:fs", async (importOriginal) => {
  const mod = await importOriginal<typeof import("node:fs")>();
  return {
    ...mod,
    chmodSync: vi.fn(),
    realpathSync: vi.fn(mod.realpathSync),
    existsSync: vi.fn(mod.existsSync),
    mkdirSync: vi.fn(),
    readFileSync: vi.fn(mod.readFileSync),
    rmSync: vi.fn(),
    writeFileSync: vi.fn(),
  };
});

vi.mock("node:os", async (importOriginal) => {
  const mod = await importOriginal<typeof import("node:os")>();
  return { ...mod, userInfo: vi.fn(mod.userInfo), homedir: vi.fn(mod.homedir) };
});

vi.mock("./state-dir.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./state-dir.js")>()),
  requireStateDir: vi.fn(),
}));
import { requireStateDir } from "./state-dir.js";

vi.mock("./certs.js", () => ({
  ensureCerts: vi.fn(() => ({
    certPath: "/fake/server.pem",
    keyPath: "/fake/server-key.pem",
    caPath: "/fake/ca.pem",
    caGenerated: false,
  })),
  isCATrusted: vi.fn(() => true),
  trustCA: vi.fn(() => ({ trusted: true })),
}));

vi.mock("./utils.js", async (importOriginal) => {
  const mod = await importOriginal<typeof import("./utils.js")>();
  return {
    ...mod,
    fixOwnership: vi.fn(),
  };
});

vi.mock("./openssl-path.js", async (importOriginal) => {
  const mod = await importOriginal<typeof import("./openssl-path.js")>();
  return {
    ...mod,
    resolveOpensslBinary: vi.fn(() => "/opt/pinned/bin/openssl"),
    findUserWritableLocation: vi.fn(() => null),
  };
});

vi.mock("./mdns.js", () => ({
  isMdnsSupported: vi.fn(() => ({ supported: true })),
}));

vi.mock("./cli-utils.js", async (importOriginal) => {
  const mod = await importOriginal<typeof import("./cli-utils.js")>();
  return {
    ...mod,
    discoverState: vi.fn(mod.discoverState),
    isProxyRunning: vi.fn(mod.isProxyRunning),
  };
});

const { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } = await import("node:fs");
const { userInfo, homedir } = await import("node:os");
const { isMdnsSupported } = await import("./mdns.js");
const { findUserWritableLocation, resolveOpensslBinary } = await import("./openssl-path.js");
const { discoverState, isProxyRunning } = await import("./cli-utils.js");
beforeEach(() => {
  vi.mocked(discoverState).mockResolvedValue({
    dir: "/tmp/portless-mock",
    tls: true,
    port: 443,
    lanMode: false,
    lanIp: null,
    tld: "localhost",
    tlds: ["localhost"],
  });
  vi.mocked(isProxyRunning).mockResolvedValue(false);
});

const originalPlatform = process.platform;
const originalGetuid = process.getuid;

function setPlatform(platform: NodeJS.Platform): void {
  Object.defineProperty(process, "platform", {
    configurable: true,
    value: platform,
  });
}

function setGetuid(uid: number): void {
  Object.defineProperty(process, "getuid", {
    configurable: true,
    value: () => uid,
  });
}

afterEach(() => {
  Object.defineProperty(process, "platform", {
    configurable: true,
    value: originalPlatform,
  });
  Object.defineProperty(process, "getuid", {
    configurable: true,
    value: originalGetuid,
  });
  vi.mocked(existsSync).mockRestore();
  vi.mocked(homedir).mockRestore();
  vi.mocked(userInfo).mockRestore();
  vi.mocked(mkdirSync).mockRestore();
  vi.mocked(readFileSync).mockRestore();
  vi.mocked(rmSync).mockRestore();
  vi.mocked(writeFileSync).mockRestore();
  vi.mocked(isMdnsSupported).mockReturnValue({ supported: true });
  vi.mocked(resolveOpensslBinary).mockReset();
  vi.mocked(resolveOpensslBinary).mockReturnValue("/opt/pinned/bin/openssl");
  vi.mocked(findUserWritableLocation).mockReset();
  vi.mocked(findUserWritableLocation).mockReturnValue(null);
  delete process.env.PORTLESS_SERVICE_OPENSSL;
  vi.mocked(discoverState).mockReset();

  vi.mocked(isProxyRunning).mockReset();
});

describe("buildServiceSpec", () => {
  it("builds a macOS LaunchDaemon for the HTTPS proxy", () => {
    const spec = buildServiceSpec({
      platform: "darwin",
      nodePath: "/usr/local/bin/node",
      entryScript: "/usr/local/lib/node_modules/@enk0ded/portless/dist/cli.js",
      userHome: "/Users/alice",
      uid: "501",
      gid: "20",
    });

    expect(spec.platform).toBe("darwin");
    if (spec.platform !== "darwin") throw new Error("Expected macOS service spec");
    expect(spec.plistPath).toBe("/Library/LaunchDaemons/sh.portless.proxy.plist");
    expect(spec.programArguments).toEqual([
      "/usr/local/bin/node",
      "/usr/local/lib/node_modules/@enk0ded/portless/dist/cli.js",
      "proxy",
      "start",
      "--foreground",
      "--port",
      "443",
      "--https",
      "--skip-trust",
    ]);
    expect(spec.plist).toContain("<key>RunAtLoad</key>");
    expect(spec.plist).toContain("<key>KeepAlive</key>");
    expect(spec.plist).toContain("<key>PORTLESS_STATE_DIR</key>");
    expect(spec.plist).toContain("<string>/Users/alice/.portless</string>");
    expect(spec.plist).toContain("<key>SUDO_UID</key>");
    expect(spec.plist).toContain("<string>501</string>");
  });

  it("builds a Linux systemd unit for the HTTPS proxy", () => {
    const spec = buildServiceSpec({
      platform: "linux",
      nodePath: "/usr/bin/node",
      entryScript: "/usr/lib/node_modules/@enk0ded/portless/dist/cli.js",
      userHome: "/home/alice",
      uid: "1000",
      gid: "1000",
    });

    expect(spec.platform).toBe("linux");
    if (spec.platform !== "linux") throw new Error("Expected Linux service spec");
    expect(spec.unitPath).toBe("/etc/systemd/system/portless.service");
    expect(spec.execStart).toEqual([
      "/usr/bin/node",
      "/usr/lib/node_modules/@enk0ded/portless/dist/cli.js",
      "proxy",
      "start",
      "--foreground",
      "--port",
      "443",
      "--https",
      "--skip-trust",
    ]);
    expect(spec.unit).toContain("Description=Portless HTTPS proxy");
    expect(spec.unit).toContain('Environment=PORTLESS_STATE_DIR="/home/alice/.portless"');
    expect(spec.unit).toContain('Environment=SUDO_UID="1000"');
    expect(spec.unit).toContain(
      'ExecStart="/usr/bin/node" "/usr/lib/node_modules/@enk0ded/portless/dist/cli.js" "proxy" "start" "--foreground" "--port" "443" "--https" "--skip-trust"'
    );
    expect(spec.unit).toContain("WantedBy=multi-user.target");
  });

  it("uses the user manager and pins executables when Node lives under home", () => {
    const spec = buildServiceSpec({
      platform: "linux",
      nodePath: "/home/alice/.local/bin/node",
      entryScript: "/home/alice/.local/bin/portless",
      userHome: "/home/alice",
      uid: "1000",
      xdgConfigHome: "/home/alice/config",
      opensslPath: "/usr/bin/openssl",
    });
    if (spec.platform !== "linux") throw new Error("Expected Linux");
    expect(spec.scope).toBe("user");
    expect(spec.unitPath).toBe("/home/alice/config/systemd/user/portless.service");
    expect(spec.unit).toContain("WantedBy=default.target");
    expect(spec.unit).toContain("StartLimitBurst=5");
    expect(spec.unit).toContain('PORTLESS_IDLE_EXIT="0"');
    expect(spec.unit).not.toContain("SUDO_UID");
    expect(spec.execStart[0]).toBe("/home/alice/.local/bin/node");
    expect(spec.unit).toContain('PORTLESS_SERVICE_OPENSSL="/usr/bin/openssl"');
  });
  it.each([true, false])(
    "pins Homebrew opt only for an identical resolved executable (%s)",
    async (same) => {
      const fs = await import("node:fs");
      const nodePath = "/opt/homebrew/Cellar/node/24/bin/node";
      const opt = "/opt/homebrew/opt/node/bin/node";
      vi.mocked(existsSync).mockReturnValue(true);
      vi.mocked(fs.realpathSync).mockImplementation((p) =>
        String(p) === opt && same ? nodePath : String(p)
      );
      try {
        const spec = buildServiceSpec({
          platform: "darwin",
          nodePath,
          entryScript: "/opt/portless/cli.js",
          userHome: "/Users/alice",
        });
        if (spec.platform !== "darwin") throw new Error("Expected macOS");
        expect(spec.programArguments[0]).toBe(same ? opt : nodePath);
      } finally {
        vi.mocked(fs.realpathSync).mockRestore();
      }
    }
  );

  it("builds a Windows startup task for the HTTPS proxy", () => {
    const spec = buildServiceSpec({
      platform: "win32",
      nodePath: "C:\\Program Files\\nodejs\\node.exe",
      entryScript: "C:\\Users\\Alice\\AppData\\Roaming\\npm\\node_modules\\portless\\dist\\cli.js",
      userHome: "C:\\Users\\Alice",
    });

    expect(spec.platform).toBe("win32");
    if (spec.platform !== "win32") throw new Error("Expected Windows service spec");
    expect(spec.taskName).toBe("Portless Proxy");
    expect(spec.scriptPath).toBe("C:\\ProgramData\\portless\\service\\portless-service.cmd");
    expect(spec.taskXmlPath).toBe("C:\\ProgramData\\portless\\service\\portless-task.xml");
    expect(spec.createArgs).toEqual([
      "/Create",
      "/TN",
      "Portless Proxy",
      "/XML",
      "C:\\ProgramData\\portless\\service\\portless-task.xml",
      "/F",
    ]);
    expect(spec.taskXml).toContain("<BootTrigger>");
    expect(spec.taskXml).toContain("<UserId>S-1-5-18</UserId>");
    expect(spec.taskXml).toContain("<RunLevel>HighestAvailable</RunLevel>");
    expect(spec.taskXml).toContain("<ExecutionTimeLimit>PT0S</ExecutionTimeLimit>");
    expect(spec.taskXml).toContain("<Command>cmd.exe</Command>");
    expect(spec.taskXml).toContain(
      "<Arguments>/d /s /c &quot;&quot;C:\\ProgramData\\portless\\service\\portless-service.cmd&quot;&quot;</Arguments>"
    );
    expect(spec.script).toContain("PORTLESS_STATE_DIR=C:\\Users\\Alice\\.portless");
    expect(spec.script).toContain('"C:\\Program Files\\nodejs\\node.exe"');
    expect(spec.script).toContain("proxy");
    expect(spec.script).toContain("--port");
    expect(spec.script).toContain("443");
    expect(spec.script).toContain("--https");
    expect(spec.script).toContain("--skip-trust");
  });

  it("preserves PATH in the Windows startup script", () => {
    const spec = buildServiceSpec({
      platform: "win32",
      nodePath: "C:\\nodejs\\node.exe",
      entryScript: "C:\\cli.js",
      userHome: "C:\\Users\\Alice",
      pathEnv: "C:\\Program Files\\Git\\mingw64\\bin;C:\\Tools\\100%Done",
    });

    if (spec.platform !== "win32") throw new Error("Expected Windows service spec");
    expect(spec.script).toContain(
      'set "PATH=C:\\Program Files\\Git\\mingw64\\bin;C:\\Tools\\100%%Done"'
    );
  });

  it("escapes percent signs in Windows batch env values", () => {
    const spec = buildServiceSpec({
      platform: "win32",
      nodePath: "C:\\nodejs\\node.exe",
      entryScript: "C:\\cli.js",
      userHome: "C:\\Users\\100%Done",
    });

    if (spec.platform !== "win32") throw new Error("Expected Windows service spec");
    expect(spec.script).toContain("PORTLESS_STATE_DIR=C:\\Users\\100%%Done\\.portless");
    expect(spec.script).not.toMatch(/(?<!%)%(?!%)/);
  });

  it("uses unconditional KeepAlive in the macOS plist", () => {
    const spec = buildServiceSpec({
      platform: "darwin",
      nodePath: "/usr/local/bin/node",
      entryScript: "/usr/local/lib/portless/cli.js",
      userHome: "/Users/bob",
      uid: "501",
      gid: "20",
    });

    if (spec.platform !== "darwin") throw new Error("Expected macOS service spec");
    expect(spec.plist).toContain("<key>KeepAlive</key>\n  <true/>");
    expect(spec.plist).not.toContain("SuccessfulExit");
  });

  it("persists LAN and wildcard settings in a macOS LaunchDaemon", () => {
    const spec = buildServiceSpec({
      platform: "darwin",
      nodePath: "/usr/local/bin/node",
      entryScript: "/usr/local/lib/portless/cli.js",
      userHome: "/Users/alice",
      uid: "501",
      gid: "20",
      installConfig: {
        proxyPort: 8443,
        lanMode: true,
        lanIp: "192.168.1.42",
        lanIpExplicit: true,
        useWildcard: true,
      },
    });

    if (spec.platform !== "darwin") throw new Error("Expected macOS service spec");
    expect(spec.programArguments).toContain("--lan");
    expect(spec.programArguments).toContain("--ip");
    expect(spec.programArguments).toContain("192.168.1.42");
    expect(spec.programArguments).toContain("--wildcard");
    expect(spec.programArguments).toContain("8443");
    expect(spec.plist).toContain("<key>PORTLESS_LAN</key>");
    expect(spec.plist).toContain("<string>1</string>");
    expect(spec.plist).toContain("<key>PORTLESS_LAN_IP</key>");
    expect(spec.plist).toContain("<string>192.168.1.42</string>");
    expect(spec.plist).toContain("<key>PORTLESS_WILDCARD</key>");
  });

  it("persists no-TLS, custom suffix, and custom state in a Linux service", () => {
    const spec = buildServiceSpec({
      platform: "linux",
      nodePath: "/usr/bin/node",
      entryScript: "/usr/lib/node_modules/@enk0ded/portless/dist/cli.js",
      userHome: "/home/alice",
      uid: "1000",
      gid: "1000",
      installConfig: {
        stateDir: "/srv/portless",
        proxyPort: 8080,
        useHttps: false,
        tld: "test",
        useWildcard: true,
      },
    });

    if (spec.platform !== "linux") throw new Error("Expected Linux service spec");
    expect(spec.execStart).toContain("--no-tls");
    expect(spec.execStart).toContain("--suffix");
    expect(spec.execStart).toContain("test");
    expect(spec.execStart).toContain("--wildcard");
    expect(spec.unit).toContain('Environment=PORTLESS_STATE_DIR="/srv/portless"');
    expect(spec.unit).toContain('Environment=PORTLESS_PORT="8080"');
    expect(spec.unit).toContain('Environment=PORTLESS_HTTPS="0"');
    expect(spec.unit).toContain('Environment=PORTLESS_SUFFIX="test"');
    expect(spec.stateDir).toBe("/srv/portless");
  });

  it("persists a repeated suffix list through PORTLESS_SUFFIX", () => {
    const spec = buildServiceSpec({
      platform: "linux",
      nodePath: "/usr/bin/node",
      entryScript: "/usr/lib/node_modules/@enk0ded/portless/dist/cli.js",
      userHome: "/home/alice",
      installConfig: {
        proxyPort: 8443,
        tld: "test",
        tlds: ["test", "server01.acme.com"],
        tldsExplicit: true,
      },
    });

    if (spec.platform !== "linux") throw new Error("Expected Linux service spec");
    expect(spec.execStart).toContain("--suffix");
    expect(spec.execStart.join(" ")).toContain("--suffix test --suffix server01.acme.com");
    expect(spec.unit).toContain('Environment=PORTLESS_SUFFIX="test,server01.acme.com"');
    expect(spec.unit).not.toContain("PORTLESS_TLD");
  });

  it("preserves an explicit LAN suffix list and appends local", () => {
    const spec = buildServiceSpec({
      platform: "linux",
      nodePath: "/usr/bin/node",
      entryScript: "/usr/lib/node_modules/@enk0ded/portless/dist/cli.js",
      userHome: "/home/alice",
      installConfig: {
        proxyPort: 8443,
        lanMode: true,
        tld: "test",
        tlds: ["test", "server01.acme.com"],
        tldsExplicit: true,
      },
    });

    if (spec.platform !== "linux") throw new Error("Expected Linux service spec");
    expect(spec.execStart.join(" ")).toContain(
      "--lan --suffix test --suffix server01.acme.com --suffix local"
    );
    expect(spec.unit).toContain('Environment=PORTLESS_SUFFIX="test,server01.acme.com,local"');
    expect(spec.unit).toContain('Environment=PORTLESS_LAN="1"');
  });
});

describe("openssl pinning in service definitions", () => {
  const base = {
    nodePath: "/usr/bin/node",
    entryScript: "/usr/lib/node_modules/@enk0ded/portless/dist/cli.js",
    userHome: "/home/alice",
  };
  let exitSpy: ReturnType<typeof vi.spyOn>;
  let logSpy: ReturnType<typeof vi.spyOn>;
  let errorSpy: ReturnType<typeof vi.spyOn>;
  let warnSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    exitSpy = vi.spyOn(process, "exit").mockImplementation(() => {
      throw new Error("process.exit");
    });
    logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    exitSpy.mockRestore();
    logSpy.mockRestore();
    errorSpy.mockRestore();
    warnSpy.mockRestore();
  });

  it("pins openssl in the macOS LaunchDaemon environment", () => {
    const spec = buildServiceSpec({
      ...base,
      platform: "darwin",
      uid: "501",
      gid: "20",
      opensslPath: "/usr/bin/openssl",
    });
    if (spec.platform !== "darwin") throw new Error("Expected macOS service spec");
    expect(spec.plist).toContain("<key>PORTLESS_SERVICE_OPENSSL</key>");
    expect(spec.plist).toContain("<string>/usr/bin/openssl</string>");
  });

  it("pins openssl in the systemd unit", () => {
    const spec = buildServiceSpec({
      ...base,
      platform: "linux",
      opensslPath: "/usr/bin/openssl",
    });
    if (spec.platform !== "linux") throw new Error("Expected Linux service spec");
    expect(spec.unit).toContain('Environment=PORTLESS_SERVICE_OPENSSL="/usr/bin/openssl"');
  });

  it("pins openssl in the Windows SYSTEM task startup script", () => {
    const spec = buildServiceSpec({
      ...base,
      platform: "win32",
      userHome: "C:\\Users\\Alice",
      pathEnv: "C:\\Users\\Alice\\bin;C:\\Windows\\System32",
      opensslPath: "C:\\Program Files\\Git\\mingw64\\bin\\openssl.exe",
    });
    if (spec.platform !== "win32") throw new Error("Expected Windows service spec");
    expect(spec.script).toContain(
      'set "PORTLESS_SERVICE_OPENSSL=C:\\Program Files\\Git\\mingw64\\bin\\openssl.exe"'
    );
  });

  it("does not let extra environment override the pin", () => {
    const spec = buildServiceSpec({
      ...base,
      platform: "linux",
      opensslPath: "/usr/bin/openssl",
      installConfig: { extraEnv: { PORTLESS_SERVICE_OPENSSL: "/tmp/evil/openssl" } },
    });
    if (spec.platform !== "linux") throw new Error("Expected Linux service spec");
    expect(spec.unit).toContain('Environment=PORTLESS_SERVICE_OPENSSL="/usr/bin/openssl"');
    expect(spec.unit).not.toContain("/tmp/evil/openssl");
  });

  it("omits the pin when no openssl path is given", () => {
    const spec = buildServiceSpec({ ...base, platform: "linux" });
    if (spec.platform !== "linux") throw new Error("Expected Linux service spec");
    expect(spec.unit).not.toContain("PORTLESS_SERVICE_OPENSSL");
  });

  it("writes the resolved openssl into the systemd unit on install", async () => {
    setPlatform("linux");
    setGetuid(0);
    vi.mocked(resolveOpensslBinary).mockReturnValue("/usr/bin/openssl");
    const runner = vi.fn(() => ({ status: 0, stdout: "", stderr: "" }));

    await handleService(["service", "install"], { entryScript: "/fake/cli.js", runner });

    const unitWrite = vi
      .mocked(writeFileSync)
      .mock.calls.find(([file]) => file === "/etc/systemd/system/portless.service");
    expect(unitWrite?.[1]).toContain('Environment=PORTLESS_SERVICE_OPENSSL="/usr/bin/openssl"');
  });

  it("fails the install before changing anything when openssl cannot be resolved", async () => {
    setPlatform("linux");
    setGetuid(0);
    vi.mocked(resolveOpensslBinary).mockImplementation(() => {
      throw new Error("The portless service needs a working openssl binary.");
    });
    const runner = vi.fn(() => ({ status: 0, stdout: "", stderr: "" }));

    await expect(
      handleService(["service", "install"], { entryScript: "/fake/cli.js", runner })
    ).rejects.toThrow("process.exit");

    expect(errorSpy.mock.calls.flat().join(" ")).toContain("working openssl binary");
    expect(runner).not.toHaveBeenCalled();
    expect(writeFileSync).not.toHaveBeenCalled();
  });

  it("warns, but still installs, when the resolved openssl is user-writable", async () => {
    setPlatform("linux");
    setGetuid(0);
    vi.mocked(findUserWritableLocation).mockReturnValue("/home/alice/bin");
    const runner = vi.fn(() => ({ status: 0, stdout: "", stderr: "" }));

    await handleService(["service", "install"], { entryScript: "/fake/cli.js", runner });

    expect(warnSpy.mock.calls.flat().join(" ")).toContain("/home/alice/bin");
    expect(
      vi
        .mocked(writeFileSync)
        .mock.calls.some(([file]) => file === "/etc/systemd/system/portless.service")
    ).toBe(true);
  });
});

describe("buildServiceUninstallSudoArgs", () => {
  it("builds a service-scoped sudo command that preserves user state", () => {
    const args = buildServiceUninstallSudoArgs("/fake/cli.js", {
      nodePath: "/usr/bin/node",
      home: "/Users/alice",
      env: {
        PORTLESS_STATE_DIR: "/Users/alice/.portless",
        PORTLESS_DEBUG: "1",
        OTHER_ENV: "ignored",
      },
    });

    expect(args).toEqual([
      "env",
      "PORTLESS_DEBUG=1",
      "HOME=/Users/alice",
      "PORTLESS_STATE_DIR=/Users/alice/.portless",
      "/usr/bin/node",
      "/fake/cli.js",
      "service",
      "uninstall",
    ]);
    expect(args).not.toContain("clean");
  });
});

describe("tryUninstallService", () => {
  it("can establish that no unit is installed for a numeric Linux UID without a username", () => {
    setPlatform("linux");
    setGetuid(1234);
    vi.stubEnv("SUDO_USER", undefined);
    vi.mocked(homedir).mockReturnValue("/home/app");
    vi.mocked(userInfo).mockImplementation(() => {
      throw new Error("No password database entry");
    });
    vi.mocked(existsSync).mockReturnValue(false);
    const runner = vi.fn(() => ({ status: 0 }));
    try {
      expect(tryUninstallService("/fake/cli.js", runner)).toEqual({
        removed: false,
        installed: false,
      });
      expect(userInfo).not.toHaveBeenCalled();
      expect(runner).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("retains a service discovery error when the home directory is unknown", () => {
    setPlatform("linux");
    vi.mocked(homedir).mockImplementation(() => {
      throw new Error("Could not resolve home");
    });
    const runner = vi.fn(() => ({ status: 0 }));
    expect(tryUninstallService("/fake/cli.js", runner)).toMatchObject({
      removed: false,
      error: "Could not resolve home",
    });
    expect(runner).not.toHaveBeenCalled();
  });

  it("returns removed: false when service is not installed", () => {
    vi.mocked(existsSync).mockReturnValue(false);
    const runner = () => ({ status: 1, stdout: "", stderr: "" });
    const result = tryUninstallService("/fake/cli.js", runner);
    expect(result.removed).toBe(false);
    expect(result.installed).toBe(false);
  });

  it("returns removed: false when runner throws", () => {
    setPlatform("linux");
    vi.mocked(existsSync).mockReturnValue(true);
    const runner = () => {
      throw new Error("spawn failed");
    };
    const result = tryUninstallService("/fake/cli.js", runner);
    vi.mocked(existsSync).mockRestore();
    expect(result.removed).toBe(false);
    expect(result.installed).toBe(true);
    expect(result.error).toContain("spawn failed");
  });

  it("marks installed services that need elevation", () => {
    setPlatform("linux");
    vi.mocked(existsSync).mockImplementation((p) => p === "/etc/systemd/system/portless.service");
    vi.mocked(rmSync).mockImplementation(() => {
      const err = new Error("EACCES: permission denied") as NodeJS.ErrnoException;
      err.code = "EACCES";
      throw err;
    });
    const runner = vi.fn(() => ({ status: 0, stdout: "", stderr: "" }));

    const result = tryUninstallService("/fake/cli.js", runner);

    expect(result.removed).toBe(false);
    expect(result.installed).toBe(true);
    expect(result.needsElevation).toBe(true);
  });
});

describe("handleService", () => {
  let exitSpy: ReturnType<typeof vi.spyOn>;
  let logSpy: ReturnType<typeof vi.spyOn>;
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    exitSpy = vi.spyOn(process, "exit").mockImplementation(() => {
      throw new Error("process.exit");
    });
    logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(() => {
    exitSpy.mockRestore();
    logSpy.mockRestore();
    errorSpy.mockRestore();
  });

  it("prints help and exits 0 for --help", async () => {
    const runner = vi.fn(() => ({ status: 0, stdout: "", stderr: "" }));
    await expect(
      handleService(["service", "--help"], { entryScript: "/fake/cli.js", runner })
    ).rejects.toThrow("process.exit");
    expect(exitSpy).toHaveBeenCalledWith(0);
    const output = logSpy.mock.calls.map((c: unknown[]) => c.join(" ")).join("\n");
    expect(output).toContain("portless service");
    expect(output).toContain("service install");
    expect(output).toContain("service uninstall");
    expect(output).toContain("service status");
  });

  it("prints help and exits 0 when no subcommand is given", async () => {
    const runner = vi.fn(() => ({ status: 0, stdout: "", stderr: "" }));
    await expect(
      handleService(["service"], { entryScript: "/fake/cli.js", runner })
    ).rejects.toThrow("process.exit");
    expect(exitSpy).toHaveBeenCalledWith(0);
  });

  it("exits 1 for unknown subcommand", async () => {
    const runner = vi.fn(() => ({ status: 0, stdout: "", stderr: "" }));
    await expect(
      handleService(["service", "bogus"], { entryScript: "/fake/cli.js", runner })
    ).rejects.toThrow("process.exit");
    expect(exitSpy).toHaveBeenCalledWith(1);
    const output = errorSpy.mock.calls.map((c: unknown[]) => c.join(" ")).join("\n");
    expect(output).toContain("bogus");
  });

  it("rejects unsupported LAN service installs before writing a Windows task", async () => {
    setPlatform("win32");
    vi.mocked(isMdnsSupported).mockReturnValue({
      supported: false,
      reason: "mDNS publishing is not supported on this platform",
    });
    const runner = vi.fn(() => ({ status: 0, stdout: "", stderr: "" }));

    await expect(
      handleService(["service", "install", "--lan"], {
        entryScript: "/fake/cli.js",
        runner,
      })
    ).rejects.toThrow("process.exit");

    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(runner).not.toHaveBeenCalled();
    expect(mkdirSync).not.toHaveBeenCalled();
    expect(writeFileSync).not.toHaveBeenCalled();
    const output = errorSpy.mock.calls.map((c: unknown[]) => c.join(" ")).join("\n");
    expect(output).toContain("LAN mode requires mDNS publishing");
  });

  it("registers the Windows task with no execution time limit before starting it", async () => {
    setPlatform("win32");
    const originalUserProfile = process.env.USERPROFILE;
    const originalProgramData = process.env.ProgramData;
    process.env.USERPROFILE = "C:\\Users\\Alice";
    process.env.ProgramData = "C:\\ProgramData";
    const runner = vi.fn((_: string, _args: string[]) => ({
      status: 0,
      stdout: "",
      stderr: "",
    }));

    try {
      await handleService(["service", "install"], {
        entryScript: "C:\\cli.js",
        runner,
      });
    } finally {
      if (originalUserProfile === undefined) {
        delete process.env.USERPROFILE;
      } else {
        process.env.USERPROFILE = originalUserProfile;
      }
      if (originalProgramData === undefined) {
        delete process.env.ProgramData;
      } else {
        process.env.ProgramData = originalProgramData;
      }
    }

    const calls = runner.mock.calls.map(([command, args]) => ({ command, args }));
    const createIndex = calls.findIndex(
      (call) => call.command === "schtasks" && call.args[0] === "/Create"
    );
    const runIndex = calls.findIndex(
      (call) => call.command === "schtasks" && call.args[0] === "/Run"
    );
    const taskXmlWrite = vi
      .mocked(writeFileSync)
      .mock.calls.find(
        ([file]) => file === "C:\\ProgramData\\portless\\service\\portless-task.xml"
      );

    expect(createIndex).toBeGreaterThanOrEqual(0);
    expect(runIndex).toBeGreaterThan(createIndex);
    expect(calls.some((call) => call.command === "powershell.exe")).toBe(false);
    expect(taskXmlWrite?.[1]).toContain("<ExecutionTimeLimit>PT0S</ExecutionTimeLimit>");
    expect(taskXmlWrite?.[2]).toBe("utf16le");
  });

  it("does not start a Windows task when atomic registration fails", async () => {
    setPlatform("win32");
    const originalUserProfile = process.env.USERPROFILE;
    const originalProgramData = process.env.ProgramData;
    process.env.USERPROFILE = "C:\\Users\\Alice";
    process.env.ProgramData = "C:\\ProgramData";
    const runner = vi.fn((command: string, args: string[]) => ({
      status: command === "schtasks" && args[0] === "/Create" ? 1 : 0,
      stdout: "",
      stderr: command === "schtasks" && args[0] === "/Create" ? "registration failed" : "",
    }));

    try {
      await expect(
        handleService(["service", "install"], {
          entryScript: "C:\\cli.js",
          runner,
        })
      ).rejects.toThrow("process.exit");
    } finally {
      if (originalUserProfile === undefined) {
        delete process.env.USERPROFILE;
      } else {
        process.env.USERPROFILE = originalUserProfile;
      }
      if (originalProgramData === undefined) {
        delete process.env.ProgramData;
      } else {
        process.env.ProgramData = originalProgramData;
      }
    }

    const calls = runner.mock.calls.map(([command, args]) => ({ command, args }));
    expect(calls.some((call) => call.command === "powershell.exe")).toBe(false);
    expect(calls.some((call) => call.command === "schtasks" && call.args[0] === "/Run")).toBe(
      false
    );
    expect(errorSpy.mock.calls.flat().join(" ")).toContain("registration failed");
  });

  it("does not stop the previous Windows task when replacement registration fails", async () => {
    setPlatform("win32");
    const originalUserProfile = process.env.USERPROFILE;
    const originalProgramData = process.env.ProgramData;
    process.env.USERPROFILE = "C:\\Users\\Alice";
    process.env.ProgramData = "C:\\ProgramData";
    const runner = vi.fn((command: string, args: string[]) => ({
      status: command === "schtasks" && args[0] === "/Create" ? 1 : 0,
      stdout: "",
      stderr: command === "schtasks" && args[0] === "/Create" ? "registration failed" : "",
    }));

    try {
      await expect(
        handleService(["service", "install"], {
          entryScript: "C:\\cli.js",
          runner,
        })
      ).rejects.toThrow("process.exit");
    } finally {
      if (originalUserProfile === undefined) {
        delete process.env.USERPROFILE;
      } else {
        process.env.USERPROFILE = originalUserProfile;
      }
      if (originalProgramData === undefined) {
        delete process.env.ProgramData;
      } else {
        process.env.ProgramData = originalProgramData;
      }
    }

    const taskCalls = runner.mock.calls
      .filter(([command]) => command === "schtasks")
      .map(([, args]) => args[0]);
    expect(taskCalls).toEqual(["/Create"]);
    expect(taskCalls).not.toContain("/Delete");
    expect(
      runner.mock.calls.some(
        ([command, args]) =>
          command === process.execPath && args.join(" ") === "C:\\cli.js proxy stop --port 443"
      )
    ).toBe(false);
  });

  it("keeps an atomically registered Windows task when immediate start fails", async () => {
    setPlatform("win32");
    const originalUserProfile = process.env.USERPROFILE;
    const originalProgramData = process.env.ProgramData;
    process.env.USERPROFILE = "C:\\Users\\Alice";
    process.env.ProgramData = "C:\\ProgramData";
    const runner = vi.fn((command: string, args: string[]) => ({
      status: command === "schtasks" && args[0] === "/Run" ? 1 : 0,
      stdout: "",
      stderr: "",
    }));

    try {
      await handleService(["service", "install"], {
        entryScript: "C:\\cli.js",
        runner,
      });
    } finally {
      if (originalUserProfile === undefined) {
        delete process.env.USERPROFILE;
      } else {
        process.env.USERPROFILE = originalUserProfile;
      }
      if (originalProgramData === undefined) {
        delete process.env.ProgramData;
      } else {
        process.env.ProgramData = originalProgramData;
      }
    }

    const calls = runner.mock.calls.map(([command, args]) => ({ command, args }));
    expect(calls.some((call) => call.command === "schtasks" && call.args[0] === "/Create")).toBe(
      true
    );
    expect(calls.some((call) => call.command === "schtasks" && call.args[0] === "/Delete")).toBe(
      false
    );
    expect(logSpy.mock.calls.flat().join(" ")).toContain("Portless service installed.");
  });

  it("removes Windows service files even when no task was registered", async () => {
    setPlatform("win32");
    const originalUserProfile = process.env.USERPROFILE;
    const originalProgramData = process.env.ProgramData;
    process.env.USERPROFILE = "C:\\Users\\Alice";
    process.env.ProgramData = "C:\\ProgramData";
    const runner = vi.fn((_: string, _args: string[]) => ({
      status: 1,
      stdout: "",
      stderr: "",
    }));

    try {
      await handleService(["service", "uninstall"], {
        entryScript: "C:\\cli.js",
        runner,
      });
    } finally {
      if (originalUserProfile === undefined) {
        delete process.env.USERPROFILE;
      } else {
        process.env.USERPROFILE = originalUserProfile;
      }
      if (originalProgramData === undefined) {
        delete process.env.ProgramData;
      } else {
        process.env.ProgramData = originalProgramData;
      }
    }

    expect(rmSync).toHaveBeenCalledWith("C:\\ProgramData\\portless\\service", {
      recursive: true,
      force: true,
    });
  });

  it("repeated Windows installs always register the PT0S task definition", async () => {
    setPlatform("win32");
    const originalUserProfile = process.env.USERPROFILE;
    const originalProgramData = process.env.ProgramData;
    process.env.USERPROFILE = "C:\\Users\\Alice";
    process.env.ProgramData = "C:\\ProgramData";
    const runner = vi.fn((_: string, _args: string[]) => ({
      status: 0,
      stdout: "",
      stderr: "",
    }));

    try {
      await handleService(["service", "install"], {
        entryScript: "C:\\cli.js",
        runner,
      });
      await handleService(["service", "install"], {
        entryScript: "C:\\cli.js",
        runner,
      });
    } finally {
      if (originalUserProfile === undefined) {
        delete process.env.USERPROFILE;
      } else {
        process.env.USERPROFILE = originalUserProfile;
      }
      if (originalProgramData === undefined) {
        delete process.env.ProgramData;
      } else {
        process.env.ProgramData = originalProgramData;
      }
    }

    const taskXmlWrites = vi
      .mocked(writeFileSync)
      .mock.calls.filter(
        ([file]) => file === "C:\\ProgramData\\portless\\service\\portless-task.xml"
      );
    const createCalls = runner.mock.calls.filter(
      ([command, args]) => command === "schtasks" && args[0] === "/Create"
    );
    expect(taskXmlWrites).toHaveLength(2);
    expect(
      taskXmlWrites.every(([, content]) =>
        String(content).includes("<ExecutionTimeLimit>PT0S</ExecutionTimeLimit>")
      )
    ).toBe(true);
    expect(taskXmlWrites.every(([, , encoding]) => encoding === "utf16le")).toBe(true);
    expect(createCalls).toHaveLength(2);
    expect(createCalls.every(([, args]) => args.includes("/XML"))).toBe(true);
  });

  describe("systemd user unit search path", () => {
    const originalExecPath = process.execPath;
    const args = ["service", "install", "--no-tls", "--port", "8443"];
    const unitDir = "/home/alice/config/systemd/user";
    const query = ["--user", "show", "-p", "UnitPath", "--value"];

    beforeEach(() => {
      setPlatform("linux");
      setGetuid(1234);
      vi.stubEnv("XDG_CONFIG_HOME", "/home/alice/config");
      vi.stubEnv("SUDO_USER", undefined);
      process.execPath = "/home/alice/.local/bin/node";
      vi.mocked(homedir).mockReturnValue("/home/alice");
      vi.mocked(existsSync).mockReturnValue(false);
      vi.mocked(requireStateDir).mockClear();
    });

    afterEach(() => {
      process.execPath = originalExecPath;
      vi.unstubAllEnvs();
    });

    it("refuses a shell-only XDG directory before stopping a proxy or writing state", async () => {
      const runner = vi.fn((_command: string, commandArgs: string[]) => ({
        status: 0,
        stdout: commandArgs.includes("show-environment")
          ? "HOME=/home/alice\nXDG_CONFIG_HOME=/home/alice/.config\n"
          : `${unitDir}.control /home/alice/.config/systemd/user /etc/systemd/user\n`,
      }));
      await expect(handleService(args, { entryScript: "/fake/cli.js", runner })).rejects.toThrow(
        "process.exit"
      );
      expect(errorSpy.mock.calls.flat().join(" ")).toContain("XDG_CONFIG_HOME");
      expect(runner.mock.calls).toEqual([
        ["systemctl", query],
        ["systemctl", ["--user", "show-environment"]],
      ]);
      expect(discoverState).not.toHaveBeenCalled();
      expect(requireStateDir).not.toHaveBeenCalled();
      expect(mkdirSync).not.toHaveBeenCalled();
      expect(writeFileSync).not.toHaveBeenCalled();
    });

    it("fails safely if the manager cannot be queried", async () => {
      const runner = vi.fn(() => ({ status: 1, stderr: "Failed to connect to bus" }));
      await expect(handleService(args, { entryScript: "/fake/cli.js", runner })).rejects.toThrow(
        "process.exit"
      );
      expect(errorSpy.mock.calls.flat().join(" ")).toContain("Failed to connect to bus");
      expect(runner.mock.calls).toEqual([["systemctl", query]]);
      expect(requireStateDir).not.toHaveBeenCalled();
      expect(writeFileSync).not.toHaveBeenCalled();
    });

    it("respects a manager override that omits the standard search paths", async () => {
      const runner = vi.fn((_command: string, commandArgs: string[]) => ({
        status: 0,
        stdout: commandArgs.includes("show-environment")
          ? "XDG_CONFIG_HOME=/home/alice/config\nSYSTEMD_UNIT_PATH=/custom/units\n"
          : "/custom/units\n",
      }));
      await expect(handleService(args, { entryScript: "/fake/cli.js", runner })).rejects.toThrow(
        "process.exit"
      );
      expect(errorSpy.mock.calls.flat().join(" ")).toContain("unit search path");
      expect(writeFileSync).not.toHaveBeenCalled();
    });

    it("allows an empty default configuration directory for a first install", async () => {
      vi.stubEnv("XDG_CONFIG_HOME", undefined);
      const runner = vi.fn((_command: string, commandArgs: string[]) => ({
        status: 0,
        stdout: commandArgs.includes("show-environment")
          ? "HOME=/home/alice\n"
          : "/etc/systemd/user\n",
      }));
      await handleService(args, { entryScript: "/fake/cli.js", runner });
      expect(writeFileSync).toHaveBeenCalledWith(
        "/home/alice/.config/systemd/user/portless.service",
        expect.stringContaining("ExecStart=")
      );
      expect(exitSpy).not.toHaveBeenCalled();
    });

    it.each([true, false])(
      "preserves an XDG unit path supported by the manager (listed %s)",
      async (listed) => {
        const runner = vi.fn((_command: string, commandArgs: string[]) => ({
          status: 0,
          stdout: commandArgs.includes("show-environment")
            ? "HOME=/home/alice\nXDG_CONFIG_HOME=/home/alice/config\n"
            : listed
              ? `/etc/systemd/user ${unitDir} /usr/lib/systemd/user\n`
              : "/etc/systemd/user\n",
        }));
        await handleService(args, { entryScript: "/fake/cli.js", runner });
        expect(runner.mock.calls[0]).toEqual(["systemctl", query]);
        expect(runner.mock.calls.some(([, a]) => a.includes("show-environment"))).toBe(!listed);
        expect(writeFileSync).toHaveBeenCalledWith(
          `${unitDir}/portless.service`,
          expect.stringContaining("ExecStart=")
        );
        expect(runner).toHaveBeenCalledWith("systemctl", ["--user", "restart", "portless.service"]);
        expect(exitSpy).not.toHaveBeenCalled();
      }
    );
  });

  it("uses the installed user unit for status and uninstall even from a different Node installation", async () => {
    setPlatform("linux");
    setGetuid(1234);
    vi.stubEnv("XDG_CONFIG_HOME", "/home/alice/config");
    vi.stubEnv("SUDO_USER", undefined);
    const unitPath = "/home/alice/config/systemd/user/portless.service";
    vi.mocked(existsSync).mockImplementation((file) => file === unitPath);
    vi.mocked(readFileSync).mockImplementation(() => "");
    const runner = vi.fn(() => ({ status: 0, stdout: "", stderr: "" }));
    const options = { entryScript: "/fake/cli.js", runner };
    try {
      await handleService(["service", "status"], options);
      await handleService(["service", "uninstall"], options);
      expect(runner).toHaveBeenCalledWith("systemctl", ["--user", "is-active", "portless.service"]);
      expect(runner).toHaveBeenCalledWith("systemctl", [
        "--user",
        "disable",
        "--now",
        "portless.service",
      ]);
      expect(runner).toHaveBeenCalledWith("systemctl", ["--user", "daemon-reload"]);
      expect(rmSync).toHaveBeenCalledWith(unitPath, { force: true });
      expect(exitSpy).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("stops an existing proxy before restarting the Linux service", async () => {
    setPlatform("linux");
    setGetuid(0);
    const runner = vi.fn((_: string, _args: string[]) => ({
      status: 0,
      stdout: "",
      stderr: "",
    }));

    await handleService(["service", "install"], {
      entryScript: "/fake/cli.js",
      runner,
    });

    const calls = runner.mock.calls.map(([command, args]) => ({ command, args }));
    const stopIndex = calls.findIndex(
      (call) =>
        call.command === process.execPath &&
        call.args.join(" ") === "/fake/cli.js proxy stop --port 443"
    );
    const restartIndex = calls.findIndex(
      (call) => call.command === "systemctl" && call.args.join(" ") === "restart portless.service"
    );

    expect(stopIndex).toBeGreaterThanOrEqual(0);
    expect(restartIndex).toBeGreaterThan(stopIndex);
  });

  it("uses install flags when stopping an existing proxy before restart", async () => {
    setPlatform("linux");
    setGetuid(0);
    const runner = vi.fn((_: string, _args: string[]) => ({
      status: 0,
      stdout: "",
      stderr: "",
    }));

    await handleService(["service", "install", "--port", "8443", "--wildcard"], {
      entryScript: "/fake/cli.js",
      runner,
    });

    const calls = runner.mock.calls.map(([command, args]) => ({ command, args }));
    expect(calls).toContainEqual({
      command: process.execPath,
      args: ["/fake/cli.js", "proxy", "stop", "--port", "8443"],
    });
  });

  it("stops the discovered proxy before a different install port", async () => {
    setPlatform("linux");
    setGetuid(0);
    const currentPort = 19000;
    const targetPort = 19001;
    vi.mocked(discoverState).mockResolvedValue({
      dir: "/tmp/portless-service-current-test",
      port: currentPort,
      tls: true,
      tld: "localhost",
      tlds: ["localhost"],
      lanMode: false,
      lanIp: null,
    });
    vi.mocked(isProxyRunning).mockImplementation(async (port) => port === currentPort);
    const runner = vi.fn((_: string, _args: string[]) => ({
      status: 0,
      stdout: "",
      stderr: "",
    }));

    await handleService(["service", "install", "--port", targetPort.toString()], {
      entryScript: "/fake/cli.js",
      runner,
    });

    const stopPorts = runner.mock.calls
      .filter(
        ([command, args]) =>
          command === process.execPath &&
          args[0] === "/fake/cli.js" &&
          args[1] === "proxy" &&
          args[2] === "stop"
      )
      .map(([, args]) => args[4]);
    expect(stopPorts).toEqual([currentPort.toString(), targetPort.toString()]);
  });

  it("does not validate proxy env while uninstalling", async () => {
    setPlatform("linux");
    setGetuid(0);
    const originalPort = process.env.PORTLESS_PORT;
    const originalSuffix = process.env.PORTLESS_SUFFIX;
    process.env.PORTLESS_PORT = "abc";
    process.env.PORTLESS_SUFFIX = "bad_name";
    const runner = vi.fn((_: string, _args: string[]) => ({
      status: 0,
      stdout: "",
      stderr: "",
    }));

    try {
      await handleService(["service", "uninstall"], {
        entryScript: "/fake/cli.js",
        runner,
      });
    } finally {
      if (originalPort === undefined) {
        delete process.env.PORTLESS_PORT;
      } else {
        process.env.PORTLESS_PORT = originalPort;
      }
      if (originalSuffix === undefined) {
        delete process.env.PORTLESS_SUFFIX;
      } else {
        process.env.PORTLESS_SUFFIX = originalSuffix;
      }
    }

    expect(exitSpy).not.toHaveBeenCalled();
    expect(runner).toHaveBeenCalledWith("systemctl", ["disable", "--now", "portless.service"]);
  });

  it("normalizes relative install paths before writing the Linux service", async () => {
    setPlatform("linux");
    setGetuid(0);
    const runner = vi.fn((_: string, _args: string[]) => ({
      status: 0,
      stdout: "",
      stderr: "",
    }));

    await handleService(
      [
        "service",
        "install",
        "--state-dir",
        "relative-state",
        "--cert",
        "cert.pem",
        "--key",
        "key.pem",
      ],
      {
        entryScript: "/fake/cli.js",
        runner,
      }
    );

    const stateDir = path.resolve("relative-state");
    const certPath = path.resolve("cert.pem");
    const keyPath = path.resolve("key.pem");
    const systemdStateDir = stateDir.replace(/\\/g, "\\\\");
    const systemdCertPath = certPath.replace(/\\/g, "\\\\");
    const systemdKeyPath = keyPath.replace(/\\/g, "\\\\");
    const unitWrite = vi
      .mocked(writeFileSync)
      .mock.calls.find(([file]) => file === "/etc/systemd/system/portless.service");
    const unit = String(unitWrite?.[1] ?? "");

    expect(requireStateDir).toHaveBeenCalledWith(stateDir);
    expect(unit).toContain(`Environment=PORTLESS_STATE_DIR="${systemdStateDir}"`);
    expect(unit).toContain(`"--cert" "${systemdCertPath}" "--key" "${systemdKeyPath}"`);
  });

  it("prints installed service config from a Linux unit", async () => {
    setPlatform("linux");
    setGetuid(0);
    const installedSpec = buildServiceSpec({
      platform: "linux",
      nodePath: process.execPath,
      entryScript: "/fake/cli.js",
      userHome: "/home/alice",
      installConfig: {
        stateDir: "/srv/portless",
        proxyPort: 8443,
        useHttps: false,
        lanMode: true,
        lanIp: "192.168.1.42",
        lanIpExplicit: true,
        useWildcard: true,
      },
    });
    if (installedSpec.platform !== "linux") throw new Error("Expected Linux service spec");

    vi.mocked(existsSync).mockImplementation((file) => file === installedSpec.unitPath);
    vi.mocked(readFileSync).mockImplementation((file) => {
      if (file === installedSpec.unitPath) return installedSpec.unit;
      return "";
    });
    const runner = vi.fn((command: string, args: string[]) => {
      if (command === "systemctl" && args[0] === "is-enabled") {
        return { status: 0, stdout: "enabled\n", stderr: "" };
      }
      if (command === "systemctl" && args[0] === "is-active") {
        return { status: 1, stdout: "inactive\n", stderr: "" };
      }
      return { status: 0, stdout: "", stderr: "" };
    });

    await handleService(["service", "status"], {
      entryScript: "/fake/cli.js",
      runner,
    });

    const output = logSpy.mock.calls.map((c: unknown[]) => c.join(" ")).join("\n");
    expect(output).toContain("Proxy on 8443");
    expect(output).toContain("HTTPS: no");
    expect(output).toContain("Suffixes: .local");
    expect(output).toContain("LAN mode: yes");
    expect(output).toContain("LAN IP: 192.168.1.42");
    expect(output).toContain("Wildcard: yes");
    expect(output).toContain("State directory: /srv/portless");
  });

  describe("pinned Node binary", () => {
    function installLinuxUnit(nodePath: string, nodeExists: boolean) {
      setPlatform("linux");
      setGetuid(0);
      const installedSpec = buildServiceSpec({
        platform: "linux",
        nodePath,
        entryScript: "/fake/cli.js",
        userHome: "/home/alice",
        uid: "0",
        installConfig: { stateDir: "/srv/portless", proxyPort: 8443, useHttps: false },
      });
      if (installedSpec.platform !== "linux") throw new Error("Expected Linux service spec");
      vi.mocked(existsSync).mockImplementation(
        (file) => file === installedSpec.unitPath || (nodeExists && file === nodePath)
      );
      vi.mocked(readFileSync).mockImplementation((file) =>
        file === installedSpec.unitPath ? installedSpec.unit : ""
      );
    }

    const statusRunner = vi.fn((command: string, args: string[]) => ({
      status: command === "systemctl" && args[0] === "is-active" ? 1 : 0,
      stdout: "",
      stderr: "",
    }));

    it("reports a missing pinned Node binary in service status", async () => {
      installLinuxUnit("/home/alice/.nvm/versions/node/v24.0.0/bin/node", false);

      await handleService(["service", "status"], {
        entryScript: "/fake/cli.js",
        runner: statusRunner,
      });

      const output = logSpy.mock.calls.map((c: unknown[]) => c.join(" ")).join("\n");
      expect(output).toContain(
        "Node binary: /home/alice/.nvm/versions/node/v24.0.0/bin/node (missing; re-run `portless service install`)"
      );
    });

    it("prints the pinned Node binary without a warning when it exists", async () => {
      installLinuxUnit("/usr/bin/node", true);

      await handleService(["service", "status"], {
        entryScript: "/fake/cli.js",
        runner: statusRunner,
      });

      const output = logSpy.mock.calls.map((c: unknown[]) => c.join(" ")).join("\n");
      expect(output).toContain("Node binary: /usr/bin/node");
      expect(output).not.toContain("missing");
    });

    it("inspectInstalledServiceNode reads the definition back", () => {
      installLinuxUnit("/opt/node/bin/node", false);
      expect(inspectInstalledServiceNode()).toEqual({ path: "/opt/node/bin/node", exists: false });

      installLinuxUnit("/opt/node/bin/node", true);
      expect(inspectInstalledServiceNode()).toEqual({ path: "/opt/node/bin/node", exists: true });
    });

    it("inspectInstalledServiceNode returns undefined when nothing is installed", () => {
      setPlatform("linux");
      vi.mocked(existsSync).mockImplementation(() => false);
      expect(inspectInstalledServiceNode()).toBeUndefined();
    });
  });
});
