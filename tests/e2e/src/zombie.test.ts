import { describe, it, expect, afterEach } from "vitest";
import { spawn, spawnSync, execSync, type ChildProcess } from "node:child_process";
import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI_PATH = path.resolve(__dirname, "../../../packages/portless/dist/cli.js");
const FIXTURE_DIR = path.resolve(__dirname, "../fixtures/minimal-server");
const PROXY_PORT = 19013;

const isWindows = process.platform === "win32";

function killPort(port: number): void {
  try {
    if (isWindows) {
      const output = execSync("netstat -ano -p tcp", {
        encoding: "utf-8",
        timeout: 5000,
      });
      const myPid = process.pid;
      for (const line of output.split(/\r?\n/)) {
        if (!line.includes("LISTENING")) continue;
        const parts = line.trim().split(/\s+/);
        if (parts.length < 5) continue;
        const localAddr = parts[1];
        const lastColon = localAddr.lastIndexOf(":");
        if (lastColon === -1) continue;
        const addrPort = parseInt(localAddr.substring(lastColon + 1), 10);
        if (addrPort !== port) continue;
        const pid = parseInt(parts[parts.length - 1], 10);
        if (isNaN(pid) || pid <= 0 || pid === myPid) continue;
        try {
          process.kill(pid, "SIGTERM");
        } catch {
          // already dead
        }
      }
    } else {
      const pids = execSync(`lsof -ti tcp:${port}`, {
        encoding: "utf-8",
        timeout: 5000,
      }).trim();
      if (pids) {
        const myPid = process.pid;
        for (const raw of pids.split("\n")) {
          const pid = parseInt(raw, 10);
          if (isNaN(pid) || pid === myPid) continue;
          try {
            process.kill(pid, "SIGTERM");
          } catch {
            // already dead
          }
        }
      }
    }
  } catch {
    // no process on port
  }
}

function findPidsOnPort(port: number): number[] {
  try {
    if (isWindows) {
      const output = execSync("netstat -ano -p tcp", {
        encoding: "utf-8",
        timeout: 5000,
      });
      const pids: number[] = [];
      for (const line of output.split(/\r?\n/)) {
        if (!line.includes("LISTENING")) continue;
        const parts = line.trim().split(/\s+/);
        if (parts.length < 5) continue;
        const localAddr = parts[1];
        const lastColon = localAddr.lastIndexOf(":");
        if (lastColon === -1) continue;
        const addrPort = parseInt(localAddr.substring(lastColon + 1), 10);
        if (addrPort !== port) continue;
        const pid = parseInt(parts[parts.length - 1], 10);
        if (!isNaN(pid) && pid > 0) pids.push(pid);
      }
      return pids;
    }
    const output = execSync(`lsof -ti tcp:${port} -sTCP:LISTEN`, {
      encoding: "utf-8",
      timeout: 5000,
    }).trim();
    if (!output) return [];
    return output
      .split("\n")
      .map((s) => parseInt(s, 10))
      .filter((n) => !isNaN(n) && n > 0);
  } catch {
    return [];
  }
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitForPidToExit(pid: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isAlive(pid)) return true;
    await sleep(50);
  }
  return !isAlive(pid);
}

async function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitForPortToClose(port: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (findPidsOnPort(port).length === 0) return true;
    await sleep(50);
  }
  return findPidsOnPort(port).length === 0;
}

async function waitForChildToExit(child: ChildProcess, timeoutMs: number): Promise<boolean> {
  if (child.exitCode !== null || child.signalCode !== null) return true;
  return new Promise((resolve) => {
    const timeout = setTimeout(() => resolve(false), timeoutMs);
    child.once("exit", () => {
      clearTimeout(timeout);
      resolve(true);
    });
  });
}

interface TestState {
  stateDir?: string;
  cliChild?: ChildProcess;
  appPort?: number;
}

async function cleanupTestState(state: TestState): Promise<void> {
  if (state.cliChild && state.cliChild.exitCode === null && state.cliChild.signalCode === null) {
    state.cliChild.kill("SIGTERM");
    if (!(await waitForChildToExit(state.cliChild, 1000))) {
      state.cliChild.kill("SIGKILL");
    }
  }
  if (state.appPort) killPort(state.appPort);

  if (state.stateDir) {
    spawnSync(process.execPath, [CLI_PATH, "proxy", "stop"], {
      env: {
        ...process.env,
        PORTLESS_PORT: PROXY_PORT.toString(),
        PORTLESS_STATE_DIR: state.stateDir,
        NO_COLOR: "1",
      },
      timeout: 10_000,
    });
  }

  killPort(PROXY_PORT);

  if (state.stateDir) {
    try {
      fs.rmSync(state.stateDir, { recursive: true, force: true });
    } catch {
      // best effort
    }
  }
}

async function startCliApp(
  appName: string,
  state: TestState,
  script = "server.js",
  extraEnv: Record<string, string> = {}
): Promise<{ hostname: string; appPort: number }> {
  state.stateDir ??= fs.mkdtempSync(path.join(os.tmpdir(), "portless-e2e-zombie-"));

  const baseEnv = {
    ...process.env,
    PORTLESS_PORT: PROXY_PORT.toString(),
    PORTLESS_HTTPS: "0",
    PORTLESS_SUFFIX: "localhost",
    PORTLESS_STATE_DIR: state.stateDir,
    NO_COLOR: "1",
  };

  spawnSync(
    process.execPath,
    [CLI_PATH, "proxy", "start", "--no-tls", "-p", PROXY_PORT.toString()],
    { env: { ...baseEnv, ...extraEnv }, timeout: 15_000 }
  );

  state.cliChild = spawn(process.execPath, [CLI_PATH, appName, "node", script], {
    cwd: FIXTURE_DIR,
    env: { ...baseEnv, APP_NAME: appName, ...extraEnv },
    stdio: ["ignore", "pipe", "pipe"],
  });

  let stdout = "";
  let stderr = "";
  state.cliChild.stdout!.on("data", (chunk: Buffer) => {
    stdout += chunk.toString();
  });
  state.cliChild.stderr!.on("data", (chunk: Buffer) => {
    stderr += chunk.toString();
  });

  const hostname = `${appName}.localhost`;
  const deadline = Date.now() + 30_000;
  let ready = false;
  while (Date.now() < deadline) {
    try {
      const status = await new Promise<number>((resolve, reject) => {
        const req = http.request(
          `http://127.0.0.1:${PROXY_PORT}/`,
          { headers: { Host: hostname } },
          (res) => {
            res.resume();
            resolve(res.statusCode ?? 0);
          }
        );
        req.on("error", reject);
        req.setTimeout(2000, () => {
          req.destroy();
          reject(new Error("timeout"));
        });
        req.end();
      });
      if (status >= 200 && status < 400) {
        ready = true;
        break;
      }
    } catch {
      // not ready
    }
    await sleep(500);
  }
  expect(ready, `CLI did not become ready.\nstdout:\n${stdout}\nstderr:\n${stderr}`).toBe(true);

  const routesPath = path.join(state.stateDir, "routes.json");
  const routes: Array<{ hostname: string; port: number; pid: number }> = JSON.parse(
    fs.readFileSync(routesPath, "utf-8")
  );
  const route = routes.find((r) => r.hostname === hostname);
  expect(route).toBeDefined();
  state.appPort = route!.port;

  const devPids = findPidsOnPort(state.appPort);
  expect(devPids.length).toBeGreaterThan(0);

  return { hostname, appPort: state.appPort };
}

describe("zombie process prevention", () => {
  const state: TestState = {};

  afterEach(async () => {
    await cleanupTestState(state);
    state.stateDir = undefined;
    state.cliChild = undefined;
    state.appPort = undefined;
  });

  it("SIGTERM kills the dev server via process group", async () => {
    if (isWindows) return;

    // Use wrapper.js so the tree is: CLI -> /bin/sh -> node wrapper.js -> node server.js
    // Without wrapper.js, /bin/sh execs node directly and there's no grandchild to orphan.
    const { appPort } = await startCliApp("zombie-sigterm", state, "wrapper.js");

    // SIGTERM the portless CLI. The fix (detached + killTree) should kill the
    // entire process group, including the grandchild dev server.
    state.cliChild!.kill("SIGTERM");
    await sleep(2000);

    // The dev server must be dead. Without the process group fix, the
    // grandchild survives because child.kill() only kills /bin/sh.
    const survivors = findPidsOnPort(appPort);
    expect(survivors).toEqual([]);
  });

  it("SIGHUP kills the dev server and removes the route", async () => {
    if (isWindows) return;

    // SIGHUP is delivered when the controlling terminal goes away. Without an
    // explicit handler, Node exits before route and child-process cleanup runs.
    const { hostname, appPort } = await startCliApp("zombie-sighup", state, "wrapper.js");

    state.cliChild!.kill("SIGHUP");
    await sleep(2000);

    const survivors = findPidsOnPort(appPort);
    expect(survivors).toEqual([]);

    const routesPath = path.join(state.stateDir!, "routes.json");
    const routes: Array<{ hostname: string }> = JSON.parse(fs.readFileSync(routesPath, "utf-8"));
    expect(routes.find((r) => r.hostname === hostname)).toBeUndefined();
  });

  it("SIGKILL leaves orphan, portless prune cleans it up", async () => {
    if (isWindows) return;

    const { appPort } = await startCliApp("zombie-sigkill", state);

    // SIGKILL is uncatchable so the signal handler never runs.
    // The dev server will survive.
    state.cliChild!.kill("SIGKILL");
    await sleep(2000);

    // Dev server should still be alive (SIGKILL cannot be intercepted)
    const survivors = findPidsOnPort(appPort);
    expect(survivors.length).toBeGreaterThan(0);

    // portless prune is the safety net for this scenario
    const pruneResult = spawnSync(process.execPath, [CLI_PATH, "prune"], {
      env: {
        ...process.env,
        PORTLESS_PORT: PROXY_PORT.toString(),
        PORTLESS_HTTPS: "0",
        PORTLESS_STATE_DIR: state.stateDir,
        NO_COLOR: "1",
      },
      encoding: "utf-8",
      timeout: 10_000,
    });
    expect(pruneResult.status).toBe(0);
    expect(pruneResult.stdout).toContain("killed");

    await sleep(1000);
    const pidsAfterPrune = findPidsOnPort(appPort);
    expect(pidsAfterPrune).toEqual([]);
  });
});

describe("orphaned process groups", () => {
  const state: TestState = {};
  let sidecarPid: number | undefined;

  afterEach(async () => {
    if (sidecarPid && isAlive(sidecarPid)) process.kill(sidecarPid, "SIGKILL");
    sidecarPid = undefined;
    await cleanupTestState(state);
    state.stateDir = undefined;
    state.cliChild = undefined;
    state.appPort = undefined;
  });

  async function startAndCrash(
    appName: string,
    extraEnv: Record<string, string> = {}
  ): Promise<number> {
    const pidFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "portless-sidecar-")), "pid");
    await startCliApp(appName, state, "sidecar-wrapper.js", {
      SIDECAR_PID_FILE: pidFile,
      ...extraEnv,
    });
    sidecarPid = parseInt(fs.readFileSync(pidFile, "utf-8"), 10);

    state.cliChild!.kill("SIGKILL");
    await waitForChildToExit(state.cliChild!, 5000);
    await sleep(500);
    expect(isAlive(sidecarPid)).toBe(true);
    return sidecarPid;
  }

  it("prune kills the whole process group, not only the route port", async () => {
    if (isWindows) return;

    const pid = await startAndCrash("orphan-prune");

    const pruneResult = spawnSync(process.execPath, [CLI_PATH, "prune"], {
      env: {
        ...process.env,
        PORTLESS_PORT: PROXY_PORT.toString(),
        PORTLESS_HTTPS: "0",
        PORTLESS_STATE_DIR: state.stateDir,
        NO_COLOR: "1",
      },
      encoding: "utf-8",
      timeout: 10_000,
    });
    expect(pruneResult.stdout).toContain("killed process group");

    expect(await waitForPidToExit(pid, 5000)).toBe(true);
    expect(await waitForPortToClose(state.appPort!, 5000)).toBe(true);
  });

  it("the proxy sweep keeps an orphaned route and never kills its group", async () => {
    if (isWindows) return;

    const pid = await startAndCrash("orphan-sweep", { PORTLESS_ROUTES_CLEANUP_INTERVAL: "1" });

    // Several sweeps run while the owner is dead and the group is alive.
    await sleep(3500);

    expect(isAlive(pid)).toBe(true);
    const routes: Array<{ hostname: string }> = JSON.parse(
      fs.readFileSync(path.join(state.stateDir!, "routes.json"), "utf-8")
    );
    expect(routes.map((r) => r.hostname)).toContain("orphan-sweep.localhost");

    const env = {
      ...process.env,
      PORTLESS_PORT: PROXY_PORT.toString(),
      PORTLESS_HTTPS: "0",
      PORTLESS_STATE_DIR: state.stateDir,
      NO_COLOR: "1",
    };
    const list = spawnSync(process.execPath, [CLI_PATH, "list", "--json"], {
      env,
      encoding: "utf-8",
      timeout: 10_000,
    });
    const listed: Array<{ hostname: string; kind: string; orphaned?: boolean }> = JSON.parse(
      list.stdout
    );
    expect(listed.length).toBeGreaterThan(0);
    expect(listed.every((r) => r.kind === "orphan" && r.orphaned === true)).toBe(true);
    expect(listed.map((r) => r.hostname)).toContain("orphan-sweep.localhost");

    // The kill is left to the user: prune stops the group.
    const prune = spawnSync(process.execPath, [CLI_PATH, "prune"], {
      env,
      encoding: "utf-8",
      timeout: 10_000,
    });
    expect(prune.stdout).toContain("killed process group");
    expect(await waitForPidToExit(pid, 5000)).toBe(true);
  });

  it("run stops the orphaned process group of a crashed session", async () => {
    if (isWindows) return;

    const pid = await startAndCrash("orphan-restart");
    const oldPort = state.appPort!;

    await startCliApp("orphan-restart", state, "server.js");

    expect(await waitForPidToExit(pid, 5000)).toBe(true);
    expect(await waitForPortToClose(oldPort, 5000)).toBe(true);
  });
});

describe("portless prune", () => {
  let stateDir: string | undefined;
  let orphanServer: ChildProcess | undefined;
  const ORPHAN_PORT = 17200;

  afterEach(async () => {
    if (orphanServer && !orphanServer.killed) {
      orphanServer.kill("SIGKILL");
    }
    killPort(ORPHAN_PORT);
    killPort(PROXY_PORT);
    if (stateDir) {
      try {
        fs.rmSync(stateDir, { recursive: true, force: true });
      } catch {
        // best effort
      }
      stateDir = undefined;
    }
  });

  it.each([
    { title: "kills orphaned processes and removes stale routes", shared: false },
    { title: "retains a listener used by an active alias on the stale port", shared: true },
  ])("$title", async ({ shared }) => {
    if (isWindows) return;

    stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "portless-e2e-prune-"));

    orphanServer = spawn(
      "node",
      [
        "-e",
        `
      const http = require("http");
      const s = http.createServer((_, res) => res.end("orphan"));
      s.listen(${ORPHAN_PORT}, "127.0.0.1", () => {
        console.log("listening");
      });
    `,
      ],
      { stdio: ["ignore", "pipe", "pipe"] }
    );

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("orphan server did not start")), 5000);
      orphanServer!.stdout!.on("data", (chunk: Buffer) => {
        if (chunk.toString().includes("listening")) {
          clearTimeout(timer);
          resolve();
        }
      });
    });

    // Fake stale route: dead PID owns the orphan's port
    const deadPid = 2147483647;
    const routesPath = path.join(stateDir, "routes.json");
    const active = shared ? [{ hostname: "live.localhost", port: ORPHAN_PORT, pid: 0 }] : [];
    fs.writeFileSync(
      routesPath,
      JSON.stringify([
        { hostname: "orphan-test.localhost", port: ORPHAN_PORT, pid: deadPid },
        ...active,
      ]),
      { mode: 0o600 }
    );

    expect(findPidsOnPort(ORPHAN_PORT).length).toBeGreaterThan(0);

    const result = spawnSync(process.execPath, [CLI_PATH, "prune"], {
      env: {
        ...process.env,
        PORTLESS_STATE_DIR: stateDir,
        NO_COLOR: "1",
      },
      encoding: "utf-8",
      timeout: 10_000,
    });

    expect(result.status, result.stderr).toBe(0);
    if (!shared) expect(result.stdout).toContain("orphan-test.localhost");
    expect(result.stdout).toContain(shared ? "killed 0" : "killed 1");
    expect(result.stdout).toContain("Pruned 1 stale route");

    await sleep(1000);
    expect(findPidsOnPort(ORPHAN_PORT)).toEqual(shared ? [orphanServer.pid] : []);

    const routesAfter = JSON.parse(fs.readFileSync(routesPath, "utf-8"));
    expect(routesAfter).toEqual(active);
  });

  it("reports nothing when no orphans exist", async () => {
    if (isWindows) return;

    stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "portless-e2e-prune-clean-"));

    const result = spawnSync(process.execPath, [CLI_PATH, "prune"], {
      env: {
        ...process.env,
        PORTLESS_STATE_DIR: stateDir,
        NO_COLOR: "1",
      },
      encoding: "utf-8",
      timeout: 10_000,
    });

    expect(result.status).toBe(0);
    expect(result.stdout).toContain("No orphaned routes found");
  });
});
