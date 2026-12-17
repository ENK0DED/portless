import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";
import {
  publishTurboEnv,
  childCaBundle,
  canRunRootScript,
  buildNodeOptions,
  hasTurboConfig,
} from "./turbo.js";
import { execFileSync } from "node:child_process";

function createTmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "portless-turbo-test-"));
}

function cleanupDir(dir: string): void {
  fs.rmSync(dir, { recursive: true, force: true });
}

describe("hasTurboConfig", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = createTmpDir();
  });

  afterEach(() => {
    cleanupDir(tmpDir);
  });

  it("returns true when turbo.json exists", () => {
    fs.writeFileSync(path.join(tmpDir, "turbo.json"), "{}");
    expect(hasTurboConfig(tmpDir)).toBe(true);
  });

  it("returns true when turbo.jsonc exists", () => {
    fs.writeFileSync(
      path.join(tmpDir, "turbo.jsonc"),
      '{\n  // Turbo supports comments\n  "tasks": {}\n}\n'
    );
    expect(hasTurboConfig(tmpDir)).toBe(true);
  });

  it("returns true when both Turbo configuration files exist", () => {
    fs.writeFileSync(path.join(tmpDir, "turbo.json"), "{}");
    fs.writeFileSync(path.join(tmpDir, "turbo.jsonc"), "{\n  // Turbo supports comments\n}\n");
    expect(hasTurboConfig(tmpDir)).toBe(true);
  });

  it("returns false when neither Turbo configuration file exists", () => {
    expect(hasTurboConfig(tmpDir)).toBe(false);
  });
});

describe("workspace environment", () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.realpathSync(createTmpDir());
  });
  afterEach(() => cleanupDir(dir));
  it("isolates concurrent runs in the same workspace and only removes its own loader", () => {
    const launch = (port: string) =>
      publishTurboEnv(dir, {
        [dir]: { PORT: port, HOST: "localhost", PORTLESS_URL: "https://site.localhost" },
      });
    const first = launch("4001"),
      second = launch("4002");
    const read = (nodeOptions: string) =>
      execFileSync(process.execPath, ["-p", "process.env.PORT"], {
        cwd: dir,
        env: { ...process.env, NODE_OPTIONS: nodeOptions },
        encoding: "utf8",
      }).trim();
    expect(first.file).not.toBe(second.file);
    expect(read(first.nodeOptions)).toBe("4001");
    expect(read(second.nodeOptions)).toBe("4002");
    first.dispose();
    expect(read(second.nodeOptions)).toBe("4002");
    second.dispose();
    expect(fs.readdirSync(dir)).toEqual([]);
  });
  it("quotes spaced loader paths", () => {
    expect(buildNodeOptions("/dir with spaces/file.cjs")).toContain(
      '--require "/dir with spaces/file.cjs"'
    );
  });
  it("guards root scripts and delegation cycles", () => {
    fs.writeFileSync(
      path.join(dir, "package.json"),
      JSON.stringify({
        scripts: { dev: "bun run next", next: "portless", bad: "npm run bad", ok: "turbo run dev" },
      })
    );
    expect(canRunRootScript("dev", dir)).toBe(false);
    expect(canRunRootScript("bad", dir)).toBe(false);
    expect(canRunRootScript("ok", dir)).toBe(true);
  });
  it("combines inherited and local trust without overwriting the caller bundle", () => {
    fs.writeFileSync(path.join(dir, "ca.pem"), "LOCAL", { mode: 0o644 });
    const original = path.join(dir, "original.pem");
    fs.writeFileSync(original, "ORIGINAL");
    const merged = childCaBundle(dir, original)!;
    expect(fs.readFileSync(merged, "utf8")).toBe("ORIGINAL\nLOCAL\n");
    expect(fs.readFileSync(original, "utf8")).toBe("ORIGINAL");
    expect(childCaBundle(dir, merged)).toBe(merged);
  });
});
