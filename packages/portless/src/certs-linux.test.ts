import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as crypto from "node:crypto";
import * as childProcess from "node:child_process";
import {
  ensureCerts,
  getCATrustCapabilities,
  isCATrusted,
  nssCertutilMissingWarning,
  trustCA,
  untrustCA,
} from "./certs.js";
import type * as windowsCA from "./windows-ca.js";

const store = vi.hoisted(() => ({ wsl: false, windows: false }));

vi.mock("./windows-ca.js", async (importOriginal) => ({
  ...(await importOriginal<typeof windowsCA>()),
  isWSL: () => store.wsl,
  wslWindowsCAStoreOptions: () => ({}),
  isWindowsCATrusted: () => store.windows,
  trustWindowsCA: () => {
    store.windows = true;
  },
  untrustWindowsCA: () => {
    store.windows = false;
    return { removed: true };
  },
}));

// Make the module namespaces spy-able so system trust and NSS operations stay
// isolated from the developer's machine: nothing here touches a real store.
vi.mock("node:fs", async (importOriginal) => ({
  ...(await importOriginal<typeof fs>()),
}));
vi.mock("node:child_process", async (importOriginal) => ({
  ...(await importOriginal<typeof childProcess>()),
}));

describe.skipIf(process.platform !== "linux")("Linux browser CA trust", () => {
  let home: string;
  let stateDir: string;
  let ca: string;
  let systemCA: string | undefined;
  let bundleOverride: string | undefined;
  const bundlePath = "/etc/ssl/certs/ca-certificates.crt";
  let databases: Map<string, Map<string, { pem: string; trust: string }>>;
  let certutilError: Error | undefined;
  let nssUsers: (string | undefined)[];
  let updateCommands: string[];
  let realDB: string | undefined;
  const certDir = "/usr/local/share/ca-certificates";
  const systemPath = `${certDir}/portless-ca.crt`;

  function createDB(relativePath = ".local/share/pki/nssdb") {
    const db = path.join(home, relativePath);
    fs.mkdirSync(db, { recursive: true });
    databases.set(db, new Map());
    return databases.get(db)!;
  }

  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "portless-nss-test-"));
    stateDir = path.join(home, ".portless");
    fs.mkdirSync(stateDir, { mode: 0o700 });
    ensureCerts(stateDir);
    ca = fs.readFileSync(path.join(stateDir, "ca.pem"), "utf-8");
    systemCA = ca;
    bundleOverride = undefined;
    databases = new Map();
    nssUsers = [];
    updateCommands = [];
    certutilError = undefined;
    realDB = undefined;
    store.wsl = false;
    store.windows = false;
    vi.stubEnv("HOME", home);
    vi.stubEnv("SUDO_USER", "");

    const readFile = fs.readFileSync;
    const access = fs.accessSync;
    const copy = fs.copyFileSync;
    const unlink = fs.unlinkSync;
    const exists = fs.existsSync;
    vi.spyOn(fs, "readFileSync").mockImplementation((file, options) => {
      if (file === bundlePath) return bundleOverride ?? systemCA ?? "";
      if (file === "/etc/os-release")
        return 'ID=linuxmint\nID_LIKE="ubuntu debian"\nARCHITECTURE=aarch64\n';
      if (file === systemPath && systemCA !== undefined) return systemCA;
      return readFile(file, options);
    });
    vi.spyOn(fs, "existsSync").mockImplementation((file) => {
      if (file === systemPath) return systemCA !== undefined;
      if (file === certDir) return true;
      return exists(file);
    });
    vi.spyOn(fs, "accessSync").mockImplementation((file, mode) => {
      if (file === bundlePath) return;
      if (file === systemPath) {
        if (systemCA === undefined) throw new Error("not installed");
        return;
      }
      access(file, mode);
    });
    vi.spyOn(fs, "copyFileSync").mockImplementation((src, dest, mode) => {
      if (dest === systemPath) systemCA = readFile(src, "utf-8");
      else copy(src, dest, mode);
    });
    vi.spyOn(fs, "unlinkSync").mockImplementation((file) => {
      if (file === systemPath) systemCA = undefined;
      else unlink(file);
    });
    const exec = childProcess.execFileSync;
    vi.spyOn(childProcess, "execFileSync").mockImplementation((command, args, options) => {
      let user: string | undefined;
      if (command === "sudo") {
        user = args![1];
        command = "certutil";
        args = args!.slice(args!.indexOf("certutil") + 1);
      }
      if (command === "update-ca-certificates") {
        updateCommands.push(command);
        return "";
      }
      if (command !== "certutil") return exec(command, args, options);
      nssUsers.push(user);
      if (certutilError) throw certutilError;
      const dbPath = args![args!.indexOf("-d") + 1].replace(/^sql:/, "");
      if (realDB && dbPath === realDB) return exec(command, args, options);
      const db = databases.get(dbPath);
      if (!db) throw new Error("NSS database unavailable");
      const nickname = args!.includes("-n") ? args![args!.indexOf("-n") + 1] : undefined;
      if (args!.includes("-A")) {
        const pem = String(options!.input);
        // NSS keeps the original nickname when the same certificate is reimported.
        const existing = [...db].find(([, cert]) => cert.pem === pem);
        db.set(existing?.[0] ?? nickname!, { pem, trust: args![args!.indexOf("-t") + 1] });
        return "";
      }
      if (args!.includes("-D")) {
        if (!db.delete(nickname!)) throw new Error("certificate not found");
        return "";
      }
      if (nickname) {
        const cert = db.get(nickname);
        if (!cert) throw new Error("certificate not found");
        return cert.pem;
      }
      return [...db].map(([name, cert]) => `${name}    ${cert.trust}`).join("\n");
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    fs.rmSync(home, { recursive: true, force: true });
  });

  it("reports the detected trust mechanisms and active database", () => {
    store.wsl = true;
    createDB();
    expect(getCATrustCapabilities()).toEqual({
      automatic: true,
      systemStore: "update-ca-certificates",
      bundlePath,
      nssDatabase: path.join(home, ".local/share/pki/nssdb"),
      windowsStore: true,
    });
  });

  it("checks Windows directly despite a matching marker", () => {
    const platform = process.platform;
    fs.writeFileSync(
      path.join(stateDir, "ca.trusted"),
      crypto.createHash("sha256").update(ca).digest("hex")
    );
    try {
      Object.defineProperty(process, "platform", { value: "win32" });
      expect(isCATrusted(stateDir)).toBe(false);
      store.windows = true;
      expect(isCATrusted(stateDir)).toBe(true);
    } finally {
      Object.defineProperty(process, "platform", { value: platform });
    }
  });

  it("requires the actual CA in the compiled bundle after a successful update", () => {
    bundleOverride = fs.readFileSync(path.join(stateDir, "server.pem"), "utf8");
    expect(isCATrusted(stateDir)).toBe(false);
    expect(trustCA(stateDir)).toMatchObject({
      trusted: false,
      error: expect.stringContaining("active CA bundle"),
    });
    bundleOverride += ca.replaceAll("\n", "\r\n");
    expect(isCATrusted(stateDir)).toBe(false);
    expect(trustCA(stateDir)).toEqual({ trusted: true });
    expect(isCATrusted(stateDir)).toBe(true);
    expect(updateCommands).toHaveLength(2);
  });

  it("retains the retry marker if cleanup leaves the CA in the bundle", () => {
    bundleOverride = ca;
    expect(untrustCA(stateDir).removed).toBe(false);
    expect(fs.existsSync(path.join(stateDir, "ca.trust-refresh-pending"))).toBe(true);
    bundleOverride = "";
    expect(untrustCA(stateDir)).toEqual({ removed: true });
    expect(updateCommands).toHaveLength(2);
  });

  it("does not treat system trust or an old marker as browser trust", () => {
    createDB();
    fs.writeFileSync(
      path.join(stateDir, "ca.trusted"),
      crypto.createHash("sha256").update(ca).digest("hex")
    );
    expect(isCATrusted(stateDir)).toBe(false);
  });

  it("trusts the active browser DB and notices SSL trust removal despite its marker", () => {
    const db = createDB();
    expect(trustCA(stateDir)).toEqual({ trusted: true });
    expect([...db.values()]).toEqual([{ pem: ca, trust: "C,," }]);
    expect(isCATrusted(stateDir)).toBe(true);
    [...db.values()][0].trust = ",,";
    expect(isCATrusted(stateDir)).toBe(false);
    expect(untrustCA(stateDir)).toEqual({ removed: true });
    expect([...db.keys()]).toEqual([]);
  });

  it("prefers the existing legacy DB over the new default", () => {
    const modern = createDB();
    const legacy = createDB(".pki/nssdb");
    expect(trustCA(stateDir)).toEqual({ trusted: true });
    expect([...legacy.values()]).toEqual([{ pem: ca, trust: "C,," }]);
    expect([...modern.values()]).toEqual([]);
  });

  it("recognizes an existing TLS-trusted alias without importing or deleting it", () => {
    const db = createDB();
    db.set("My local CA", { pem: ca, trust: "CT,," });
    expect(isCATrusted(stateDir, { everyStore: true })).toBe(true);
    expect(trustCA(stateDir)).toEqual({ trusted: true });
    expect(db.get("My local CA")?.trust).toBe("CT,,");
    expect(untrustCA(stateDir)).toEqual({ removed: true });
    expect(db.has("My local CA")).toBe(true);
  });

  it("checks TLS trust and verifies a retained nickname after import", () => {
    const db = createDB();
    db.set("existing", { pem: ca, trust: ",C,C" });
    expect(isCATrusted(stateDir)).toBe(false);
    expect(trustCA(stateDir)).toEqual({ trusted: true });
    expect([...db.keys()]).toEqual(["existing"]);
    expect(isCATrusted(stateDir)).toBe(true);
  });

  it("checks the certificate even when a trusted entry has the expected nickname", () => {
    const db = createDB();
    const other = fs.readFileSync(path.join(stateDir, "server.pem"), "utf-8");
    const expected = new crypto.X509Certificate(ca).fingerprint256.replaceAll(":", "");
    db.set(`portless Local CA ${expected}`, { pem: other, trust: "C,," });
    expect(isCATrusted(stateDir)).toBe(false);
    db.set("custom", { pem: ca, trust: "C,," });
    expect(isCATrusted(stateDir)).toBe(true);
    expect(untrustCA(stateDir)).toEqual({ removed: true });
    expect(db.size).toBe(2);
  });

  it("warns when import succeeds without granting TLS CA trust", () => {
    const db = createDB();
    vi.spyOn(db, "set").mockReturnValue(db);
    const result = trustCA(stateDir);
    expect(result.trusted).toBe(true);
    expect(result.warning).toContain("did not report TLS trust");
    expect(isCATrusted(stateDir)).toBe(false);
  });

  const hasCertutil =
    process.platform === "linux" && !childProcess.spawnSync("certutil", ["-H"]).error;
  it.skipIf(!hasCertutil).each(["C,,", ",,"])(
    "verifies retained aliases in a disposable NSS database (%s)",
    (flags) => {
      realDB = path.join(home, ".pki/nssdb");
      fs.mkdirSync(realDB, { recursive: true });
      const db = ["-d", `sql:${realDB}`];
      childProcess.execFileSync("certutil", [...db, "-N", "--empty-password"]);
      childProcess.execFileSync("certutil", [...db, "-A", "-n", "Local alias", "-t", flags], {
        input: ca,
      });
      expect(isCATrusted(stateDir)).toBe(flags === "C,,");
      expect(trustCA(stateDir)).toEqual({ trusted: true });
      expect(isCATrusted(stateDir)).toBe(true);
      const listing = childProcess.execFileSync("certutil", [...db, "-L"], { encoding: "utf8" });
      expect(listing).toMatch(/Local alias\s+C,,/);
      expect(listing).not.toContain("portless Local CA");
    }
  );

  it("runs NSS operations as the invoking user under sudo", () => {
    createDB();
    vi.stubEnv("SUDO_USER", "alice");
    vi.stubEnv("SUDO_UID", String(process.getuid!()));
    vi.spyOn(process, "getuid").mockReturnValue(0);
    expect(trustCA(stateDir)).toEqual({ trusted: true });
    expect(isCATrusted(stateDir)).toBe(true);
    expect(new Set(nssUsers)).toEqual(new Set(["alice"]));
  });

  it("reports partial success when certutil is missing and completes trust on retry", () => {
    createDB();
    certutilError = Object.assign(new Error("spawnSync certutil ENOENT"), { code: "ENOENT" });
    const result = trustCA(stateDir);
    expect(result.trusted).toBe(true);
    expect(result.warning).toContain("libnss3-tools");
    expect(result.error).toBeUndefined();
    // Warning-only: with certutil missing the NSS part cannot be checked, so it
    // never counts as incomplete trust (the `trust` skip and `proxy start`
    // would otherwise retry, and ask for sudo, every time).
    expect(isCATrusted(stateDir)).toBe(true);
    expect(isCATrusted(stateDir, { useMarker: false, everyStore: true })).toBe(true);
    certutilError = undefined;
    // Once certutil is back, the missing NSS entry is noticed and repaired.
    expect(isCATrusted(stateDir)).toBe(false);
    expect(trustCA(stateDir)).toEqual({ trusted: true });
    expect(isCATrusted(stateDir)).toBe(true);
  });

  it("warns about a missing certutil only when an NSS database exists", () => {
    expect(nssCertutilMissingWarning()).toBeUndefined();
    createDB();
    certutilError = Object.assign(new Error("spawnSync certutil ENOENT"), { code: "ENOENT" });
    const warning = nssCertutilMissingWarning();
    expect(warning).toContain("`certutil`");
    expect(warning).toContain("portless trust");
    certutilError = undefined;
    expect(nssCertutilMissingWarning()).toBeUndefined();
  });

  it("does not hide other NSS failures behind the missing-certutil rule", () => {
    createDB();
    certutilError = new Error("NSS database unavailable");
    expect(nssCertutilMissingWarning()).toBeUndefined();
    expect(isCATrusted(stateDir)).toBe(false);
  });

  it("still fails when the system trust update fails", () => {
    createDB();
    vi.mocked(childProcess.execFileSync).mockImplementationOnce(() => {
      throw new Error("EACCES: permission denied");
    });
    const result = trustCA(stateDir);
    expect(result.trusted).toBe(false);
    expect(result.error).toBeDefined();
    expect(result.warning).toBeUndefined();
    expect(nssUsers).toEqual([]);
  });

  it.each([false, true])("retries a failed Linux refresh after copying the CA (WSL %s)", (wsl) => {
    store.wsl = wsl;
    systemCA = undefined;
    vi.mocked(childProcess.execFileSync).mockImplementationOnce(() => {
      throw new Error("update-ca-certificates failed");
    });

    // On WSL the Windows store still works. Explicit trust requires both stores.
    expect(trustCA(stateDir).trusted).toBe(wsl);
    expect(systemCA).toBe(ca);
    expect(isCATrusted(stateDir, { everyStore: true })).toBe(false);
    expect(isCATrusted(stateDir)).toBe(wsl);
    expect(trustCA(stateDir)).toEqual({ trusted: true });
    expect(updateCommands).toEqual(["update-ca-certificates"]);
    expect(isCATrusted(stateDir, { everyStore: true })).toBe(true);
  });

  it("can clean up after an interrupted Linux trust installation", () => {
    const pending = path.join(stateDir, "ca.trust-refresh-pending");
    fs.writeFileSync(pending, "1\n");
    expect(isCATrusted(stateDir)).toBe(false);
    expect(untrustCA(stateDir)).toEqual({ removed: true });
    expect(systemCA).toBeUndefined();
    expect(updateCommands).toEqual(["update-ca-certificates"]);
    expect(fs.existsSync(pending)).toBe(false);
  });

  it("preserves system-only support when no browser DB exists", () => {
    expect(trustCA(stateDir)).toEqual({ trusted: true });
    expect(isCATrusted(stateDir)).toBe(true);
    expect(nssUsers).toEqual([]);
    createDB();
    expect(isCATrusted(stateDir)).toBe(false);
  });

  it("removes its NSS root without removing unrelated certificates", () => {
    const db = createDB();
    db.set("another CA", { pem: "unrelated", trust: "C,," });
    expect(trustCA(stateDir)).toEqual({ trusted: true });
    expect(untrustCA(stateDir)).toEqual({ removed: true });
    expect([...db.keys()]).toEqual(["another CA"]);
    expect(isCATrusted(stateDir)).toBe(false);
  });

  it("keeps cleanup retryable when the NSS database cannot be accessed", () => {
    const db = createDB();
    expect(trustCA(stateDir)).toEqual({ trusted: true });
    certutilError = new Error("NSS database unavailable");
    expect(untrustCA(stateDir).removed).toBe(false);
    expect(fs.existsSync(path.join(stateDir, "ca.pem"))).toBe(true);
    certutilError = undefined;
    expect(untrustCA(stateDir)).toEqual({ removed: true });
    expect([...db.keys()]).toEqual([]);
  });

  describe("WSL", () => {
    beforeEach(() => {
      store.wsl = true;
    });

    it("accepts either OS store by default but requires NSS when a database exists", () => {
      store.windows = true;
      systemCA = undefined;
      expect(isCATrusted(stateDir)).toBe(true);
      createDB();
      expect(isCATrusted(stateDir)).toBe(false);
    });

    it("requires every store when asked, and ignores the marker", () => {
      store.windows = true;
      systemCA = undefined;
      expect(isCATrusted(stateDir, { everyStore: true })).toBe(false);
      systemCA = ca;
      expect(isCATrusted(stateDir, { everyStore: true })).toBe(true);
      store.windows = false;
      fs.writeFileSync(path.join(stateDir, "ca.trusted"), "wsl:anything\n");
      expect(isCATrusted(stateDir, { everyStore: true })).toBe(false);
      expect(isCATrusted(stateDir)).toBe(true);
    });

    it("also needs the NSS entry for everyStore", () => {
      const db = createDB();
      store.windows = true;
      expect(isCATrusted(stateDir, { everyStore: true })).toBe(false);
      expect(trustCA(stateDir)).toEqual({ trusted: true });
      expect([...db.values()]).toEqual([{ pem: ca, trust: "C,," }]);
      expect(isCATrusted(stateDir, { everyStore: true })).toBe(true);
    });

    it("writes the NSS database even when only the Windows store succeeded", () => {
      const db = createDB();
      systemCA = undefined;
      vi.mocked(childProcess.execFileSync).mockImplementationOnce(() => {
        throw new Error("update-ca-certificates failed");
      });
      const result = trustCA(stateDir);
      expect(result.trusted).toBe(true);
      expect(result.warning).toContain("WSL Linux trust store");
      expect(store.windows).toBe(true);
      expect([...db.values()]).toEqual([{ pem: ca, trust: "C,," }]);
    });

    it("removes the NSS entry together with both stores", () => {
      const db = createDB();
      expect(trustCA(stateDir)).toEqual({ trusted: true });
      expect(untrustCA(stateDir)).toEqual({ removed: true });
      expect([...db.keys()]).toEqual([]);
      expect(store.windows).toBe(false);
    });
  });

  describe("isCATrusted options", () => {
    it("ignores the marker for useMarker: false and for everyStore off WSL", () => {
      expect(isCATrusted(stateDir, { useMarker: false })).toBe(true);
      systemCA = undefined;
      fs.writeFileSync(
        path.join(stateDir, "ca.trusted"),
        crypto.createHash("sha256").update(ca).digest("hex")
      );
      expect(isCATrusted(stateDir, { useMarker: false })).toBe(false);
      expect(isCATrusted(stateDir, { everyStore: true })).toBe(false);
    });
  });
});
