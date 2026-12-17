import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { execFileSync } from "node:child_process";
import { getUrl } from "./api.js";
import { getUrl as getUrlFromIndex } from "./index.js";
import { applyWorktreePrefix } from "./auto.js";

function writeStateMarkers(
  dir: string,
  options: { port?: number; tls?: boolean; tld?: string } = {}
): void {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (options.port !== undefined) {
    fs.writeFileSync(path.join(dir, "proxy.port"), String(options.port), { mode: 0o600 });
  }
  if (options.tls) {
    fs.writeFileSync(path.join(dir, "proxy.tls"), "1", { mode: 0o600 });
  }
  if (options.tld !== undefined) {
    fs.writeFileSync(path.join(dir, "proxy.tld"), options.tld, { mode: 0o600 });
  }
}

describe("getUrl", () => {
  let tmpDir: string;
  let stateDir: string;
  let originalEnv: Record<string, string | undefined>;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "portless-api-"));
    stateDir = path.join(tmpDir, "state");
    originalEnv = {
      PORTLESS_STATE_DIR: process.env.PORTLESS_STATE_DIR,
      PORTLESS_SUFFIX: process.env.PORTLESS_SUFFIX,
      PORTLESS_TLD: process.env.PORTLESS_TLD,
      PORTLESS_WORKTREE_FLAT: process.env.PORTLESS_WORKTREE_FLAT,
    };
    process.env.PORTLESS_STATE_DIR = stateDir;
    delete process.env.PORTLESS_SUFFIX;
    delete process.env.PORTLESS_TLD;
    delete process.env.PORTLESS_WORKTREE_FLAT;
  });

  afterEach(() => {
    for (const [key, value] of Object.entries(originalEnv)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("returns the URL and components from persisted HTTPS markers", async () => {
    writeStateMarkers(stateDir, { port: 443, tls: true });

    const result = await getUrl("myapp", { worktree: false });

    expect(result).toMatchObject({
      url: "https://myapp.localhost",
      hostname: "myapp.localhost",
      port: 443,
      tls: true,
      tld: "localhost",
    });
  });

  it("returns HTTP with the proxy port when TLS marker is absent", async () => {
    writeStateMarkers(stateDir, { port: 1355 });

    const result = await getUrl("myapp", { worktree: false });

    expect(result.url).toBe("http://myapp.localhost:1355");
    expect(result.tls).toBe(false);
  });

  it("uses a custom suffix when proxy.tld is set", async () => {
    writeStateMarkers(stateDir, { port: 443, tls: true, tld: "test" });

    const result = await getUrl("api.myapp", { worktree: false });

    expect(result.url).toBe("https://api.myapp.test");
    expect(result.hostname).toBe("api.myapp.test");
    expect(result.tld).toBe("test");
  });

  it("rejects invalid hostname characters", async () => {
    writeStateMarkers(stateDir, { port: 443, tls: true });

    await expect(getUrl("my@app", { worktree: false })).rejects.toThrow(/Invalid hostname/);
  });

  it("coerces to the URL string without serializing toString", async () => {
    writeStateMarkers(stateDir, { port: 443, tls: true });

    const result = await getUrl("myapp", { worktree: false });

    expect(`${result}`).toBe("https://myapp.localhost");
    expect(String(result)).toBe("https://myapp.localhost");
    expect(result + "/health").toBe("https://myapp.localhost/health");
    expect(Object.keys(result).sort()).toEqual([
      "hostname",
      "pathPrefix",
      "port",
      "tld",
      "tls",
      "url",
    ]);
    expect(JSON.parse(JSON.stringify(result))).toEqual({
      url: "https://myapp.localhost",
      hostname: "myapp.localhost",
      port: 443,
      tls: true,
      tld: "localhost",
      pathPrefix: "/",
    });
  });

  it("is exported from the package root", async () => {
    writeStateMarkers(stateDir, { port: 443, tls: true });

    const result = await getUrlFromIndex("myapp", { worktree: false });

    expect(result.url).toBe("https://myapp.localhost");
  });
});

describe("getUrl worktree behavior", { timeout: 15_000 }, () => {
  function gitAvailable(): boolean {
    try {
      execFileSync("git", ["--version"], { stdio: "ignore" });
      return true;
    } catch {
      return false;
    }
  }

  function runGit(cwd: string, args: string[]): string {
    return execFileSync("git", args, {
      cwd,
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  }

  function initRepoWithCommit(repoDir: string): void {
    fs.mkdirSync(repoDir, { recursive: true });
    runGit(repoDir, ["init"]);
    runGit(repoDir, ["branch", "-M", "main"]);
    runGit(repoDir, [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=t@t",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "--allow-empty",
      "-m",
      "init",
    ]);
  }

  let tmpDir: string;
  let stateDir: string;
  let originalEnv: Record<string, string | undefined>;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "portless-api-wt-"));
    stateDir = path.join(tmpDir, "state");
    originalEnv = {
      PORTLESS_STATE_DIR: process.env.PORTLESS_STATE_DIR,
      PORTLESS_SUFFIX: process.env.PORTLESS_SUFFIX,
      PORTLESS_TLD: process.env.PORTLESS_TLD,
      PORTLESS_WORKTREE_PREFIX: process.env.PORTLESS_WORKTREE_PREFIX,
      PORTLESS_WORKTREE_FLAT: process.env.PORTLESS_WORKTREE_FLAT,
    };
    process.env.PORTLESS_STATE_DIR = stateDir;
    delete process.env.PORTLESS_SUFFIX;
    delete process.env.PORTLESS_TLD;
    delete process.env.PORTLESS_WORKTREE_PREFIX;
    delete process.env.PORTLESS_WORKTREE_FLAT;
    writeStateMarkers(stateDir, { port: 443, tls: true });
  });

  afterEach(() => {
    for (const [key, value] of Object.entries(originalEnv)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it.skipIf(!gitAvailable())("applies the branch as a subdomain in a linked worktree", async () => {
    const repo = path.join(tmpDir, "repo");
    initRepoWithCommit(repo);
    runGit(repo, ["branch", "feature-x"]);
    const wtDir = path.join(tmpDir, "wt-feature-x");
    runGit(repo, ["worktree", "add", wtDir, "feature-x"]);

    const result = await getUrl("myapp", { cwd: wtDir });

    expect(result.url).toBe("https://feature-x.myapp.localhost");
    expect(result.hostname).toBe("feature-x.myapp.localhost");
  });

  it.skipIf(!gitAvailable())("skips the worktree prefix when worktree is false", async () => {
    const repo = path.join(tmpDir, "repo");
    initRepoWithCommit(repo);
    runGit(repo, ["branch", "feature-x"]);
    const wtDir = path.join(tmpDir, "wt-feature-x");
    runGit(repo, ["worktree", "add", wtDir, "feature-x"]);

    const result = await getUrl("myapp", { cwd: wtDir, worktree: false });

    expect(result.url).toBe("https://myapp.localhost");
  });

  it.skipIf(!gitAvailable())("matches the shared flat worktree helper", async () => {
    const repo = path.join(tmpDir, "repo");
    initRepoWithCommit(repo);
    runGit(repo, ["branch", "feature-x"]);
    const wtDir = path.join(tmpDir, "wt-feature-x");
    runGit(repo, ["worktree", "add", wtDir, "feature-x"]);

    const result = await getUrl("web", { cwd: wtDir, worktreeFlat: true });
    const expectedName = applyWorktreePrefix(
      "web",
      { prefix: "feature-x", source: "git branch" },
      true
    );

    expect(result.hostname).toBe(`${expectedName}.localhost`);
    expect(result.url).toBe(`https://${expectedName}.localhost`);
  });

  it.skipIf(!gitAvailable())(
    "uses portless.json flat mode while allowing the environment to override it",
    async () => {
      const repo = path.join(tmpDir, "repo");
      initRepoWithCommit(repo);
      runGit(repo, ["branch", "feature-x"]);
      const wtDir = path.join(tmpDir, "wt-feature-x");
      runGit(repo, ["worktree", "add", wtDir, "feature-x"]);
      fs.writeFileSync(path.join(wtDir, "portless.json"), JSON.stringify({ worktreeFlat: true }));

      const flat = await getUrl("web", { cwd: wtDir });
      const expectedFlatName = applyWorktreePrefix(
        "web",
        { prefix: "feature-x", source: "git branch" },
        true
      );
      expect(flat.hostname).toBe(`${expectedFlatName}.localhost`);

      process.env.PORTLESS_WORKTREE_FLAT = "0";
      const nested = await getUrl("web", { cwd: wtDir });
      expect(nested.hostname).toBe("feature-x.web.localhost");
    }
  );

  it.skipIf(!gitAvailable())("lets an explicit API option override the environment", async () => {
    const repo = path.join(tmpDir, "repo");
    initRepoWithCommit(repo);
    runGit(repo, ["branch", "feature-x"]);
    const wtDir = path.join(tmpDir, "wt-feature-x");
    runGit(repo, ["worktree", "add", wtDir, "feature-x"]);

    process.env.PORTLESS_WORKTREE_FLAT = "0";
    const result = await getUrl("web", { cwd: wtDir, worktreeFlat: true });
    const expectedName = applyWorktreePrefix(
      "web",
      { prefix: "feature-x", source: "git branch" },
      true
    );

    expect(result.hostname).toBe(`${expectedName}.localhost`);
  });

  it.skipIf(!gitAvailable())("applies an explicit prefix in a plain checkout", async () => {
    const repo = path.join(tmpDir, "repo");
    initRepoWithCommit(repo);

    const result = await getUrl("myapp", { cwd: repo, worktreePrefix: "qa" });

    expect(result.hostname).toBe("qa.myapp.localhost");
    expect((await getUrl("myapp", { cwd: repo })).hostname).toBe("myapp.localhost");
  });

  it("applies an explicit prefix outside git and reads flat mode from config", async () => {
    const dir = path.join(tmpDir, "plain");
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, "portless.json"), JSON.stringify({ worktreeFlat: true }));

    const result = await getUrl("web", { cwd: dir, worktreePrefix: "qa" });

    expect(result.hostname).toBe("qa-web.localhost");
  });

  it("reads PORTLESS_WORKTREE_PREFIX, lets the option win, and turns off when empty", async () => {
    const dir = path.join(tmpDir, "plain");
    fs.mkdirSync(dir);

    process.env.PORTLESS_WORKTREE_PREFIX = "staging";
    expect((await getUrl("web", { cwd: dir })).hostname).toBe("staging.web.localhost");
    expect((await getUrl("web", { cwd: dir, worktreePrefix: "qa" })).hostname).toBe(
      "qa.web.localhost"
    );
    expect((await getUrl("web", { cwd: dir, worktree: false })).hostname).toBe("web.localhost");

    process.env.PORTLESS_WORKTREE_PREFIX = "";
    expect((await getUrl("web", { cwd: dir })).hostname).toBe("web.localhost");
    expect((await getUrl("web", { cwd: dir, worktreePrefix: "qa" })).hostname).toBe(
      "qa.web.localhost"
    );
  });

  it("rejects contradictory, empty, and unusable prefix options", async () => {
    const dir = path.join(tmpDir, "plain");
    fs.mkdirSync(dir);

    await expect(
      getUrl("web", { cwd: dir, worktree: false, worktreePrefix: "qa" })
    ).rejects.toThrow(/cannot be combined/);
    await expect(getUrl("web", { cwd: dir, worktreePrefix: "" })).rejects.toThrow(
      /worktree: false/
    );
    await expect(getUrl("web", { cwd: dir, worktreePrefix: "///" })).rejects.toThrow(
      /no usable hostname characters/
    );
  });

  it.skipIf(!gitAvailable())(
    "derives the whole branch from worktreeBranch config, with an API override",
    async () => {
      const repo = path.join(tmpDir, "repo");
      initRepoWithCommit(repo);
      runGit(repo, ["branch", "team-a/login"]);
      const wtDir = path.join(tmpDir, "wt-team-a-login");
      runGit(repo, ["worktree", "add", wtDir, "team-a/login"]);

      expect((await getUrl("web", { cwd: wtDir })).hostname).toBe("login.web.localhost");

      fs.writeFileSync(
        path.join(wtDir, "portless.json"),
        JSON.stringify({ worktreeBranch: "full" })
      );
      expect((await getUrl("web", { cwd: wtDir })).hostname).toBe("team-a-login.web.localhost");
      expect((await getUrl("web", { cwd: wtDir, worktreeBranch: "last-segment" })).hostname).toBe(
        "login.web.localhost"
      );
      expect((await getUrl("web", { cwd: wtDir, worktree: false })).hostname).toBe("web.localhost");
    }
  );

  it.skipIf(!gitAvailable())("lets a per-app worktreeBranch override the top level", async () => {
    const repo = path.join(tmpDir, "repo");
    initRepoWithCommit(repo);
    runGit(repo, ["branch", "team-a/login"]);
    const wtDir = path.join(tmpDir, "wt-team-a-login");
    runGit(repo, ["worktree", "add", wtDir, "team-a/login"]);
    fs.mkdirSync(path.join(wtDir, "apps", "web"), { recursive: true });
    fs.writeFileSync(
      path.join(wtDir, "portless.json"),
      JSON.stringify({
        worktreeBranch: "full",
        apps: { "apps/web": { name: "web", worktreeBranch: "last-segment" } },
      })
    );

    const perApp = await getUrl("web", { cwd: path.join(wtDir, "apps", "web") });
    expect(perApp.hostname).toBe("login.web.localhost");
  });
});
