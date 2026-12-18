import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  attemptCATrustRemovalForCleanup,
  collectStateDirsForCleanup,
  collectStateDirsForCleanupWithFailures,
  removePortlessStateFiles,
} from "./clean-utils.js";

// These unit tests must never inspect the user or system proxy state.
vi.mock("./cli-utils.js", () => ({ USER_STATE_DIR: "", LEGACY_SYSTEM_STATE_DIR: "" }));

function writeFixture(filename: string, value: string): void {
  fs.writeFileSync(filename, value, { mode: 0o600 });
}

describe("collectStateDirsForCleanup", () => {
  const prevState = process.env.PORTLESS_STATE_DIR;

  afterEach(() => {
    if (prevState === undefined) delete process.env.PORTLESS_STATE_DIR;
    else process.env.PORTLESS_STATE_DIR = prevState;
  });

  it("previews only owned artifacts without changing files or reclaiming a stale lock", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "portless-preview-"));
    process.env.PORTLESS_STATE_DIR = tmp;
    try {
      const owned = [
        "proxy.state.json",
        "mdns.error",
        "ca-bundle-" + "a".repeat(64) + ".pem",
        "turbo-env-99f6a550-95be-4b9f-8463-1d3bc932f86a.cjs",
      ];
      const unrelated = ["ca-bundle-short.pem", "turbo-env-user.cjs", "notes"];
      for (const name of [...owned, ...unrelated]) writeFixture(path.join(tmp, name), "data");
      writeFixture(
        path.join(tmp, "proxy.state.json"),
        JSON.stringify({ format: "portless-fork", version: 1 })
      );
      const lock = path.join(tmp, "proxy.state.lock");
      fs.mkdirSync(lock, { mode: 0o700 });
      writeFixture(path.join(lock, "owner"), "99999999");
      const old = new Date(Date.now() - 15000);
      fs.utimesSync(lock, old, old);
      const plan = collectStateDirsForCleanupWithFailures();
      expect(plan.failures).toEqual([]);
      expect(
        [...plan.directories.values()]
          .flat()
          .map((file) => path.basename(file))
          .sort()
      ).toEqual([...owned, "proxy.state.lock"].sort());
      expect(fs.readdirSync(tmp)).toHaveLength(owned.length + unrelated.length + 1);
      expect(removePortlessStateFiles(tmp)).toEqual([]);
      expect(fs.readdirSync(tmp).sort()).toEqual(unrelated.sort());
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it.each(["invalid JSON", JSON.stringify({ format: "portless-fork", version: 2 })])(
    "preserves state when it cannot identify the proxy owner from %s",
    (value) => {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "portless-clean-unknown-"));
      process.env.PORTLESS_STATE_DIR = tmp;
      try {
        const file = path.join(fs.realpathSync(tmp), "proxy.state.json");
        writeFixture(file, value);
        writeFixture(path.join(tmp, "routes.json"), "[]");
        expect(collectStateDirsForCleanupWithFailures()).toMatchObject({
          directories: new Map(),
          failures: [file],
        });
        expect(removePortlessStateFiles(tmp)).toEqual([file]);
        expect(fs.readFileSync(file, "utf8")).toBe(value);
        expect(fs.existsSync(path.join(tmp, "routes.json"))).toBe(true);
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
    }
  );

  it("includes PORTLESS_STATE_DIR when the directory exists", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "portless-clean-collect-"));
    process.env.PORTLESS_STATE_DIR = tmp;
    const dirs = collectStateDirsForCleanup();
    expect(dirs).toContain(path.resolve(tmp));
    fs.rmSync(tmp, { recursive: true, force: true });
  });
});

describe("removePortlessStateFiles", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "portless-clean-rm-"));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("removes allowlisted files and generated state directories", () => {
    writeFixture(path.join(tmpDir, "routes.json"), "[]");
    writeFixture(path.join(tmpDir, "cloudflared.yml"), "{}");
    writeFixture(path.join(tmpDir, "ca.pem"), "pem");
    writeFixture(path.join(tmpDir, "ca.trusted"), "fingerprint");
    writeFixture(path.join(tmpDir, "ca.trust-refresh-pending"), "1");
    writeFixture(path.join(tmpDir, "proxy.port"), "443");
    writeFixture(path.join(tmpDir, "proxy.custom-cert"), "1");
    writeFixture(path.join(tmpDir, "proxy.internal-pages-disabled"), "1");
    writeFixture(path.join(tmpDir, "proxy.wildcard"), "1");
    writeFixture(path.join(tmpDir, "proxy.unprivileged"), "1");
    fs.mkdirSync(path.join(tmpDir, "host-certs"), { mode: 0o700 });
    writeFixture(path.join(tmpDir, "host-certs", "x.pem"), "x");
    fs.mkdirSync(path.join(tmpDir, "bg", "logs"), { recursive: true, mode: 0o700 });
    writeFixture(path.join(tmpDir, "bg", "registry.json"), "[]");

    writeFixture(path.join(tmpDir, "user-notes.txt"), "keep me");

    removePortlessStateFiles(tmpDir);

    expect(fs.existsSync(path.join(tmpDir, "routes.json"))).toBe(false);
    expect(fs.existsSync(path.join(tmpDir, "cloudflared.yml"))).toBe(false);
    expect(fs.existsSync(path.join(tmpDir, "proxy.custom-cert"))).toBe(false);
    expect(fs.existsSync(path.join(tmpDir, "proxy.internal-pages-disabled"))).toBe(false);
    expect(fs.existsSync(path.join(tmpDir, "ca.pem"))).toBe(false);
    expect(fs.existsSync(path.join(tmpDir, "proxy.wildcard"))).toBe(false);
    expect(fs.existsSync(path.join(tmpDir, "proxy.unprivileged"))).toBe(false);
    expect(fs.existsSync(path.join(tmpDir, "ca.trusted"))).toBe(false);
    expect(fs.existsSync(path.join(tmpDir, "ca.trust-refresh-pending"))).toBe(false);
    expect(fs.existsSync(path.join(tmpDir, "host-certs"))).toBe(false);
    expect(fs.existsSync(path.join(tmpDir, "bg"))).toBe(false);
    expect(fs.readFileSync(path.join(tmpDir, "user-notes.txt"), "utf-8")).toBe("keep me");
  });

  it("preserves a live lock and the state it protects even past the age threshold", () => {
    const lock = path.join(tmpDir, "proxy.state.lock");
    fs.mkdirSync(lock, { mode: 0o700 });
    writeFixture(path.join(lock, "owner"), String(process.pid));
    writeFixture(path.join(tmpDir, "proxy.state.json"), "state");
    const old = new Date(Date.now() - 15000);
    fs.utimesSync(lock, old, old);
    expect(removePortlessStateFiles(tmpDir)).toEqual([lock]);
    expect(fs.readFileSync(path.join(tmpDir, "proxy.state.json"), "utf8")).toBe("state");
  });

  it.skipIf(process.platform === "win32")(
    "refuses symlinked state and CA files and preserves unrelated nested files",
    () => {
      const target = path.join(tmpDir, "notes");
      writeFixture(target, "mine");
      const ca = path.join(tmpDir, "ca.pem");
      fs.symlinkSync(target, ca);
      const bg = path.join(tmpDir, "bg");
      fs.mkdirSync(bg, { mode: 0o700 });
      writeFixture(path.join(bg, "notes"), "keep");
      const untrust = vi.fn();
      expect(attemptCATrustRemovalForCleanup([tmpDir], untrust).get(tmpDir)?.removed).toBe(false);
      expect(untrust).not.toHaveBeenCalled();
      expect(removePortlessStateFiles(tmpDir)).toEqual([ca]);
      expect(fs.readFileSync(target, "utf8")).toBe("mine");
      expect(fs.readFileSync(path.join(bg, "notes"), "utf8")).toBe("keep");
      expect(fs.lstatSync(ca).isSymbolicLink()).toBe(true);
    }
  );

  it("does not throw when paths are missing", () => {
    expect(() => removePortlessStateFiles(tmpDir)).not.toThrow();
  });

  it("retains the CA identity when trust removal must be retried", () => {
    writeFixture(path.join(tmpDir, "routes.json"), "[]");
    writeFixture(path.join(tmpDir, "cloudflared.yml"), "{}");
    writeFixture(path.join(tmpDir, "ca.pem"), "certificate");
    writeFixture(path.join(tmpDir, "ca-key.pem"), "private key");
    writeFixture(path.join(tmpDir, "ca.trusted"), "stale marker");
    writeFixture(path.join(tmpDir, "ca.trust-refresh-pending"), "1");
    writeFixture(path.join(tmpDir, "server.pem"), "server certificate");

    removePortlessStateFiles(tmpDir, { preserveCAIdentity: true });

    expect(fs.readFileSync(path.join(tmpDir, "ca.pem"), "utf-8")).toBe("certificate");
    expect(fs.readFileSync(path.join(tmpDir, "ca-key.pem"), "utf-8")).toBe("private key");
    expect(fs.existsSync(path.join(tmpDir, "ca.trusted"))).toBe(false);
    expect(fs.readFileSync(path.join(tmpDir, "ca.trust-refresh-pending"), "utf-8")).toBe("1");
    expect(fs.existsSync(path.join(tmpDir, "routes.json"))).toBe(false);
    expect(fs.existsSync(path.join(tmpDir, "cloudflared.yml"))).toBe(false);
    expect(fs.existsSync(path.join(tmpDir, "server.pem"))).toBe(false);
  });
});

describe("attemptCATrustRemovalForCleanup", () => {
  it("attempts removal even when only one WSL trust store may contain the CA", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "portless-clean-trust-"));
    const untrust = vi.fn(() => ({
      removed: false,
      error: "Windows CA query failed after Linux trust removal",
    }));

    try {
      writeFixture(path.join(tmpDir, "ca.pem"), "certificate");

      const results = attemptCATrustRemovalForCleanup([tmpDir], untrust);

      expect(untrust).toHaveBeenCalledWith(tmpDir);
      expect(results.get(tmpDir)).toEqual({
        removed: false,
        error: "Windows CA query failed after Linux trust removal",
      });
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
