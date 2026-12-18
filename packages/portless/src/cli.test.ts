import { describe, it, expect, beforeAll, beforeEach, afterEach, afterAll, vi } from "vitest";
import { spawn, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as http from "node:http";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import {
  BG_STOP_WAIT_MS,
  buildRestartStartArgs,
  parseBgStartArgs,
  runArgsFromIntent,
  stopEntry,
} from "./bg.js";
import { getBgLogPaths } from "./bg-logs.js";
import { BgStore, type BgProcessEntry, type BgStartIntent } from "./bg-store.js";
import { isProxyRunning, triggerHostsSync } from "./cli-utils.js";
import { ensureCerts } from "./certs.js";
import { getProcessStartTime } from "./process-group.js";
import { RouteStore } from "./routes.js";
import { TunnelAliasStore } from "./tunnel-aliases.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI_PATH = path.resolve(__dirname, "../dist/cli.js");
const GIT_AVAILABLE = (() => {
  if (spawnSync("git", ["--version"], { stdio: "ignore" }).status !== 0) return false;
  const probe = fs.mkdtempSync(path.join(os.tmpdir(), "portless-git-probe-"));
  try {
    return spawnSync("git", ["init"], { cwd: probe, stdio: "ignore" }).status === 0;
  } finally {
    fs.rmSync(probe, { recursive: true, force: true });
  }
})();
const TEST_CA_PEM = `-----BEGIN CERTIFICATE-----
MIIDFzCCAf+gAwIBAgIUEVh0YNawusstUaCfwLYo2qUO7D8wDQYJKoZIhvcNAQEL
BQAwGzEZMBcGA1UEAwwQcG9ydGxlc3MtdGVzdC1jYTAeFw0yNjA1MjAyMTIzNDBa
Fw0zNjA1MTcyMTIzNDBaMBsxGTAXBgNVBAMMEHBvcnRsZXNzLXRlc3QtY2EwggEi
MA0GCSqGSIb3DQEBAQUAA4IBDwAwggEKAoIBAQDXVX2d5DSfOOdipeP+k27Omgxd
UV0C35Yx5wKAQiHVBOWNsLPQVoJzyCASMkroul5idmoSr+9IWDh/oizEqN5iRzzA
MYGAAaNOXVZHN6Y12p0dFaP77+unD2eOgt4cIqZ2VA7K+j8O1hrLbhQ1Ogiw7Xh0
WjtgNoge9rv9OIr+2eoQmkJCkY66oa1Pe+lTjjhUcXBCK0j4u/3cTxAzjzLaOnzC
KDnZU2lZT/1v3Fo8YwB/18eVsoxupMRTsXcai2VnazZMcUwQR5HSa9jJ97Jj5H35
dRvWFlRU5mqO+0COQUvg0naMvaIGXJG4xBljNAcWbQbW2/bMpfK9Z2c3H8M1AgMB
AAGjUzBRMB0GA1UdDgQWBBT86mpMdHyIkUBVn+C5r6MGyjFfFjAfBgNVHSMEGDAW
gBT86mpMdHyIkUBVn+C5r6MGyjFfFjAPBgNVHRMBAf8EBTADAQH/MA0GCSqGSIb3
DQEBCwUAA4IBAQCM0eVaH2I4PUYB3R8GEpfOzM0nqRkcKz5r3eeGfbYabtdKyurQ
lTFT75LiGsMmIuTGlDjP7iKxbeY7cYn5gTUttPVQGwYVOY1qKkLHGst4GaBK/w5Y
9Ag42CGCYhk172EMJ0H5zGqYvU7itOXU5QERDOxAfHWXIBN4Al/fkRUoCWZZIkAM
2AqvSowxptbcbnlRn8/l+RgKMrG+88Pj8J1ei3PtiUBx2haYSxPkoBcMOLH52Cdx
KnZk8J8eqG+Nc2L778YxXPRDS4egacbNc3FoEIAN/zBk+RWc22V5bVODCM69I4Qa
VeuruL5f30jD8PbGa2A91T5e1oaoL5ap6bdl
-----END CERTIFICATE-----
`;

// Temporary HOME and PORTLESS_STATE_DIR do not isolate the startup service,
// system hosts file or legacy state. Only disposable runners may run full clean.
function canCleanMachine(): boolean {
  return (
    process.env.GITHUB_ACTIONS === "true" && process.env.RUNNER_ENVIRONMENT === "github-hosted"
  );
}
const itOnHostedCI = it.runIf(canCleanMachine());

/** Run the CLI with the given args and optional env/cwd overrides. */
function run(
  args: string[],
  options?: { env?: Record<string, string | undefined>; cwd?: string; timeoutMs?: number }
) {
  // Fail closed even for malformed launcher arguments. These tests must stay
  // safe if a future parser silently drops a flag or an unexpected argument.
  const clean = args.indexOf("clean");
  const background = clean === 1 && args[0] === "bg";
  const readOnly =
    clean === 0 && args.length === 2 && ["--help", "-h", "--dry-run"].includes(args[1]!);
  if (clean !== -1 && !background && !readOnly && !canCleanMachine()) {
    throw new Error("Refusing machine-wide cleanup outside a GitHub-hosted runner.");
  }
  const env: Record<string, string | undefined> = {
    ...process.env,
    NO_COLOR: "1",
  };
  for (const key of Object.keys(env)) {
    if (key.startsWith("PORTLESS")) {
      delete env[key];
    }
  }
  delete env.NODE_EXTRA_CA_CERTS;
  // CLI tests use isolated state directories and should not wait for or
  // mutate the machine hosts file. Hosts resolution is covered by unit tests.
  env.PORTLESS_SYNC_HOSTS = "0";
  Object.assign(env, options?.env);
  if (process.platform === "win32" && env.PATH !== undefined) {
    for (const key of Object.keys(env)) {
      if (key !== "PATH" && key.toUpperCase() === "PATH") {
        delete env[key];
      }
    }
  }
  // Test runners may set package-manager env vars; strip the pnpm/npm ones so
  // the CLI child does not look like pnpm dlx or npx.
  delete env.PNPM_SCRIPT_SRC_DIR;
  if (env.npm_command === "exec") {
    delete env.npm_command;
  }
  const result = spawnSync(process.execPath, [CLI_PATH, ...args], {
    encoding: "utf-8",
    timeout: options?.timeoutMs ?? 10_000,
    env,
    // Default to a non-repository directory so parallel worktrees created by
    // other test or agent processes cannot change an unrelated test's name.
    cwd: options?.cwd ?? os.tmpdir(),
  });
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
  };
}

function runGit(cwd: string, args: string[]): void {
  const result = spawnSync("git", ["-c", "commit.gpgsign=false", ...args], {
    cwd,
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  }
}

/** Poll until no portless proxy answers on the port (SIGTERM is asynchronous). */
async function waitForProxyGone(port: number, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (await isProxyRunning(port)) {
    if (Date.now() > deadline) throw new Error(`Proxy on port ${port} is still running`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

async function stopChild(child: ReturnType<typeof spawn>): Promise<void> {
  if (child.exitCode !== null) return;
  child.kill("SIGTERM");
  await new Promise<void>((resolve) => {
    const timeout = setTimeout(resolve, 1000);
    child.once("exit", () => {
      clearTimeout(timeout);
      resolve();
    });
  });
}

function writeJson(filePath: string, value: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  fs.writeFileSync(filePath, JSON.stringify(value, null, 2) + "\n", { mode: 0o600 });
}

function nodePrintScript(text: string): string {
  return `${JSON.stringify(process.execPath)} -e "console.log(process.argv[1])" ${text}`;
}

function prependPath(dir: string): string {
  return `${dir}${path.delimiter}${process.env.PATH ?? process.env.Path ?? ""}`;
}

interface TestBgEntry {
  intent?: BgStartIntent;
  id: string;
  label: string;
  cwd?: string;
  pid: number;
  state: string;
  url?: string;
  route?: {
    hostname: string;
    pathPrefix: string;
  };
}

function readBgRegistry(stateDir: string): TestBgEntry[] {
  try {
    const raw = fs.readFileSync(path.join(stateDir, "bg", "registry.json"), "utf-8");
    return JSON.parse(raw) as TestBgEntry[];
  } catch {
    return [];
  }
}

function writeBgRegistry(stateDir: string, entries: Array<Record<string, unknown>>): void {
  writeJson(path.join(stateDir, "bg", "registry.json"), entries);
}

function makeBgEntry(
  overrides: Partial<Record<string, unknown>> & { id: string; label: string; pid: number }
) {
  const pathPrefix =
    typeof overrides.route === "object" &&
    overrides.route !== null &&
    "pathPrefix" in overrides.route &&
    typeof (overrides.route as { pathPrefix?: unknown }).pathPrefix === "string"
      ? (overrides.route as { pathPrefix: string }).pathPrefix
      : "/";
  return {
    version: 1,
    cwd: process.cwd(),
    startedAt: new Date().toISOString(),
    state: "ready",
    intent: {
      cwd: process.cwd(),
      commandArgs: [process.execPath, "-e", "setInterval(() => {}, 1000)"],
      explicitCommand: true,
      force: false,
      pathPrefix,
      sharing: {
        tailscale: false,
        tailscaleService: false,
        funnel: false,
        ngrok: false,
        netbird: false,
      },
    },
    ...overrides,
  };
}

function makeRestartIntent(overrides: Partial<BgStartIntent> = {}): BgStartIntent {
  return {
    cwd: process.cwd(),
    commandArgs: ["bun", "run", "dev"],
    explicitCommand: true,
    force: false,
    pathPrefix: "/",
    sharing: {
      tailscale: false,
      tailscaleService: false,
      funnel: false,
      ngrok: false,
      netbird: false,
    },
    ...overrides,
  };
}

function readRoutesFile(stateDir: string): Array<Record<string, unknown>> {
  try {
    return JSON.parse(fs.readFileSync(path.join(stateDir, "routes.json"), "utf-8")) as Array<
      Record<string, unknown>
    >;
  } catch {
    return [];
  }
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function killProcessGroup(pid: number): void {
  try {
    process.kill(-pid, "SIGTERM");
  } catch {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      // Process may already have exited.
    }
  }
}

const sleepMs = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Pids of proxy daemons started with `--foreground --port <port>`, found by command line. */
function findProxyDaemonPids(port: number): number[] {
  const result = spawnSync("pgrep", ["-f", `proxy start --foreground --port ${port}( |$)`], {
    encoding: "utf-8",
  });
  if (result.status !== 0) return [];
  return result.stdout
    .split("\n")
    .map((line) => parseInt(line.trim(), 10))
    .filter((pid) => Number.isInteger(pid) && pid > 0 && pid !== process.pid);
}

function signalPid(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch {
    try {
      process.kill(pid, signal);
    } catch {
      // Process may already have exited.
    }
  }
}

/** SIGTERM the pids, wait for them to exit, then SIGKILL whatever is left. */
async function terminateAndWait(pids: Iterable<number>, timeoutMs = 5000): Promise<void> {
  const targets = [...pids];
  for (const pid of targets) signalPid(pid, "SIGTERM");
  const deadline = Date.now() + timeoutMs;
  while (targets.some(isPidAlive) && Date.now() < deadline) {
    await sleepMs(25);
  }
  for (const pid of targets) {
    if (isPidAlive(pid)) signalPid(pid, "SIGKILL");
  }
  const killDeadline = Date.now() + 2000;
  while (targets.some(isPidAlive) && Date.now() < killDeadline) {
    await sleepMs(25);
  }
}

/**
 * Stop everything a bg test left behind and remove its state directory.
 *
 * `proxy stop` only sends SIGTERM and returns, and signaled bg wrappers and the
 * proxy daemon rewrite `routes.json` while shutting down. Removing the
 * directory right away therefore leaks a running daemon or lets a dying
 * process recreate the directory. Wait for every recorded process to exit
 * (escalating to SIGKILL) before the directory goes away, then remove it again
 * if anything recreated it.
 *
 * The proxy daemon is started detached by the `portless run` process that
 * `bg start` spawns, so it is in neither the bg registry nor, while it is still
 * booting, in `proxy.pid`. The bg wrappers are therefore stopped first (so
 * nothing can start a new daemon), and the daemon is then found by its
 * `--port` argument as well as by `proxy.pid`. It is stopped before the
 * directory is removed so it cannot outlive its state.
 */
async function tearDownBgState(
  stateDir: string,
  stopProxy: () => void,
  proxyPort: number
): Promise<void> {
  const wrapperPids = new Set<number>();
  for (const entry of readBgRegistry(stateDir)) {
    if (Number.isInteger(entry.pid) && entry.pid > 0) wrapperPids.add(entry.pid);
  }
  await terminateAndWait(wrapperPids);

  // A daemon may have been spawned just before its wrapper exited and may still
  // be booting. Wait until the set of matching daemons stops changing.
  const daemonPids = new Set<number>();
  let stableRounds = 0;
  const settleDeadline = Date.now() + 2000;
  while (stableRounds < 3 && Date.now() < settleDeadline) {
    const before = daemonPids.size;
    for (const pid of findProxyDaemonPids(proxyPort)) daemonPids.add(pid);
    try {
      const pidFromFile = parseInt(fs.readFileSync(path.join(stateDir, "proxy.pid"), "utf-8"), 10);
      if (Number.isInteger(pidFromFile) && pidFromFile > 0) daemonPids.add(pidFromFile);
    } catch {
      // No proxy.pid yet.
    }
    stableRounds = daemonPids.size === before ? stableRounds + 1 : 0;
    await sleepMs(50);
  }

  stopProxy();
  await terminateAndWait(daemonPids);

  fs.rmSync(stateDir, { recursive: true, force: true });
  await sleepMs(50);
  fs.rmSync(stateDir, { recursive: true, force: true });
}

async function waitForFileIncludes(filePath: string, text: string, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() <= deadline) {
    try {
      if (fs.readFileSync(filePath, "utf-8").includes(text)) return true;
    } catch {
      // Log file may not exist yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return false;
}

async function waitForPidGone(pid: number, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() <= deadline) {
    if (!isPidAlive(pid)) return true;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return false;
}

function writeExpoShim(dir: string): void {
  const captureScriptPath = path.join(dir, "capture-expo.js");
  fs.writeFileSync(
    captureScriptPath,
    [
      'const fs = require("node:fs");',
      "const capturePath = process.env.PORTLESS_TEST_CAPTURE_FILE;",
      "const payload = {",
      "  args: process.argv.slice(2),",
      "  env: {",
      "    PORT: process.env.PORT,",
      "    HOST: process.env.HOST,",
      "    PORTLESS_LAN: process.env.PORTLESS_LAN,",
      "    PORTLESS_URL: process.env.PORTLESS_URL,",
      "  },",
      "};",
      "fs.writeFileSync(capturePath, JSON.stringify(payload));",
    ].join("\n") + "\n"
  );

  if (process.platform === "win32") {
    fs.writeFileSync(
      path.join(dir, "expo.cmd"),
      `@echo off\r\n"${process.execPath}" "${captureScriptPath}" %*\r\n`
    );
    return;
  }

  const shimPath = path.join(dir, "expo");
  fs.writeFileSync(shimPath, `#!/bin/sh\n"${process.execPath}" "${captureScriptPath}" "$@"\n`);
  fs.chmodSync(shimPath, 0o755);
}

/**
 * Directory where every cloudflared shim records its pid. It lives outside the
 * per-test state and bin directories so the pids survive when those are
 * removed, which lets `reapCloudflaredShims` stop shims that outlived a test.
 */
let shimPidDir: string | undefined;

function getShimPidDir(): string {
  shimPidDir ??= fs.mkdtempSync(path.join(os.tmpdir(), "portless-cloudflared-shim-pids-"));
  return shimPidDir;
}

function isCloudflaredShimProcess(pid: number): boolean {
  const result = spawnSync("ps", ["-p", String(pid), "-o", "command="], { encoding: "utf-8" });
  return (
    result.status === 0 &&
    (result.stdout.includes("cloudflared-shim.js") || result.stdout.includes("ngrok-shim.js"))
  );
}

/** SIGKILL every recorded shim that is still running and wait for it to exit. */
async function reapCloudflaredShims(): Promise<void> {
  if (!shimPidDir || process.platform === "win32") return;
  let names: string[];
  try {
    names = fs.readdirSync(shimPidDir);
  } catch {
    return;
  }
  const targets: number[] = [];
  for (const name of names) {
    const pid = Number(name);
    // A shim removes its own pid file on a normal exit, so a file that is left
    // either names a live leak or a dead pid that may have been reused.
    if (Number.isInteger(pid) && pid > 0 && isPidAlive(pid) && isCloudflaredShimProcess(pid)) {
      targets.push(pid);
    }
    fs.rmSync(path.join(shimPidDir, name), { force: true });
  }
  for (const pid of targets) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // The shim exited between the check and the signal.
    }
  }
  const deadline = Date.now() + 2000;
  while (targets.some(isPidAlive) && Date.now() < deadline) {
    await sleepMs(25);
  }
}

function writeCloudflaredShim(dir: string, url = "https://abc.trycloudflare.com"): void {
  writeTunnelShim(dir, "cloudflared", [url, "Registered tunnel connection"]);
}

function writeNgrokShim(dir: string, url = "https://abc.ngrok-free.app"): void {
  writeTunnelShim(dir, "ngrok", [`msg="started tunnel" url=${url}`]);
}

function writeTunnelShim(dir: string, binary: string, outputLines: string[]): void {
  const scriptPath = path.join(dir, `${binary}-shim.js`);
  const pidDir = getShimPidDir();
  fs.writeFileSync(
    scriptPath,
    [
      `if (process.argv.includes('version') || process.argv.includes('--version')) { console.log('${binary} version test'); process.exit(0); }`,
      "const fs = require('node:fs');",
      `const pidFile = require('node:path').join(${JSON.stringify(pidDir)}, String(process.pid));`,
      "fs.writeFileSync(pidFile, '');",
      "process.on('exit', () => { try { fs.unlinkSync(pidFile); } catch {} });",
      "if (process.env.PORTLESS_TEST_TUNNEL_ARGS) fs.writeFileSync(process.env.PORTLESS_TEST_TUNNEL_ARGS, JSON.stringify(process.argv.slice(2)));",
      ...outputLines.map((line) => `console.log(${JSON.stringify(line)});`),
      "setInterval(() => {}, 1000);",
      "process.on('SIGTERM', () => process.exit(0));",
    ].join("\n") + "\n"
  );

  if (process.platform === "win32") {
    fs.writeFileSync(
      path.join(dir, `${binary}.cmd`),
      `@echo off\r\n"${process.execPath}" "${scriptPath}" %*\r\n`
    );
    return;
  }

  // exec so the node process is the child portless spawns and signals, like the
  // single cloudflared binary. Without it, SIGTERM stops only the shell and
  // leaves the node shim running as an orphan.
  const shimPath = path.join(dir, binary);
  fs.writeFileSync(shimPath, `#!/bin/sh\nexec "${process.execPath}" "${scriptPath}" "$@"\n`);
  fs.chmodSync(shimPath, 0o755);
}

function writeMdnsShim(dir: string): void {
  const command = process.platform === "darwin" ? "dns-sd" : "avahi-publish-address";
  const probeArg = process.platform === "darwin" ? "-h" : "--help";
  const script = [
    "#!/bin/sh",
    `if [ "$1" = "${probeArg}" ]; then exit 0; fi`,
    'printf "start\\n" >> "$PORTLESS_TEST_MDNS_LOG"',
    'trap \'printf "stop\\n" >> "$PORTLESS_TEST_MDNS_LOG"; exit 0\' TERM INT',
    "while :; do sleep 1; done",
    "",
  ].join("\n");
  const shimPath = path.join(dir, command);
  fs.writeFileSync(shimPath, script);
  fs.chmodSync(shimPath, 0o755);
}

function countFileLines(filePath: string, expected: string): number {
  try {
    return fs
      .readFileSync(filePath, "utf-8")
      .split(/\r?\n/)
      .filter((line) => line === expected).length;
  } catch {
    return 0;
  }
}

async function getFreePort(): Promise<number> {
  const server = http.createServer();
  try {
    const port = await new Promise<number>((resolve) => {
      server.listen(0, "127.0.0.1", () => {
        const addr = server.address();
        if (addr && typeof addr !== "string") {
          resolve(addr.port);
        }
      });
    });
    return port;
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

async function waitForHttpHeader(
  port: number,
  headerName: string,
  expectedValue: string,
  hostname = "127.0.0.1"
): Promise<void> {
  for (let i = 0; i < 50; i++) {
    const matched = await new Promise<boolean>((resolve) => {
      const req = http.request(
        {
          hostname,
          port,
          method: "HEAD",
          timeout: 200,
        },
        (res) => {
          res.resume();
          resolve(res.headers[headerName.toLowerCase()] === expectedValue);
        }
      );
      req.on("error", () => resolve(false));
      req.on("timeout", () => {
        req.destroy();
        resolve(false);
      });
      req.end();
    });
    if (matched) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`Timed out waiting for ${headerName} on ${hostname}:${port}`);
}

describe("CLI", () => {
  beforeAll(() => {
    if (!fs.existsSync(CLI_PATH)) {
      throw new Error(
        `Built CLI not found at ${CLI_PATH}. Run 'bun run build' before running tests.`
      );
    }
  });

  // Runs after the nested afterEach hooks, so bg teardown has already stopped its wrappers.
  afterEach(reapCloudflaredShims);

  afterAll(async () => {
    await reapCloudflaredShims();
    if (shimPidDir) fs.rmSync(shimPidDir, { recursive: true, force: true });
  });

  describe("--help", () => {
    it("prints help and exits 0 with --help", () => {
      const { status, stdout } = run(["--help"]);
      expect(status).toBe(0);
      expect(stdout).toContain("portless");
      expect(stdout).toContain("Usage:");
      expect(stdout).toContain("Examples:");
      expect(stdout).toContain("proxy start");
      expect(stdout).toContain("service install");
      expect(stdout).toContain("portless run");
      expect(stdout).toContain("portless get");
      expect(stdout).toContain("portless bg start");
      expect(stdout).toContain("portless bg status");
      expect(stdout).toContain("portless bg logs");
      expect(stdout).toContain("portless bg restart");
      expect(stdout).toContain("portless doctor");
      expect(stdout).toContain("--no-wait");
      expect(stdout).toContain("portless completion <shell>");
      expect(stdout).toContain("run [--name <name>]");
      expect(stdout).toContain("--port");
      expect(stdout).toContain("-p");
      expect(stdout).toContain("--foreground");
      expect(stdout).toContain("PORTLESS_STATE_DIR");
      expect(stdout).toContain("PORTLESS_URL");
      expect(stdout).toContain("--ngrok");
      expect(stdout).toContain("PORTLESS_NGROK");
      expect(stdout).toContain("PORTLESS_NGROK_URL");
      expect(stdout).toContain("portless clean");
      expect(stdout).toContain("--h2c");
      expect(stdout).toContain("PORTLESS_H2C");
      expect(stdout).toContain("--path");
      expect(stdout).toContain("PORTLESS_PATH");
      expect(stdout).toContain("--routes-cleanup-interval");
      expect(stdout).toContain("PORTLESS_ROUTES_CLEANUP_INTERVAL");
      expect(stdout).toContain("PORTLESS_WORKTREE_FLAT");
      expect(stdout).toContain('"worktreeFlat": true');
    });

    it("prints help and exits 0 with -h", () => {
      const { status, stdout } = run(["-h"]);
      expect(status).toBe(0);
      expect(stdout).toContain("Usage:");
    });

    it("prints help and exits 0 with no args when no dev script exists", () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "portless-cli-help-"));
      try {
        fs.writeFileSync(path.join(tmpDir, "package.json"), JSON.stringify({ name: "test-app" }));
        const { status, stdout } = run([], { cwd: tmpDir });
        expect(status).toBe(0);
        expect(stdout).toContain("Usage:");
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });
  });

  describe("--version", () => {
    it("prints version and exits 0 with --version", () => {
      const { status, stdout } = run(["--version"]);
      expect(status).toBe(0);
      // Version should be a semver-like string
      expect(stdout.trim()).toMatch(/^\d+\.\d+\.\d+/);
    });

    it("prints version and exits 0 with -v", () => {
      const { status, stdout } = run(["-v"]);
      expect(status).toBe(0);
      expect(stdout.trim()).toMatch(/^\d+\.\d+\.\d+/);
    });
  });

  describe("completion", () => {
    it("prints completion usage with bare command", () => {
      const { status, stdout } = run(["completion"]);
      expect(status).toBe(0);
      expect(stdout).toContain("portless completion <shell>");
      expect(stdout).toContain("bash");
      expect(stdout).toContain("zsh");
      expect(stdout).toContain("fish");
    });

    it("prints completion usage with --help", () => {
      const { status, stdout } = run(["completion", "--help"]);
      expect(status).toBe(0);
      expect(stdout).toContain("portless completion <shell>");
    });

    it.each(["bash", "zsh", "fish"])(
      "keeps foreground-only flags out of %s background completion",
      (shell) => {
        const { stdout } = run(["completion", shell]);
        const flags = stdout
          .split("\n")
          .filter((line) =>
            shell === "fish"
              ? line.includes("__fish_seen_subcommand_from bg")
              : line.includes("--no-wait")
          )
          .join("\n");
        expect(flags).toContain("no-wait");
        expect(flags).not.toContain("quiet");
        expect(flags).not.toContain("no-stdin");
      }
    );

    it("prints bash completion with current commands and flags", () => {
      const { status, stdout } = run(["completion", "bash"]);
      expect(status).toBe(0);
      expect(stdout).toContain("_portless_completions");
      expect(stdout).toContain("complete -F _portless_completions portless");
      expect(stdout).toContain("bg");
      expect(stdout).toContain("doctor");
      expect(stdout).toContain("service");
      expect(stdout).toContain("clean");
      expect(stdout).toContain("prune");
      expect(stdout).toContain("mcp)");
      expect(stdout).toContain("--tools");
      expect(stdout).toContain("--suffix");
      expect(stdout).toContain("--wildcard");
      expect(stdout).toContain("--lan");
      expect(stdout).toContain("--netbird-groups");
      expect(stdout).toContain("--ngrok");
      expect(stdout).toContain("--routes-cleanup-interval");
    });

    it("prints zsh completion with current commands and flags", () => {
      const { status, stdout } = run(["completion", "zsh"]);
      expect(status).toBe(0);
      expect(stdout).toContain("#compdef portless");
      expect(stdout).toContain("_portless");
      expect(stdout).toContain("service:Manage startup service");
      expect(stdout).toContain("doctor:Check local portless health");
      expect(stdout).toContain("mcp:Start a stdio MCP server for agents");
      expect(stdout).toContain("--netbird-groups");
      expect(stdout).toContain("--suffix");
      expect(stdout).toContain("--routes-cleanup-interval");
    });

    it("prints fish completion with current commands and flags", () => {
      const { status, stdout } = run(["completion", "fish"]);
      expect(status).toBe(0);
      expect(stdout).toContain("complete -c portless");
      expect(stdout).toContain('complete -c portless -n "__fish_is_nth_token 1" -f');
      expect(stdout).toContain('-a "service"');
      expect(stdout).toContain('-a "doctor"');
      expect(stdout).toContain('-a "mcp"');
      expect(stdout).toContain("-l tools");
      expect(stdout).toContain("-l netbird-groups");
      expect(stdout).toContain("-l suffix");
      expect(stdout).toContain("-l routes-cleanup-interval");
    });

    it("exits 1 for an unknown shell", () => {
      const { status, stderr } = run(["completion", "pwsh"]);
      expect(status).toBe(1);
      expect(stderr).toContain('Unknown shell "pwsh"');
    });
  });

  describe("doctor", () => {
    it("prints command help", () => {
      const { status, stdout } = run(["doctor", "--help"]);

      expect(status).toBe(0);
      expect(stdout).toContain("portless doctor");
      expect(stdout).toContain("read-only");
      expect(stdout).toContain("suffixes");
      expect(stdout).toContain("background apps");
      expect(stdout).toContain("Tailscale");
      expect(stdout).toContain("NetBird");
    });

    it("still dispatches when PORTLESS=0", () => {
      const { status, stdout } = run(["doctor", "--help"], {
        env: { PORTLESS: "0" },
      });

      expect(status).toBe(0);
      expect(stdout).toContain("portless doctor");
    });

    it("diagnoses an empty custom state directory without modifying it", async () => {
      const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "portless-doctor-cli-"));
      try {
        const before = fs.readdirSync(stateDir);
        // Pin a free port: the default port 80 is occupied by http.sys on
        // Windows CI hosts, which doctor correctly reports as a failure.
        const doctorPort = await getFreePort();
        const { status, stdout, stderr } = run(["doctor"], {
          env: {
            PORTLESS_STATE_DIR: stateDir,
            PORTLESS_HTTPS: "0",
            PORTLESS_PORT: doctorPort.toString(),
          },
        });

        expect(status).toBe(0);
        expect(stderr).toBe("");
        expect(stdout).toContain("portless doctor");
        expect(stdout).toContain(`State dir: ${stateDir}`);
        expect(stdout).toContain("Configured suffixes: .localhost.");
        expect(stdout).toContain("Configured local mode binds only to 127.0.0.1 and ::1.");
        expect(stdout).toContain("No background apps are registered.");
        expect(stdout).toContain("Summary:");
        expect(fs.readdirSync(stateDir)).toEqual(before);
      } finally {
        fs.rmSync(stateDir, { recursive: true, force: true });
      }
      // doctor probes the installed service and the sharing tools, which are
      // slow to spawn on Windows CI.
    }, 30_000);

    it("rejects unknown arguments", () => {
      const { status, stderr } = run(["doctor", "--fix"]);

      expect(status).toBe(1);
      expect(stderr).toContain('Unknown argument "--fix"');
      expect(stderr).toContain("portless doctor --help");
    });
  });

  describe("list", () => {
    let tmpDir: string;

    beforeEach(() => {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "portless-cli-list-"));
    });

    afterEach(() => {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    it("shows no active routes message when none registered", () => {
      // Note: the CLI discovers the state dir dynamically. We just verify
      // it doesn't crash and returns 0.
      const { status } = run(["list"]);
      expect(status).toBe(0);
    });

    it.each(["ls", "status"])("supports %s as a list alias", (cmd) => {
      const { status } = run([cmd]);
      expect(status).toBe(0);
    });

    it.each(["ls", "status"])(
      "preserves %s as an app name when followed by a command",
      (cmd) => {
        const { status, stdout } = run(
          [cmd, process.execPath, "-e", `console.log(${JSON.stringify(`app-named-${cmd}`)})`],
          {
            env: { PORTLESS: "0" },
          }
        );
        expect(status).toBe(0);
        expect(stdout.trim()).toBe(`app-named-${cmd}`);
      },
      15_000
    );

    it("outputs active routes as JSON", () => {
      fs.writeFileSync(path.join(tmpDir, "proxy.port"), "1355", { mode: 0o600 });
      fs.writeFileSync(
        path.join(tmpDir, "routes.json"),
        JSON.stringify([
          { hostname: "myapp.localhost", port: 4100, pid: process.pid },
          { hostname: "redis.localhost", port: 6379, pid: 0 },
        ]),
        { mode: 0o600 }
      );

      const { status, stdout } = run(["list", "--json"], {
        env: { PORTLESS_STATE_DIR: tmpDir },
      });

      expect(status).toBe(0);
      expect(JSON.parse(stdout)).toEqual([
        {
          hostname: "myapp.localhost",
          url: "http://myapp.localhost:1355",
          target_port: 4100,
          path_prefix: "/",
          upstream_protocol: "http1",
          pid: process.pid,
          kind: "app",
        },
        {
          hostname: "redis.localhost",
          url: "http://redis.localhost:1355",
          target_port: 6379,
          path_prefix: "/",
          upstream_protocol: "http1",
          pid: 0,
          kind: "alias",
        },
      ]);
    });

    it("includes registered_at in JSON only for routes that recorded it", () => {
      const registeredAt = Date.now() - 5 * 60_000;
      fs.writeFileSync(path.join(tmpDir, "proxy.port"), "1355", { mode: 0o600 });
      fs.writeFileSync(
        path.join(tmpDir, "routes.json"),
        JSON.stringify([
          { hostname: "new.localhost", port: 4100, pid: process.pid, registeredAt },
          { hostname: "old.localhost", port: 4101, pid: process.pid },
        ]),
        { mode: 0o600 }
      );

      const { status, stdout } = run(["list", "--json"], {
        env: { PORTLESS_STATE_DIR: tmpDir },
      });

      expect(status).toBe(0);
      const parsed = JSON.parse(stdout);
      expect(parsed[0].registered_at).toBe(registeredAt);
      expect("registered_at" in parsed[1]).toBe(false);
    });

    it("shows uptime for apps in the human-readable list but not for aliases", () => {
      fs.writeFileSync(path.join(tmpDir, "proxy.port"), "1355", { mode: 0o600 });
      fs.writeFileSync(
        path.join(tmpDir, "routes.json"),
        JSON.stringify([
          {
            hostname: "myapp.localhost",
            port: 4100,
            pid: process.pid,
            registeredAt: Date.now() - 5 * 60_000,
          },
          { hostname: "redis.localhost", port: 6379, pid: 0, registeredAt: Date.now() - 60_000 },
          { hostname: "legacy.localhost", port: 4102, pid: process.pid },
        ]),
        { mode: 0o600 }
      );

      const { status, stdout } = run(["list"], { env: { PORTLESS_STATE_DIR: tmpDir } });

      expect(status).toBe(0);
      const lines = stdout.split("\n");
      expect(lines.find((l) => l.includes("myapp.localhost"))).toMatch(/up 5m$/);
      expect(lines.find((l) => l.includes("redis.localhost"))).not.toContain("up ");
      expect(lines.find((l) => l.includes("legacy.localhost"))).not.toContain("up ");
    });

    it.each(["ls", "status"])("outputs JSON through the %s alias", (cmd) => {
      fs.writeFileSync(path.join(tmpDir, "proxy.port"), "1355", { mode: 0o600 });
      fs.writeFileSync(
        path.join(tmpDir, "routes.json"),
        JSON.stringify([{ hostname: "myapp.localhost", port: 4100, pid: process.pid }]),
        { mode: 0o600 }
      );

      const { status, stdout } = run([cmd, "--json"], {
        env: { PORTLESS_STATE_DIR: tmpDir },
      });

      expect(status).toBe(0);
      expect(JSON.parse(stdout)[0]).toMatchObject({
        hostname: "myapp.localhost",
        kind: "app",
        upstream_protocol: "http1",
      });
    });

    it("outputs h2c protocol metadata in JSON", () => {
      fs.writeFileSync(path.join(tmpDir, "proxy.port"), "1355", { mode: 0o600 });
      fs.writeFileSync(
        path.join(tmpDir, "routes.json"),
        JSON.stringify([{ hostname: "grpc.localhost", port: 50051, pid: 0, protocol: "h2c" }]),
        { mode: 0o600 }
      );

      const { status, stdout } = run(["list", "--json"], {
        env: { PORTLESS_STATE_DIR: tmpDir },
      });

      expect(status).toBe(0);
      expect(JSON.parse(stdout)).toEqual([
        {
          hostname: "grpc.localhost",
          url: "http://grpc.localhost:1355",
          target_port: 50051,
          path_prefix: "/",
          upstream_protocol: "h2c",
          pid: 0,
          kind: "alias",
        },
      ]);
    });

    it("outputs path prefixes in JSON URLs", () => {
      fs.writeFileSync(path.join(tmpDir, "proxy.port"), "1355", { mode: 0o600 });
      fs.writeFileSync(
        path.join(tmpDir, "routes.json"),
        JSON.stringify([
          { hostname: "api.localhost", port: 4100, pid: process.pid, pathPrefix: "/v1" },
        ]),
        { mode: 0o600 }
      );

      const { status, stdout } = run(["list", "--json"], {
        env: { PORTLESS_STATE_DIR: tmpDir },
      });

      expect(status).toBe(0);
      expect(JSON.parse(stdout)).toMatchObject([
        {
          hostname: "api.localhost",
          url: "http://api.localhost:1355/v1",
          path_prefix: "/v1",
        },
      ]);
    });

    it.skipIf(process.platform === "win32")(
      "lists a dead-owner route whose command still runs as orphaned",
      () => {
        const sleeper = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
          detached: true,
          stdio: "ignore",
        });
        sleeper.unref();
        const pgid = sleeper.pid!;
        try {
          const dead = spawnSync(
            process.execPath,
            ["-e", "process.stdout.write(String(process.pid))"],
            {
              encoding: "utf-8",
            }
          );
          fs.writeFileSync(path.join(tmpDir, "proxy.port"), "1355", { mode: 0o600 });
          fs.writeFileSync(
            path.join(tmpDir, "routes.json"),
            JSON.stringify([
              {
                hostname: "ghost.localhost",
                port: 4200,
                pid: Number(dead.stdout),
                childPgid: pgid,
                childStartTime: getProcessStartTime(pgid),
              },
            ]),
            { mode: 0o600 }
          );

          const json = run(["list", "--json"], { env: { PORTLESS_STATE_DIR: tmpDir } });
          expect(json.status).toBe(0);
          expect(JSON.parse(json.stdout)).toMatchObject([
            { hostname: "ghost.localhost", kind: "orphan", orphaned: true, process_group: pgid },
          ]);

          const text = run(["list"], { env: { PORTLESS_STATE_DIR: tmpDir, NO_COLOR: "1" } });
          expect(text.stdout).toContain("Orphaned");
          expect(text.stdout).toContain("ghost.localhost");
          expect(text.stdout).toContain("portless prune");
        } finally {
          try {
            process.kill(-pgid, "SIGKILL");
          } catch {
            // already gone
          }
        }
      }
    );

    it("appends path prefixes to every sharing URL in text and JSON output", () => {
      fs.writeFileSync(path.join(tmpDir, "proxy.port"), "1355", { mode: 0o600 });
      fs.writeFileSync(
        path.join(tmpDir, "routes.json"),
        JSON.stringify([
          {
            hostname: "api.localhost",
            port: 4100,
            pid: process.pid,
            pathPrefix: "/v1",
            tailscaleUrl: "https://device.example.ts.net",
            tailscaleServiceUrl: "https://svc.example.ts.net",
            ngrokUrl: "https://api.ngrok.app",
            tunnelUrl: "https://api.trycloudflare.com",
            tunnelProvider: "cloudflare",
            netbirdUrl: "https://api.netbird.cloud",
          },
        ]),
        { mode: 0o600 }
      );

      const textResult = run(["list"], { env: { PORTLESS_STATE_DIR: tmpDir } });
      expect(textResult.status).toBe(0);
      for (const url of [
        "https://device.example.ts.net/v1",
        "https://svc.example.ts.net/v1",
        "https://api.ngrok.app/v1",
        "https://api.trycloudflare.com/v1",
        "https://api.netbird.cloud/v1",
      ]) {
        expect(textResult.stdout).toContain(url);
      }

      const jsonResult = run(["list", "--json"], {
        env: { PORTLESS_STATE_DIR: tmpDir },
      });
      expect(jsonResult.status).toBe(0);
      expect(JSON.parse(jsonResult.stdout)[0]).toMatchObject({
        tailscale_url: "https://device.example.ts.net/v1",
        tailscale_service_url: "https://svc.example.ts.net/v1",
        ngrok_url: "https://api.ngrok.app/v1",
        tunnel_url: "https://api.trycloudflare.com/v1",
        netbird_url: "https://api.netbird.cloud/v1",
      });
    });

    it("prints path-qualified labels while pruning stale routes", () => {
      fs.writeFileSync(path.join(tmpDir, "proxy.port"), "1355", { mode: 0o600 });
      fs.writeFileSync(
        path.join(tmpDir, "routes.json"),
        JSON.stringify([
          {
            hostname: "api.localhost",
            port: 65534,
            pid: 999999,
            pathPrefix: "/v1",
          },
        ]),
        { mode: 0o600 }
      );

      const { status, stdout } = run(["prune"], {
        env: { PORTLESS_STATE_DIR: tmpDir },
      });
      expect(status).toBe(0);
      expect(stdout).toContain("api.localhost/v1 :65534");
    });

    it("prints list help with --json documented", () => {
      const { status, stdout } = run(["list", "--help"]);
      expect(status).toBe(0);
      expect(stdout).toContain("--json");
      expect(stdout).toContain("target_port");
      expect(stdout).toContain("registered_at");
    });
  });

  describe("proxy", () => {
    it("shows proxy usage hint for bare 'proxy' command", () => {
      const { status, stdout } = run(["proxy"]);
      expect(status).toBe(0);
      expect(stdout).toContain("proxy start");
      expect(stdout).toContain("proxy stop");
      expect(stdout).toContain("--foreground");
    });

    it("exits 1 for unknown proxy subcommand", () => {
      const { status, stdout } = run(["proxy", "unknown"]);
      expect(status).toBe(1);
      expect(stdout).toContain("proxy start");
    });
  });

  describe("mDNS route reload", () => {
    it.skipIf(process.platform === "win32")(
      "does not restart a publisher when same-hostname route ports change",
      async () => {
        const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "portless-mdns-reload-state-"));
        const shimDir = fs.mkdtempSync(path.join(os.tmpdir(), "portless-mdns-reload-shim-"));
        const mdnsLog = path.join(stateDir, "mdns.log");
        const routesPath = path.join(stateDir, "routes.json");
        const proxyPort = await getFreePort();
        let proxy: ReturnType<typeof spawn> | undefined;

        const routes = (firstPort: number, secondPort: number) => [
          {
            hostname: "shared.local",
            port: firstPort,
            pid: 0,
            pathPrefix: "/api",
          },
          {
            hostname: "shared.local",
            port: secondPort,
            pid: 0,
            pathPrefix: "/docs",
          },
        ];

        try {
          writeMdnsShim(shimDir);
          fs.writeFileSync(routesPath, JSON.stringify(routes(4101, 4102)), { mode: 0o600 });

          const childEnv: Record<string, string | undefined> = { ...process.env };
          for (const key of Object.keys(childEnv)) {
            if (key.startsWith("PORTLESS")) delete childEnv[key];
          }
          Object.assign(childEnv, {
            PATH: prependPath(shimDir),
            PORTLESS_STATE_DIR: stateDir,
            PORTLESS_SYNC_HOSTS: "0",
            PORTLESS_HTTPS: "0",
            PORTLESS_DASHBOARD: "0",
            PORTLESS_TEST_MDNS_LOG: mdnsLog,
            NO_COLOR: "1",
          });

          proxy = spawn(
            process.execPath,
            [
              CLI_PATH,
              "proxy",
              "start",
              "--foreground",
              "--no-tls",
              "--lan",
              "--ip",
              "192.168.1.42",
              "--port",
              String(proxyPort),
            ],
            {
              env: childEnv,
              stdio: ["ignore", "pipe", "pipe"],
            }
          );

          const output: string[] = [];
          proxy.stdout?.on("data", (chunk) => output.push(chunk.toString()));
          proxy.stderr?.on("data", (chunk) => output.push(chunk.toString()));

          const publisherStarted = await waitForFileIncludes(mdnsLog, "start");
          if (!publisherStarted) {
            throw new Error(`mDNS publisher did not start. CLI output:\n${output.join("")}`);
          }
          expect(countFileLines(mdnsLog, "start")).toBe(1);

          fs.writeFileSync(routesPath, JSON.stringify(routes(4201, 4202)), { mode: 0o600 });
          await new Promise((resolve) => setTimeout(resolve, 500));

          expect(countFileLines(mdnsLog, "start")).toBe(1);
        } finally {
          if (proxy) await stopChild(proxy);
          fs.rmSync(shimDir, { recursive: true, force: true });
          fs.rmSync(stateDir, { recursive: true, force: true });
        }
      },
      15_000
    );
  });

  describe("service", () => {
    it("prints service help", () => {
      const { status, stdout } = run(["service", "--help"]);
      expect(status).toBe(0);
      expect(stdout).toContain("portless service");
      expect(stdout).toContain("service install");
      expect(stdout).toContain("service uninstall");
      expect(stdout).toContain("service status");
    });

    it("still dispatches service help when PORTLESS=0", () => {
      const { status, stdout } = run(["service", "--help"], {
        env: { PORTLESS: "0" },
      });
      expect(status).toBe(0);
      expect(stdout).toContain("portless service");
      expect(stdout).toContain("service install");
    });
  });

  describe("error: no command provided", () => {
    it("exits 1 when only a name is given without a command", () => {
      const { status, stderr } = run(["myapp"]);
      expect(status).toBe(1);
      expect(stderr).toContain("No command provided");
    });
  });

  describe("bg", () => {
    it("prints bg help", () => {
      const { status, stdout } = run(["bg", "--help"]);
      expect(status).toBe(0);
      expect(stdout).toContain("portless bg");
      expect(stdout).toContain("bg start");
      expect(stdout).toContain("bg stop");
      expect(stdout).toContain("bg restart");
      expect(stdout).toContain("bg logs");
      expect(stdout).toContain("bg clean");
    });

    it("prints implemented lifecycle help", () => {
      const cases = [
        ["stop", "--force"],
        ["restart", "--no-wait"],
        ["clean", "--all"],
      ] as const;
      for (const [subcommand, expectedFlag] of cases) {
        const { status, stdout } = run(["bg", subcommand, "--help"]);
        expect(status).toBe(0);
        expect(stdout).toContain(`portless bg ${subcommand}`);
        expect(stdout).toContain(expectedFlag);
        expect(stdout).not.toContain("follow-up lifecycle commits");
      }
    });

    it("still dispatches bg help when PORTLESS=0", () => {
      const { status, stdout } = run(["bg", "--help"], {
        env: { PORTLESS: "0" },
      });
      expect(status).toBe(0);
      expect(stdout).toContain("portless bg");
    });

    it("rejects unknown bg subcommands", () => {
      const { status, stderr } = run(["bg", "unknown"]);
      expect(status).toBe(1);
      expect(stderr).toContain('Unknown bg subcommand "unknown"');
    });

    describe.skipIf(process.platform === "win32")("start", () => {
      let tmpDir: string;
      let proxyPort: number;

      const bgEnv = (extra?: Record<string, string | undefined>) => ({
        PORTLESS_STATE_DIR: tmpDir,
        PORTLESS_PORT: String(proxyPort),
        PORTLESS_HTTPS: "0",
        PORTLESS_SYNC_HOSTS: "0",
        ...extra,
      });

      const longRunningCommand = () => [process.execPath, "-e", "setInterval(() => {}, 1000)"];

      beforeEach(async () => {
        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "portless-cli-bg-"));
        proxyPort = await getFreePort();
      });

      it.each(["0x50", "3e3", "80abc", "0", "65536"])(
        "bg start rejects the lenient --app-port value %j",
        (value) => {
          const { status, stderr } = run(
            ["bg", "start", "--app-port", value, "--", ...longRunningCommand()],
            { env: bgEnv() }
          );
          expect(status).not.toBe(0);
          expect(stderr).toContain("--app-port requires a valid port number");
          expect(readBgRegistry(tmpDir)).toEqual([]);
        }
      );

      afterEach(async () => {
        await tearDownBgState(tmpDir, () => run(["proxy", "stop"], { env: bgEnv() }), proxyPort);
      });

      it("starts a background process and records the ready route", async () => {
        const appPort = await getFreePort();
        const { status, stdout, stderr } = run(
          ["bg", "start", "--name", "web", "--app-port", String(appPort), ...longRunningCommand()],
          { env: bgEnv() }
        );

        const entries = readBgRegistry(tmpDir);

        expect({ status, stdout, stderr }).toMatchObject({ status: 0 });
        expect(entries).toHaveLength(1);
        expect(entries[0]).toMatchObject({
          label: "web",
          state: "ready",
          route: { hostname: "web.localhost", pathPrefix: "/" },
        });
        expect(entries[0].url).toContain(`http://web.localhost:${proxyPort}`);
        expect(isPidAlive(entries[0].pid)).toBe(true);
      });

      it("sets state to starting when --no-wait is used", async () => {
        const appPort = await getFreePort();
        const { status } = run(
          [
            "bg",
            "start",
            "--no-wait",
            "--name",
            "starting",
            "--app-port",
            String(appPort),
            ...longRunningCommand(),
          ],
          { env: bgEnv() }
        );

        const entries = readBgRegistry(tmpDir);

        expect(status).toBe(0);
        expect(entries).toHaveLength(1);
        expect(entries[0]).toMatchObject({ label: "starting", state: "starting" });
      });

      it("kills and removes a timed-out start by default", async () => {
        const appPort = await getFreePort();
        const { status, stderr } = run(
          [
            "bg",
            "start",
            "--wait",
            "0.001",
            "--name",
            "timeout",
            "--app-port",
            String(appPort),
            ...longRunningCommand(),
          ],
          { env: bgEnv() }
        );

        expect(status).toBe(1);
        expect(stderr).toContain("timed out waiting for readiness");
        expect(readBgRegistry(tmpDir)).toEqual([]);
      });

      it("keeps a timed-out process when --keep is used", async () => {
        const appPort = await getFreePort();
        const { status, stderr } = run(
          [
            "bg",
            "start",
            "--wait",
            "0.001",
            "--keep",
            "--name",
            "kept",
            "--app-port",
            String(appPort),
            ...longRunningCommand(),
          ],
          { env: bgEnv() }
        );

        const entries = readBgRegistry(tmpDir);

        expect(status).toBe(1);
        expect(stderr).toContain("timed out waiting for readiness");
        expect(entries).toHaveLength(1);
        expect(entries[0]).toMatchObject({ label: "kept", state: "unknown" });
        expect(isPidAlive(entries[0].pid)).toBe(true);
      });

      it("passes --path through and records the path-scoped URL", async () => {
        const appPort = await getFreePort();
        const { status } = run(
          [
            "bg",
            "start",
            "--name",
            "api",
            "--path",
            "/api",
            "--app-port",
            String(appPort),
            ...longRunningCommand(),
          ],
          { env: bgEnv() }
        );

        const [entry] = readBgRegistry(tmpDir);

        expect(status).toBe(0);
        expect(entry.route).toEqual({ hostname: "api.localhost", pathPrefix: "/api" });
        expect(entry.url).toContain("/api");
      });

      it("passes --h2c through and records h2c route metadata", async () => {
        const appPort = await getFreePort();
        const { status } = run(
          [
            "bg",
            "start",
            "--name",
            "grpc",
            "--h2c",
            "--app-port",
            String(appPort),
            ...longRunningCommand(),
          ],
          { env: bgEnv() }
        );

        const routes = readRoutesFile(tmpDir);

        expect(status).toBe(0);
        expect(routes.find((route) => route.hostname === "grpc.localhost")).toMatchObject({
          protocol: "h2c",
        });
      });

      it("saves the Cloudflare alias as a managed tunnel intent and records its public URL", async () => {
        const appPort = await getFreePort();
        writeCloudflaredShim(tmpDir, "https://bg-test.trycloudflare.com");
        const { status } = run(
          [
            "bg",
            "start",
            "--name",
            "tunnel",
            "--cloudflare",
            "--app-port",
            String(appPort),
            process.execPath,
            "-e",
            "console.log(process.env.PORTLESS_TUNNEL_URL); setInterval(() => {}, 1000)",
          ],
          { env: bgEnv({ PATH: prependPath(tmpDir) }) }
        );

        const [entry] = readBgRegistry(tmpDir);
        const logs = getBgLogPaths(tmpDir, entry.id);

        expect(status).toBe(0);
        expect(entry.url).toContain("tunnel.localhost");
        expect(entry.intent?.tunnel).toEqual({ provider: "cloudflare" });
        expect(runArgsFromIntent(entry.intent!, false)).toEqual(
          expect.arrayContaining(["--tunnel", "cloudflare"])
        );
        await expect(
          waitForFileIncludes(logs.stdout, "https://bg-test.trycloudflare.com")
        ).resolves.toBe(true);
      });

      it("prints current bg status with URL and route state", async () => {
        const appPort = await getFreePort();
        expect(
          run(
            [
              "bg",
              "start",
              "--name",
              "status-web",
              "--app-port",
              String(appPort),
              ...longRunningCommand(),
            ],
            {
              env: bgEnv(),
            }
          ).status
        ).toBe(0);

        const { status, stdout } = run(["bg", "status", "status-web"], { env: bgEnv() });

        expect(status).toBe(0);
        expect(stdout).toContain("status-web");
        expect(stdout).toContain("ready");
        expect(stdout).toContain(`http://status-web.localhost:${proxyPort}`);
      });

      it("prints JSON status with route and log paths", async () => {
        const appPort = await getFreePort();
        expect(
          run(
            [
              "bg",
              "start",
              "--name",
              "json-web",
              "--app-port",
              String(appPort),
              ...longRunningCommand(),
            ],
            {
              env: bgEnv(),
            }
          ).status
        ).toBe(0);

        const { status, stdout } = run(["bg", "status", "json-web", "--json"], {
          env: bgEnv(),
        });
        const parsed = JSON.parse(stdout) as TestBgEntry & { logs: Record<string, string> };

        expect(status).toBe(0);
        expect(parsed.route).toEqual({ hostname: "json-web.localhost", pathPrefix: "/" });
        expect(parsed.logs.stdout).toContain(".stdout.log");
        expect(parsed.logs.stderr).toContain(".stderr.log");
      });

      it("omits the NetBird password from JSON status", () => {
        const entry = makeBgEntry({
          id: "json-password",
          label: "json-password",
          pid: 2_147_483_647,
        });
        writeBgRegistry(tmpDir, [
          {
            ...entry,
            intent: {
              ...entry.intent,
              sharing: {
                ...entry.intent.sharing,
                netbird: true,
                netbirdPassword: "placeholder-password",
              },
            },
          },
        ]);

        const { status, stdout } = run(["bg", "status", "json-password", "--json"], {
          env: bgEnv(),
        });

        expect(status).toBe(0);
        expect(stdout).not.toContain("placeholder-password");
      });

      it("omits the NetBird PIN from JSON status", () => {
        const entry = makeBgEntry({ id: "json-pin", label: "json-pin", pid: 2_147_483_647 });
        writeBgRegistry(tmpDir, [
          {
            ...entry,
            intent: {
              ...entry.intent,
              sharing: {
                ...entry.intent.sharing,
                netbird: true,
                netbirdPin: "0000",
              },
            },
          },
        ]);

        const { status, stdout } = run(["bg", "status", "json-pin", "--json"], {
          env: bgEnv(),
        });

        expect(status).toBe(0);
        expect(stdout).not.toContain("0000");
      });

      it("reports whether NetBird credentials are set in JSON list output", () => {
        const withCredentials = makeBgEntry({
          id: "with-credentials",
          label: "with-credentials",
          pid: 2_147_483_647,
        });
        const withoutCredentials = makeBgEntry({
          id: "without-credentials",
          label: "without-credentials",
          pid: 2_147_483_647,
        });
        writeBgRegistry(tmpDir, [
          {
            ...withCredentials,
            intent: {
              ...withCredentials.intent,
              sharing: {
                ...withCredentials.intent.sharing,
                netbird: true,
                netbirdPassword: "placeholder-password",
                netbirdPin: "0000",
              },
            },
          },
          withoutCredentials,
        ]);

        const { status, stdout } = run(["bg", "list", "--json"], { env: bgEnv() });
        const entries = JSON.parse(stdout) as Array<{
          id: string;
          intent: {
            sharing: {
              netbirdPasswordSet: boolean;
              netbirdPinSet: boolean;
            };
          };
        }>;

        expect(status).toBe(0);
        expect(stdout).not.toContain("placeholder-password");
        expect(stdout).not.toContain("0000");
        expect(
          entries.find((entry) => entry.id === "with-credentials")?.intent.sharing
        ).toMatchObject({
          netbirdPasswordSet: true,
          netbirdPinSet: true,
        });
        expect(
          entries.find((entry) => entry.id === "without-credentials")?.intent.sharing
        ).toMatchObject({
          netbirdPasswordSet: false,
          netbirdPinSet: false,
        });
      });

      it("preserves representative entry fields when JSON status has no NetBird credentials", () => {
        const entry = makeBgEntry({
          id: "json-fields",
          label: "json-fields",
          pid: 2_147_483_647,
        });
        writeBgRegistry(tmpDir, [entry]);

        const { status, stdout } = run(["bg", "status", "json-fields", "--json"], {
          env: bgEnv(),
        });
        const parsed = JSON.parse(stdout) as TestBgEntry & { logs: Record<string, string> };

        expect(status).toBe(0);
        expect(parsed.id).toBe("json-fields");
        expect(parsed.label).toBe("json-fields");
        expect(parsed.logs).toEqual(getBgLogPaths(tmpDir, "json-fields"));
      });

      it("lists all background entries sorted by label", async () => {
        const alphaPort = await getFreePort();
        const zetaPort = await getFreePort();
        expect(
          run(
            [
              "bg",
              "start",
              "--name",
              "zeta",
              "--app-port",
              String(zetaPort),
              ...longRunningCommand(),
            ],
            {
              env: bgEnv(),
            }
          ).status
        ).toBe(0);
        expect(
          run(
            [
              "bg",
              "start",
              "--name",
              "alpha",
              "--app-port",
              String(alphaPort),
              ...longRunningCommand(),
            ],
            {
              env: bgEnv(),
            }
          ).status
        ).toBe(0);

        const { status, stdout } = run(["bg", "list", "--json"], { env: bgEnv() });
        const entries = JSON.parse(stdout) as TestBgEntry[];

        expect(status).toBe(0);
        expect(entries.map((entry) => entry.label)).toEqual(["alpha", "zeta"]);
      });

      it("marks entries stopped when the pid is no longer alive", async () => {
        const appPort = await getFreePort();
        expect(
          run(
            [
              "bg",
              "start",
              "--name",
              "dead-web",
              "--app-port",
              String(appPort),
              ...longRunningCommand(),
            ],
            {
              env: bgEnv(),
            }
          ).status
        ).toBe(0);
        const [entry] = readBgRegistry(tmpDir);
        killProcessGroup(entry.pid);
        await expect(waitForPidGone(entry.pid)).resolves.toBe(true);

        const { status, stdout } = run(["bg", "status", "dead-web", "--json"], {
          env: bgEnv(),
        });
        const parsed = JSON.parse(stdout) as TestBgEntry;

        expect(status).toBe(0);
        expect(parsed.state).toBe("stopped");
      });

      it("resolves route identity by hostname and path prefix", async () => {
        const appPort = await getFreePort();
        expect(
          run(
            [
              "bg",
              "start",
              "--name",
              "path-web",
              "--path",
              "/api",
              "--app-port",
              String(appPort),
              ...longRunningCommand(),
            ],
            { env: bgEnv() }
          ).status
        ).toBe(0);

        const { status, stdout } = run(["bg", "status", "path-web", "--path", "/api", "--json"], {
          env: bgEnv(),
        });
        const parsed = JSON.parse(stdout) as TestBgEntry;

        expect(status).toBe(0);
        expect(parsed.route).toEqual({ hostname: "path-web.localhost", pathPrefix: "/api" });
      });

      it("prints background logs and returns no lines for --tail 0", async () => {
        const appPort = await getFreePort();
        expect(
          run(
            [
              "bg",
              "start",
              "--name",
              "log-web",
              "--app-port",
              String(appPort),
              process.execPath,
              "-e",
              "console.log('out-one'); console.log('out-two'); console.error('err-one'); setInterval(() => {}, 1000)",
            ],
            { env: bgEnv() }
          ).status
        ).toBe(0);

        const [entry] = readBgRegistry(tmpDir);
        const logs = getBgLogPaths(tmpDir, entry.id);
        await expect(waitForFileIncludes(logs.stdout, "out-two")).resolves.toBe(true);
        await expect(waitForFileIncludes(logs.stderr, "err-one")).resolves.toBe(true);

        const tailOne = run(["bg", "logs", "log-web", "--tail", "1"], { env: bgEnv() });
        const tailZero = run(["bg", "logs", "log-web", "--tail", "0"], { env: bgEnv() });
        const errors = run(["bg", "logs", "log-web", "--errors"], { env: bgEnv() });
        const lifecycle = run(["bg", "logs", "log-web", "--bg"], { env: bgEnv() });

        expect(tailOne.stdout).toContain("out-two");
        expect(tailOne.stdout).not.toContain("out-one");
        expect(tailZero.stdout).toBe("");
        expect(errors.stdout).toContain("err-one");
        expect(lifecycle.stdout).toContain("ready");
      });

      it("stops a live background process gracefully", async () => {
        const appPort = await getFreePort();
        expect(
          run(
            [
              "bg",
              "start",
              "--name",
              "stop-web",
              "--app-port",
              String(appPort),
              ...longRunningCommand(),
            ],
            {
              env: bgEnv(),
            }
          ).status
        ).toBe(0);
        const [entry] = readBgRegistry(tmpDir);

        const { status, stdout } = run(["bg", "stop", "stop-web"], { env: bgEnv() });

        expect(status).toBe(0);
        expect(stdout).toContain("Stopped stop-web");
        await expect(waitForPidGone(entry.pid)).resolves.toBe(true);
        expect(readBgRegistry(tmpDir)).toEqual([]);
      });

      it("keeps the registry entry when graceful stop times out", async () => {
        const stubborn = spawn(
          process.execPath,
          ["-e", "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"],
          { detached: true, stdio: "ignore" }
        );
        stubborn.unref();
        const id = "stubborn";
        writeBgRegistry(tmpDir, [
          makeBgEntry({
            id,
            label: "stubborn",
            pid: stubborn.pid!,
            state: "ready",
          }),
        ]);

        // A graceful stop waits past portless's own 10 second escalation.
        const { status, stderr } = run(["bg", "stop", "stubborn"], {
          env: bgEnv(),
          timeoutMs: 20_000,
        });

        expect(status).toBe(1);
        expect(stderr).toContain("did not exit");
        expect(readBgRegistry(tmpDir)).toHaveLength(1);
        killProcessGroup(stubborn.pid!);
        try {
          process.kill(-stubborn.pid!, "SIGKILL");
        } catch {
          // Process may already be gone.
        }
      }, 25_000);

      it("force stop removes only the exact route owned by the bg pid", async () => {
        const appPort = await getFreePort();
        expect(
          run(
            [
              "bg",
              "start",
              "--name",
              "exact",
              "--path",
              "/api",
              "--app-port",
              String(appPort),
              ...longRunningCommand(),
            ],
            { env: bgEnv() }
          ).status
        ).toBe(0);
        const [entry] = readBgRegistry(tmpDir);
        writeJson(path.join(tmpDir, "routes.json"), [
          {
            hostname: "exact.localhost",
            pathPrefix: "/api",
            port: appPort,
            pid: entry.pid,
          },
          {
            hostname: "other.localhost",
            port: appPort,
            pid: 0,
          },
        ]);

        expect(
          run(["bg", "stop", "exact", "--path", "/api", "--force"], { env: bgEnv() }).status
        ).toBe(0);

        expect(readRoutesFile(tmpDir)).toEqual([
          { hostname: "other.localhost", port: appPort, pid: 0 },
        ]);
      });

      it("force stop does not kill unrelated processes on the same port", async () => {
        const appPort = await getFreePort();
        const unrelated = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
          detached: true,
          stdio: "ignore",
        });
        unrelated.unref();
        expect(
          run(
            [
              "bg",
              "start",
              "--name",
              "safe-stop",
              "--app-port",
              String(appPort),
              ...longRunningCommand(),
            ],
            {
              env: bgEnv(),
            }
          ).status
        ).toBe(0);

        expect(run(["bg", "stop", "safe-stop", "--force"], { env: bgEnv() }).status).toBe(0);

        expect(isPidAlive(unrelated.pid!)).toBe(true);
        try {
          process.kill(-unrelated.pid!, "SIGKILL");
        } catch {
          // Process may already be gone.
        }
      });

      it("restart preserves cwd and original command intent", async () => {
        const appDir = fs.mkdtempSync(path.join(os.tmpdir(), "portless-bg-restart-"));
        const appPort = await getFreePort();
        try {
          expect(
            run(
              [
                "bg",
                "start",
                "--name",
                "restart-web",
                "--app-port",
                String(appPort),
                ...longRunningCommand(),
              ],
              { env: bgEnv(), cwd: appDir }
            ).status
          ).toBe(0);
          const [before] = readBgRegistry(tmpDir);

          const { status } = run(["bg", "restart", "restart-web"], { env: bgEnv() });
          const [after] = readBgRegistry(tmpDir);

          expect(status).toBe(0);
          expect(after.cwd).toBe(appDir);
          expect(after.pid).not.toBe(before.pid);
        } finally {
          fs.rmSync(appDir, { recursive: true, force: true });
        }
      });

      it("saves an exported app port strategy and replays it on restart without the variable", async () => {
        const appDir = fs.mkdtempSync(path.join(os.tmpdir(), "portless-bg-strategy-"));
        // An OS-assigned port is far above 4000-4999, so a random default could not land on it.
        const base = await getFreePort();
        const strategyEnv = {
          PORTLESS_APP_PORT_STRATEGY: "sequential",
          PORTLESS_APP_PORT_RANGE: `${base}-${base + 20}`,
        };
        const routePorts = () => readRoutesFile(tmpDir).map((route) => route.port);
        try {
          const start = run(["bg", "start", "--name", "strategy-web", ...longRunningCommand()], {
            env: bgEnv(strategyEnv),
            cwd: appDir,
          });
          expect(start.status).toBe(0);
          const [before] = readBgRegistry(tmpDir);
          expect(before.intent?.appPortStrategy).toBe("sequential");
          expect(before.intent?.appPortRange).toEqual([base, base + 20]);
          expect(routePorts()).toEqual([base]);

          // The restarting shell has no strategy variables at all.
          const restart = run(["bg", "restart", "strategy-web"], { env: bgEnv() });
          expect(restart.status).toBe(0);
          const [after] = readBgRegistry(tmpDir);
          expect(after.pid).not.toBe(before.pid);
          expect(after.intent?.appPortStrategy).toBe("sequential");
          expect(after.intent?.appPortRange).toEqual([base, base + 20]);
          expect(routePorts()).toEqual([base]);
        } finally {
          fs.rmSync(appDir, { recursive: true, force: true });
        }
      });

      it("bg start rejects an invalid app port strategy before spawning", () => {
        const { status, stderr } = run(["bg", "start", "--name", "bad", ...longRunningCommand()], {
          env: bgEnv({ PORTLESS_APP_PORT_STRATEGY: "first" }),
        });
        expect(status).not.toBe(0);
        expect(stderr).toContain("PORTLESS_APP_PORT_STRATEGY");
        expect(readBgRegistry(tmpDir)).toEqual([]);
      });

      it("restart flags stay out of the explicit child command", () => {
        const intent = makeRestartIntent();
        const startArgs = buildRestartStartArgs(intent, {
          force: false,
          waitSeconds: undefined,
          keep: false,
          json: false,
        });
        const separatorIndex = startArgs.indexOf("--");

        expect(startArgs.slice(separatorIndex + 1)).toEqual(intent.commandArgs);
        expect(startArgs.slice(separatorIndex + 1)).not.toContain("--no-wait");
      });

      it("restart honors --no-wait without waiting for readiness", async () => {
        const appPort = await getFreePort();
        expect(
          run(
            [
              "bg",
              "start",
              "--name",
              "restart-no-wait",
              "--app-port",
              String(appPort),
              ...longRunningCommand(),
            ],
            { env: bgEnv() }
          ).status
        ).toBe(0);
        const [before] = readBgRegistry(tmpDir);

        const { status } = run(["bg", "restart", "restart-no-wait", "--no-wait"], {
          env: bgEnv(),
        });
        const [after] = readBgRegistry(tmpDir);

        expect(status).toBe(0);
        expect(after.pid).not.toBe(before.pid);
        expect(after.state).toBe("starting");
      });

      it("restart keeps the command separator after every portless flag", () => {
        const intent = makeRestartIntent();
        const startArgs = buildRestartStartArgs(intent, {
          force: true,
          waitSeconds: 12,
          keep: true,
          json: true,
        });
        const separatorIndex = startArgs.indexOf("--");

        expect(separatorIndex).toBeGreaterThan(-1);
        for (const flag of ["--force", "--wait", "--keep", "--json"]) {
          expect(startArgs.indexOf(flag)).toBeLessThan(separatorIndex);
        }
        expect(startArgs.slice(separatorIndex + 1)).toEqual(intent.commandArgs);
      });

      it("restart omits the separator when there is no explicit command", () => {
        const startArgs = buildRestartStartArgs(
          makeRestartIntent({ explicitCommand: false, commandArgs: [] }),
          { force: false, waitSeconds: 30, keep: false, json: false }
        );

        expect(startArgs).not.toContain("--");
      });

      it("bg start rejects a portless flag after the command separator", () => {
        expect(() =>
          parseBgStartArgs(["--name", "web", "--", "bun", "run", "dev", "--json"])
        ).toThrow("command separator");
      });

      it("force stop reports failure when SIGKILL does not end the process", async () => {
        const entry = makeBgEntry({
          id: "force-stop-failed",
          label: "force-stop-failed",
          pid: 4242,
        }) as BgProcessEntry;
        const store = new BgStore(tmpDir);
        store.upsertEntry(entry);

        const result = await stopEntry(
          {
            stateDir: tmpDir,
            store,
            routeStore: new RouteStore(tmpDir),
            tunnelAliasStore: new TunnelAliasStore(tmpDir),
          },
          entry,
          { force: true },
          {
            isProcessAlive: vi.fn(() => true),
            signalProcessGroup: vi.fn(),
            waitForProcessExit: vi.fn(async () => false),
          }
        );

        expect(result).toEqual({ stopped: false, alreadyStopped: false });
        expect(store.loadEntries()).toHaveLength(1);
        expect(store.loadEntries()[0].state).toBe("unknown");
      });

      it("successful force stop removes the registry entry", async () => {
        const entry = makeBgEntry({
          id: "force-stop-success",
          label: "force-stop-success",
          pid: 4343,
        }) as BgProcessEntry;
        const store = new BgStore(tmpDir);
        store.upsertEntry(entry);

        const result = await stopEntry(
          {
            stateDir: tmpDir,
            store,
            routeStore: new RouteStore(tmpDir),
            tunnelAliasStore: new TunnelAliasStore(tmpDir),
          },
          entry,
          { force: true },
          {
            isProcessAlive: vi.fn(() => true),
            signalProcessGroup: vi.fn(),
            waitForProcessExit: vi.fn(async () => true),
          }
        );

        expect(result).toEqual({ stopped: true, alreadyStopped: false });
        expect(store.loadEntries()).toEqual([]);
      });

      describe("stop and the command's process group", () => {
        function stopContext(entryPid: number) {
          const entry = makeBgEntry({
            id: "group-stop",
            label: "group-stop",
            pid: entryPid,
            route: { hostname: "group-stop.localhost", pathPrefix: "/" },
          }) as BgProcessEntry;
          const store = new BgStore(tmpDir);
          store.upsertEntry(entry);
          const routeStore = new RouteStore(tmpDir);
          routeStore.addRoute("group-stop.localhost", 4777, entryPid);
          routeStore.updateRoute("group-stop.localhost", {
            childPgid: 5555,
            childStartTime: "started-at",
          });
          return {
            entry,
            context: {
              stateDir: tmpDir,
              store,
              routeStore,
              tunnelAliasStore: new TunnelAliasStore(tmpDir),
            },
          };
        }

        it("a default stop waits past the 10 second escalation with SIGTERM only", async () => {
          const { entry, context } = stopContext(process.pid);
          const signalProcessGroup = vi.fn();
          const killChildGroup = vi.fn(() => true);
          const waitForProcessExit = vi.fn(async () => true);

          await stopEntry(
            context,
            entry,
            {},
            {
              isProcessAlive: () => true,
              signalProcessGroup,
              waitForProcessExit,
              killChildGroup,
            }
          );

          expect(BG_STOP_WAIT_MS).toBeGreaterThan(10_000);
          expect(signalProcessGroup.mock.calls).toEqual([[process.pid, "SIGTERM"]]);
          expect(waitForProcessExit).toHaveBeenCalledWith(process.pid, BG_STOP_WAIT_MS);
          expect(killChildGroup).not.toHaveBeenCalled();
        });

        it("a forced stop also kills the verified child group", async () => {
          const { entry, context } = stopContext(process.pid);
          const killChildGroup = vi.fn(() => true);

          await stopEntry(
            context,
            entry,
            { force: true },
            {
              isProcessAlive: () => true,
              signalProcessGroup: vi.fn(),
              waitForProcessExit: async () => true,
              killChildGroup,
            }
          );

          expect(killChildGroup).toHaveBeenCalledWith(5555, "started-at", "SIGKILL");
        });
      });

      it("bg clean removes dead entries and their logs", async () => {
        const appPort = await getFreePort();
        expect(
          run(
            [
              "bg",
              "start",
              "--name",
              "dead-clean",
              "--app-port",
              String(appPort),
              ...longRunningCommand(),
            ],
            {
              env: bgEnv(),
            }
          ).status
        ).toBe(0);
        const [entry] = readBgRegistry(tmpDir);
        const logs = getBgLogPaths(tmpDir, entry.id);
        killProcessGroup(entry.pid);
        await expect(waitForPidGone(entry.pid)).resolves.toBe(true);

        expect(run(["bg", "clean", "--all"], { env: bgEnv() }).status).toBe(0);

        expect(readBgRegistry(tmpDir)).toEqual([]);
        expect(fs.existsSync(logs.stdout)).toBe(false);
      });

      it("bg clean does not stop live entries", async () => {
        const appPort = await getFreePort();
        expect(
          run(
            [
              "bg",
              "start",
              "--name",
              "live-clean",
              "--app-port",
              String(appPort),
              ...longRunningCommand(),
            ],
            {
              env: bgEnv(),
            }
          ).status
        ).toBe(0);
        const [entry] = readBgRegistry(tmpDir);

        expect(run(["bg", "clean", "--all"], { env: bgEnv() }).status).toBe(0);

        expect(isPidAlive(entry.pid)).toBe(true);
        expect(readBgRegistry(tmpDir)).toHaveLength(1);
      });

      itOnHostedCI(
        "portless clean stops bg entries before removing state",
        async () => {
          const appPort = await getFreePort();
          const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "portless-cli-home-"));
          expect(
            run(
              [
                "bg",
                "start",
                "--name",
                "clean-all",
                "--app-port",
                String(appPort),
                ...longRunningCommand(),
              ],
              {
                env: bgEnv(),
              }
            ).status
          ).toBe(0);
          const [entry] = readBgRegistry(tmpDir);

          try {
            // clean stops the proxy and the bg entry and waits for both to exit,
            // which can pass the default 10 s on a loaded CI runner.
            expect(
              run(["clean"], {
                env: bgEnv({ HOME: homeDir, USERPROFILE: homeDir }),
                timeoutMs: 30_000,
              }).status
            ).toBe(0);
          } finally {
            fs.rmSync(homeDir, { recursive: true, force: true });
          }

          await expect(waitForPidGone(entry.pid)).resolves.toBe(true);
          expect(fs.existsSync(path.join(tmpDir, "bg"))).toBe(false);
        },
        60_000
      );

      it("portless prune removes dead bg entries without stopping live entries", async () => {
        const livePort = await getFreePort();
        const deadPort = await getFreePort();
        expect(
          run(
            [
              "bg",
              "start",
              "--name",
              "live-prune",
              "--app-port",
              String(livePort),
              ...longRunningCommand(),
            ],
            {
              env: bgEnv(),
            }
          ).status
        ).toBe(0);
        expect(
          run(
            [
              "bg",
              "start",
              "--name",
              "dead-prune",
              "--app-port",
              String(deadPort),
              ...longRunningCommand(),
            ],
            {
              env: bgEnv(),
            }
          ).status
        ).toBe(0);
        const entries = readBgRegistry(tmpDir);
        const live = entries.find((entry) => entry.label === "live-prune")!;
        const dead = entries.find((entry) => entry.label === "dead-prune")!;
        killProcessGroup(dead.pid);
        await expect(waitForPidGone(dead.pid)).resolves.toBe(true);

        expect(run(["prune"], { env: bgEnv() }).status).toBe(0);

        const labels = readBgRegistry(tmpDir).map((entry) => entry.label);
        expect(labels).toEqual(["live-prune"]);
        expect(isPidAlive(live.pid)).toBe(true);
      });

      it("managed tunnels need no persisted aliases and clear route metadata on bg stop", async () => {
        const appPort = await getFreePort();
        writeCloudflaredShim(tmpDir, "https://stop-bg.trycloudflare.com");
        expect(
          run(
            [
              "bg",
              "start",
              "--name",
              "tunnel-stop",
              "--tunnel",
              "cloudflare",
              "--app-port",
              String(appPort),
              ...longRunningCommand(),
            ],
            { env: bgEnv({ PATH: prependPath(tmpDir) }) }
          ).status
        ).toBe(0);
        expect(fs.existsSync(path.join(tmpDir, "tunnel-aliases.json"))).toBe(false);

        expect(run(["bg", "stop", "tunnel-stop", "--force"], { env: bgEnv() }).status).toBe(0);

        expect(fs.existsSync(path.join(tmpDir, "tunnel-aliases.json"))).toBe(false);
        expect(new RouteStore(tmpDir).loadRoutes()).toEqual([]);
      });
    });
  });

  describe("PORTLESS=0 bypass", () => {
    it("runs command directly when PORTLESS=0 is set", () => {
      const { status, stdout } = run(["myapp", "echo", "hello"], {
        env: { PORTLESS: "0" },
      });
      expect(status).toBe(0);
      expect(stdout.trim()).toBe("hello");
    });

    it("runs command directly when PORTLESS=skip is set", () => {
      const { status, stdout } = run(["myapp", "echo", "bypassed"], {
        env: { PORTLESS: "skip" },
      });
      expect(status).toBe(0);
      expect(stdout.trim()).toBe("bypassed");
    });

    it.each(["--help", "-h"])("proxy stop %s prints help and does not stop anything", (flag) => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "portless-stop-help-"));
      try {
        const { status, stdout, stderr } = run(["proxy", "stop", flag], {
          env: { PORTLESS_STATE_DIR: tmpDir, PORTLESS_PORT: "19099" },
        });
        expect(status).toBe(0);
        expect(stdout).toContain("portless proxy stop");
        expect(stdout).not.toContain("not running");
        expect(stderr).not.toContain("not running");
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });

    it.each([
      [["--frce"], "Unknown argument"],
      [["now"], "Unknown argument"],
      [["-p", "1355", "--force"], "Unknown argument"],
      [["-p"], "requires a port number"],
      [["--port", "--force"], "requires a port number"],
    ])("proxy stop rejects %j instead of stopping the proxy", (extra, message) => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "portless-stop-strict-"));
      try {
        const { status, stdout, stderr } = run(["proxy", "stop", ...extra], {
          env: { PORTLESS_STATE_DIR: tmpDir, PORTLESS_PORT: "19099" },
        });
        expect(status).toBe(1);
        expect(stderr).toContain(message);
        expect(stdout).not.toContain("stopped");
        expect(stderr).not.toContain("not running");
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });

    it("proxy stop still accepts --port and -p", () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "portless-stop-port-"));
      try {
        for (const flag of ["--port", "-p"]) {
          const { status, stdout, stderr } = run(["proxy", "stop", flag, "19098"], {
            env: { PORTLESS_STATE_DIR: tmpDir },
          });
          expect(status).toBe(0);
          expect(`${stdout}${stderr}`).toContain("not running");
        }
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });

    it.each(["80abc", "0x50", "3e3", "0", "65536"])(
      "proxy stop -p rejects the lenient port %j instead of stopping another proxy",
      (port) => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "portless-stop-badport-"));
        try {
          const { status, stderr } = run(["proxy", "stop", "-p", port], {
            env: { PORTLESS_STATE_DIR: tmpDir },
          });
          expect(status).toBe(1);
          expect(stderr).toContain("Invalid port number");
        } finally {
          fs.rmSync(tmpDir, { recursive: true, force: true });
        }
      }
    );

    it.each(["80abc", "0x50", "3e3"])("proxy start -p rejects the lenient port %j", (port) => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "portless-start-badport-"));
      try {
        const { status, stderr } = run(["proxy", "start", "-p", port], {
          env: { PORTLESS_STATE_DIR: tmpDir },
        });
        expect(status).toBe(1);
        expect(stderr).toContain("Invalid port number");
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });

    it("does not bypass proxy commands when PORTLESS=0 is set", async () => {
      // 'proxy stop' should still be handled as a proxy command, not bypassed
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "portless-bypass-proxy-"));
      const proxyPort = await getFreePort();
      const { stderr } = run(["proxy", "stop"], {
        env: {
          PORTLESS: "0",
          PORTLESS_PORT: proxyPort.toString(),
          PORTLESS_STATE_DIR: tmpDir,
        },
      });
      fs.rmSync(tmpDir, { recursive: true, force: true });
      // Should not try to run "stop" as a shell command
      expect(stderr).not.toContain("ENOENT");
    });

    it("proxy stop without -p never probes the default port from an empty state dir", async () => {
      // A stub that answers like a portless proxy on a free non-default port,
      // which stands in for the default port through PORTLESS_PORT. An isolated
      // state dir has no proxy, so the stop must neither connect nor stop it.
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "portless-stop-empty-"));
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
      try {
        const { status, stdout, stderr } = run(["proxy", "stop"], {
          env: { PORTLESS_STATE_DIR: tmpDir, PORTLESS_PORT: String(stubPort) },
        });
        // The synchronous child blocked this event loop, so let any queued
        // connection event fire before counting.
        await new Promise((resolve) => setTimeout(resolve, 100));
        expect(status).toBe(0);
        expect(stdout).toContain("Proxy is not running.");
        expect(stderr).not.toContain("sudo");
        expect(connections).toBe(0);
      } finally {
        await new Promise<void>((resolve) => stub.close(() => resolve()));
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });

    it("passes through exit code from bypassed command", () => {
      const { status } = run(["myapp", "node", "-e", "process.exit(42)"], {
        env: { PORTLESS: "0" },
      });
      expect(status).toBe(42);
    });

    it("hoists leading child env assignments in named mode", () => {
      const { status, stdout } = run(
        ["myapp", "GREETING=hi", process.execPath, "-e", "console.log(process.env.GREETING)"],
        { env: { PORTLESS: "0" } }
      );
      expect(status).toBe(0);
      expect(stdout.trim()).toBe("hi");
    });

    it("hoists multiple leading child env assignments", () => {
      const { status, stdout } = run(
        [
          "myapp",
          "A=one",
          "B=two",
          process.execPath,
          "-e",
          "console.log(`${process.env.A}:${process.env.B}`)",
        ],
        { env: { PORTLESS: "0" } }
      );
      expect(status).toBe(0);
      expect(stdout.trim()).toBe("one:two");
    });
  });

  describe("PORTLESS=0 bypass with run subcommand", () => {
    it("runs command directly in run mode", () => {
      const { status, stdout } = run(["run", "echo", "hello"], {
        env: { PORTLESS: "0" },
      });
      expect(status).toBe(0);
      expect(stdout.trim()).toBe("hello");
    });

    it("strips --force but passes child --force through", () => {
      const { status, stdout } = run(["run", "--force", "echo", "--force", "kept"], {
        env: { PORTLESS: "0" },
      });
      expect(status).toBe(0);
      expect(stdout.trim()).toBe("--force kept");
    });

    it("passes -- separator through to child command", () => {
      const { status, stdout } = run(["run", "--", "echo", "hello"], {
        env: { PORTLESS: "0" },
      });
      expect(status).toBe(0);
      expect(stdout.trim()).toBe("hello");
    });

    it("hoists leading child env assignments in run mode", () => {
      const { status, stdout } = run(
        ["run", "GREETING=hi", process.execPath, "-e", "console.log(process.env.GREETING)"],
        {
          env: { PORTLESS: "0" },
        }
      );
      expect(status).toBe(0);
      expect(stdout.trim()).toBe("hi");
    });

    it("does not hoist env assignments after an explicit separator", () => {
      const { status, stdout, stderr } = run(
        ["run", "--", "GREETING=hi", process.execPath, "-e", "console.log(process.env.GREETING)"],
        {
          env: { PORTLESS: "0" },
        }
      );
      expect(status).not.toBe(0);
      expect(stdout.trim()).toBe("");
      expect(stderr).toContain("GREETING=hi");
    });
  });

  describe("--force positioning", () => {
    it("accepts --force before name (PORTLESS=0)", () => {
      const { status, stdout } = run(["--force", "myapp", "echo", "ok"], {
        env: { PORTLESS: "0" },
      });
      expect(status).toBe(0);
      expect(stdout.trim()).toBe("ok");
    });

    it("accepts --force after name (PORTLESS=0)", () => {
      const { status, stdout } = run(["myapp", "--force", "echo", "ok"], {
        env: { PORTLESS: "0" },
      });
      expect(status).toBe(0);
      expect(stdout.trim()).toBe("ok");
    });

    it("does not strip child command --force (PORTLESS=0)", () => {
      const { status, stdout } = run(["myapp", "echo", "--force", "kept"], {
        env: { PORTLESS: "0" },
      });
      expect(status).toBe(0);
      expect(stdout.trim()).toBe("--force kept");
    });
  });

  describe("unknown flag detection", () => {
    it("rejects unknown flags before command", () => {
      const { status, stderr } = run(["--forec", "myapp", "echo", "test"]);
      expect(status).toBe(1);
      expect(stderr).toContain("Unknown flag");
    });

    it("explains that --wildcard belongs to proxy start in run mode", () => {
      const { status, stderr } = run(["run", "--wildcard", "echo", "test"]);
      expect(status).toBe(1);
      expect(stderr).toContain("--wildcard is a proxy-level flag");
      expect(stderr).toContain("portless proxy stop && portless proxy start --wildcard");
    });

    it("explains that --wildcard belongs to proxy start in named mode", () => {
      const { status, stderr } = run(["myapp", "--wildcard", "echo", "test"]);
      expect(status).toBe(1);
      expect(stderr).toContain("--wildcard is a proxy-level flag");
      expect(stderr).toContain("portless proxy stop && portless proxy start --wildcard");
    });
  });

  describe("invalid hostname", () => {
    it("exits 1 for hostname with invalid characters", () => {
      // The proxy won't be running, but parseHostname should fail first
      // Note: this will try to runApp which checks proxy first in non-TTY mode
      const { status, stderr } = run(["my@app", "echo", "test"]);
      expect(status).toBe(1);
      expect(stderr).toContain("Invalid hostname");
    });
  });

  describe("run subcommand dispatch", () => {
    it("exits 1 with 'No command provided' when no args follow run and no dev script", () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "portless-cli-run-"));
      try {
        fs.writeFileSync(path.join(tmpDir, "package.json"), JSON.stringify({ name: "test-app" }));
        const { status, stderr } = run(["run"], { cwd: tmpDir });
        expect(status).toBe(1);
        expect(stderr).toContain("No command provided");
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });

    it("does not dispatch 'list' as the global list command", () => {
      // With PORTLESS=0, "run list" should try to exec "list" as a child
      // process (which will ENOENT), not show routes.
      const { stdout } = run(["run", "list"], {
        env: { PORTLESS: "0" },
      });
      // If it mistakenly ran the global "list" handler, status would be 0
      // and stdout would contain route output. Instead it should try to
      // spawn "list" which doesn't exist.
      expect(stdout).not.toContain("Active routes");
      expect(stdout).not.toContain("No active routes");
    });

    it("does not print version for run --version", () => {
      // parseRunArgs rejects unknown flags
      const { status, stderr } = run(["run", "--version"]);
      expect(status).toBe(1);
      expect(stderr).toContain("Unknown flag");
    });

    it("prints run-specific help for run --help", () => {
      const { status, stdout } = run(["run", "--help"]);
      expect(status).toBe(0);
      expect(stdout).toContain("portless run");
      expect(stdout).toContain("--force");
      expect(stdout).toContain("--app-port");
      expect(stdout).toContain("--path");
      expect(stdout).toContain("PORTLESS_WORKTREE_FLAT=1");
    });

    it("prints run-specific help for run -h", () => {
      const { status, stdout } = run(["run", "-h"]);
      expect(status).toBe(0);
      expect(stdout).toContain("portless run");
    });
  });

  describe("--app-port flag", () => {
    it("passes --app-port through in bypass mode (PORTLESS=0)", () => {
      const { status, stdout } = run(["run", "--app-port", "4567", "echo", "ok"], {
        env: { PORTLESS: "0" },
      });
      expect(status).toBe(0);
      expect(stdout.trim()).toBe("ok");
    });

    it("rejects invalid --app-port value", () => {
      const { status, stderr } = run(["run", "--app-port", "abc", "echo", "ok"], {
        env: { PORTLESS: "0" },
      });
      expect(status).toBe(1);
      expect(stderr).toContain("Invalid app port");
    });

    it.each(["0x50", "3e3", "80abc", "-1", "0", "65536", ""])(
      "rejects the lenient --app-port value %j",
      (value) => {
        const { status, stderr } = run(["run", "--app-port", value, "echo", "ok"], {
          env: { PORTLESS: "0" },
        });
        expect(status).toBe(1);
        expect(stderr).toMatch(/Invalid app port|requires a port number/);
      }
    );

    it.each(["0x50", "3e3", "80abc"])("rejects the lenient PORTLESS_APP_PORT value %j", (value) => {
      const { status, stderr } = run(["run", "echo", "ok"], {
        env: { PORTLESS: "0", PORTLESS_APP_PORT: value },
      });
      expect(status).toBe(1);
      expect(stderr).toContain("Invalid PORTLESS_APP_PORT");
    });

    it("rejects browser-blocked --app-port values", () => {
      const { status, stderr } = run(["run", "--app-port", "4045", "echo", "ok"], {
        env: { PORTLESS: "0" },
      });
      expect(status).toBe(1);
      expect(stderr).toContain("blocked by browsers");
    });

    it("rejects --app-port without a value", () => {
      const { status, stderr } = run(["run", "--app-port"], {
        env: { PORTLESS: "0" },
      });
      expect(status).toBe(1);
      expect(stderr).toContain("--app-port requires");
    });

    it("accepts --app-port in named mode (PORTLESS=0)", () => {
      const { status, stdout } = run(["myapp", "--app-port", "3000", "echo", "ok"], {
        env: { PORTLESS: "0" },
      });
      expect(status).toBe(0);
      expect(stdout.trim()).toBe("ok");
    });

    it("accepts --h2c in named mode (PORTLESS=0)", () => {
      const { status, stdout } = run(["myapp", "--h2c", "echo", "ok"], {
        env: { PORTLESS: "0" },
      });
      expect(status).toBe(0);
      expect(stdout.trim()).toBe("ok");
    });

    it("accepts PORTLESS_H2C=1 in run mode (PORTLESS=0)", () => {
      const { status, stdout } = run(["run", "echo", "ok"], {
        env: { PORTLESS: "0", PORTLESS_H2C: "1" },
      });
      expect(status).toBe(0);
      expect(stdout.trim()).toBe("ok");
    });

    it("accepts global --h2c before run in bypass mode (PORTLESS=0)", () => {
      const { status, stdout } = run(["--h2c", "run", "echo", "ok"], {
        env: { PORTLESS: "0" },
      });
      expect(status).toBe(0);
      expect(stdout.trim()).toBe("ok");
    });

    it("accepts --path in named mode (PORTLESS=0)", () => {
      const { status, stdout } = run(["myapp", "--path", "/api", "echo", "ok"], {
        env: { PORTLESS: "0" },
      });
      expect(status).toBe(0);
      expect(stdout.trim()).toBe("ok");
    });

    it("accepts --path in run mode (PORTLESS=0)", () => {
      const { status, stdout } = run(["run", "--path", "/api", "echo", "ok"], {
        env: { PORTLESS: "0" },
      });
      expect(status).toBe(0);
      expect(stdout.trim()).toBe("ok");
    });

    it("accepts PORTLESS_PATH in run mode (PORTLESS=0)", () => {
      const { status, stdout } = run(["run", "echo", "ok"], {
        env: { PORTLESS: "0", PORTLESS_PATH: "/api" },
      });
      expect(status).toBe(0);
      expect(stdout.trim()).toBe("ok");
    });

    it("rejects invalid --path values before running the child command", () => {
      const { status, stderr, stdout } = run(["run", "--path", "api", "echo", "ok"], {
        env: { PORTLESS: "0" },
      });
      expect(status).toBe(1);
      expect(stderr).toContain("Invalid path prefix");
      expect(stdout).not.toContain("ok");
    });

    it("rejects browser-blocked PORTLESS_APP_PORT values", () => {
      const { status, stderr } = run(["run", "echo", "ok"], {
        env: { PORTLESS: "0", PORTLESS_APP_PORT: "4045" },
      });
      expect(status).toBe(1);
      expect(stderr).toContain("blocked by browsers");
    });
  });

  describe("alias subcommand", () => {
    it("prints help with --help", () => {
      const { status, stdout } = run(["alias", "--help"]);
      expect(status).toBe(0);
      expect(stdout).toContain("portless alias");
      expect(stdout).toContain("--remove");
      expect(stdout).toContain("--h2c");
    });

    it("prints help with -h", () => {
      const { status, stdout } = run(["alias", "-h"]);
      expect(status).toBe(0);
      expect(stdout).toContain("portless alias");
    });

    it.each([
      ["add mode", ["alias", "mydb", "5432", "--help"]],
      ["add mode after flags", ["alias", "mydb", "5432", "--force", "-h"]],
      ["remove mode", ["alias", "--remove", "mydb", "--help"]],
    ])("prints help for a trailing help flag in %s", (_label, argv) => {
      const { status, stdout, stderr } = run(argv);
      expect(status).toBe(0);
      expect(stdout).toContain("portless alias");
      expect(stderr).not.toContain("Unknown flag");
    });

    it("exits 1 with usage when no args given", () => {
      const { status, stderr } = run(["alias"]);
      expect(status).toBe(1);
      expect(stderr).toContain("Missing arguments");
    });

    it("exits 1 with usage when only name is given", () => {
      const { status, stderr } = run(["alias", "mydb"]);
      expect(status).toBe(1);
      expect(stderr).toContain("Missing arguments");
    });

    it("exits 1 for invalid port", () => {
      const { status, stderr } = run(["alias", "mydb", "notaport"]);
      expect(status).toBe(1);
      expect(stderr).toContain("Invalid port");
    });

    it.each(["80abc", "0x50", "3e3", "0", "65536"])("exits 1 for the lenient port %j", (port) => {
      const { status, stderr } = run(["alias", "mydb", port]);
      expect(status).toBe(1);
      expect(stderr).toContain("Invalid port");
    });

    it("exits 1 when --remove has no name", () => {
      const { status, stderr } = run(["alias", "--remove"]);
      expect(status).toBe(1);
      expect(stderr).toContain("No alias name");
    });

    it("registers an h2c alias route", () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "portless-cli-alias-h2c-"));
      try {
        const { status, stdout } = run(["alias", "grpc", "50051", "--h2c"], {
          env: { PORTLESS_STATE_DIR: tmpDir },
        });

        expect(status).toBe(0);
        expect(stdout).toContain("(h2c)");
        expect(JSON.parse(fs.readFileSync(path.join(tmpDir, "routes.json"), "utf-8"))).toEqual([
          {
            hostname: "grpc.localhost",
            port: 50051,
            pid: 0,
            protocol: "h2c",
            registeredAt: expect.any(Number),
          },
        ]);
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });

    it("registers an alias route at a path prefix", () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "portless-cli-alias-path-"));
      try {
        const { status, stdout } = run(["alias", "api", "4100", "--path", "/v1"], {
          env: { PORTLESS_STATE_DIR: tmpDir },
        });

        expect(status).toBe(0);
        expect(stdout).toContain("/v1");
        expect(JSON.parse(fs.readFileSync(path.join(tmpDir, "routes.json"), "utf-8"))).toEqual([
          {
            hostname: "api.localhost",
            port: 4100,
            pid: 0,
            pathPrefix: "/v1",
            registeredAt: expect.any(Number),
          },
        ]);
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });

    it("rejects unknown alias flags", () => {
      const { status, stderr } = run(["alias", "grpc", "50051", "--typo"]);
      expect(status).toBe(1);
      expect(stderr).toContain("Unknown flag");
    });
  });

  describe("hosts subcommand", () => {
    it("prints help with --help", () => {
      const { status, stdout } = run(["hosts", "--help"]);
      expect(status).toBe(0);
      expect(stdout).toContain("portless hosts");
      expect(stdout).toContain("sync");
      expect(stdout).toContain("clean");
    });

    it("prints help with -h", () => {
      const { status, stdout } = run(["hosts", "-h"]);
      expect(status).toBe(0);
      expect(stdout).toContain("portless hosts");
    });

    it("shows usage for bare 'hosts' without subcommand", () => {
      const { status, stdout } = run(["hosts"]);
      expect(status).toBe(0);
      expect(stdout).toContain("sync");
      expect(stdout).toContain("clean");
    });

    it("rejects unknown hosts subcommand", () => {
      const { status, stderr } = run(["hosts", "typo"]);
      expect(status).toBe(1);
      expect(stderr).toContain("Unknown hosts subcommand");
    });
  });

  describe("clean subcommand", () => {
    it("blocks machine-wide cleanup on developer and self-hosted runners", () => {
      // A nonexistent cwd also prevents a real launch if the guard regresses.
      const cwd = path.join(CLI_PATH, "invalid-cwd");
      try {
        for (const runner of [undefined, "self-hosted"]) {
          vi.stubEnv("RUNNER_ENVIRONMENT", runner);
          for (const args of [
            ["clean"],
            ["clean", "typo"],
            ["--script=dev", "clean"],
            ["--script", "dev", "clean"],
            ["clean", "typo", "--help"],
            ["clean", "--dry-run", "typo"],
            ["--script=dev", "clean", "--dry-run"],
          ]) {
            expect(() => run(args, { cwd })).toThrow("machine-wide cleanup");
          }
        }
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it("prints help with --help", () => {
      const { status, stdout } = run(["clean", "--help"]);
      expect(status).toBe(0);
      expect(stdout).toContain("portless clean");
      expect(stdout).toContain("trust store");
      expect(stdout).toContain("retained so clean can safely retry");
    });

    it("prints help with -h", () => {
      const { status, stdout } = run(["clean", "-h"]);
      expect(status).toBe(0);
      expect(stdout).toContain("portless clean");
    });

    itOnHostedCI("rejects a global script flag before cleanup", () => {
      const { status, stderr } = run(["--script=dev", "clean"]);
      expect(status).toBe(1);
      expect(stderr).toContain("--script does not apply to clean");
    });

    itOnHostedCI("does not bypass when PORTLESS=0 is set", () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "portless-bypass-clean-"));
      const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "portless-clean-home-"));
      const { stderr } = run(["clean"], {
        env: {
          PORTLESS: "0",
          PORTLESS_STATE_DIR: tmpDir,
          HOME: homeDir,
          USERPROFILE: homeDir,
        },
      });
      fs.rmSync(tmpDir, { recursive: true, force: true });
      fs.rmSync(homeDir, { recursive: true, force: true });
      expect(stderr).not.toContain("ENOENT");
    });

    itOnHostedCI("does not bypass clean with extra args when PORTLESS=0", () => {
      const { status, stderr } = run(["clean", "typo"], { env: { PORTLESS: "0" } });
      expect(status).toBe(1);
      expect(stderr).toContain("Unknown argument");
    });
  });

  describe("tunnel subcommand", () => {
    let tmpDir: string;

    beforeEach(() => {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "portless-cli-tunnel-test-"));
    });

    afterEach(() => {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    it("prints help with --help", () => {
      const { status, stdout } = run(["tunnel", "--help"]);
      expect(status).toBe(0);
      expect(stdout).toContain("portless tunnel");
      expect(stdout).toContain("map");
      expect(stdout).toContain("unmap");
      expect(stdout).toContain("list");
    });

    it("maps, lists, and unmaps exact tunnel aliases", () => {
      const env = { PORTLESS_STATE_DIR: tmpDir };

      const mapped = run(["tunnel", "map", "myapp", "public.example.com", "--path", "/api"], {
        env,
      });
      expect(mapped.status).toBe(0);
      expect(mapped.stdout).toContain("public.example.com");

      const listed = run(["tunnel", "list", "--json"], { env });
      expect(listed.status).toBe(0);
      expect(JSON.parse(listed.stdout)).toEqual([
        {
          externalHostname: "public.example.com",
          targetHostname: "myapp.localhost",
          targetPathPrefix: "/api",
        },
      ]);

      const unmapped = run(["tunnel", "unmap", "public.example.com"], { env });
      expect(unmapped.status).toBe(0);
      expect(unmapped.stdout).toContain("Removed tunnel alias");
      expect(
        JSON.parse(fs.readFileSync(path.join(tmpDir, "tunnel-aliases.json"), "utf-8"))
      ).toEqual([]);
    });

    it("rejects invalid external tunnel hostnames", () => {
      const { status, stderr } = run(["tunnel", "map", "myapp", "https://public.example.com"], {
        env: { PORTLESS_STATE_DIR: tmpDir },
      });

      expect(status).toBe(1);
      expect(stderr).toContain("Invalid tunnel hostname");
    });
  });

  describe("proxy subcommand", () => {
    it("prints help with --help", () => {
      const { status, stdout } = run(["proxy", "--help"]);
      expect(status).toBe(0);
      expect(stdout).toContain("portless proxy");
      expect(stdout).toContain("start");
      expect(stdout).toContain("stop");
      expect(stdout).toContain("--routes-cleanup-interval");
    });

    it("prints help with -h", () => {
      const { status, stdout } = run(["proxy", "-h"]);
      expect(status).toBe(0);
      expect(stdout).toContain("portless proxy");
    });

    it("shows usage for bare 'proxy' without subcommand", () => {
      const { status, stdout } = run(["proxy"]);
      expect(status).toBe(0);
      expect(stdout).toContain("start");
      expect(stdout).toContain("stop");
    });

    it("exits 1 for unknown proxy subcommand", () => {
      const { status } = run(["proxy", "typo"]);
      expect(status).toBe(1);
    });

    describe("status", () => {
      let tmpDir: string;
      let freePort: number;

      beforeEach(async () => {
        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "portless-cli-proxy-status-"));
        freePort = await getFreePort();
      });

      afterEach(() => {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      });

      // PORTLESS_PORT keeps discovery off the default ports, where a real proxy may run.
      const statusEnv = () => ({ PORTLESS_STATE_DIR: tmpDir, PORTLESS_PORT: String(freePort) });

      /** A child that answers every request with X-Portless, so the CLI sees a proxy. */
      async function startMockProxy(): Promise<{ child: ReturnType<typeof spawn>; port: number }> {
        const child = spawn(
          process.execPath,
          [
            "-e",
            `require("node:http").createServer((_q, r) => { r.setHeader("X-Portless", "1"); r.end("ok"); }).listen(0, "127.0.0.1", function () { console.log(this.address().port); });`,
          ],
          { stdio: ["ignore", "pipe", "ignore"] }
        );
        const port = await new Promise<number>((resolve, reject) => {
          child.once("error", reject);
          child.stdout!.once("data", (chunk: Buffer) => resolve(Number(chunk.toString().trim())));
        });
        return { child, port };
      }

      it("lists proxy status in the usage", () => {
        expect(run(["proxy", "--help"]).stdout).toContain("portless proxy status --json");
        expect(run(["--help"]).stdout).toContain("portless proxy status [--json]");
      });

      it("prints help with --help", () => {
        const { status, stdout } = run(["proxy", "status", "--help"]);
        expect(status).toBe(0);
        expect(stdout).toContain("portless proxy status");
        expect(stdout).toContain("--json");
        expect(stdout).toContain("stateDir");
        expect(stdout).toContain("wildcard");
        expect(stdout).toContain("lanIp");
      });

      it("rejects unknown arguments", () => {
        const { status, stderr } = run(["proxy", "status", "--typo"], { env: statusEnv() });
        expect(status).toBe(1);
        expect(stderr).toContain('Unknown argument "--typo"');
      });

      it("reports a stopped proxy as one line of JSON and exits 0", () => {
        const { status, stdout } = run(["proxy", "status", "--json"], { env: statusEnv() });
        expect(status).toBe(0);
        expect(stdout.trimEnd().split("\n")).toHaveLength(1);
        expect(JSON.parse(stdout)).toEqual({
          running: false,
          pid: null,
          port: null,
          tls: null,
          tlds: null,
          lan: null,
          unprivileged: null,
          stateDir: tmpDir,
          wildcard: null,
          lanIp: null,
          idleExit: null,
        });
      });

      it("prints a text summary of a stopped proxy by default and exits 0", () => {
        const { status, stdout } = run(["proxy", "status"], { env: statusEnv() });
        expect(status).toBe(0);
        expect(stdout).toContain("Running: no");
        expect(stdout).toContain(`State directory: ${tmpDir}`);
        expect(stdout).not.toContain("Port:");
      });

      it("writes nothing to the state directory", () => {
        run(["proxy", "status", "--json"], { env: statusEnv() });
        expect(fs.readdirSync(tmpDir)).toEqual([]);
      });

      it("reports a running proxy from its state files", async () => {
        const proxy = await startMockProxy();
        try {
          fs.writeFileSync(path.join(tmpDir, "proxy.port"), proxy.port.toString(), { mode: 0o600 });
          fs.writeFileSync(path.join(tmpDir, "proxy.pid"), proxy.child.pid!.toString(), {
            mode: 0o600,
          });
          fs.writeFileSync(path.join(tmpDir, "proxy.tls"), "1", { mode: 0o600 });
          fs.writeFileSync(path.join(tmpDir, "proxy.tlds"), "localhost\ntest\n", { mode: 0o600 });
          fs.writeFileSync(path.join(tmpDir, "proxy.unprivileged"), "1", { mode: 0o600 });
          fs.writeFileSync(path.join(tmpDir, "proxy.wildcard"), "1", { mode: 0o600 });
          const env = statusEnv();

          expect(JSON.parse(run(["proxy", "status", "--json"], { env }).stdout)).toEqual({
            running: true,
            pid: proxy.child.pid,
            port: proxy.port,
            tls: true,
            tlds: ["localhost", "test"],
            lan: false,
            unprivileged: true,
            stateDir: tmpDir,
            wildcard: true,
            lanIp: null,
            idleExit: null,
          });

          const text = run(["proxy", "status"], { env }).stdout;
          expect(text).toContain("Running: yes");
          expect(text).toContain(`PID: ${proxy.child.pid}`);
          expect(text).toContain(`Port: ${proxy.port}`);
          expect(text).toContain("HTTPS: yes");
          expect(text).toContain("Suffixes: .localhost, .test");
          expect(text).toContain("LAN mode: no");
          expect(text).toContain("Unprivileged: yes");
          expect(text).toContain("Wildcard: yes");
        } finally {
          await stopChild(proxy.child);
        }
      });

      it("reports LAN mode and the LAN IP from the persisted marker", async () => {
        const proxy = await startMockProxy();
        try {
          fs.writeFileSync(path.join(tmpDir, "proxy.port"), proxy.port.toString(), { mode: 0o600 });
          fs.writeFileSync(path.join(tmpDir, "proxy.lan"), "192.168.1.42", { mode: 0o600 });
          const status = JSON.parse(
            run(["proxy", "status", "--json"], { env: statusEnv() }).stdout
          );
          expect(status).toMatchObject({ running: true, lan: true, lanIp: "192.168.1.42" });
        } finally {
          await stopChild(proxy.child);
        }
      });
    });

    it("warns when a running proxy uses a different explicit config", async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "portless-cli-running-proxy-"));
      const server = http.createServer((_req, res) => {
        res.setHeader("X-Portless", "1");
        res.end("ok");
      });

      try {
        const proxyPort = await new Promise<number>((resolve) => {
          server.listen(0, "127.0.0.1", () => {
            const addr = server.address();
            if (addr && typeof addr !== "string") {
              resolve(addr.port);
            }
          });
        });

        fs.writeFileSync(path.join(tmpDir, "proxy.port"), proxyPort.toString(), { mode: 0o600 });

        const { status, stderr } = run(["proxy", "start", "--lan"], {
          env: { PORTLESS_STATE_DIR: tmpDir },
        });

        expect(status).toBe(1);
        expect(stderr).toContain("Proxy is already running on port");
        expect(stderr).toContain("requested LAN mode");
        expect(stderr).toContain("portless proxy stop");
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });
  });

  describe("persisted unprivileged marker", () => {
    let tmpDir: string;

    beforeEach(() => {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "portless-cli-unpriv-marker-"));
    });

    afterEach(() => {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    it.each([
      ["keeps unprivileged mode from the marker after a stop", undefined, true],
      ["PORTLESS_UNPRIVILEGED=0 overrides the marker", "0", false],
    ])("%s", async (_name, envValue, expected) => {
      const proxyPort = await getFreePort();
      const env = {
        PORTLESS_STATE_DIR: tmpDir,
        PORTLESS_PORT: proxyPort.toString(),
        PORTLESS_HTTPS: "0",
        PORTLESS_UNPRIVILEGED: envValue,
      };
      fs.writeFileSync(path.join(tmpDir, "proxy.unprivileged"), "1", { mode: 0o600 });

      try {
        const start = run(["proxy", "start"], { env });
        expect(start.status).toBe(0);
        expect(fs.existsSync(path.join(tmpDir, "proxy.unprivileged"))).toBe(expected);
      } finally {
        run(["proxy", "stop", "-p", proxyPort.toString()], { env });
      }
    });
  });

  describe("persisted LAN marker", () => {
    let tmpDir: string;

    beforeEach(() => {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "portless-cli-lan-marker-"));
    });

    afterEach(() => {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    it.skipIf(process.platform === "win32")(
      "reuses persisted LAN mode when starting the proxy again",
      async () => {
        const proxyPort = await getFreePort();
        const emptyPath = fs.mkdtempSync(path.join(os.tmpdir(), "portless-empty-path-"));

        fs.writeFileSync(path.join(tmpDir, "proxy.lan"), "192.168.1.42", { mode: 0o600 });

        try {
          const { status, stderr } = run(["proxy", "start"], {
            env: {
              PATH: emptyPath,
              PORTLESS_STATE_DIR: tmpDir,
              PORTLESS_PORT: proxyPort.toString(),
            },
          });

          expect(status).toBe(1);
          expect(stderr).toContain("LAN mode requires mDNS publishing");
        } finally {
          fs.rmSync(emptyPath, { recursive: true, force: true });
        }
      }
    );

    it("PORTLESS_LAN=0 overrides the LAN marker on a fresh start", async () => {
      const proxyPort = await getFreePort();
      const env = {
        PORTLESS_STATE_DIR: tmpDir,
        PORTLESS_PORT: proxyPort.toString(),
        PORTLESS_LAN: "0",
        PORTLESS_HTTPS: "0",
      };

      fs.writeFileSync(path.join(tmpDir, "proxy.lan"), "192.168.1.42", { mode: 0o600 });

      try {
        const { status, stdout } = run(["myapp", "node", "-e", "process.exit(0)"], { env });
        expect(status).toBe(0);
        expect(stdout).toContain(`http://myapp.localhost:${proxyPort}`);
        expect(fs.existsSync(path.join(tmpDir, "proxy.lan"))).toBe(false);
      } finally {
        run(["proxy", "stop"], { env });
      }
    });
  });

  describe("LAN mode", () => {
    let tmpDir: string;

    beforeEach(() => {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "portless-cli-lan-test-"));
    });

    afterEach(() => {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    it.skipIf(process.platform === "win32")(
      "does not discard an explicit suffix in LAN mode",
      () => {
        // Use an empty PATH so the mDNS check fails early, causing the
        // process to exit without needing a running proxy server (spawnSync
        // blocks the parent event loop, preventing a fake server from responding).
        const emptyPath = fs.mkdtempSync(path.join(os.tmpdir(), "portless-empty-path-"));
        try {
          const { status, stderr } = run(
            ["proxy", "start", "--lan", "--tld", "test", "--ip", "192.168.1.42"],
            {
              env: {
                PATH: emptyPath,
                PORTLESS_STATE_DIR: tmpDir,
                PORTLESS_PORT: "19876",
              },
            }
          );
          expect(status).toBe(1);
          expect(stderr).toContain("LAN mode requires mDNS publishing");
          expect(stderr).not.toContain("Ignoring --tld test");
        } finally {
          fs.rmSync(emptyPath, { recursive: true, force: true });
        }
      }
    );

    it.skipIf(process.platform === "win32")(
      "fails early when the mDNS publisher binary is missing",
      () => {
        const emptyPath = fs.mkdtempSync(path.join(os.tmpdir(), "portless-empty-path-"));
        try {
          const { status, stderr, stdout } = run(
            ["proxy", "start", "--foreground", "--lan", "--ip", "192.168.1.42"],
            {
              env: {
                PATH: emptyPath,
                PORTLESS_PORT: "19876",
                PORTLESS_STATE_DIR: tmpDir,
              },
            }
          );

          expect(status).toBe(1);
          expect(stderr).toContain("LAN mode requires mDNS publishing");
          expect(stderr).toContain(
            process.platform === "linux" ? "avahi-publish-address not found" : "dns-sd not found"
          );
          expect(stdout).not.toContain("LAN mode active");
        } finally {
          fs.rmSync(emptyPath, { recursive: true, force: true });
        }
      }
    );

    it("propagates the LAN marker into expo child commands", async () => {
      const server = http.createServer((_req, res) => {
        res.setHeader("X-Portless", "1");
        res.end("ok");
      });
      const shimDir = fs.mkdtempSync(path.join(os.tmpdir(), "portless-expo-shim-"));
      const capturePath = path.join(shimDir, "capture.json");

      try {
        const proxyPort = await new Promise<number>((resolve) => {
          server.listen(0, "127.0.0.1", () => {
            const addr = server.address();
            if (addr && typeof addr !== "string") {
              resolve(addr.port);
            }
          });
        });

        fs.writeFileSync(path.join(tmpDir, "proxy.port"), proxyPort.toString(), { mode: 0o600 });
        fs.writeFileSync(path.join(tmpDir, "proxy.tld"), "local", { mode: 0o600 });
        fs.writeFileSync(path.join(tmpDir, "proxy.lan"), "192.168.1.42", { mode: 0o600 });
        writeExpoShim(shimDir);

        const { status } = run(["run", "--name", "mobile", "--app-port", "4567", "expo", "start"], {
          env: {
            PATH: prependPath(shimDir),
            PORTLESS_STATE_DIR: tmpDir,
            PORTLESS_TEST_CAPTURE_FILE: capturePath,
            PORTLESS_HTTPS: "0",
          },
        });

        expect(status).toBe(0);

        const capture = JSON.parse(fs.readFileSync(capturePath, "utf-8")) as {
          args: string[];
          env: Record<string, string>;
        };

        // In LAN mode, Expo gets no --host flag (Metro defaults to LAN)
        // and no HOST env var (avoids conflict with Metro's LAN networking)
        expect(capture.args).toEqual(["start", "--port", "4567"]);
        expect(capture.env).toMatchObject({
          PORT: "4567",
          PORTLESS_LAN: "1",
          PORTLESS_URL: `http://mobile.local:${proxyPort}`,
        });
        expect(capture.env.HOST).toBeUndefined();
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
        fs.rmSync(shimDir, { recursive: true, force: true });
      }
    });
  });

  describe("Rsbuild flag injection", () => {
    let tmpDir: string;

    beforeEach(() => {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "portless-cli-rsbuild-test-"));
    });

    afterEach(() => {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    function writeRsbuildShim(dir: string): void {
      const captureScriptPath = path.join(dir, "capture-rsbuild.js");
      fs.writeFileSync(
        captureScriptPath,
        [
          'const fs = require("node:fs");',
          "const capturePath = process.env.PORTLESS_TEST_CAPTURE_FILE;",
          "const payload = {",
          "  args: process.argv.slice(2),",
          "  env: {",
          "    PORT: process.env.PORT,",
          "    HOST: process.env.HOST,",
          "    PORTLESS_URL: process.env.PORTLESS_URL,",
          "  },",
          "};",
          "fs.writeFileSync(capturePath, JSON.stringify(payload));",
        ].join("\n") + "\n"
      );

      if (process.platform === "win32") {
        fs.writeFileSync(
          path.join(dir, "rsbuild.cmd"),
          `@echo off\r\n"${process.execPath}" "${captureScriptPath}" %*\r\n`
        );
        return;
      }

      const shimPath = path.join(dir, "rsbuild");
      fs.writeFileSync(shimPath, `#!/bin/sh\n"${process.execPath}" "${captureScriptPath}" "$@"\n`);
      fs.chmodSync(shimPath, 0o755);
    }

    it("injects --port and --host into rsbuild child commands", async () => {
      const server = http.createServer((_req, res) => {
        res.setHeader("X-Portless", "1");
        res.end("ok");
      });
      const shimDir = fs.mkdtempSync(path.join(os.tmpdir(), "portless-rsbuild-shim-"));
      const capturePath = path.join(shimDir, "capture.json");

      try {
        const proxyPort = await new Promise<number>((resolve) => {
          server.listen(0, "127.0.0.1", () => {
            const addr = server.address();
            if (addr && typeof addr !== "string") {
              resolve(addr.port);
            }
          });
        });

        fs.writeFileSync(path.join(tmpDir, "proxy.port"), proxyPort.toString(), { mode: 0o600 });

        writeRsbuildShim(shimDir);

        const { status } = run(["run", "--name", "myapp", "--app-port", "4567", "rsbuild", "dev"], {
          env: {
            PATH: prependPath(shimDir),
            PORTLESS_STATE_DIR: tmpDir,
            PORTLESS_TEST_CAPTURE_FILE: capturePath,
            PORTLESS_HTTPS: "0",
          },
        });

        expect(status).toBe(0);

        const capture = JSON.parse(fs.readFileSync(capturePath, "utf-8")) as {
          args: string[];
          env: Record<string, string>;
        };

        expect(capture.args).toEqual(["dev", "--port", "4567", "--host", "127.0.0.1"]);
        expect(capture.env).toMatchObject({
          PORT: "4567",
          HOST: "127.0.0.1",
          PORTLESS_URL: `http://myapp.localhost:${proxyPort}`,
        });
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
        fs.rmSync(shimDir, { recursive: true, force: true });
      }
    });
  });

  describe("NODE_EXTRA_CA_CERTS injection", () => {
    let tmpDir: string;

    beforeEach(() => {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "portless-cli-ca-test-"));
    });

    afterEach(() => {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    async function runWithMockProxy(opts: {
      tls?: boolean;
      writeCaPem?: boolean;
      env?: Record<string, string | undefined>;
    }): Promise<{ status: number | null; capture: Record<string, unknown> }> {
      const server = http.createServer((_req, res) => {
        res.setHeader("X-Portless", "1");
        res.end("ok");
      });

      try {
        const proxyPort = await new Promise<number>((resolve) => {
          server.listen(0, "127.0.0.1", () => {
            const addr = server.address();
            if (addr && typeof addr !== "string") {
              resolve(addr.port);
            }
          });
        });

        fs.writeFileSync(path.join(tmpDir, "proxy.port"), proxyPort.toString(), { mode: 0o600 });
        if (opts.tls !== false) {
          fs.writeFileSync(path.join(tmpDir, "proxy.tls"), "1", { mode: 0o600 });
        }
        if (opts.writeCaPem !== false) {
          fs.writeFileSync(path.join(tmpDir, "ca.pem"), TEST_CA_PEM, { mode: 0o600 });
        }

        const capturePath = path.join(tmpDir, "capture.json");
        const scriptPath = path.join(tmpDir, "capture-env.js");
        fs.writeFileSync(
          scriptPath,
          [
            'const fs = require("node:fs");',
            `fs.writeFileSync(${JSON.stringify(capturePath)}, JSON.stringify({`,
            "  NODE_EXTRA_CA_CERTS: process.env.NODE_EXTRA_CA_CERTS,",
            "}));",
          ].join("\n") + "\n"
        );

        const { status } = run(["run", "--name", "testapp", "node", scriptPath], {
          env: { PORTLESS_STATE_DIR: tmpDir, ...opts.env },
        });

        const capture = fs.existsSync(capturePath)
          ? JSON.parse(fs.readFileSync(capturePath, "utf-8"))
          : {};
        return { status, capture };
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    }

    it("sets NODE_EXTRA_CA_CERTS when TLS is active and ca.pem exists", async () => {
      const { status, capture } = await runWithMockProxy({
        env: { NODE_EXTRA_CA_CERTS: undefined },
      });
      expect(status).toBe(0);
      expect(capture.NODE_EXTRA_CA_CERTS).toBe(path.join(tmpDir, "ca.pem"));
    });

    it("does not set NODE_EXTRA_CA_CERTS when TLS is disabled", async () => {
      const { status, capture } = await runWithMockProxy({
        tls: false,
        env: { PORTLESS_HTTPS: "0", NODE_EXTRA_CA_CERTS: undefined },
      });
      expect(status).toBe(0);
      expect(capture.NODE_EXTRA_CA_CERTS).toBeUndefined();
    });

    it("does not set NODE_EXTRA_CA_CERTS when ca.pem is missing", async () => {
      const { status, capture } = await runWithMockProxy({
        writeCaPem: false,
        env: { NODE_EXTRA_CA_CERTS: undefined },
      });
      expect(status).toBe(0);
      expect(capture.NODE_EXTRA_CA_CERTS).toBeUndefined();
    });

    it("does not override user-set NODE_EXTRA_CA_CERTS", async () => {
      const userCaPath = "/custom/ca.pem";
      const { status, capture } = await runWithMockProxy({
        env: { NODE_EXTRA_CA_CERTS: userCaPath },
      });
      expect(status).toBe(0);
      expect(capture.NODE_EXTRA_CA_CERTS).toBe(userCaPath);
    });

    it("does not apply child PORTLESS env assignments to portless itself", async () => {
      const server = http.createServer((_req, res) => {
        res.setHeader("X-Portless", "1");
        res.end("ok");
      });

      try {
        const proxyPort = await new Promise<number>((resolve) => {
          server.listen(0, "127.0.0.1", () => {
            const addr = server.address();
            if (addr && typeof addr !== "string") {
              resolve(addr.port);
            }
          });
        });

        fs.writeFileSync(path.join(tmpDir, "proxy.port"), proxyPort.toString(), { mode: 0o600 });

        const { status, stdout, stderr } = run(
          [
            "myapp",
            "PORTLESS_TAILSCALE=1",
            process.execPath,
            "-e",
            "console.log(process.env.PORTLESS_TAILSCALE)",
          ],
          {
            env: {
              PORTLESS_STATE_DIR: tmpDir,
              PORTLESS_HTTPS: "0",
              PATH: "/tmp/portless-no-ts-path",
            },
          }
        );

        expect(status).toBe(0);
        expect(stdout).toContain("\n1\n");
        expect(stderr).not.toContain("Tailscale");
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    });
  });

  describe("get subcommand", () => {
    let tmpDir: string;

    beforeEach(() => {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "portless-cli-get-test-"));
    });

    afterEach(() => {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    const getEnv = () => ({ PORTLESS_STATE_DIR: tmpDir });

    it("prints help with --help", () => {
      const { status, stdout } = run(["get", "--help"]);
      expect(status).toBe(0);
      expect(stdout).toContain("portless get");
      expect(stdout).toContain("--no-worktree");
      expect(stdout).toContain("--json");
      expect(stdout).toContain("--path");
    });

    it.each([["get"], ["url"]])("prints help for a trailing help flag on %s", (command) => {
      const { status, stdout, stderr } = run([command, "myapp", "--help"]);
      expect(status).toBe(0);
      expect(stdout).toContain("portless get");
      expect(stderr).not.toContain("Unknown flag");
    });

    it("prints help with -h", () => {
      const { status, stdout } = run(["get", "-h"]);
      expect(status).toBe(0);
      expect(stdout).toContain("portless get");
    });

    it("prints help through the url alias", () => {
      const { status, stdout } = run(["url", "--help"]);
      expect(status).toBe(0);
      expect(stdout).toContain("portless get");
      expect(stdout).toContain("--no-worktree");
    });

    it("exits 1 with usage when no name given", () => {
      const { status, stderr } = run(["get"]);
      expect(status).toBe(1);
      expect(stderr).toContain("Missing service name");
    });

    it("exits 1 with usage when no name is given through the url alias", () => {
      const { status, stderr } = run(["url"]);
      expect(status).toBe(1);
      expect(stderr).toContain("Missing service name");
    });

    it("prints URL for a given service name", () => {
      const { status, stdout } = run(["get", "backend"], { env: getEnv() });
      expect(status).toBe(0);
      expect(stdout.trim()).toMatch(/^https?:\/\/backend\.localhost(:\d+)?$/);
    });

    it("prints URL for a dotted service name", () => {
      const { status, stdout } = run(["get", "api.backend"], { env: getEnv() });
      expect(status).toBe(0);
      expect(stdout.trim()).toMatch(/^https?:\/\/api\.backend\.localhost(:\d+)?$/);
    });

    it("prints URL through the url alias", () => {
      const { status, stdout } = run(["url", "backend"], { env: getEnv() });
      expect(status).toBe(0);
      expect(stdout.trim()).toMatch(/^https?:\/\/backend\.localhost(:\d+)?$/);
    });

    it("prints service info as JSON", () => {
      fs.writeFileSync(path.join(tmpDir, "proxy.port"), "443", { mode: 0o600 });
      fs.writeFileSync(path.join(tmpDir, "proxy.tls"), "1", { mode: 0o600 });

      const { status, stdout } = run(["get", "backend", "--json"], { env: getEnv() });

      expect(status).toBe(0);
      expect(JSON.parse(stdout)).toEqual({
        name: "backend",
        hostname: "backend.localhost",
        url: "https://backend.localhost",
        path_prefix: "/",
        proxy_port: 443,
        tls: true,
        tld: "localhost",
      });
    });

    it("prints service URL with a path prefix", () => {
      fs.writeFileSync(path.join(tmpDir, "proxy.port"), "1355", { mode: 0o600 });

      const { status, stdout } = run(["get", "backend", "--path", "/api"], { env: getEnv() });

      expect(status).toBe(0);
      expect(stdout.trim()).toBe("http://backend.localhost:1355/api");
    });

    it("prints service JSON with a path prefix from PORTLESS_PATH", () => {
      fs.writeFileSync(path.join(tmpDir, "proxy.port"), "1355", { mode: 0o600 });

      const { status, stdout } = run(["get", "backend", "--json"], {
        env: { ...getEnv(), PORTLESS_PATH: "/api" },
      });

      expect(status).toBe(0);
      expect(JSON.parse(stdout)).toMatchObject({
        hostname: "backend.localhost",
        url: "http://backend.localhost:1355/api",
        path_prefix: "/api",
      });
    });

    it("prints service info as JSON through the url alias", () => {
      fs.writeFileSync(path.join(tmpDir, "proxy.port"), "1355", { mode: 0o600 });

      const { status, stdout } = run(["url", "backend", "--json"], { env: getEnv() });

      expect(status).toBe(0);
      expect(JSON.parse(stdout)).toMatchObject({
        name: "backend",
        hostname: "backend.localhost",
        url: "http://backend.localhost:1355",
        proxy_port: 1355,
        tls: false,
        tld: "localhost",
      });
    });

    it("preserves url as an app name when followed by a command", () => {
      const { status, stdout } = run(
        ["url", process.execPath, "-e", "console.log('app-named-url')"],
        {
          env: { PORTLESS: "0" },
        }
      );
      expect(status).toBe(0);
      expect(stdout.trim()).toBe("app-named-url");
    });

    it("rejects unknown flags", () => {
      const { status, stderr } = run(["get", "--typo", "backend"]);
      expect(status).toBe(1);
      expect(stderr).toContain("Unknown flag");
    });

    it("accepts --no-worktree flag", () => {
      const { status, stdout } = run(["get", "--no-worktree", "backend"], { env: getEnv() });
      expect(status).toBe(0);
      expect(stdout.trim()).toMatch(/^https?:\/\/backend\.localhost(:\d+)?$/);
    });

    it("accepts --no-worktree before the name through the url alias", () => {
      const { status, stdout } = run(["url", "--no-worktree", "backend"], { env: getEnv() });
      expect(status).toBe(0);
      expect(stdout.trim()).toMatch(/^https?:\/\/backend\.localhost(:\d+)?$/);
    });

    it("accepts --no-worktree after the name through the url alias", () => {
      const { status, stdout } = run(["url", "backend", "--no-worktree"], { env: getEnv() });
      expect(status).toBe(0);
      expect(stdout.trim()).toMatch(/^https?:\/\/backend\.localhost(:\d+)?$/);
    });

    it("exits 1 for invalid hostname", () => {
      const { status, stderr } = run(["get", "my@app"]);
      expect(status).toBe(1);
      expect(stderr).toContain("Invalid hostname");
    });
  });

  describe("--name flag", () => {
    it("treats reserved word as app name with PORTLESS=0", () => {
      const { status, stdout } = run(["--name", "run", "echo", "ok"], {
        env: { PORTLESS: "0" },
      });
      expect(status).toBe(0);
      expect(stdout.trim()).toBe("ok");
    });

    it("passes --force through with --name (PORTLESS=0)", () => {
      const { status, stdout } = run(["--name", "alias", "--force", "echo", "ok"], {
        env: { PORTLESS: "0" },
      });
      expect(status).toBe(0);
      expect(stdout.trim()).toBe("ok");
    });

    it("exits 1 when --name has no value", () => {
      const { status, stderr } = run(["--name"]);
      expect(status).toBe(1);
      expect(stderr).toContain("--name requires");
    });

    it("exits 1 when --name has name but no command", () => {
      const { status, stderr } = run(["--name", "myapp"]);
      expect(status).toBe(1);
      expect(stderr).toContain("No command provided");
    });
  });

  describe("run --name flag", () => {
    it("shows --name in run help", () => {
      const { status, stdout } = run(["run", "--help"]);
      expect(status).toBe(0);
      expect(stdout).toContain("--name");
    });

    it("strips --name and passes command through (PORTLESS=0)", () => {
      const { status, stdout } = run(["run", "--name", "custom", "echo", "ok"], {
        env: { PORTLESS: "0" },
      });
      expect(status).toBe(0);
      expect(stdout.trim()).toBe("ok");
    });

    it("exits 1 when --name has no value", () => {
      const { status, stderr } = run(["run", "--name"]);
      expect(status).toBe(1);
      expect(stderr).toContain("--name requires");
    });

    it("exits 1 when --name value looks like a flag", () => {
      const { status, stderr } = run(["run", "--name", "--force", "echo", "ok"]);
      expect(status).toBe(1);
      expect(stderr).toContain("--name requires");
    });

    it("combines --name with --force (PORTLESS=0)", () => {
      const { status, stdout } = run(["run", "--name", "foo", "--force", "echo", "ok"], {
        env: { PORTLESS: "0" },
      });
      expect(status).toBe(0);
      expect(stdout.trim()).toBe("ok");
    });

    it("does not consume --name after -- separator (PORTLESS=0)", () => {
      const { status, stdout } = run(["run", "--", "echo", "--name", "foo"], {
        env: { PORTLESS: "0" },
      });
      expect(status).toBe(0);
      expect(stdout.trim()).toBe("--name foo");
    });
  });

  describe("proxy start/stop lifecycle", () => {
    let tmpDir: string;
    let testPort: number;

    const proxyEnv = () => ({
      PORTLESS_PORT: String(testPort),
      PORTLESS_HTTPS: "0",
      PORTLESS_STATE_DIR: tmpDir,
    });

    beforeEach(async () => {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "portless-lifecycle-"));
      testPort = await getFreePort();
    });

    afterEach(() => {
      // Ensure proxy is stopped even if a test fails
      run(["proxy", "stop"], { env: proxyEnv() });
      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    it("starts the proxy and stops it cleanly", () => {
      const start = run(["proxy", "start"], { env: proxyEnv() });
      expect(start.status).toBe(0);
      expect(start.stdout).toContain(`proxy started on port ${testPort}`);

      const stop = run(["proxy", "stop"], { env: proxyEnv() });
      expect(stop.status).toBe(0);
      expect(stop.stdout).toContain("Proxy stopped");
    });

    it("refuses to start a second proxy on another port in the same state dir", async () => {
      const start1 = run(["proxy", "start"], { env: proxyEnv() });
      expect(start1.status).toBe(0);

      const otherPort = await getFreePort();
      const start2 = run(["proxy", "start", "-p", String(otherPort)], { env: proxyEnv() });
      expect(start2.status).toBe(1);
      expect(start2.stderr).toContain(`A proxy is already running on port ${testPort}`);
      expect(start2.stderr).toContain(`portless proxy stop -p ${testPort}`);
      expect(start2.stderr).toContain("PORTLESS_STATE_DIR");

      // The first proxy stays tracked and nothing listens on the other port.
      expect(fs.readFileSync(path.join(tmpDir, "proxy.port"), "utf-8").trim()).toBe(
        String(testPort)
      );
      expect(await isProxyRunning(otherPort)).toBe(false);
    });

    it("stops an untracked proxy without touching the tracked one's state", async () => {
      const start1 = run(["proxy", "start"], { env: proxyEnv() });
      expect(start1.status).toBe(0);

      // Older versions let a second start take over the state dir: proxy.pid
      // and proxy.port name the new proxy and the first one runs untracked.
      const otherDir = fs.mkdtempSync(path.join(os.tmpdir(), "portless-lifecycle-other-"));
      const otherPort = await getFreePort();
      const otherEnv = {
        ...proxyEnv(),
        PORTLESS_PORT: String(otherPort),
        PORTLESS_STATE_DIR: otherDir,
      };
      try {
        const start2 = run(["proxy", "start"], { env: otherEnv });
        expect(start2.status).toBe(0);
        const otherPid = fs.readFileSync(path.join(otherDir, "proxy.pid"), "utf-8").trim();
        fs.writeFileSync(path.join(tmpDir, "proxy.pid"), otherPid, { mode: 0o600 });
        fs.writeFileSync(path.join(tmpDir, "proxy.port"), String(otherPort), { mode: 0o600 });

        const stop = run(["proxy", "stop", "-p", String(testPort)], { env: proxyEnv() });
        expect(stop.status).toBe(0);
        expect(stop.stdout).toContain(`tracks the proxy on port ${otherPort}`);
        expect(stop.stdout).toContain("Proxy stopped");

        await waitForProxyGone(testPort);
        await waitForHttpHeader(otherPort, "X-Portless", "1");
        // The stopped proxy's exit cleanup left the state of the tracked one alone.
        expect(fs.readFileSync(path.join(tmpDir, "proxy.pid"), "utf-8").trim()).toBe(otherPid);
        expect(fs.readFileSync(path.join(tmpDir, "proxy.port"), "utf-8").trim()).toBe(
          String(otherPort)
        );
      } finally {
        run(["proxy", "stop"], { env: otherEnv });
        fs.rmSync(otherDir, { recursive: true, force: true });
      }
    });

    it("clears a dead proxy's state when stopping another port", async () => {
      const deadPort = await getFreePort();
      const deadPid = spawnSync(process.execPath, ["-e", ""]).pid;
      fs.writeFileSync(path.join(tmpDir, "proxy.pid"), String(deadPid), { mode: 0o600 });
      fs.writeFileSync(path.join(tmpDir, "proxy.port"), String(deadPort), { mode: 0o600 });

      const stop = run(["proxy", "stop", "-p", String(testPort)], { env: proxyEnv() });
      expect(stop.status).toBe(0);
      expect(stop.stdout).toContain("no longer running");
      expect(fs.existsSync(path.join(tmpDir, "proxy.pid"))).toBe(false);
      expect(fs.existsSync(path.join(tmpDir, "proxy.port"))).toBe(false);
    });

    describe.skipIf(process.platform === "win32")("app port strategy", () => {
      // Each app listens on the PORT it is given and records it, so a second
      // pick sees the first one taken. The test ends the apps itself.
      const children: ReturnType<typeof spawn>[] = [];
      const appPids: number[] = [];

      afterEach(async () => {
        for (const child of children.splice(0)) await stopChild(child);
        for (const pid of appPids.splice(0)) {
          try {
            process.kill(pid, "SIGKILL");
          } catch {
            // Already gone.
          }
          for (let i = 0; i < 50 && isPidAlive(pid); i++) {
            await new Promise((resolve) => setTimeout(resolve, 100));
          }
        }
      });

      async function startApp(
        name: string,
        config: Record<string, unknown>,
        env: Record<string, string | undefined> = {}
      ): Promise<{ port: number; output: () => string }> {
        fs.writeFileSync(path.join(tmpDir, "portless.json"), JSON.stringify(config));
        const capFile = path.join(tmpDir, `${name}.json`);
        fs.rmSync(capFile, { force: true });
        fs.writeFileSync(
          path.join(tmpDir, `${name}.cjs`),
          `require("node:http").createServer().listen(Number(process.env.PORT), "127.0.0.1", () => {\n` +
            `  require("node:fs").writeFileSync(${JSON.stringify(capFile)}, JSON.stringify({ port: process.env.PORT, pid: process.pid }));\n` +
            `});\n`
        );
        const childEnv: Record<string, string | undefined> = { ...process.env };
        for (const key of Object.keys(childEnv)) {
          if (key.startsWith("PORTLESS") || key.startsWith("npm_") || key.startsWith("PNPM_")) {
            delete childEnv[key];
          }
        }
        Object.assign(childEnv, proxyEnv(), { PORTLESS_SYNC_HOSTS: "0", NO_COLOR: "1" }, env);
        let output = "";
        const child = spawn(
          process.execPath,
          [CLI_PATH, "run", "--name", name, "--", process.execPath, `${name}.cjs`],
          { cwd: tmpDir, env: childEnv, stdio: ["ignore", "pipe", "pipe"] }
        );
        children.push(child);
        child.stdout?.on("data", (chunk) => (output += chunk.toString()));
        child.stderr?.on("data", (chunk) => (output += chunk.toString()));
        for (let i = 0; i < 60 && !fs.existsSync(capFile); i++) {
          await new Promise((resolve) => setTimeout(resolve, 500));
        }
        if (!fs.existsSync(capFile)) {
          throw new Error(`${name} never started. CLI output:\n${output}`);
        }
        const captured = JSON.parse(fs.readFileSync(capFile, "utf-8")) as {
          port: string;
          pid: number;
        };
        appPids.push(captured.pid);
        return { port: Number(captured.port), output: () => output };
      }

      it("sequential gives the first app the bottom of the range and the next app the next port", async () => {
        const base = await getFreePort();
        const config = { appPortStrategy: "sequential", appPortRange: [base, base + 20] };
        const first = await startApp("seq-one", config);
        const second = await startApp("seq-two", config);
        expect(first.port).toBe(base);
        expect(second.port).toBe(base + 1);
        expect(first.output()).toContain(`(sequential in ${base}-${base + 20})`);
      }, 60_000);

      it("stable gives the same name the same port across restarts", async () => {
        const base = await getFreePort();
        const config = { appPortStrategy: "stable", appPortRange: [base, base + 200] };
        const first = await startApp("stable-app", config);
        await stopChild(children[0]!);
        try {
          process.kill(appPids[0]!, "SIGKILL");
        } catch {
          // Already gone.
        }
        for (let i = 0; i < 50 && isPidAlive(appPids[0]!); i++) {
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        const again = await startApp("stable-app", config);
        expect(again.port).toBe(first.port);
      }, 60_000);

      it("an exported strategy and range beat the file", async () => {
        const base = await getFreePort();
        const app = await startApp(
          "env-wins",
          { appPortStrategy: "random", appPortRange: [4000, 4999] },
          {
            PORTLESS_APP_PORT_STRATEGY: "sequential",
            PORTLESS_APP_PORT_RANGE: `${base}-${base + 20}`,
          }
        );
        expect(app.port).toBe(base);
      }, 60_000);

      it("a fixed port beats the strategy", async () => {
        const fixed = await getFreePort();
        const app = await startApp(
          "fixed-wins",
          { appPortStrategy: "sequential", appPortRange: [4000, 4999] },
          { PORTLESS_APP_PORT: String(fixed) }
        );
        expect(app.port).toBe(fixed);
        expect(app.output()).toContain(`Using port ${fixed} (fixed)`);
      }, 60_000);

      it("rejects appPort beside appPortStrategy before anything runs", () => {
        fs.writeFileSync(
          path.join(tmpDir, "portless.json"),
          JSON.stringify({ appPort: 4321, appPortStrategy: "sequential" })
        );
        const result = run(["run", "node", "-e", "0"], { env: proxyEnv(), cwd: tmpDir });
        expect(result.status).toBe(1);
        expect(result.stderr).toContain('"appPort" fixes the port');
      });

      it("rejects an invalid exported strategy or range before anything runs", () => {
        const badStrategy = run(["run", "node", "-e", "0"], {
          env: { ...proxyEnv(), PORTLESS_APP_PORT_STRATEGY: "first" },
          cwd: tmpDir,
        });
        expect(badStrategy.status).toBe(1);
        expect(badStrategy.stderr).toContain("PORTLESS_APP_PORT_STRATEGY");

        const lowRange = run(["run", "node", "-e", "0"], {
          env: { ...proxyEnv(), PORTLESS_APP_PORT_RANGE: "80-90" },
          cwd: tmpDir,
        });
        expect(lowRange.status).toBe(1);
        expect(lowRange.stderr).toContain("PORTLESS_APP_PORT_RANGE");
      });
    });

    describe("route owner liveness", () => {
      const idleScript = "setInterval(() => {}, 1000)";
      let backend: http.Server;
      let backendPort: number;
      const children: Array<ReturnType<typeof spawn>> = [];

      const status = (host: string): Promise<number> =>
        new Promise((resolve, reject) => {
          const req = http.get(
            { hostname: "127.0.0.1", port: testPort, headers: { host } },
            (res) => {
              res.resume();
              res.on("end", () => resolve(res.statusCode!));
            }
          );
          req.on("error", reject);
        });

      const dashboardState = (): Promise<{ apps: Array<{ name: string }>; orphaned?: string[] }> =>
        new Promise((resolve, reject) => {
          http
            .get(
              {
                hostname: "127.0.0.1",
                port: testPort,
                path: "/__portless/state.json",
                headers: { host: "portless.localhost" },
              },
              (res) => {
                let body = "";
                res.on("data", (chunk) => (body += chunk));
                res.on("end", () => resolve(JSON.parse(body)));
              }
            )
            .on("error", reject);
        });

      const waitFor = async (
        check: () => Promise<boolean>,
        timeoutMs: number
      ): Promise<boolean> => {
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline) {
          if (await check()) return true;
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        return check();
      };

      const killAndWait = async (child: ReturnType<typeof spawn>): Promise<void> => {
        if (child.exitCode !== null || child.signalCode !== null) return;
        const exited = new Promise((resolve) => child.once("exit", resolve));
        child.kill("SIGKILL");
        await exited;
      };

      beforeEach(async () => {
        backend = http.createServer((_req, res) => res.end("owned"));
        await new Promise<void>((resolve) => backend.listen(0, "127.0.0.1", resolve));
        backendPort = (backend.address() as net.AddressInfo).port;
      });

      afterEach(async () => {
        for (const child of children.splice(0)) {
          try {
            if (process.platform !== "win32" && child.pid) process.kill(-child.pid, "SIGKILL");
          } catch {
            // Group already gone
          }
          await killAndWait(child);
        }
        await new Promise<void>((resolve) => backend.close(() => resolve()));
      });

      it("stops serving a route within about 2s of its owner being force-killed, without writing routes.json", async () => {
        const owner = spawn(process.execPath, ["-e", idleScript], { stdio: "ignore" });
        children.push(owner);
        const start = run(["proxy", "start"], { env: proxyEnv() });
        expect(start.status).toBe(0);
        await waitForHttpHeader(testPort, "X-Portless", "1");

        const store = new RouteStore(tmpDir);
        store.addRoute("owned.localhost", backendPort, owner.pid!);
        expect(await waitFor(async () => (await status("owned.localhost")) === 200, 3000)).toBe(
          true
        );

        const before = fs.readFileSync(store.getRoutesPath(), "utf-8");
        // SIGKILL runs no cleanup: the file and the daemon's cache keep the route.
        await killAndWait(owner);
        const killedAt = Date.now();

        expect(await waitFor(async () => (await status("owned.localhost")) === 404, 2500)).toBe(
          true
        );
        expect(Date.now() - killedAt).toBeLessThan(2500);
        // The check reloads memory only; it must not rewrite the routes file.
        expect(fs.readFileSync(store.getRoutesPath(), "utf-8")).toBe(before);
      });

      it.skipIf(process.platform !== "linux")(
        "stops the sharing tunnel within about 2s of its owner being force-killed, leaving other processes alone",
        async () => {
          // A stand-in tunnel: a shell script named cloudflared (Linux reports a
          // script's file name as its command), so the binary check in
          // stopTunnelPid accepts it. It is not a real tunnel.
          const shimDir = fs.mkdtempSync(path.join(os.tmpdir(), "portless-owner-tunnel-"));
          try {
            const fakeTunnelPath = path.join(shimDir, "cloudflared");
            fs.writeFileSync(fakeTunnelPath, "#!/bin/sh\nwhile :; do sleep 1; done\n");
            fs.chmodSync(fakeTunnelPath, 0o755);
            const tunnel = spawn(fakeTunnelPath, [], { stdio: "ignore" });
            const bystander = spawn(process.execPath, ["-e", idleScript], { stdio: "ignore" });
            const owner = spawn(process.execPath, ["-e", idleScript], { stdio: "ignore" });
            children.push(tunnel, bystander, owner);
            const exited = (child: ReturnType<typeof spawn>) =>
              child.exitCode !== null || child.signalCode !== null;

            const start = run(["proxy", "start"], { env: proxyEnv() });
            expect(start.status).toBe(0);
            await waitForHttpHeader(testPort, "X-Portless", "1");

            const store = new RouteStore(tmpDir);
            store.addRoute("shared.localhost", backendPort, owner.pid!);
            store.updateRoute("shared.localhost", { tunnelPid: tunnel.pid! });
            expect(
              await waitFor(async () => (await status("shared.localhost")) === 200, 3000)
            ).toBe(true);
            expect(exited(tunnel)).toBe(false);

            await killAndWait(owner);
            expect(await waitFor(async () => exited(tunnel), 2500)).toBe(true);
            // Only sharing helpers are signaled: an unrelated process survives.
            expect(exited(bystander)).toBe(false);
          } finally {
            fs.rmSync(shimDir, { recursive: true, force: true });
          }
        }
      );

      it("keeps serving other routes when one owner dies", async () => {
        const doomed = spawn(process.execPath, ["-e", idleScript], { stdio: "ignore" });
        const survivor = spawn(process.execPath, ["-e", idleScript], { stdio: "ignore" });
        children.push(doomed, survivor);
        const start = run(["proxy", "start"], { env: proxyEnv() });
        expect(start.status).toBe(0);
        await waitForHttpHeader(testPort, "X-Portless", "1");

        const store = new RouteStore(tmpDir);
        store.addRoute("doomed.localhost", backendPort, doomed.pid!);
        store.addRoute("survivor.localhost", backendPort, survivor.pid!);
        expect(await waitFor(async () => (await status("survivor.localhost")) === 200, 3000)).toBe(
          true
        );

        await killAndWait(doomed);
        expect(await waitFor(async () => (await status("doomed.localhost")) === 404, 2500)).toBe(
          true
        );
        expect(await status("survivor.localhost")).toBe(200);
      });

      it.skipIf(process.platform === "win32")(
        "shows a force-killed owner's route as orphaned on the dashboard",
        async () => {
          const owner = spawn(process.execPath, ["-e", idleScript], { stdio: "ignore" });
          // The dev server the owner started: its own process group, which survives the owner.
          const devServer = spawn(process.execPath, ["-e", idleScript], {
            stdio: "ignore",
            detached: true,
          });
          devServer.unref();
          children.push(owner, devServer);
          const start = run(["proxy", "start"], { env: proxyEnv() });
          expect(start.status).toBe(0);
          await waitForHttpHeader(testPort, "X-Portless", "1");

          const store = new RouteStore(tmpDir);
          store.addRoute("zombie.localhost", backendPort, owner.pid!);
          store.updateRoute("zombie.localhost", {
            childPgid: devServer.pid!,
            childStartTime: getProcessStartTime(devServer.pid!),
          });
          expect(await waitFor(async () => (await status("zombie.localhost")) === 200, 3000)).toBe(
            true
          );
          expect((await dashboardState()).apps.map((app) => app.name)).toContain(
            "zombie.localhost"
          );

          await killAndWait(owner);

          expect(
            await waitFor(async () => {
              const state = await dashboardState();
              return state.orphaned?.includes("zombie.localhost") === true;
            }, 2500)
          ).toBe(true);
          const state = await dashboardState();
          expect(state.apps.map((app) => app.name)).not.toContain("zombie.localhost");
          expect(await status("zombie.localhost")).toBe(404);
          // The route stays on file as an orphan for the next run or prune.
          expect(store.loadOrphanedRoutes().map((route) => route.hostname)).toEqual([
            "zombie.localhost",
          ]);
        }
      );

      it("keeps serving a route whose owner is another user's process (EPERM)", async () => {
        // The daemon's check treats EPERM as alive, so a foreign owner never drops the route.
        // Pid 1 is owned by root, which an unprivileged test run cannot signal.
        if (process.platform === "win32" || process.getuid?.() === 0) return;
        const start = run(["proxy", "start"], { env: proxyEnv() });
        expect(start.status).toBe(0);
        await waitForHttpHeader(testPort, "X-Portless", "1");

        fs.writeFileSync(
          new RouteStore(tmpDir).getRoutesPath(),
          JSON.stringify([{ hostname: "foreign.localhost", port: backendPort, pid: 1 }]),
          { mode: 0o600 }
        );
        expect(await waitFor(async () => (await status("foreign.localhost")) === 200, 3000)).toBe(
          true
        );
        await new Promise((resolve) => setTimeout(resolve, 2500));
        expect(await status("foreign.localhost")).toBe(200);
      });
    });

    it("accepts connections on IPv6 loopback when available", async (ctx) => {
      const ipv6Probe = http.createServer();
      const ipv6Available = await new Promise<boolean>((resolve, reject) => {
        ipv6Probe.once("error", (err: NodeJS.ErrnoException) => {
          if (err.code === "EAFNOSUPPORT" || err.code === "EADDRNOTAVAIL") {
            resolve(false);
          } else {
            reject(err);
          }
        });
        ipv6Probe.listen(0, "::1", () => resolve(true));
      });
      if (!ipv6Available) return ctx.skip();
      await new Promise<void>((resolve) => ipv6Probe.close(() => resolve()));

      const start = run(["proxy", "start"], { env: proxyEnv() });
      expect(start.status, start.stdout + start.stderr).toBe(0);
      const logPath = path.join(tmpDir, "proxy.log");
      await expect(
        waitForFileIncludes(logPath, `HTTP proxy listening on 127.0.0.1:${testPort}`)
      ).resolves.toBe(true);
      await waitForHttpHeader(testPort, "X-Portless", "1", "::1");
      expect(fs.readFileSync(logPath, "utf-8")).toContain(
        `HTTP proxy listening on [::1]:${testPort}`
      );
    });

    it("reports the proxy it started, then a stopped proxy, through proxy status --json", async () => {
      const status = () =>
        JSON.parse(run(["proxy", "status", "--json"], { env: proxyEnv() }).stdout);

      expect(run(["proxy", "start", "--unprivileged"], { env: proxyEnv() }).status).toBe(0);
      await waitForHttpHeader(testPort, "X-Portless", "1");
      const pid = Number.parseInt(fs.readFileSync(path.join(tmpDir, "proxy.pid"), "utf-8"), 10);
      expect(status()).toEqual({
        running: true,
        pid,
        port: testPort,
        tls: false,
        tlds: ["localhost"],
        lan: false,
        unprivileged: true,
        stateDir: tmpDir,
        wildcard: false,
        lanIp: null,
        idleExit: null,
      });

      expect(run(["proxy", "stop"], { env: proxyEnv() }).status).toBe(0);
      expect(status()).toMatchObject({ running: false, pid: null, port: null, stateDir: tmpDir });
    });

    it("reports not running when stopped twice", () => {
      const start = run(["proxy", "start"], { env: proxyEnv() });
      expect(start.status).toBe(0);

      const stop1 = run(["proxy", "stop"], { env: proxyEnv() });
      expect(stop1.status).toBe(0);

      const stop2 = run(["proxy", "stop"], { env: proxyEnv() });
      expect(stop2.stdout).toContain("not running");
    });

    it("detects an already-running proxy on start", () => {
      const start1 = run(["proxy", "start"], { env: proxyEnv() });
      expect(start1.status).toBe(0);

      const start2 = run(["proxy", "start"], { env: proxyEnv() });
      expect(start2.stdout).toContain("already running");
    });

    it("does not report a config mismatch when an already-running proxy uses wildcard mode", () => {
      const start1 = run(["proxy", "start", "--wildcard"], { env: proxyEnv() });
      expect(start1.status).toBe(0);

      const start2 = run(["proxy", "start", "--wildcard"], { env: proxyEnv() });
      expect(start2.stdout).toContain("already running");
      expect(start2.stderr).not.toContain("different config");
    });

    it("rejects widening a running strict proxy to wildcard mode without restart", () => {
      const start1 = run(["proxy", "start"], { env: proxyEnv() });
      expect(start1.status).toBe(0);

      const start2 = run(["proxy", "start", "--wildcard"], { env: proxyEnv() });
      expect(start2.status).toBe(1);
      expect(start2.stderr).toContain("different config");
      expect(start2.stderr).toContain("wildcard");
    });

    it.skipIf(process.platform === "win32")(
      "warns when LAN mode and wildcard mode are both requested",
      () => {
        const emptyPath = fs.mkdtempSync(path.join(os.tmpdir(), "portless-empty-path-"));
        try {
          const { status, stderr } = run(
            ["proxy", "start", "--lan", "--wildcard", "--ip", "192.168.1.42"],
            {
              env: {
                PATH: emptyPath,
                PORTLESS_STATE_DIR: tmpDir,
                PORTLESS_PORT: String(testPort),
              },
            }
          );
          expect(status).toBe(1);
          expect(stderr).toContain("--wildcard has no effect in LAN mode");
        } finally {
          fs.rmSync(emptyPath, { recursive: true, force: true });
        }
      }
    );

    it("stops proxy using explicit -p flag instead of env var", () => {
      const start = run(["proxy", "start"], { env: proxyEnv() });
      expect(start.status).toBe(0);

      // Stop without PORTLESS_PORT, using -p instead
      const stop = run(["proxy", "stop", "-p", String(testPort)], {
        env: { PORTLESS_HTTPS: "0", PORTLESS_STATE_DIR: tmpDir },
      });
      expect(stop.status).toBe(0);
      expect(stop.stdout).toContain("Proxy stopped");
    });

    it("accepts --suffix for proxy start", () => {
      const start = run(["proxy", "start", "--suffix", "server01.acme.com"], { env: proxyEnv() });
      expect(start.status).toBe(0);
      expect(start.stdout).toContain(`proxy started on port ${testPort}`);
      expect(fs.readFileSync(path.join(tmpDir, "proxy.tld"), "utf-8").trim()).toBe(
        "server01.acme.com"
      );
    });

    it("accepts repeated --suffix values and registers aliases for every suffix", () => {
      const start = run(
        ["proxy", "start", "--suffix", "test", "--suffix", "server01.acme.com", "--suffix", "test"],
        { env: proxyEnv() }
      );
      expect(start.status).toBe(0);
      expect(fs.readFileSync(path.join(tmpDir, "proxy.tld"), "utf-8").trim()).toBe("test");
      expect(fs.readFileSync(path.join(tmpDir, "proxy.tlds"), "utf-8").trim().split("\n")).toEqual([
        "test",
        "server01.acme.com",
      ]);

      const alias = run(["alias", "myapp", "4567"], { env: proxyEnv() });
      expect(alias.status).toBe(0);
      const routes = JSON.parse(fs.readFileSync(path.join(tmpDir, "routes.json"), "utf-8"));
      expect(routes.map((route: { hostname: string }) => route.hostname).sort()).toEqual([
        "myapp.server01.acme.com",
        "myapp.test",
      ]);
    });

    it("rejects an invalid routes cleanup interval flag", () => {
      const result = run(["proxy", "start", "--routes-cleanup-interval", "not-a-number"], {
        env: proxyEnv(),
      });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("Invalid --routes-cleanup-interval");
    });

    it("rejects an invalid routes cleanup interval environment value", () => {
      const result = run(["proxy", "start"], {
        env: { ...proxyEnv(), PORTLESS_ROUTES_CLEANUP_INTERVAL: "-1" },
      });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("Invalid PORTLESS_ROUTES_CLEANUP_INTERVAL");
    });

    it("accepts zero to disable the routes cleanup sweep", () => {
      const start = run(["proxy", "start", "--routes-cleanup-interval", "0"], {
        env: proxyEnv(),
      });
      expect(start.status, start.stdout + start.stderr).toBe(0);
      expect(start.stdout).toContain(`proxy started on port ${testPort}`);
    });

    it("reloads routes after consecutive atomic renames", async () => {
      const start = run(["proxy", "start", "--routes-cleanup-interval", "0"], {
        env: { ...proxyEnv(), PORTLESS_SYNC_HOSTS: "0" },
      });
      expect(start.status, start.stdout + start.stderr).toBe(0);

      const backendA = http.createServer((_req, res) => res.end("A"));
      const backendB = http.createServer((_req, res) => res.end("B"));
      const listen = (server: http.Server): Promise<number> =>
        new Promise((resolve) => {
          server.listen(0, "127.0.0.1", () => {
            const address = server.address();
            resolve(address && typeof address !== "string" ? address.port : 0);
          });
        });
      const requestStatus = (hostname: string): Promise<number> =>
        new Promise((resolve, reject) => {
          const request = http.request(
            {
              hostname: "127.0.0.1",
              port: testPort,
              headers: { host: hostname },
              timeout: 500,
            },
            (response) => {
              response.resume();
              resolve(response.statusCode ?? 0);
            }
          );
          request.once("error", reject);
          request.once("timeout", () => {
            request.destroy();
            reject(new Error("request timed out"));
          });
          request.end();
        });
      const waitForStatus = async (hostname: string): Promise<void> => {
        for (let attempt = 0; attempt < 60; attempt++) {
          try {
            if ((await requestStatus(hostname)) === 200) return;
          } catch {
            // The proxy or backend may still be starting.
          }
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        throw new Error(`Timed out waiting for ${hostname}`);
      };
      const atomicWrite = (routes: unknown[]): void => {
        const routesPath = path.join(tmpDir, "routes.json");
        const tempPath = path.join(tmpDir, `routes.json.tmp-test-${Date.now()}`);
        fs.writeFileSync(tempPath, JSON.stringify(routes), { mode: 0o600 });
        fs.renameSync(tempPath, routesPath);
      };

      try {
        const portA = await listen(backendA);
        const portB = await listen(backendB);
        atomicWrite([{ hostname: "a.localhost", port: portA, pid: process.pid }]);
        await waitForStatus("a.localhost");

        atomicWrite([
          { hostname: "a.localhost", port: portA, pid: process.pid },
          { hostname: "b.localhost", port: portB, pid: process.pid },
        ]);
        await waitForStatus("b.localhost");
        expect(await requestStatus("a.localhost")).toBe(200);
      } finally {
        await new Promise<void>((resolve) => backendA.close(() => resolve()));
        await new Promise<void>((resolve) => backendB.close(() => resolve()));
      }
    }, 10_000);

    it("sweeps dead route PIDs without killing the process behind their port", async () => {
      const backendPort = await getFreePort();
      const backend = spawn(
        process.execPath,
        [
          "-e",
          `require("node:http").createServer((_req, res) => res.end("backend")).listen(${backendPort}, "127.0.0.1"); setInterval(() => {}, 1000);`,
        ],
        { stdio: "ignore" }
      );
      try {
        try {
          await waitForHttpHeader(backendPort, "x-portless", "never");
        } catch {
          // The helper intentionally times out because this is not a portless proxy.
        }
        expect(isPidAlive(backend.pid!)).toBe(true);

        const start = run(["proxy", "start"], {
          env: {
            ...proxyEnv(),
            PORTLESS_ROUTES_CLEANUP_INTERVAL: "1",
            PORTLESS_SYNC_HOSTS: "0",
          },
        });
        expect(start.status, start.stdout + start.stderr).toBe(0);
        writeJson(path.join(tmpDir, "routes.json"), [
          { hostname: "dead.localhost", port: backendPort, pid: 999999 },
          { hostname: "alive.localhost", port: 4002, pid: process.pid },
        ]);

        const deadline = Date.now() + 4_000;
        while (Date.now() < deadline) {
          const routes = readRoutesFile(tmpDir);
          if (routes.length === 1 && routes[0]?.hostname === "alive.localhost") break;
          await new Promise((resolve) => setTimeout(resolve, 100));
        }

        expect(readRoutesFile(tmpDir).map((route) => route.hostname)).toEqual(["alive.localhost"]);
        expect(isPidAlive(backend.pid!)).toBe(true);
      } finally {
        await stopChild(backend);
      }
    }, 10_000);

    it.skipIf(process.platform === "win32" || (process.getuid?.() ?? 0) === 0).each([true, false])(
      "passes --skip-trust through sudo re-exec (explicit port: %s)",
      async (explicitPort) => {
        const port = await getFreePort();
        const shimDir = fs.mkdtempSync(path.join(os.tmpdir(), "portless-sudo-shim-"));
        const capturePath = path.join(shimDir, "sudo-args.txt");
        try {
          const sudoPath = path.join(shimDir, "sudo");
          fs.writeFileSync(
            sudoPath,
            '#!/bin/sh\nprintf "%s\\n" "$@" > "$PORTLESS_TEST_CAPTURE_FILE"\nexit 1\n'
          );
          fs.chmodSync(sudoPath, 0o755);

          const start = run(
            [
              "proxy",
              "start",
              ...(explicitPort ? ["--port", String(port)] : []),
              "--https",
              "--skip-trust",
            ],
            {
              env: {
                PATH: prependPath(shimDir),
                PORTLESS_STATE_DIR: tmpDir,
                PORTLESS_TEST_CAPTURE_FILE: capturePath,
                PORTLESS_SYNC_HOSTS: "1",
                PORTLESS_SUFFIX: "test",
                PORTLESS_PORT: String(port),
              },
            }
          );

          expect(start.status).toBe(1);
          const sudoArgs = fs.readFileSync(capturePath, "utf-8").trim().split("\n");
          expect(sudoArgs).toContain(`PORTLESS_STATE_DIR=${tmpDir}`);
          expect(sudoArgs).toContain("--skip-trust");
          expect(start.stderr).toContain("sudo failed");
          expect(start.stdout).not.toContain("Falling back");
          // Hosts sync, not the port, is why root is needed: say so and do not suggest -p.
          expect(start.stdout).toContain("Syncing /etc/hosts entries for .test requires elevated");
          expect(start.stdout).not.toContain(`Port ${port} requires`);
          expect(start.stdout).toContain("PORTLESS_SYNC_HOSTS=0");
          expect(start.stdout).toContain("--unprivileged");
          expect(fs.existsSync(path.join(tmpDir, "proxy.port"))).toBe(false);
        } finally {
          fs.rmSync(shimDir, { recursive: true, force: true });
        }
      }
    );

    it("starts unprivileged with hosts warnings and persists its guarded wildcard bind", async () => {
      const start = run(["proxy", "start", "--unprivileged", "--suffix", "test"], {
        env: proxyEnv(),
      });
      expect(start.status).toBe(0);
      expect(start.stderr).toContain("sudo portless hosts sync");
      expect(fs.existsSync(path.join(tmpDir, "proxy.unprivileged"))).toBe(true);
      expect(fs.readFileSync(path.join(tmpDir, "proxy.log"), "utf-8")).toContain(
        `listening on 0.0.0.0:${testPort}`
      );
      await waitForHttpHeader(testPort, "X-Portless", "1");
      const mismatch = run(["proxy", "start"], {
        env: { ...proxyEnv(), PORTLESS_UNPRIVILEGED: "0" },
      });
      expect(mismatch.status).toBe(1);
      expect(mismatch.stderr).toContain("unprivileged mode differs");
    });

    it("answers the hosts-sync endpoint with disabled in unprivileged mode without PORTLESS_SYNC_HOSTS", async () => {
      // run() pins PORTLESS_SYNC_HOSTS=0; clear it so the 409 comes from the
      // daemon's unprivileged mode alone, not from the env opt-out.
      const env = { ...proxyEnv(), PORTLESS_SYNC_HOSTS: undefined };
      const start = run(["proxy", "start", "--unprivileged", "--suffix", "test"], { env });
      expect(start.status, start.stdout + start.stderr).toBe(0);
      expect(await triggerHostsSync(testPort, false, tmpDir)).toBe("disabled");
    });

    it("refuses forced hosts sync in unprivileged mode", () => {
      const start = run(["proxy", "start", "--unprivileged"], {
        env: { ...proxyEnv(), PORTLESS_SYNC_HOSTS: "1" },
      });
      expect(start.status).toBe(1);
      expect(start.stderr).toContain("cannot be combined");
      expect(fs.existsSync(path.join(tmpDir, "proxy.port"))).toBe(false);
    });

    it("defaults unprivileged mode to HTTP without an HTTPS choice", () => {
      const start = run(["proxy", "start", "--unprivileged"], {
        env: { ...proxyEnv(), PORTLESS_HTTPS: undefined },
      });
      expect(start.status).toBe(0);
      expect(start.stdout).toContain("HTTP proxy started");
      expect(fs.existsSync(path.join(tmpDir, "proxy.tls"))).toBe(false);
    });
    it("persists wildcard mode while the proxy runs and clears it on stop", () => {
      const start = run(["proxy", "start", "--wildcard"], { env: proxyEnv() });
      expect(start.status).toBe(0);
      expect(fs.existsSync(path.join(tmpDir, "proxy.wildcard"))).toBe(true);

      const stop = run(["proxy", "stop"], { env: proxyEnv() });
      expect(stop.status).toBe(0);
      expect(fs.existsSync(path.join(tmpDir, "proxy.wildcard"))).toBe(false);
    });

    it("publishes the hosts-sync token while the proxy runs and removes it on stop", async () => {
      const tokenPath = path.join(tmpDir, "proxy.hosts-sync-token");
      const start = run(["proxy", "start"], { env: proxyEnv() });
      expect(start.status, start.stdout + start.stderr).toBe(0);
      expect(fs.existsSync(tokenPath)).toBe(true);
      expect(fs.readFileSync(tokenPath, "utf-8").trim()).toMatch(/^[a-f0-9]{64}$/);
      if (process.platform !== "win32") {
        expect(fs.statSync(tokenPath).mode & 0o077).toBe(0);
      }

      // The authenticated handshake succeeds; the daemon declines because the
      // test environment disables hosts sync, so nothing touches a hosts file.
      expect(await triggerHostsSync(testPort, false, tmpDir)).toBe("disabled");

      const stop = run(["proxy", "stop"], { env: proxyEnv() });
      expect(stop.status).toBe(0);
      expect(fs.existsSync(tokenPath)).toBe(false);
    });

    it("persists custom certificate mode while the proxy runs and clears it on stop", () => {
      const certs = ensureCerts(tmpDir);
      const start = run(
        ["proxy", "start", "--cert", certs.certPath, "--key", certs.keyPath, "--skip-trust"],
        { env: proxyEnv() }
      );
      expect(start.status, start.stdout + start.stderr).toBe(0);
      expect(fs.existsSync(path.join(tmpDir, "proxy.custom-cert"))).toBe(true);

      const stop = run(["proxy", "stop"], { env: proxyEnv() });
      expect(stop.status).toBe(0);
      expect(fs.existsSync(path.join(tmpDir, "proxy.custom-cert"))).toBe(false);
    });

    it("persists intentionally disabled internal pages while the proxy runs", () => {
      const env = { ...proxyEnv(), PORTLESS_DASHBOARD: "0" };
      const start = run(["proxy", "start"], { env });
      expect(start.status, start.stdout + start.stderr).toBe(0);
      expect(fs.existsSync(path.join(tmpDir, "proxy.internal-pages-disabled"))).toBe(true);

      const stop = run(["proxy", "stop"], { env });
      expect(stop.status).toBe(0);
      expect(fs.existsSync(path.join(tmpDir, "proxy.internal-pages-disabled"))).toBe(false);
    });
  });

  describe("HTTPS proxy with broken security binary (#228)", () => {
    let fakeBinDir: string;
    let tmpDir: string;
    let testPort: number;

    beforeEach(async () => {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "portless-trust-timeout-"));
      testPort = await getFreePort();

      // Create a fake `security` binary that always fails, simulating the
      // macOS Keychain Services daemon being unresponsive. The real issue
      // (#228) is a slow/hanging securityd, but an instant failure exercises
      // the same error-handling code path without making the test wait minutes.
      fakeBinDir = fs.mkdtempSync(path.join(os.tmpdir(), "portless-fake-bin-"));
      const fakeSecurityPath = path.join(fakeBinDir, "security");
      fs.writeFileSync(fakeSecurityPath, "#!/bin/sh\nexit 1\n");
      fs.chmodSync(fakeSecurityPath, 0o755);
    });

    afterEach(() => {
      run(["proxy", "stop", "-p", String(testPort)], {
        env: { PORTLESS_STATE_DIR: tmpDir },
      });
      fs.rmSync(tmpDir, { recursive: true, force: true });
      fs.rmSync(fakeBinDir, { recursive: true, force: true });
    });

    it.skipIf(process.platform !== "darwin")(
      "starts HTTPS proxy when security commands fail",
      () => {
        const env = {
          PORTLESS_PORT: String(testPort),
          PORTLESS_STATE_DIR: tmpDir,
          // Put fake security first in PATH; real openssl is still reachable
          PATH: prependPath(fakeBinDir),
        };

        // HTTPS is on by default (no PORTLESS_HTTPS=0), so this exercises
        // cert generation, the failing trust check, and daemon startup.
        const start = spawnSync(process.execPath, [CLI_PATH, "proxy", "start"], {
          encoding: "utf-8",
          timeout: 30_000,
          env: { ...process.env, ...env, NO_COLOR: "1" },
        });

        // The proxy should start despite the broken security binary.
        // Before the fix, the daemon would re-run the failing trust flow,
        // potentially stalling long enough for waitForProxy to time out.
        // After the fix, the parent passes --skip-trust to the daemon.
        expect(start.status).toBe(0);
        expect(start.stdout).toContain(`proxy started on port ${testPort}`);

        // Parent should warn that trust failed
        const combined = start.stdout + start.stderr;
        expect(combined).toContain("Could not add CA to system trust store");

        // Daemon log should NOT contain trust attempts (--skip-trust was passed)
        const logPath = path.join(tmpDir, "proxy.log");
        if (fs.existsSync(logPath)) {
          const log = fs.readFileSync(logPath, "utf-8");
          expect(log).not.toContain("Adding CA to system trust store");
          expect(log).toContain("HTTPS/2 proxy listening");
        }
      }
    );
  });

  describe("portless config", () => {
    let tmpDir: string;

    beforeEach(() => {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "portless-cli-config-"));
    });

    afterEach(() => {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    it("portless (no args) runs dev script without portless.json", () => {
      fs.writeFileSync(
        path.join(tmpDir, "package.json"),
        JSON.stringify({
          name: "test-app",
          packageManager: "bun@1.3.14",
          scripts: { dev: nodePrintScript("hello") },
        })
      );
      const { status, stdout } = run([], {
        cwd: tmpDir,
        env: { PORTLESS: "0" },
      });
      expect(status).toBe(0);
      expect(stdout).toContain("hello");
    });

    it("prints package.json as the name source for package portless config", async () => {
      const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "portless-cli-config-state-"));
      const proxyPort = await getFreePort();
      const env = {
        PORTLESS_HTTPS: "0",
        PORTLESS_PORT: String(proxyPort),
        PORTLESS_STATE_DIR: stateDir,
      };

      try {
        fs.writeFileSync(
          path.join(tmpDir, "package.json"),
          JSON.stringify({
            name: "test-app",
            packageManager: "bun@1.3.14",
            scripts: { dev: nodePrintScript("ready") },
            portless: { name: "pkg-name" },
          })
        );

        const { status, stdout } = run([], { cwd: tmpDir, env });

        expect(status).toBe(0);
        expect(stdout).toContain('Name "pkg-name" (from package.json)');
        expect(stdout).not.toContain('Name "pkg-name" (from portless config)');
      } finally {
        run(["proxy", "stop"], { env });
        fs.rmSync(stateDir, { recursive: true, force: true });
      }
    });

    async function captureScriptDelegation(options: {
      pm: string;
      script: string;
      cliArgs: string[];
      lan?: boolean;
      path?: string;
      env?: Record<string, string | undefined>;
    }): Promise<{
      status: number | null;
      proxyPort: number;
      capture: { args: string[]; env: Record<string, string | undefined> };
    }> {
      const server = http.createServer((_req, res) => {
        res.setHeader("X-Portless", "1");
        res.end("ok");
      });
      const shimDir = fs.mkdtempSync(path.join(os.tmpdir(), "portless-pm-script-shim-"));
      const capturePath = path.join(shimDir, "capture.json");

      try {
        const proxyPort = await new Promise<number>((resolve) => {
          server.listen(0, "127.0.0.1", () => {
            const addr = server.address();
            if (addr && typeof addr !== "string") resolve(addr.port);
          });
        });

        fs.writeFileSync(path.join(tmpDir, "proxy.port"), proxyPort.toString(), { mode: 0o600 });
        if (options.lan)
          fs.writeFileSync(path.join(tmpDir, "proxy.lan"), "192.168.1.42", { mode: 0o600 });
        fs.writeFileSync(
          path.join(tmpDir, "package.json"),
          JSON.stringify({
            name: "test-app",
            packageManager: `${options.pm}@1.0.0`,
            portless: { appPort: 4567, ...(options.path ? { path: options.path } : {}) },
            scripts: { dev: options.script },
          })
        );

        const captureScriptPath = path.join(shimDir, "capture-pm.cjs");
        fs.writeFileSync(
          captureScriptPath,
          [
            'const fs = require("node:fs");',
            "const capturePath = process.env.PORTLESS_TEST_CAPTURE_FILE;",
            "fs.writeFileSync(capturePath, JSON.stringify({",
            "  args: process.argv.slice(2),",
            "  env: {",
            "    PORT: process.env.PORT,",
            "    HOST: process.env.HOST,",
            "    PORTLESS_URL: process.env.PORTLESS_URL,",
            "    PORTLESS_LAN: process.env.PORTLESS_LAN,",
            "  },",
            "}));",
          ].join("\n") + "\n"
        );

        const localBinDir = path.join(tmpDir, "node_modules", ".bin");
        fs.mkdirSync(localBinDir, { recursive: true });
        if (process.platform === "win32") {
          fs.writeFileSync(
            path.join(localBinDir, `${options.pm}.cmd`),
            `@echo off\r\n"${process.execPath}" "${captureScriptPath}" %*\r\n`
          );
        } else {
          const shimPath = path.join(localBinDir, options.pm);
          fs.writeFileSync(
            shimPath,
            `#!/bin/sh\n"${process.execPath}" "${captureScriptPath}" "$@"\n`
          );
          fs.chmodSync(shimPath, 0o755);
        }

        const { status, stdout, stderr } = run(options.cliArgs, {
          cwd: tmpDir,
          env: {
            PATH: process.platform === "win32" ? process.env.PATH : "/usr/bin:/bin",
            PORTLESS_STATE_DIR: tmpDir,
            PORTLESS_TEST_CAPTURE_FILE: capturePath,
            PORTLESS_HTTPS: "0",
            ...options.env,
          },
        });

        if (!fs.existsSync(capturePath)) {
          throw new Error(
            [
              `package-manager shim never ran (${options.pm})`,
              `platform: ${process.platform}`,
              `exit: ${status}`,
              `stdout: ${stdout.trim() || "(empty)"}`,
              `stderr: ${stderr.trim() || "(empty)"}`,
            ].join("\n")
          );
        }

        const capture = JSON.parse(fs.readFileSync(capturePath, "utf-8")) as {
          args: string[];
          env: Record<string, string | undefined>;
        };
        return { status, proxyPort, capture };
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
        fs.rmSync(shimDir, { recursive: true, force: true });
      }
    }

    it.each(["bun", "npm", "pnpm", "yarn"])(
      "forwards Vite flags through the %s package script",
      async (pm) => {
        const { status, proxyPort, capture } = await captureScriptDelegation({
          pm,
          script: "vite dev --host 127.0.0.1",
          cliArgs: [],
        });

        expect(status).toBe(0);
        expect(capture.args).toEqual([
          "run",
          "dev",
          ...(pm === "npm" ? ["--"] : []),
          "--port",
          "4567",
          "--strictPort",
        ]);
        expect(capture.env).toMatchObject({
          PORT: "4567",
          HOST: "127.0.0.1",
          PORTLESS_URL: `http://test-app.localhost:${proxyPort}`,
        });
      }
    );

    it.each([
      {
        name: "config",
        cliArgs: [],
        env: {},
        expectedPath: "/config",
      },
      {
        name: "environment over config",
        cliArgs: [],
        env: { PORTLESS_PATH: "/env" },
        expectedPath: "/env",
      },
      {
        name: "flag over environment and config",
        cliArgs: ["--path", "/flag"],
        env: { PORTLESS_PATH: "/env" },
        expectedPath: "/flag",
      },
    ])("uses the path from $name", async ({ cliArgs, env, expectedPath }) => {
      const { status, proxyPort, capture } = await captureScriptDelegation({
        pm: "bun",
        script: "vite dev",
        cliArgs,
        path: "/config",
        env,
      });

      expect(status).toBe(0);
      expect(capture.env.PORTLESS_URL).toBe(
        `http://test-app.localhost:${proxyPort}${expectedPath}`
      );
    });

    it("resolves Expo through a Bun package script before binding child HOST", async () => {
      const { status, capture } = await captureScriptDelegation({
        pm: "bun",
        script: "expo start",
        cliArgs: [],
        lan: true,
      });

      expect(status).toBe(0);
      expect(capture.env.PORTLESS_LAN).toBe("1");
      expect(capture.env.HOST).toBeUndefined();
      expect(capture.args).toEqual(["run", "dev", "--port", "4567"]);
    });

    it("keeps a declined Expo script's environment carve-out", async () => {
      const { status, capture } = await captureScriptDelegation({
        pm: "bun",
        script: "expo start --port 4567 # configured",
        cliArgs: [],
        lan: true,
      });

      expect(status).toBe(0);
      expect(capture.env.HOST).toBeUndefined();
      expect(capture.args).toEqual(["run", "dev"]);
    });

    it("portless (no args) forwards Vite port flags through bun run dev", async () => {
      const server = http.createServer((_req, res) => {
        res.setHeader("X-Portless", "1");
        res.end("ok");
      });
      const shimDir = fs.mkdtempSync(path.join(os.tmpdir(), "portless-bun-shim-"));
      const capturePath = path.join(shimDir, "capture.json");

      try {
        const proxyPort = await new Promise<number>((resolve) => {
          server.listen(0, "127.0.0.1", () => {
            const addr = server.address();
            if (addr && typeof addr !== "string") {
              resolve(addr.port);
            }
          });
        });

        fs.writeFileSync(path.join(tmpDir, "proxy.port"), proxyPort.toString(), { mode: 0o600 });
        fs.writeFileSync(
          path.join(tmpDir, "package.json"),
          JSON.stringify({
            name: "test-app",
            packageManager: "bun@1.3.14",
            portless: { appPort: 4567 },
            scripts: { dev: "vite dev --host 127.0.0.1" },
          })
        );

        const captureScriptPath = path.join(shimDir, "capture-bun.js");
        fs.writeFileSync(
          captureScriptPath,
          [
            'const fs = require("node:fs");',
            "const capturePath = process.env.PORTLESS_TEST_CAPTURE_FILE;",
            "const payload = {",
            "  args: process.argv.slice(2),",
            "  env: {",
            "    PORT: process.env.PORT,",
            "    HOST: process.env.HOST,",
            "    PORTLESS_URL: process.env.PORTLESS_URL,",
            "  },",
            "};",
            "fs.writeFileSync(capturePath, JSON.stringify(payload));",
          ].join("\n") + "\n"
        );

        if (process.platform === "win32") {
          fs.writeFileSync(
            path.join(shimDir, "bun.cmd"),
            `@echo off\r\n"${process.execPath}" "${captureScriptPath}" %*\r\n`
          );
        } else {
          const shimPath = path.join(shimDir, "bun");
          fs.writeFileSync(
            shimPath,
            `#!/bin/sh\n"${process.execPath}" "${captureScriptPath}" "$@"\n`
          );
          fs.chmodSync(shimPath, 0o755);
        }

        const { status } = run([], {
          cwd: tmpDir,
          env: {
            PATH: prependPath(shimDir),
            PORTLESS_STATE_DIR: tmpDir,
            PORTLESS_TEST_CAPTURE_FILE: capturePath,
            PORTLESS_HTTPS: "0",
          },
        });

        expect(status).toBe(0);

        const capture = JSON.parse(fs.readFileSync(capturePath, "utf-8")) as {
          args: string[];
          env: Record<string, string>;
        };

        expect(capture.args).toEqual(["run", "dev", "--port", "4567", "--strictPort"]);
        expect(capture.env).toMatchObject({
          PORT: "4567",
          HOST: "127.0.0.1",
          PORTLESS_URL: `http://test-app.localhost:${proxyPort}`,
        });
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
        fs.rmSync(shimDir, { recursive: true, force: true });
      }
    });

    it("replaces command placeholders and skips framework flag injection", async () => {
      const server = http.createServer((_req, res) => {
        res.setHeader("X-Portless", "1");
        res.end("ok");
      });
      const shimDir = fs.mkdtempSync(path.join(os.tmpdir(), "portless-vite-shim-"));
      const capturePath = path.join(shimDir, "capture.json");

      try {
        const proxyPort = await new Promise<number>((resolve) => {
          server.listen(0, "127.0.0.1", () => {
            const addr = server.address();
            if (addr && typeof addr !== "string") {
              resolve(addr.port);
            }
          });
        });

        fs.writeFileSync(path.join(tmpDir, "proxy.port"), proxyPort.toString(), { mode: 0o600 });

        const captureScriptPath = path.join(shimDir, "capture-vite.js");
        fs.writeFileSync(
          captureScriptPath,
          [
            'const fs = require("node:fs");',
            "const capturePath = process.env.PORTLESS_TEST_CAPTURE_FILE;",
            "const payload = {",
            "  args: process.argv.slice(2),",
            "  env: {",
            "    PORT: process.env.PORT,",
            "    HOST: process.env.HOST,",
            "    PORTLESS_URL: process.env.PORTLESS_URL,",
            "  },",
            "};",
            "fs.writeFileSync(capturePath, JSON.stringify(payload));",
          ].join("\n") + "\n"
        );

        if (process.platform === "win32") {
          fs.writeFileSync(
            path.join(shimDir, "vite.cmd"),
            `@echo off\r\n"${process.execPath}" "${captureScriptPath}" %*\r\n`
          );
        } else {
          const shimPath = path.join(shimDir, "vite");
          fs.writeFileSync(
            shimPath,
            `#!/bin/sh\n"${process.execPath}" "${captureScriptPath}" "$@"\n`
          );
          fs.chmodSync(shimPath, 0o755);
        }

        const { status } = run(
          [
            "run",
            "--name",
            "web",
            "--app-port",
            "4567",
            "vite",
            "dev",
            "--listen",
            "{HOST}",
            "--public-url",
            "{PORTLESS_URL}",
          ],
          {
            cwd: tmpDir,
            env: {
              PATH: prependPath(shimDir),
              PORTLESS_STATE_DIR: tmpDir,
              PORTLESS_TEST_CAPTURE_FILE: capturePath,
              PORTLESS_HTTPS: "0",
            },
          }
        );

        expect(status).toBe(0);

        const capture = JSON.parse(fs.readFileSync(capturePath, "utf-8")) as {
          args: string[];
          env: Record<string, string>;
        };

        const url = `http://web.localhost:${proxyPort}`;
        expect(capture.args).toEqual(["dev", "--listen", "127.0.0.1", "--public-url", url]);
        expect(capture.args).not.toContain("--port");
        expect(capture.env).toMatchObject({
          PORT: "4567",
          HOST: "127.0.0.1",
          PORTLESS_URL: url,
        });
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
        fs.rmSync(shimDir, { recursive: true, force: true });
      }
    });

    it("omits HOST for bun --bun commands so Next.js fast refresh can validate proxy origins", async () => {
      const server = http.createServer((_req, res) => {
        res.setHeader("X-Portless", "1");
        res.end("ok");
      });
      const shimDir = fs.mkdtempSync(path.join(os.tmpdir(), "portless-bun-native-shim-"));
      const capturePath = path.join(shimDir, "capture.json");

      try {
        const proxyPort = await new Promise<number>((resolve) => {
          server.listen(0, "127.0.0.1", () => {
            const addr = server.address();
            if (addr && typeof addr !== "string") {
              resolve(addr.port);
            }
          });
        });

        fs.writeFileSync(path.join(tmpDir, "proxy.port"), proxyPort.toString(), { mode: 0o600 });

        const captureScriptPath = path.join(shimDir, "capture-bun-native.js");
        fs.writeFileSync(
          captureScriptPath,
          [
            'const fs = require("node:fs");',
            "const capturePath = process.env.PORTLESS_TEST_CAPTURE_FILE;",
            "const payload = {",
            "  args: process.argv.slice(2),",
            "  env: {",
            "    PORT: process.env.PORT,",
            "    HOST: process.env.HOST,",
            "    PORTLESS_URL: process.env.PORTLESS_URL,",
            "  },",
            "};",
            "fs.writeFileSync(capturePath, JSON.stringify(payload));",
          ].join("\n") + "\n"
        );

        if (process.platform === "win32") {
          fs.writeFileSync(
            path.join(shimDir, "bun.cmd"),
            `@echo off\r\n"${process.execPath}" "${captureScriptPath}" %*\r\n`
          );
        } else {
          const shimPath = path.join(shimDir, "bun");
          fs.writeFileSync(
            shimPath,
            `#!/bin/sh\n"${process.execPath}" "${captureScriptPath}" "$@"\n`
          );
          fs.chmodSync(shimPath, 0o755);
        }

        const { status } = run(
          ["run", "--name", "web", "--app-port", "4567", "bun", "--bun", "next", "dev"],
          {
            cwd: tmpDir,
            env: {
              PATH: prependPath(shimDir),
              PORTLESS_STATE_DIR: tmpDir,
              PORTLESS_TEST_CAPTURE_FILE: capturePath,
              PORTLESS_HTTPS: "0",
            },
          }
        );

        expect(status).toBe(0);

        const capture = JSON.parse(fs.readFileSync(capturePath, "utf-8")) as {
          args: string[];
          env: Record<string, string>;
        };

        expect(capture.args).toEqual(["--bun", "next", "dev"]);
        expect(capture.env).toMatchObject({
          PORT: "4567",
          PORTLESS_URL: `http://web.localhost:${proxyPort}`,
        });
        expect(capture.env.HOST).toBeUndefined();
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
        fs.rmSync(shimDir, { recursive: true, force: true });
      }
    });

    it.skipIf(!GIT_AVAILABLE)(
      "prefixes workspace app URLs in linked git worktrees",
      async () => {
        const server = http.createServer((_req, res) => {
          res.setHeader("X-Portless", "1");
          res.end("ok");
        });
        const repoDir = path.join(tmpDir, "repo");
        const worktreeDir = path.join(tmpDir, "feature-auth-worktree");
        const stateDir = path.join(tmpDir, "state");
        const shimDir = fs.mkdtempSync(path.join(os.tmpdir(), "portless-pnpm-shim-"));

        try {
          fs.mkdirSync(repoDir, { recursive: true });
          writeJson(path.join(repoDir, "package.json"), {
            private: true,
            name: "sound-lab",
            packageManager: "pnpm@11.1.3",
            workspaces: ["apps/*"],
          });
          writeJson(path.join(repoDir, "portless.json"), {
            name: "custom",
            turbo: false,
            apps: {
              "apps/api": { name: "api.custom" },
            },
          });
          writeJson(path.join(repoDir, "apps", "api", "package.json"), {
            name: "@sound-lab/api",
            scripts: { dev: 'node -e "process.exit(0)"' },
          });
          writeJson(path.join(repoDir, "apps", "web", "package.json"), {
            name: "@sound-lab/web",
            scripts: { dev: 'node -e "process.exit(0)"' },
          });

          runGit(repoDir, ["init"]);
          runGit(repoDir, ["config", "user.name", "Portless Test"]);
          runGit(repoDir, ["config", "user.email", "portless-test@example.com"]);
          runGit(repoDir, ["branch", "-M", "main"]);
          runGit(repoDir, ["add", "."]);
          runGit(repoDir, ["commit", "-m", "init"]);
          runGit(repoDir, ["worktree", "add", "-b", "feature-auth", worktreeDir]);

          const proxyPort = await new Promise<number>((resolve) => {
            server.listen(0, "127.0.0.1", () => {
              const addr = server.address();
              if (addr && typeof addr !== "string") {
                resolve(addr.port);
              }
            });
          });
          fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
          fs.writeFileSync(path.join(stateDir, "proxy.port"), proxyPort.toString(), {
            mode: 0o600,
          });

          if (process.platform === "win32") {
            fs.writeFileSync(path.join(shimDir, "pnpm.cmd"), "@echo off\r\nexit /b 0\r\n");
          } else {
            const shimPath = path.join(shimDir, "pnpm");
            fs.writeFileSync(shimPath, "#!/bin/sh\nexit 0\n");
            fs.chmodSync(shimPath, 0o755);
          }

          const { status, stdout, stderr } = run([], {
            cwd: worktreeDir,
            env: {
              PATH: prependPath(shimDir),
              PORTLESS_STATE_DIR: stateDir,
              PORTLESS_HTTPS: "0",
            },
          });

          // Multi-label *.custom.localhost names resolve on Linux resolvers
          // but not on Windows CI, where the new registration warning fires.
          const stderrNoise = stderr
            .split("\n")
            .filter((line) => line.trim() !== "" && !line.includes("will not resolve"));
          expect(stderrNoise).toEqual([]);
          expect(status).toBe(0);
          expect(stdout).toContain(`http://feature-auth.api.custom.localhost:${proxyPort}`);
          expect(stdout).toContain(`http://feature-auth.web.custom.localhost:${proxyPort}`);
          expect(stdout).not.toContain(`http://api.custom.localhost:${proxyPort}`);
          expect(stdout).not.toContain(`http://web.custom.localhost:${proxyPort}`);
        } finally {
          await new Promise<void>((resolve) => server.close(() => resolve()));
          fs.rmSync(shimDir, { recursive: true, force: true });
        }
      },
      10_000
    );

    it("portless run (no command) with portless.json resolves dev script", () => {
      fs.writeFileSync(
        path.join(tmpDir, "package.json"),
        JSON.stringify({
          name: "test-app",
          packageManager: "bun@1.3.14",
          scripts: { dev: nodePrintScript("config-dev") },
        })
      );
      fs.writeFileSync(path.join(tmpDir, "portless.json"), JSON.stringify({ name: "myapp" }));
      const { stdout } = run(["run"], {
        cwd: tmpDir,
        env: { PORTLESS: "0" },
      });
      expect(stdout).toContain("config-dev");
    });

    it("portless run (no command) with .config/portless.json resolves dev script", () => {
      fs.writeFileSync(
        path.join(tmpDir, "package.json"),
        JSON.stringify({
          name: "test-app",
          packageManager: "bun@1.3.14",
          scripts: { dev: nodePrintScript("config-dir-dev") },
        })
      );
      fs.mkdirSync(path.join(tmpDir, ".config"), { recursive: true });
      fs.writeFileSync(
        path.join(tmpDir, ".config", "portless.json"),
        JSON.stringify({ name: "myapp" })
      );
      const { stdout } = run(["run"], {
        cwd: tmpDir,
        env: { PORTLESS: "0" },
      });
      expect(stdout).toContain("config-dir-dev");
    });

    it("portless run (no command) without portless.json resolves dev script", () => {
      fs.writeFileSync(
        path.join(tmpDir, "package.json"),
        JSON.stringify({
          name: "test-app",
          packageManager: "bun@1.3.14",
          scripts: { dev: nodePrintScript("hello") },
        })
      );
      const { stdout } = run(["run"], {
        cwd: tmpDir,
        env: { PORTLESS: "0" },
      });
      expect(stdout).toContain("hello");
    });

    it("portless run with explicit command ignores config script", () => {
      fs.writeFileSync(
        path.join(tmpDir, "package.json"),
        JSON.stringify({
          name: "test-app",
          packageManager: "bun@1.3.14",
          scripts: { dev: nodePrintScript("from-config") },
        })
      );
      fs.writeFileSync(
        path.join(tmpDir, "portless.json"),
        JSON.stringify({ name: "myapp", script: "dev" })
      );
      const { stdout } = run(["run", "echo", "from-cli"], {
        cwd: tmpDir,
        env: { PORTLESS: "0" },
      });
      expect(stdout).toContain("from-cli");
      expect(stdout).not.toContain("from-config");
    });

    it("portless run with portless.json script field uses that script", () => {
      fs.writeFileSync(
        path.join(tmpDir, "package.json"),
        JSON.stringify({
          name: "test-app",
          packageManager: "bun@1.3.14",
          scripts: { dev: nodePrintScript("from-dev"), start: nodePrintScript("from-start") },
        })
      );
      fs.writeFileSync(
        path.join(tmpDir, "portless.json"),
        JSON.stringify({ name: "myapp", script: "start" })
      );
      const { stdout } = run(["run"], {
        cwd: tmpDir,
        env: { PORTLESS: "0" },
      });
      expect(stdout).toContain("from-start");
    });

    it("portless run prefers root portless.json over .config/portless.json", () => {
      fs.writeFileSync(
        path.join(tmpDir, "package.json"),
        JSON.stringify({
          name: "test-app",
          packageManager: "bun@1.3.14",
          scripts: { dev: nodePrintScript("from-dev"), start: nodePrintScript("from-start") },
        })
      );
      fs.writeFileSync(path.join(tmpDir, "portless.json"), JSON.stringify({ script: "start" }));
      fs.mkdirSync(path.join(tmpDir, ".config"), { recursive: true });
      fs.writeFileSync(
        path.join(tmpDir, ".config", "portless.json"),
        JSON.stringify({ script: "dev" })
      );
      const { stdout } = run(["run"], {
        cwd: tmpDir,
        env: { PORTLESS: "0" },
      });
      expect(stdout).toContain("from-start");
      expect(stdout).not.toContain("from-dev");
    });

    it("--script flag overrides config script field", () => {
      fs.writeFileSync(
        path.join(tmpDir, "package.json"),
        JSON.stringify({
          name: "test-app",
          packageManager: "bun@1.3.14",
          scripts: { dev: nodePrintScript("from-dev"), start: nodePrintScript("from-start") },
        })
      );
      fs.writeFileSync(
        path.join(tmpDir, "portless.json"),
        JSON.stringify({ name: "myapp", script: "dev" })
      );
      const { stdout } = run(["--script", "start", "run"], {
        cwd: tmpDir,
        env: { PORTLESS: "0" },
      });
      expect(stdout).toContain("from-start");
    });

    it("--name overrides portless.json name", () => {
      fs.writeFileSync(
        path.join(tmpDir, "package.json"),
        JSON.stringify({ name: "test-app", scripts: { dev: "echo hello" } })
      );
      fs.writeFileSync(path.join(tmpDir, "portless.json"), JSON.stringify({ name: "config-name" }));
      // With PORTLESS=0, the name doesn't matter (command runs directly)
      // but we can verify via the run subcommand help text or named mode.
      // Let's test it goes through without error.
      const { stdout } = run(["--name", "override-name", "echo", "works"], {
        cwd: tmpDir,
        env: { PORTLESS: "0" },
      });
      expect(stdout).toContain("works");
    });

    it("portless run with missing script errors clearly", () => {
      fs.writeFileSync(
        path.join(tmpDir, "package.json"),
        JSON.stringify({ name: "test-app", scripts: {} })
      );
      fs.writeFileSync(
        path.join(tmpDir, "portless.json"),
        JSON.stringify({ name: "myapp", script: "nonexistent" })
      );
      const { status, stderr } = run(["run"], { cwd: tmpDir });
      expect(status).toBe(1);
      expect(stderr).toContain("No command provided");
    });

    it("portless.json validation rejects invalid appPort", () => {
      fs.writeFileSync(
        path.join(tmpDir, "package.json"),
        JSON.stringify({ name: "test-app", scripts: { dev: "echo hello" } })
      );
      fs.writeFileSync(
        path.join(tmpDir, "portless.json"),
        JSON.stringify({ appPort: "not-a-number" })
      );
      const { status, stderr } = run(["run"], { cwd: tmpDir });
      expect(status).toBe(1);
      expect(stderr).toContain("appPort");
    });

    it(".config/portless.json validation rejects invalid appPort", () => {
      fs.writeFileSync(
        path.join(tmpDir, "package.json"),
        JSON.stringify({ name: "test-app", scripts: { dev: "echo hello" } })
      );
      fs.mkdirSync(path.join(tmpDir, ".config"), { recursive: true });
      fs.writeFileSync(
        path.join(tmpDir, ".config", "portless.json"),
        JSON.stringify({ appPort: "not-a-number" })
      );
      const { status, stderr } = run(["run"], { cwd: tmpDir });
      expect(status).toBe(1);
      expect(stderr).toContain("appPort");
    });
  });

  describe("--tailscale flag", () => {
    it("shows --tailscale in help output", () => {
      const { status, stdout } = run(["--help"]);
      expect(status).toBe(0);
      expect(stdout).toContain("--tailscale");
      expect(stdout).toContain("--tailscale-service");
      expect(stdout).toContain("--funnel");
      expect(stdout).toContain("PORTLESS_TAILSCALE");
      expect(stdout).toContain("PORTLESS_TAILSCALE_SERVICE");
      expect(stdout).toContain("MagicDNS");
      expect(stdout).toContain("HTTPS certificates");
    });

    it("fails with actionable message when tailscale is not installed", () => {
      const { status, stderr } = run(["--tailscale", "myapp", "echo", "hello"], {
        env: { PATH: "/tmp/portless-no-ts-path" },
      });
      expect(status).toBe(1);
      expect(stderr).toContain("Tailscale");
    });

    it("fails with --funnel when tailscale is not installed", () => {
      const { status, stderr } = run(["--funnel", "myapp", "echo", "hello"], {
        env: { PATH: "/tmp/portless-no-ts-path" },
      });
      expect(status).toBe(1);
      expect(stderr).toContain("Tailscale");
    });

    it("accepts PORTLESS_TAILSCALE=1 env var", () => {
      const { status, stderr } = run(["myapp", "echo", "hello"], {
        env: { PORTLESS_TAILSCALE: "1", PATH: "/tmp/portless-no-ts-path" },
      });
      expect(status).toBe(1);
      expect(stderr).toContain("Tailscale");
    });

    it("accepts PORTLESS_TAILSCALE_SERVICE=1 env var", () => {
      const { status, stderr } = run(["myapp", "echo", "hello"], {
        env: { PORTLESS_TAILSCALE_SERVICE: "1", PATH: "/tmp/portless-no-ts-path" },
      });
      expect(status).toBe(1);
      expect(stderr).toContain("Tailscale");
    });

    it("accepts --tailscale after app name", () => {
      const { status, stderr } = run(["myapp", "--tailscale", "echo", "hello"], {
        env: { PATH: "/tmp/portless-no-ts-path" },
      });
      expect(status).toBe(1);
      expect(stderr).toContain("Tailscale");
    });

    it("accepts --tailscale-service and explicit service name after app name", () => {
      const { status, stderr } = run(
        ["myapp", "--tailscale-service", "--tailscale-service-name", "api", "echo", "hello"],
        {
          env: { PATH: "/tmp/portless-no-ts-path" },
        }
      );
      expect(status).toBe(1);
      expect(stderr).toContain("Tailscale");
    });

    it("accepts --tailscale in run subcommand", () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "portless-cli-ts-run-"));
      try {
        fs.writeFileSync(path.join(tmpDir, "package.json"), JSON.stringify({ name: "test-app" }));
        const { status, stderr } = run(["run", "--tailscale", "echo", "hello"], {
          cwd: tmpDir,
          env: { PATH: "/tmp/portless-no-ts-path" },
        });
        expect(status).toBe(1);
        expect(stderr).toContain("Tailscale");
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });

    it("accepts --tailscale-service in run subcommand", () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "portless-cli-ts-service-run-"));
      try {
        fs.writeFileSync(path.join(tmpDir, "package.json"), JSON.stringify({ name: "test-app" }));
        const { status, stderr } = run(["run", "--tailscale-service", "echo", "hello"], {
          cwd: tmpDir,
          env: { PATH: "/tmp/portless-no-ts-path" },
        });
        expect(status).toBe(1);
        expect(stderr).toContain("Tailscale");
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });

    it("rejects combining --tailscale-http with --funnel", () => {
      const { status, stderr } = run(["--tailscale-http", "--funnel", "myapp", "echo", "ok"]);
      expect(status).toBe(1);
      expect(stderr).toContain("--tailscale-http cannot be combined with --funnel");
    });

    it("rejects combining --tailscale-http with --tailscale-service", () => {
      const { status, stderr } = run([
        "--tailscale-http",
        "--tailscale-service",
        "myapp",
        "echo",
        "ok",
      ]);
      expect(status).toBe(1);
      expect(stderr).toContain("--tailscale-http cannot be combined with --tailscale-service");
    });

    it("accepts --tailscale-http in the run subcommand and checks Tailscale first", () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "portless-cli-ts-http-run-"));
      try {
        fs.writeFileSync(path.join(tmpDir, "package.json"), JSON.stringify({ name: "test-app" }));
        const { status, stderr } = run(["run", "--tailscale-http", "echo", "hello"], {
          cwd: tmpDir,
          env: { PATH: "/tmp/portless-no-ts-path" },
        });
        expect(status).toBe(1);
        expect(stderr).toContain("Tailscale CLI not found");
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });

    it("shows --tailscale-http and PORTLESS_TAILSCALE_HTTP in help", () => {
      const { status, stdout } = run(["--help"]);
      expect(status).toBe(0);
      expect(stdout).toContain("--tailscale-http");
      expect(stdout).toContain("PORTLESS_TAILSCALE_HTTP");
    });

    it("rejects combining --tailscale-service with --funnel", () => {
      const { status, stderr } = run(["--tailscale-service", "--funnel", "myapp", "echo", "ok"]);
      expect(status).toBe(1);
      expect(stderr).toContain("--tailscale-service cannot be combined with --funnel");
    });
  });

  describe("--ngrok flag", () => {
    it("shows --ngrok in help output", () => {
      const { status, stdout } = run(["--help"]);
      expect(status).toBe(0);
      expect(stdout).toContain("--ngrok");
      expect(stdout).toContain("PORTLESS_NGROK");
      expect(stdout).toContain("PORTLESS_NGROK_URL");
    });

    it("fails with actionable message when ngrok is not installed", () => {
      const { status, stderr } = run(["--ngrok", "myapp", "echo", "hello"], {
        env: { PATH: "/tmp/portless-no-ngrok-path" },
      });
      expect(status).toBe(1);
      expect(stderr).toContain("ngrok CLI not found");
    });

    it("accepts PORTLESS_NGROK=1 env var", () => {
      const { status, stderr } = run(["myapp", "echo", "hello"], {
        env: { PORTLESS_NGROK: "1", PATH: "/tmp/portless-no-ngrok-path" },
      });
      expect(status).toBe(1);
      expect(stderr).toContain("ngrok CLI not found");
    });

    it("accepts --ngrok after app name", () => {
      const { status, stderr } = run(["myapp", "--ngrok", "echo", "hello"], {
        env: { PATH: "/tmp/portless-no-ngrok-path" },
      });
      expect(status).toBe(1);
      expect(stderr).toContain("ngrok CLI not found");
    });

    it("accepts --ngrok in run subcommand", () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "portless-cli-ngrok-run-"));
      try {
        fs.writeFileSync(path.join(tmpDir, "package.json"), JSON.stringify({ name: "test-app" }));
        const { status, stderr } = run(["run", "--ngrok", "echo", "hello"], {
          cwd: tmpDir,
          env: { PATH: "/tmp/portless-no-ngrok-path" },
        });
        expect(status).toBe(1);
        expect(stderr).toContain("ngrok CLI not found");
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });
  });

  describe("--tunnel flag", () => {
    it("shows generic tunnel options in help output", () => {
      const { status, stdout } = run(["--help"]);
      expect(status).toBe(0);
      expect(stdout).toContain("--tunnel");
      expect(stdout).toContain("PORTLESS_TUNNEL");
      expect(stdout).toContain("PORTLESS_TUNNEL_URL");
    });

    it("fails with actionable message when cloudflared is not installed", () => {
      const { status, stderr } = run(["--tunnel", "cloudflare", "myapp", "echo", "hello"], {
        env: { PATH: "/tmp/portless-no-cloudflared-path" },
      });

      expect(status).toBe(1);
      expect(stderr).toContain("cloudflared CLI not found");
    });

    it("activates Cloudflare from PORTLESS_TUNNEL", () => {
      const { status, stderr } = run(["myapp", "echo", "hello"], {
        env: { PORTLESS_TUNNEL: "cloudflare", PATH: "/tmp/portless-no-cloudflared-path" },
      });

      expect(status).toBe(1);
      expect(stderr).toContain("cloudflared CLI not found");
    });

    it.each([
      ["--cloudflare", "myapp", "echo", "hello"],
      ["run", "--cloudflare", "echo", "hello"],
      ["myapp", "--cloudflare", "echo", "hello"],
    ])("accepts the Cloudflare alias: %j", (...args) => {
      const result = run(args, { env: { PATH: "/tmp/portless-no-cloudflared-path" } });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("cloudflared CLI not found");
    });
    it("accepts PORTLESS_CLOUDFLARE=1", () => {
      expect(
        run(["myapp", "echo", "hello"], {
          env: { PORTLESS_CLOUDFLARE: "1", PATH: "/tmp/portless-no-cloudflared-path" },
        }).stderr
      ).toContain("cloudflared CLI not found");
    });
    it("targets the HTTP app directly in default TLS mode without an HTTPS redirect loop", async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "portless-tls-tunnel-"));
      const proxyPort = await getFreePort();
      const appPort = await getFreePort();
      const argsPath = path.join(tmpDir, "tunnel-args.json");
      const resultPath = path.join(tmpDir, "origin-response.json");
      const env = {
        PORTLESS_STATE_DIR: tmpDir,
        PORTLESS_PORT: String(proxyPort),
        PORTLESS_TEST_TUNNEL_ARGS: argsPath,
        PATH: prependPath(tmpDir),
      };
      try {
        writeCloudflaredShim(tmpDir);
        const start = run(["proxy", "start", "--skip-trust"], { env });
        expect(start.status, start.stdout + start.stderr).toBe(0);
        expect(fs.existsSync(path.join(tmpDir, "proxy.tls"))).toBe(true);
        const script = path.join(tmpDir, "origin.cjs");
        fs.writeFileSync(
          script,
          `
const http = require("node:http");
const fs = require("node:fs");
const args = JSON.parse(fs.readFileSync(${JSON.stringify(argsPath)}, "utf8"));
const url = args[args.indexOf("--url") + 1];
const host = args[args.indexOf("--http-host-header") + 1];
const server = http.createServer((req, res) => { res.end("app:" + req.headers.host); });
server.listen(Number(process.env.PORT), "127.0.0.1", () => {
  http.get(url, { headers: { Host: host, "X-Forwarded-Proto": "https" } }, res => {
    let body = "";
    res.on("data", chunk => body += chunk);
    res.on("end", () => { fs.writeFileSync(${JSON.stringify(resultPath)}, JSON.stringify({ status: res.statusCode, location: res.headers.location, body })); server.close(); });
  }).on("error", () => process.exit(1));
});
`
        );
        const result = run(
          [
            "myapp",
            "--tunnel",
            "cloudflare",
            "--app-port",
            String(appPort),
            process.execPath,
            script,
          ],
          { env }
        );
        expect(result.status, result.stdout + result.stderr).toBe(0);
        expect(JSON.parse(fs.readFileSync(resultPath, "utf8"))).toMatchObject({
          status: 200,
          body: "app:myapp.localhost",
        });
        expect(fs.existsSync(path.join(tmpDir, "tunnel-aliases.json"))).toBe(false);
      } finally {
        run(["proxy", "stop"], { env });
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });

    it("warns that the legacy --ngrok flag exposes the whole app on a path-prefixed route", async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "portless-cli-ngrok-notice-"));
      const binDir = fs.mkdtempSync(path.join(os.tmpdir(), "portless-ngrok-bin-"));
      const server = http.createServer((_req, res) => {
        res.setHeader("X-Portless", "1");
        res.end("ok");
      });
      try {
        const proxyPort = await new Promise<number>((resolve) => {
          server.listen(0, "127.0.0.1", () => {
            const addr = server.address();
            if (addr && typeof addr !== "string") resolve(addr.port);
          });
        });
        fs.writeFileSync(path.join(tmpDir, "proxy.port"), proxyPort.toString(), { mode: 0o600 });
        writeNgrokShim(binDir);

        const { status, stdout, stderr } = run(
          [
            "run",
            "--name",
            "myapp",
            "--app-port",
            "4568",
            "--path",
            "/api",
            "--ngrok",
            process.execPath,
            "-e",
            "0",
          ],
          {
            env: {
              PATH: prependPath(binDir),
              PORTLESS_STATE_DIR: tmpDir,
              PORTLESS_HTTPS: "0",
            },
          }
        );

        expect({ status, stdout, stderr }).toMatchObject({ status: 0 });
        expect(stdout).toContain("ngrok -> https://abc.ngrok-free.app/api");
        expect(stdout).toContain("tunnel exposes the whole app");
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
        fs.rmSync(tmpDir, { recursive: true, force: true });
        fs.rmSync(binDir, { recursive: true, force: true });
      }
    });

    it("sets PORTLESS_TUNNEL_URL for managed tunnel child commands", async () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "portless-cli-managed-tunnel-"));
      const binDir = fs.mkdtempSync(path.join(os.tmpdir(), "portless-cloudflared-bin-"));
      const server = http.createServer((_req, res) => {
        res.setHeader("X-Portless", "1");
        res.end("ok");
      });
      try {
        const proxyPort = await new Promise<number>((resolve) => {
          server.listen(0, "127.0.0.1", () => {
            const addr = server.address();
            if (addr && typeof addr !== "string") {
              resolve(addr.port);
            }
          });
        });
        fs.writeFileSync(path.join(tmpDir, "proxy.port"), proxyPort.toString(), { mode: 0o600 });
        writeCloudflaredShim(binDir);

        const capturePath = path.join(tmpDir, "capture.json");
        const scriptPath = path.join(tmpDir, "capture-env.js");
        fs.writeFileSync(
          scriptPath,
          [
            'const fs = require("node:fs");',
            `fs.writeFileSync(${JSON.stringify(capturePath)}, JSON.stringify({`,
            "  PORTLESS_URL: process.env.PORTLESS_URL,",
            "  PORTLESS_TUNNEL_URL: process.env.PORTLESS_TUNNEL_URL,",
            "  PORTLESS_CLOUDFLARE_URL: process.env.PORTLESS_CLOUDFLARE_URL,",
            "  __VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS: process.env.__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS,",
            "}));",
          ].join("\n") + "\n"
        );

        const { status, stdout, stderr } = run(
          [
            "run",
            "--name",
            "myapp",
            "--app-port",
            "4567",
            "--path",
            "/api",
            "--tunnel",
            "cloudflare",
            process.execPath,
            scriptPath,
          ],
          {
            env: {
              PATH: prependPath(binDir),
              PORTLESS_TEST_TUNNEL_ARGS: path.join(tmpDir, "tunnel-args.json"),
              PORTLESS_STATE_DIR: tmpDir,
              PORTLESS_HTTPS: "0",
            },
          }
        );

        expect({ status, stdout, stderr }).toMatchObject({ status: 0 });
        expect(stdout).toContain("Cloudflare Tunnel -> https://abc.trycloudflare.com/api");
        expect(stdout).toContain("tunnel exposes the whole app");
        expect(JSON.parse(fs.readFileSync(path.join(tmpDir, "tunnel-args.json"), "utf-8"))).toEqual(
          expect.arrayContaining([
            "http://127.0.0.1:4567",
            "--http-host-header",
            expect.stringContaining("myapp.localhost"),
          ])
        );
        expect(fs.existsSync(path.join(tmpDir, "tunnel-aliases.json"))).toBe(false);
        expect(JSON.parse(fs.readFileSync(capturePath, "utf-8"))).toMatchObject({
          PORTLESS_URL: expect.stringMatching(
            new RegExp(`^http://(?:[^.]+\\.)?myapp\\.localhost:${proxyPort}/api$`)
          ),
          PORTLESS_TUNNEL_URL: "https://abc.trycloudflare.com",
          PORTLESS_CLOUDFLARE_URL: "https://abc.trycloudflare.com",
          __VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS: expect.stringContaining("abc.trycloudflare.com"),
        });
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
        fs.rmSync(tmpDir, { recursive: true, force: true });
        fs.rmSync(binDir, { recursive: true, force: true });
      }
    });
  });

  describe("Vite allowed hosts by installed Vite version", () => {
    it.each([
      ["7.3.7", "tunnel.trycloudflare.com", true],
      ["8.0.16", "tunnel.trycloudflare.com", true],
      ["8.1.0", ".test,tunnel.trycloudflare.com", false],
    ])("serializes for Vite %s", async (viteVersion, expected, expectNotice) => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "portless-cli-vite-hosts-"));
      const binDir = fs.mkdtempSync(path.join(os.tmpdir(), "portless-cloudflared-bin-"));
      const appDir = fs.mkdtempSync(path.join(os.tmpdir(), "portless-cli-vite-app-"));
      const server = http.createServer((_req, res) => {
        res.setHeader("X-Portless", "1");
        res.end("ok");
      });
      try {
        const proxyPort = await new Promise<number>((resolve) => {
          server.listen(0, "127.0.0.1", () => {
            const addr = server.address();
            if (addr && typeof addr !== "string") resolve(addr.port);
          });
        });
        fs.writeFileSync(path.join(tmpDir, "proxy.port"), proxyPort.toString(), { mode: 0o600 });
        fs.writeFileSync(path.join(tmpDir, "proxy.tlds"), "localhost\ntest\n", { mode: 0o600 });
        writeCloudflaredShim(binDir, "https://tunnel.trycloudflare.com");

        const viteDir = path.join(appDir, "node_modules", "vite");
        fs.mkdirSync(viteDir, { recursive: true });
        fs.writeFileSync(
          path.join(viteDir, "package.json"),
          JSON.stringify({ name: "vite", version: viteVersion })
        );

        const capturePath = path.join(tmpDir, "capture.json");
        const scriptPath = path.join(tmpDir, "capture-env.js");
        fs.writeFileSync(
          scriptPath,
          [
            'const fs = require("node:fs");',
            `fs.writeFileSync(${JSON.stringify(capturePath)}, JSON.stringify(process.env.__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS));`,
          ].join("\n") + "\n"
        );

        const { status, stdout, stderr } = run(
          [
            "run",
            "--name",
            "myapp",
            "--app-port",
            "4568",
            "--tunnel",
            "cloudflare",
            process.execPath,
            scriptPath,
          ],
          {
            cwd: appDir,
            env: {
              PATH: prependPath(binDir),
              PORTLESS_STATE_DIR: tmpDir,
              PORTLESS_HTTPS: "0",
            },
          }
        );

        expect({ status, stdout, stderr }).toMatchObject({ status: 0 });
        expect(JSON.parse(fs.readFileSync(capturePath, "utf-8"))).toBe(expected);
        expect(stdout.includes("reads one additional allowed host")).toBe(expectNotice);
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
        // On Windows the tunnel shim can still hold appDir as its working
        // directory for a moment after portless exits, so retry the removal.
        const rmOptions = { recursive: true, force: true, maxRetries: 20, retryDelay: 100 };
        fs.rmSync(tmpDir, rmOptions);
        fs.rmSync(binDir, rmOptions);
        fs.rmSync(appDir, rmOptions);
      }
    });
  });

  describe("--netbird flag", () => {
    it("shows --netbird and auth flags in help output", () => {
      const { status, stdout } = run(["--help"]);
      expect(status).toBe(0);
      expect(stdout).toContain("--netbird");
      expect(stdout).toContain("--netbird-password");
      expect(stdout).toContain("--netbird-pin");
      expect(stdout).toContain("--netbird-groups");
      expect(stdout).toContain("PORTLESS_NETBIRD");
      expect(stdout).toContain("PORTLESS_NETBIRD_URL");
    });

    it("fails with actionable message when netbird is not installed", () => {
      const { status, stderr } = run(["--netbird", "myapp", "echo", "hello"], {
        env: { PATH: "/tmp/portless-no-netbird-path" },
      });
      expect(status).toBe(1);
      expect(stderr).toContain("NetBird CLI not found");
    });

    it("accepts auth flags before app name and implies NetBird sharing", () => {
      const { status, stderr } = run(
        [
          "--netbird-password",
          "secret",
          "--netbird-pin",
          "123456",
          "--netbird-groups",
          "devops,Backend",
          "myapp",
          "echo",
          "hello",
        ],
        {
          env: { PATH: "/tmp/portless-no-netbird-path" },
        }
      );
      expect(status).toBe(1);
      expect(stderr).toContain("NetBird CLI not found");
    });

    it("accepts --netbird in run subcommand", () => {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "portless-cli-netbird-run-"));
      try {
        fs.writeFileSync(path.join(tmpDir, "package.json"), JSON.stringify({ name: "test-app" }));
        const { status, stderr } = run(["run", "--netbird", "echo", "hello"], {
          cwd: tmpDir,
          env: { PATH: "/tmp/portless-no-netbird-path" },
        });
        expect(status).toBe(1);
        expect(stderr).toContain("NetBird CLI not found");
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    });
  });

  describe("multi-app worktree routing (issue #269)", () => {
    // Skipped on Windows: multi-app mode spawns the package manager
    // (`npm run dev`), and spawnChildProcess does not use a shell, so
    // spawn("npm") fails with ENOENT on Windows (npm is npm.cmd there). That is
    // a separate limitation of the multi-app spawn path, not the worktree-prefix
    // logic under test here, which is platform-agnostic and covered
    // cross-platform by the detectWorktreePrefix unit tests. Runs on macOS/Linux.
    it.skipIf(process.platform === "win32")(
      "splits one worktree hostname across per-app path prefixes",
      async () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), "portless-multi-wt-"));
        const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "portless-multi-state-"));
        const proxyPort = await getFreePort();
        const capFile = (name: string) => path.join(stateDir, `url-${name}.txt`);
        const readCap = (name: string) => {
          try {
            return fs.readFileSync(capFile(name), "utf-8");
          } catch {
            return "";
          }
        };
        let cli: ReturnType<typeof spawn> | undefined;

        try {
          fs.writeFileSync(
            path.join(root, "package.json"),
            JSON.stringify({
              name: "myrepo",
              private: true,
              packageManager: "npm@10.0.0",
              workspaces: ["packages/*"],
            })
          );
          fs.writeFileSync(
            path.join(root, "portless.json"),
            JSON.stringify({
              turbo: false,
              apps: {
                "packages/web": { name: "shared", path: "/" },
                "packages/api": { name: "shared", path: "/api" },
              },
            })
          );

          // Fake a git worktree on branch feature-x via the filesystem fallback
          // (a .git file pointing at a gitdir whose HEAD is the branch ref).
          const gitdir = path.join(root, "fake-bare.git", "worktrees", "wt");
          fs.mkdirSync(gitdir, { recursive: true });
          fs.writeFileSync(path.join(gitdir, "HEAD"), "ref: refs/heads/feature-x\n");
          fs.writeFileSync(path.join(root, ".git"), `gitdir: ${gitdir}\n`);

          // Each app's dev command records the URL portless assigned it via
          // PORTLESS_URL, then exits. Reading the captured URL (not routes.json)
          // is robust: a route is removed when its app exits, but the file stays.
          for (const name of ["web", "api"]) {
            const dir = path.join(root, "packages", name);
            fs.mkdirSync(dir, { recursive: true });
            fs.writeFileSync(
              path.join(dir, "capture.cjs"),
              `require("node:fs").writeFileSync(${JSON.stringify(capFile(name))}, process.env.PORTLESS_URL || "");\n`
            );
            fs.writeFileSync(
              path.join(dir, "package.json"),
              JSON.stringify({
                name,
                version: "0.0.0",
                scripts: { dev: "node capture.cjs" },
                portless: { proxy: true },
              })
            );
          }

          // Strip parent-only npm/pnpm vars so the spawned `npm run dev` is real
          // npm, not the vitest runner's pnpm (npm_execpath).
          const childEnv: Record<string, string | undefined> = { ...process.env };
          for (const key of Object.keys(childEnv)) {
            if (key.startsWith("npm_") || key.startsWith("PNPM_")) delete childEnv[key];
            if (key.startsWith("PORTLESS")) delete childEnv[key];
          }
          childEnv.PORTLESS_STATE_DIR = stateDir;
          childEnv.PORTLESS_PORT = proxyPort.toString();
          childEnv.PORTLESS_HTTPS = "0";
          childEnv.NO_COLOR = "1";

          let output = "";
          cli = spawn(process.execPath, [CLI_PATH], {
            cwd: root,
            env: childEnv,
            stdio: ["ignore", "pipe", "pipe"],
          });
          cli.stdout?.on("data", (chunk) => (output += chunk.toString()));
          cli.stderr?.on("data", (chunk) => (output += chunk.toString()));

          // Poll generously: on slow CI, proxy boot plus two sequential
          // `npm run dev` spawns can take a while.
          for (let i = 0; i < 60; i++) {
            if (readCap("web") && readCap("api")) break;
            await new Promise((resolve) => setTimeout(resolve, 500));
          }

          const webUrl = readCap("web");
          const apiUrl = readCap("api");
          if (!webUrl || !apiUrl) {
            throw new Error(
              `capture incomplete (web=${JSON.stringify(webUrl)}, api=${JSON.stringify(apiUrl)}). CLI output:\n${output}`
            );
          }
          expect(webUrl).toBe(`http://feature-x.shared.localhost:${proxyPort}`);
          expect(apiUrl).toBe(`http://feature-x.shared.localhost:${proxyPort}/api`);
        } finally {
          if (cli) await stopChild(cli);
          run(["proxy", "stop"], {
            env: { PORTLESS_STATE_DIR: stateDir, PORTLESS_HTTPS: "0" },
          });
          fs.rmSync(root, { recursive: true, force: true });
          fs.rmSync(stateDir, { recursive: true, force: true });
        }
      },
      60_000
    );

    it.skipIf(process.platform === "win32")(
      "applies PORTLESS_PATH over every per-app configured path",
      async () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), "portless-multi-path-env-"));
        const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "portless-multi-path-state-"));
        const proxyPort = await getFreePort();
        const capFile = (name: string) => path.join(stateDir, `url-${name}.txt`);
        const readCap = (name: string) => {
          try {
            return fs.readFileSync(capFile(name), "utf-8");
          } catch {
            return "";
          }
        };
        let cli: ReturnType<typeof spawn> | undefined;

        try {
          fs.writeFileSync(
            path.join(root, "package.json"),
            JSON.stringify({
              name: "myrepo",
              private: true,
              packageManager: "npm@10.0.0",
              workspaces: ["packages/*"],
            })
          );
          fs.writeFileSync(
            path.join(root, "portless.json"),
            JSON.stringify({
              turbo: false,
              apps: {
                "packages/web": { name: "web", path: "/web-config" },
                "packages/api": { name: "api", path: "/api-config" },
              },
            })
          );

          for (const name of ["web", "api"]) {
            const dir = path.join(root, "packages", name);
            fs.mkdirSync(dir, { recursive: true });
            fs.writeFileSync(
              path.join(dir, "capture.cjs"),
              `require("node:fs").writeFileSync(${JSON.stringify(capFile(name))}, process.env.PORTLESS_URL || "");\n`
            );
            fs.writeFileSync(
              path.join(dir, "package.json"),
              JSON.stringify({
                name,
                version: "0.0.0",
                scripts: { dev: "node capture.cjs" },
                portless: { proxy: true },
              })
            );
          }

          const childEnv: Record<string, string | undefined> = { ...process.env };
          for (const key of Object.keys(childEnv)) {
            if (key.startsWith("npm_") || key.startsWith("PNPM_")) delete childEnv[key];
            if (key.startsWith("PORTLESS")) delete childEnv[key];
          }
          childEnv.PORTLESS_STATE_DIR = stateDir;
          childEnv.PORTLESS_PORT = proxyPort.toString();
          childEnv.PORTLESS_HTTPS = "0";
          childEnv.PORTLESS_PATH = "/global";
          childEnv.NO_COLOR = "1";

          let output = "";
          cli = spawn(process.execPath, [CLI_PATH], {
            cwd: root,
            env: childEnv,
            stdio: ["ignore", "pipe", "pipe"],
          });
          cli.stdout?.on("data", (chunk) => (output += chunk.toString()));
          cli.stderr?.on("data", (chunk) => (output += chunk.toString()));

          for (let i = 0; i < 60; i++) {
            if (readCap("web") && readCap("api")) break;
            await new Promise((resolve) => setTimeout(resolve, 500));
          }

          const webUrl = readCap("web");
          const apiUrl = readCap("api");
          if (!webUrl || !apiUrl) {
            throw new Error(
              `capture incomplete (web=${JSON.stringify(webUrl)}, api=${JSON.stringify(apiUrl)}). CLI output:\n${output}`
            );
          }
          expect(webUrl).toBe(`http://web.localhost:${proxyPort}/global`);
          expect(apiUrl).toBe(`http://api.localhost:${proxyPort}/global`);
        } finally {
          if (cli) await stopChild(cli);
          run(["proxy", "stop"], {
            env: { PORTLESS_STATE_DIR: stateDir, PORTLESS_HTTPS: "0" },
          });
          fs.rmSync(root, { recursive: true, force: true });
          fs.rmSync(stateDir, { recursive: true, force: true });
        }
      },
      60_000
    );
  });
});

describe("worktree prefix surface", { timeout: 30_000 }, () => {
  let tmpDir: string;
  let stateDir: string;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "portless-cli-wtprefix-"));
    stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "portless-cli-wtprefix-state-"));
    writeJson(path.join(tmpDir, "package.json"), {
      name: "test-app",
      packageManager: "bun@1.3.14",
      scripts: { dev: nodePrintScript("ready") },
    });
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    fs.rmSync(stateDir, { recursive: true, force: true });
  });

  /** Run the CLI against an isolated proxy on a free port, then stop that proxy. */
  async function runIsolated(
    args: string[],
    options: { cwd?: string; env?: Record<string, string | undefined> } = {}
  ) {
    const proxyPort = await getFreePort();
    const env = {
      PORTLESS_STATE_DIR: stateDir,
      PORTLESS_PORT: String(proxyPort),
      PORTLESS_HTTPS: "0",
      ...options.env,
    };
    try {
      const result = run(args, { cwd: options.cwd ?? tmpDir, env });
      return { ...result, proxyPort };
    } finally {
      run(["proxy", "stop"], { env: { PORTLESS_STATE_DIR: stateDir, PORTLESS_HTTPS: "0" } });
    }
  }

  function addLinkedWorktree(branch: string): string {
    const repoDir = path.join(tmpDir, "repo");
    const worktreeDir = path.join(tmpDir, "linked");
    fs.mkdirSync(repoDir, { recursive: true });
    writeJson(path.join(repoDir, "package.json"), {
      name: "test-app",
      packageManager: "bun@1.3.14",
      scripts: { dev: nodePrintScript("ready") },
    });
    runGit(repoDir, ["init"]);
    runGit(repoDir, ["config", "user.name", "Portless Test"]);
    runGit(repoDir, ["config", "user.email", "portless-test@example.com"]);
    runGit(repoDir, ["branch", "-M", "main"]);
    runGit(repoDir, ["add", "."]);
    runGit(repoDir, ["commit", "-m", "init"]);
    runGit(repoDir, ["worktree", "add", "-b", branch, worktreeDir]);
    return worktreeDir;
  }

  describe("help text", () => {
    it("documents both flags and the environment variable", () => {
      for (const args of [
        ["--help"],
        ["run", "--help"],
        ["get", "--help"],
        ["bg", "start", "--help"],
      ]) {
        const { stdout } = run(args);
        expect(stdout, args.join(" ")).toContain("--worktree-prefix");
        expect(stdout, args.join(" ")).toContain("--no-worktree");
      }
      expect(run(["--help"]).stdout).toContain("PORTLESS_WORKTREE_PREFIX");
      expect(run(["--help"]).stdout).toContain("worktreeBranch");
    });

    it("lists both flags in every completion script for run and get", () => {
      for (const shell of ["bash", "zsh", "fish"]) {
        const { stdout } = run(["completion", shell]);
        expect(stdout, shell).toContain("worktree-prefix");
        expect(stdout, shell).toContain("no-worktree");
      }
    });
  });

  describe("errors", () => {
    it.each([
      ["run", ["run", "--worktree-prefix", "", "echo", "hi"]],
      ["get", ["get", "web", "--worktree-prefix", ""]],
      ["bare mode", ["--worktree-prefix", ""]],
    ])("rejects an empty --worktree-prefix on %s and points to --no-worktree", (_name, args) => {
      const { status, stderr } = run(args, { env: { PORTLESS_STATE_DIR: stateDir } });
      expect(status).toBe(1);
      expect(stderr).toContain("non-empty");
      expect(stderr).toContain("--no-worktree");
    });

    it("rejects --no-worktree combined with --worktree-prefix on run and get", () => {
      for (const args of [
        ["run", "--no-worktree", "--worktree-prefix", "qa", "echo", "hi"],
        ["get", "web", "--no-worktree", "--worktree-prefix", "qa"],
      ]) {
        const { status, stderr } = run(args, { env: { PORTLESS_STATE_DIR: stateDir } });
        expect(status, args.join(" ")).toBe(1);
        expect(stderr).toContain("--no-worktree cannot be combined with --worktree-prefix");
      }
    });

    it("rejects a value that sanitizes to nothing, from the flag and the environment", () => {
      const fromFlag = run(["run", "--worktree-prefix", "///", "echo", "hi"], {
        env: { PORTLESS_STATE_DIR: stateDir },
      });
      expect(fromFlag.status).toBe(1);
      expect(fromFlag.stderr).toContain("no usable hostname characters");

      const fromEnv = run(["get", "web"], {
        env: { PORTLESS_STATE_DIR: stateDir, PORTLESS_WORKTREE_PREFIX: "///" },
      });
      expect(fromEnv.status).toBe(1);
      expect(fromEnv.stderr).toContain("PORTLESS_WORKTREE_PREFIX");
    });

    it("requires a value for --worktree-prefix", () => {
      const { status, stderr } = run(["run", "--worktree-prefix"], {
        env: { PORTLESS_STATE_DIR: stateDir },
      });
      expect(status).toBe(1);
      expect(stderr).toContain("--worktree-prefix requires a value");
    });

    it("does not accept the upstream --prefix spelling", () => {
      const { status, stderr } = run(["run", "--prefix", "qa", "echo", "hi"], {
        env: { PORTLESS_STATE_DIR: stateDir },
      });
      expect(status).toBe(1);
      expect(stderr).toContain('Unknown flag "--prefix"');
    });

    it("rejects the worktree flags before a named app", () => {
      const { status, stderr } = run(["--no-worktree", "myapp", "echo", "hi"], {
        env: { PORTLESS_STATE_DIR: stateDir },
      });
      expect(status).toBe(1);
      expect(stderr).toContain("apply to run, get, and bare mode");
    });

    it("rejects an invalid worktreeBranch config value", () => {
      writeJson(path.join(tmpDir, "portless.json"), { worktreeBranch: "everything" });
      const { status, stderr } = run(["run", "echo", "hi"], {
        cwd: tmpDir,
        env: { PORTLESS_STATE_DIR: stateDir },
      });
      expect(status).toBe(1);
      expect(stderr).toContain('"last-segment", "full"');
    });
  });

  describe("get", () => {
    const getEnv = (extra: Record<string, string | undefined> = {}) => ({
      PORTLESS_STATE_DIR: stateDir,
      ...extra,
    });

    beforeEach(() => {
      fs.writeFileSync(path.join(stateDir, "proxy.port"), "1355", { mode: 0o600 });
    });

    it("applies --worktree-prefix outside a git checkout", () => {
      const { status, stdout } = run(["get", "backend", "--worktree-prefix", "qa"], {
        cwd: tmpDir,
        env: getEnv(),
      });
      expect(status).toBe(0);
      expect(stdout.trim()).toBe("http://qa.backend.localhost:1355");
    });

    it("reads PORTLESS_WORKTREE_PREFIX, lets the flag win, and honors an empty value", () => {
      const fromEnv = run(["get", "backend"], {
        cwd: tmpDir,
        env: getEnv({ PORTLESS_WORKTREE_PREFIX: "staging" }),
      });
      expect(fromEnv.stdout.trim()).toBe("http://staging.backend.localhost:1355");

      const flagWins = run(["get", "backend", "--worktree-prefix", "qa"], {
        cwd: tmpDir,
        env: getEnv({ PORTLESS_WORKTREE_PREFIX: "staging" }),
      });
      expect(flagWins.stdout.trim()).toBe("http://qa.backend.localhost:1355");

      const optOutWins = run(["get", "backend", "--no-worktree"], {
        cwd: tmpDir,
        env: getEnv({ PORTLESS_WORKTREE_PREFIX: "staging" }),
      });
      expect(optOutWins.stdout.trim()).toBe("http://backend.localhost:1355");

      const emptyEnv = run(["get", "backend"], {
        cwd: tmpDir,
        env: getEnv({ PORTLESS_WORKTREE_PREFIX: "" }),
      });
      expect(emptyEnv.stdout.trim()).toBe("http://backend.localhost:1355");
    });

    it("reports the prefixed hostname in --json", () => {
      const { stdout } = run(["get", "backend", "--worktree-prefix", "qa", "--json"], {
        cwd: tmpDir,
        env: getEnv(),
      });
      expect(JSON.parse(stdout)).toMatchObject({
        name: "backend",
        hostname: "qa.backend.localhost",
      });
    });

    it.skipIf(!GIT_AVAILABLE)("matches the whole-branch derivation used by run", () => {
      const worktreeDir = addLinkedWorktree("team-a/login");
      const last = run(["get", "backend"], { cwd: worktreeDir, env: getEnv() });
      expect(last.stdout.trim()).toBe("http://login.backend.localhost:1355");

      writeJson(path.join(worktreeDir, "portless.json"), { worktreeBranch: "full" });
      const full = run(["get", "backend"], { cwd: worktreeDir, env: getEnv() });
      expect(full.stdout.trim()).toBe("http://team-a-login.backend.localhost:1355");

      const skipped = run(["get", "backend", "--no-worktree"], { cwd: worktreeDir, env: getEnv() });
      expect(skipped.stdout.trim()).toBe("http://backend.localhost:1355");
    });
  });

  describe("run and bare mode", () => {
    it("applies --worktree-prefix to run outside a worktree and names its source", async () => {
      const { status, stdout, proxyPort } = await runIsolated(["run", "--worktree-prefix", "qa"]);
      expect(status).toBe(0);
      expect(stdout).toContain(`http://qa.test-app.localhost:${proxyPort}`);
      expect(stdout).toContain('Prefix "qa" (from --worktree-prefix)');
    });

    it("applies a leading --worktree-prefix to bare mode", async () => {
      const { status, stdout, proxyPort } = await runIsolated(["--worktree-prefix", "qa"]);
      expect(status).toBe(0);
      expect(stdout).toContain(`http://qa.test-app.localhost:${proxyPort}`);
    });

    it("applies a leading --worktree-prefix to run", async () => {
      const { status, stdout, proxyPort } = await runIsolated(["--worktree-prefix", "qa", "run"]);
      expect(status).toBe(0);
      expect(stdout).toContain(`http://qa.test-app.localhost:${proxyPort}`);
    });

    it("reads PORTLESS_WORKTREE_PREFIX and lets the flag and the opt-out override it", async () => {
      const env = { PORTLESS_WORKTREE_PREFIX: "staging" };
      const fromEnv = await runIsolated([], { env });
      expect(fromEnv.stdout).toContain(`http://staging.test-app.localhost:${fromEnv.proxyPort}`);
      expect(fromEnv.stdout).toContain("from PORTLESS_WORKTREE_PREFIX");

      const flagWins = await runIsolated(["run", "--worktree-prefix", "qa"], { env });
      expect(flagWins.stdout).toContain(`http://qa.test-app.localhost:${flagWins.proxyPort}`);

      const optOut = await runIsolated(["run", "--no-worktree"], { env });
      expect(optOut.stdout).toContain(`http://test-app.localhost:${optOut.proxyPort}`);
      expect(optOut.stdout).not.toContain("Prefix");
    });

    it("keeps a hyphenated explicit prefix collision-safe in flat mode", async () => {
      writeJson(path.join(tmpDir, "portless.json"), { worktreeFlat: true });
      const { stdout } = await runIsolated(["run", "--worktree-prefix", "qa-1"]);
      expect(stdout).toMatch(/http:\/\/qa-1-test-app-[a-f0-9]{6}\.localhost:\d+/);
    });

    it.skipIf(!GIT_AVAILABLE)(
      "derives the whole branch for worktreeBranch full and lets flags override it",
      async () => {
        const worktreeDir = addLinkedWorktree("team-a/login");

        const last = await runIsolated([], { cwd: worktreeDir });
        expect(last.stdout).toContain(`http://login.test-app.localhost:${last.proxyPort}`);

        writeJson(path.join(worktreeDir, "portless.json"), { worktreeBranch: "full" });
        const full = await runIsolated([], { cwd: worktreeDir });
        expect(full.stdout).toContain(`http://team-a-login.test-app.localhost:${full.proxyPort}`);
        expect(full.stdout).toContain("git branch (full name)");

        const prefixed = await runIsolated(["run", "--worktree-prefix", "qa"], {
          cwd: worktreeDir,
        });
        expect(prefixed.stdout).toContain(`http://qa.test-app.localhost:${prefixed.proxyPort}`);

        const off = await runIsolated(["--no-worktree"], { cwd: worktreeDir });
        expect(off.stdout).toContain(`http://test-app.localhost:${off.proxyPort}`);

        const emptyEnv = await runIsolated([], {
          cwd: worktreeDir,
          env: { PORTLESS_WORKTREE_PREFIX: "" },
        });
        expect(emptyEnv.stdout).toContain(`http://test-app.localhost:${emptyEnv.proxyPort}`);
      },
      60_000
    );
  });

  describe("multi-app peer URLs", () => {
    // Skipped on Windows for the same reason as multi-app worktree routing:
    // spawnChildProcess runs `npm run dev` without a shell, which fails on
    // npm.cmd. The peer URL map itself is platform-agnostic and unit-tested in
    // auto.test.ts.
    it.skipIf(process.platform === "win32")(
      "gives every app its peers' URLs, named from the base name, with paths on a shared host",
      async () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), "portless-multi-peer-"));
        const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "portless-peer-state-"));
        const proxyPort = await getFreePort();
        const apps = ["web", "api", "admin"];
        const capFile = (name: string) => path.join(stateDir, `peers-${name}.json`);
        const readCap = (name: string) => {
          try {
            return fs.readFileSync(capFile(name), "utf-8");
          } catch {
            return "";
          }
        };
        let cli: ReturnType<typeof spawn> | undefined;

        try {
          fs.writeFileSync(
            path.join(root, "package.json"),
            JSON.stringify({
              name: "myrepo",
              private: true,
              packageManager: "npm@10.0.0",
              workspaces: ["packages/*"],
            })
          );
          // web and api share one hostname at different paths; admin stands alone.
          fs.writeFileSync(
            path.join(root, "portless.json"),
            JSON.stringify({
              turbo: false,
              apps: {
                "packages/web": { name: "site.myrepo", path: "/" },
                "packages/api": { name: "site.myrepo", path: "/api" },
                "packages/admin": { name: "admin.myrepo" },
              },
            })
          );

          // Fake a linked worktree on branch feature-x, so hostnames carry a
          // prefix that the variable names must not inherit.
          const gitdir = path.join(root, "fake-bare.git", "worktrees", "wt");
          fs.mkdirSync(gitdir, { recursive: true });
          fs.writeFileSync(path.join(gitdir, "HEAD"), "ref: refs/heads/feature-x\n");
          fs.writeFileSync(path.join(root, ".git"), `gitdir: ${gitdir}\n`);

          for (const name of apps) {
            const dir = path.join(root, "packages", name);
            fs.mkdirSync(dir, { recursive: true });
            fs.writeFileSync(
              path.join(dir, "capture.cjs"),
              `const env = process.env;\n` +
                `const peers = Object.fromEntries(Object.entries(env).filter(([k]) => k.startsWith("PORTLESS_URL")));\n` +
                `require("node:fs").writeFileSync(${JSON.stringify(capFile(name))}, JSON.stringify(peers));\n`
            );
            fs.writeFileSync(
              path.join(dir, "package.json"),
              JSON.stringify({
                name,
                version: "0.0.0",
                scripts: { dev: "node capture.cjs" },
                portless: { proxy: true },
              })
            );
          }

          const childEnv: Record<string, string | undefined> = { ...process.env };
          for (const key of Object.keys(childEnv)) {
            if (key.startsWith("npm_") || key.startsWith("PNPM_")) delete childEnv[key];
            if (key.startsWith("PORTLESS")) delete childEnv[key];
          }
          childEnv.PORTLESS_STATE_DIR = stateDir;
          childEnv.PORTLESS_PORT = proxyPort.toString();
          childEnv.PORTLESS_HTTPS = "0";
          childEnv.PORTLESS_SYNC_HOSTS = "0";
          childEnv.NO_COLOR = "1";

          let output = "";
          cli = spawn(process.execPath, [CLI_PATH], {
            cwd: root,
            env: childEnv,
            stdio: ["ignore", "pipe", "pipe"],
          });
          cli.stdout?.on("data", (chunk) => (output += chunk.toString()));
          cli.stderr?.on("data", (chunk) => (output += chunk.toString()));

          for (let i = 0; i < 60; i++) {
            if (apps.every((name) => readCap(name))) break;
            await new Promise((resolve) => setTimeout(resolve, 500));
          }
          const raw = Object.fromEntries(apps.map((name) => [name, readCap(name)]));
          if (apps.some((name) => !raw[name])) {
            throw new Error(`capture incomplete (${JSON.stringify(raw)}). CLI output:\n${output}`);
          }

          const host = `feature-x.site.myrepo.localhost:${proxyPort}`;
          const expected = {
            PORTLESS_URL: "",
            PORTLESS_URL_SITE_MYREPO: `http://${host}`,
            PORTLESS_URL_SITE_MYREPO_API: `http://${host}/api`,
            PORTLESS_URL_ADMIN_MYREPO: `http://feature-x.admin.myrepo.localhost:${proxyPort}`,
          };
          const own: Record<string, string> = {
            web: expected.PORTLESS_URL_SITE_MYREPO,
            api: expected.PORTLESS_URL_SITE_MYREPO_API,
            admin: expected.PORTLESS_URL_ADMIN_MYREPO,
          };
          for (const name of apps) {
            const seen = JSON.parse(raw[name]!) as Record<string, string>;
            // The same map reaches every app, its own entry included.
            expect(seen).toEqual({ ...expected, PORTLESS_URL: own[name] });
          }
        } finally {
          if (cli) await stopChild(cli);
          run(["proxy", "stop"], {
            env: { PORTLESS_STATE_DIR: stateDir, PORTLESS_HTTPS: "0" },
          });
          fs.rmSync(root, { recursive: true, force: true });
          fs.rmSync(stateDir, { recursive: true, force: true });
        }
      },
      60_000
    );
  });

  describe("multi-app turbo mode state dir", () => {
    // Same Windows skip as the other multi-app runs: the root script is
    // started with `npm run dev`, which has no shell on Windows.
    it.skipIf(process.platform === "win32")(
      "keeps the loader and manifest in PORTLESS_STATE_DIR and delivers per-app env through them",
      async () => {
        const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "portless-turbo-")));
        const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "portless-turbo-state-"));
        // Second guard: a stubbed HOME makes the default state dir a temp path,
        // so a leak shows up here instead of in the real ~/.portless.
        const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), "portless-turbo-home-"));
        const proxyPort = await getFreePort();
        const capFile = path.join(root, "capture.json");
        const apps = ["web", "api"];
        let cli: ReturnType<typeof spawn> | undefined;

        try {
          writeJson(path.join(root, "package.json"), {
            name: "myrepo",
            private: true,
            packageManager: "npm@10.0.0",
            workspaces: ["packages/*"],
            scripts: { dev: "node simulate-turbo.cjs" },
          });
          // hasTurboConfig only checks that the file is readable.
          writeJson(path.join(root, "turbo.json"), { tasks: { dev: {} } });
          writeJson(path.join(root, "portless.json"), {
            apps: {
              "packages/web": { name: "site.myrepo", path: "/" },
              "packages/api": { name: "site.myrepo", path: "/api" },
            },
          });

          for (const name of apps) {
            writeJson(path.join(root, "packages", name, "package.json"), {
              name,
              version: "0.0.0",
              scripts: { dev: "node -e 0" },
              portless: { proxy: true },
            });
          }

          // Stands in for turbo: the root script runs while the CLI holds the
          // manifest, then starts one node process per package with the
          // NODE_OPTIONS portless built. The --require loader must fill in each
          // package's env from the manifest.
          fs.writeFileSync(
            path.join(root, "simulate-turbo.cjs"),
            `const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const state = process.env.PORTLESS_STATE_DIR;
const seen = {
  nodeOptions: process.env.NODE_OPTIONS,
  manifestInState: fs.existsSync(path.join(state, "dev-manifest.json")),
  loaderInState: fs.readdirSync(state).find(name=>name.startsWith("turbo-env-") && name.endsWith(".cjs")),
  apps: {},
};
const probe =
  "process.stdout.write(JSON.stringify(Object.fromEntries(Object.entries(process.env)" +
  ".filter(([k]) => k === 'PORT' || k === 'HOST' || k.startsWith('PORTLESS_URL')))))";
for (const name of ${JSON.stringify(apps)}) {
  const result = spawnSync(process.execPath, ["-e", probe], {
    cwd: path.join(__dirname, "packages", name),
    encoding: "utf-8",
  });
  seen.apps[name] = JSON.parse(result.stdout);
}
fs.writeFileSync(${JSON.stringify(capFile)}, JSON.stringify(seen));
`
          );

          const childEnv: Record<string, string | undefined> = { ...process.env };
          for (const key of Object.keys(childEnv)) {
            if (key.startsWith("npm_") || key.startsWith("PNPM_")) delete childEnv[key];
            if (key.startsWith("PORTLESS")) delete childEnv[key];
          }
          childEnv.HOME = fakeHome;
          childEnv.USERPROFILE = fakeHome;
          childEnv.PORTLESS_STATE_DIR = stateDir;
          childEnv.PORTLESS_PORT = proxyPort.toString();
          childEnv.PORTLESS_HTTPS = "0";
          childEnv.PORTLESS_SYNC_HOSTS = "0";
          childEnv.NO_COLOR = "1";

          let output = "";
          cli = spawn(process.execPath, [CLI_PATH], {
            cwd: root,
            env: childEnv,
            stdio: ["ignore", "pipe", "pipe"],
          });
          cli.stdout?.on("data", (chunk) => (output += chunk.toString()));
          cli.stderr?.on("data", (chunk) => (output += chunk.toString()));
          const exitCode = await new Promise<number | null>((resolve, reject) => {
            const timer = setTimeout(
              () => reject(new Error(`CLI did not exit. Output:\n${output}`)),
              45_000
            );
            cli!.once("exit", (code) => {
              clearTimeout(timer);
              resolve(code);
            });
          });
          expect(exitCode, output).toBe(0);

          const seen = JSON.parse(fs.readFileSync(capFile, "utf-8")) as {
            nodeOptions: string;
            manifestInState: boolean;
            loaderInState: string;
            apps: Record<string, Record<string, string>>;
          };
          const loader = path.join(stateDir, seen.loaderInState);

          // Written to the isolated state dir while the run is live ...
          expect(seen.manifestInState).toBe(false);
          expect(seen.loaderInState).toMatch(/^turbo-env-.+\.cjs$/);
          expect(seen.nodeOptions).toBe(`--require ${loader}`);
          // ... and the loader reads the manifest from there, so each package
          // gets its own env, peer URL variables included.
          const host = `site.myrepo.localhost:${proxyPort}`;
          expect(seen.apps.web).toEqual({
            HOST: "127.0.0.1",
            PORT: expect.stringMatching(/^\d+$/),
            PORTLESS_URL: `http://${host}`,
            PORTLESS_URL_SITE_MYREPO: `http://${host}`,
            PORTLESS_URL_SITE_MYREPO_API: `http://${host}/api`,
          });
          expect(seen.apps.api).toEqual({
            HOST: "127.0.0.1",
            PORT: expect.stringMatching(/^\d+$/),
            PORTLESS_URL: `http://${host}/api`,
            PORTLESS_URL_SITE_MYREPO: `http://${host}`,
            PORTLESS_URL_SITE_MYREPO_API: `http://${host}/api`,
          });
          expect(seen.apps.web.PORT).not.toBe(seen.apps.api.PORT);

          // Cleanup removes the run’s private loader.
          expect(fs.existsSync(path.join(stateDir, "dev-manifest.json"))).toBe(false);
          expect(fs.existsSync(loader)).toBe(false);
          // Nothing reached the default state dir.
          expect(fs.existsSync(path.join(fakeHome, ".portless"))).toBe(false);
        } finally {
          if (cli) await stopChild(cli);
          run(["proxy", "stop"], {
            env: {
              HOME: fakeHome,
              USERPROFILE: fakeHome,
              PORTLESS_STATE_DIR: stateDir,
              PORTLESS_HTTPS: "0",
            },
          });
          fs.rmSync(root, { recursive: true, force: true });
          fs.rmSync(stateDir, { recursive: true, force: true });
          fs.rmSync(fakeHome, { recursive: true, force: true });
        }
      },
      90_000
    );
  });

  describe("multi-app mode", () => {
    async function runMulti(
      configExtra: Record<string, unknown>,
      apps: Record<string, Record<string, unknown>>,
      branch: string,
      cliArgs: string[],
      checkNotice?: (output: string) => void
    ): Promise<Record<string, string>> {
      const root = tmpDir;
      const proxyPort = await getFreePort();
      const capFile = (name: string) => path.join(stateDir, `url-${name}.txt`);
      const readCap = (name: string) => {
        try {
          return fs.readFileSync(capFile(name), "utf-8");
        } catch {
          return "";
        }
      };
      let cli: ReturnType<typeof spawn> | undefined;
      try {
        writeJson(path.join(root, "package.json"), {
          name: "myrepo",
          private: true,
          packageManager: "npm@10.0.0",
          workspaces: ["packages/*"],
        });
        writeJson(path.join(root, "portless.json"), { turbo: false, ...configExtra, apps });

        const gitdir = path.join(root, "fake-bare.git", "worktrees", "wt");
        fs.mkdirSync(gitdir, { recursive: true });
        fs.writeFileSync(path.join(gitdir, "HEAD"), `ref: refs/heads/${branch}\n`);
        fs.writeFileSync(path.join(root, ".git"), `gitdir: ${gitdir}\n`);

        for (const key of Object.keys(apps)) {
          const name = path.basename(key);
          const dir = path.join(root, key);
          fs.mkdirSync(dir, { recursive: true });
          fs.writeFileSync(
            path.join(dir, "capture.cjs"),
            `require("node:fs").writeFileSync(${JSON.stringify(capFile(name))}, process.env.PORTLESS_URL || "");\n`
          );
          writeJson(path.join(dir, "package.json"), {
            name,
            version: "0.0.0",
            scripts: { dev: "node capture.cjs" },
            portless: { proxy: true },
          });
        }

        const childEnv: Record<string, string | undefined> = { ...process.env };
        for (const key of Object.keys(childEnv)) {
          if (key.startsWith("npm_") || key.startsWith("PNPM_")) delete childEnv[key];
          if (key.startsWith("PORTLESS")) delete childEnv[key];
        }
        childEnv.PORTLESS_STATE_DIR = stateDir;
        childEnv.PORTLESS_PORT = proxyPort.toString();
        childEnv.PORTLESS_HTTPS = "0";
        childEnv.NO_COLOR = "1";
        if (checkNotice) {
          childEnv.PORTLESS_SUFFIX = "localhost,test,dev.test";
          childEnv.PORTLESS_SYNC_HOSTS = "0";
          const vite = path.join(root, "node_modules", "vite");
          fs.mkdirSync(vite, { recursive: true });
          writeJson(path.join(vite, "package.json"), { name: "vite", version: "7.3.7" });
        }

        let output = "";
        cli = spawn(process.execPath, [CLI_PATH, ...cliArgs], {
          cwd: root,
          env: childEnv,
          stdio: ["ignore", "pipe", "pipe"],
        });
        cli.stdout?.on("data", (chunk) => (output += chunk.toString()));
        cli.stderr?.on("data", (chunk) => (output += chunk.toString()));

        const names = Object.keys(apps).map((key) => path.basename(key));
        for (let i = 0; i < 60; i++) {
          if (names.every((name) => readCap(name))) break;
          await new Promise((resolve) => setTimeout(resolve, 500));
        }
        const urls = Object.fromEntries(names.map((name) => [name, readCap(name)]));
        if (names.some((name) => !urls[name])) {
          throw new Error(`capture incomplete (${JSON.stringify(urls)}). CLI output:\n${output}`);
        }
        checkNotice?.(output);
        return Object.fromEntries(
          names.map((name) => [name, urls[name].replace(`:${proxyPort}`, ":PORT")])
        );
      } finally {
        if (cli) await stopChild(cli);
        run(["proxy", "stop"], { env: { PORTLESS_STATE_DIR: stateDir, PORTLESS_HTTPS: "0" } });
      }
    }

    it.skipIf(process.platform === "win32").each([false, true])(
      "respects quiet=%s for direct workspace Vite notices",
      async (quiet) => {
        await runMulti(
          {},
          { "packages/web": { name: "web" }, "packages/api": { name: "api" } },
          "preview",
          quiet ? ["--quiet"] : [],
          (output) => expect(output.includes("reads one additional allowed host")).toBe(!quiet)
        );
      },
      60_000
    );

    it.skipIf(process.platform === "win32")(
      "uses worktreeBranch per app and replaces the prefix with --worktree-prefix",
      async () => {
        const urls = await runMulti(
          { worktreeBranch: "full" },
          {
            "packages/web": { name: "web" },
            "packages/api": { name: "api", worktreeBranch: "last-segment" },
          },
          "team-a/login",
          []
        );
        expect(urls.web).toBe("http://team-a-login.web.localhost:PORT");
        expect(urls.api).toBe("http://login.api.localhost:PORT");
      },
      90_000
    );

    it.skipIf(process.platform === "win32")(
      "applies a leading --worktree-prefix to every app",
      async () => {
        const urls = await runMulti(
          {},
          { "packages/web": { name: "web" }, "packages/api": { name: "api" } },
          "feature-x",
          ["--worktree-prefix", "qa"]
        );
        expect(urls.web).toBe("http://qa.web.localhost:PORT");
        expect(urls.api).toBe("http://qa.api.localhost:PORT");
      },
      90_000
    );

    it.skipIf(process.platform === "win32")(
      "skips the prefix in every app with --no-worktree",
      async () => {
        const urls = await runMulti(
          {},
          { "packages/web": { name: "web" }, "packages/api": { name: "api" } },
          "feature-x",
          ["--no-worktree"]
        );
        expect(urls.web).toBe("http://web.localhost:PORT");
        expect(urls.api).toBe("http://api.localhost:PORT");
      },
      90_000
    );
  });
});

describe("single app proxy opt-out", () => {
  it.each([{ args: [] }, { args: ["run"] }, { args: ["run", "node", "probe.cjs"] }])(
    "runs without touching state for %s",
    ({ args }) => {
      const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "portless-optout-"));
      const state = path.join(cwd, "state");
      try {
        fs.writeFileSync(
          path.join(cwd, "package.json"),
          JSON.stringify({
            name: "optout",
            scripts: { dev: "node probe.cjs" },
            portless: { proxy: false },
          })
        );
        fs.writeFileSync(
          path.join(cwd, "probe.cjs"),
          'console.log("proxy="+process.env.PORTLESS_URL)'
        );
        const result = run(args, {
          cwd,
          env: { PORTLESS_STATE_DIR: state, PORTLESS_PORT: "59999", PORTLESS_HTTPS: "0" },
        });
        expect(result.status, result.stderr).toBe(0);
        expect(result.stdout).toContain("proxy=undefined");
        expect(fs.existsSync(state)).toBe(false);
      } finally {
        fs.rmSync(cwd, { recursive: true, force: true });
      }
    }
  );
});

describe("maintenance command contracts", () => {
  let dir: string;
  let env: Record<string, string>;
  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "portless-contract-"));
    env = {
      PORTLESS_STATE_DIR: dir,
      PORTLESS_PORT: String(await getFreePort()),
      PORTLESS_HTTPS: "0",
      HOME: dir,
      USERPROFILE: dir,
    };
  });
  afterEach(() => fs.rmSync(dir, { force: true, recursive: true }));
  it.skipIf(process.platform === "win32").each([
    ["SIGINT", 130],
    ["SIGTERM", 143],
  ] as const)(
    "preserves the first %s status through repeated signals",
    async (signal, code) => {
      const file = path.join(dir, "child");
      const script = `
        const write = s => require('node:fs').appendFileSync(${JSON.stringify(file)},s);
        const stop = () => { write("stopping"); setTimeout(() => process.exit(0),250) };
        process.on("SIGTERM", stop);
        process.on("SIGINT", stop);
        setInterval(() => {}, 1000);
        write("ready");
      `;
      const child = spawn(process.execPath, [CLI_PATH, "app", process.execPath, "-e", script], {
        cwd: dir,
        env: { ...process.env, ...env, PORTLESS: "0" },
        stdio: "ignore",
      });
      const done = new Promise<number | null>((resolve) => child.once("exit", resolve));
      try {
        expect(await waitForFileIncludes(file, "ready")).toBe(true);
        child.kill(signal);
        expect(await waitForFileIncludes(file, "stopping")).toBe(true);
        child.kill(signal === "SIGINT" ? "SIGTERM" : "SIGINT");
        expect(await done).toBe(code);
      } finally {
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
      }
    },
    15000
  );
  it("passes child options verbatim and expands only launcher values", () => {
    const child = ["--ip=127.0.0.1", "--path", "/child", "--quiet", "--no-stdin", "--name=xyz"];
    for (const start of [["run", "--name=foo"], ["--name=run"], ["app"]]) {
      const result = run(
        [
          ...start,
          "--quiet",
          "--no-stdin",
          "node",
          "-e",
          "console.log(JSON.stringify(process.argv.slice(1)))",
          "--",
          ...child,
        ],
        { env: { ...env, PORTLESS: "0" } }
      );
      expect(result.status, result.stderr).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual(child);
    }
  });
  it("lists legacy and current provider fields without duplicate public URLs", () => {
    const url = "https://example.invalid";
    fs.writeFileSync(
      path.join(dir, "routes.json"),
      JSON.stringify([
        {
          hostname: "share.localhost",
          port: 8080,
          pid: process.pid,
          ngrokUrl: url,
          tunnelUrl: url,
          tunnelProvider: "ngrok",
        },
      ]),
      { mode: 0o600 }
    );
    const result = run(["list", "--json"], { env });
    expect(JSON.parse(result.stdout)[0]).toMatchObject({
      ngrok_url: url,
      tunnel_url: url,
      providers: [{ provider: "ngrok", url }],
    });
    expect(run(["list"], { env }).stdout.split(url)).toHaveLength(2);
  });
  it.skipIf(process.platform === "win32")(
    "keeps failed provider cleanup until a successful retry",
    () => {
      const port = 4188;
      const shim = path.join(dir, "tailscale");
      const scoped = { ...env, PATH: dir };
      fs.writeFileSync(shim, "#!/bin/sh\nexit 1\n", { mode: 0o700 });
      fs.writeFileSync(
        path.join(dir, "routes.json"),
        JSON.stringify([
          {
            hostname: "retired.localhost",
            port,
            pid: process.pid,
            retired: true,
            tailscaleHttpsPort: 443,
          },
        ]),
        { mode: 0o600 }
      );
      const first = run(["prune"], { env: scoped });
      expect(first.status, first.stdout + first.stderr).toBe(1);
      expect(readRoutesFile(dir)[0]).toMatchObject({ retired: true, tailscaleHttpsPort: 443 });
      fs.writeFileSync(shim, "#!/bin/sh\nexit 0\n");
      const retry = run(["prune"], { env: scoped });
      expect(retry.status, retry.stdout + retry.stderr).toBe(0);
      expect(readRoutesFile(dir)).toEqual([]);
    }
  );
  it.each(["0", "1"])("rejects a script combined with a run command when PORTLESS=%s", (value) => {
    const result = run(["--script", "start", "run", "node", "-e", "console.log('started')"], {
      env: { ...env, PORTLESS: value },
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("--script applies to run without a child command");
    expect(result.stdout).not.toContain("started");
  });

  it("refuses unused global flags before any changes", () => {
    for (const args of [
      ["--lan", "list"],
      ["doctor", "--ngrok"],
      ["--script=dev", "list"],
      ["proxy", "stop", "--h2c"],
      ["proxy", "start", "--idle-exit=-2"],
      ["proxy", "start", "--unknown"],
      ["prune", "--typo"],
      ["--script=start", "web", "node"],
    ]) {
      expect(run(args, { env }).status).toBe(1);
    }
    expect(fs.readdirSync(dir)).toEqual([]);
  });
  it("registers an explicit HTTPS backend and resolves only an active path", () => {
    const added = run(["alias", "api", "4133", "--https", "--path=/v1"], { env });
    expect(added.status, added.stderr).toBe(0);
    expect(run(["get", "api", "--active"], { env }).status).toBe(1);
    expect(run(["get", "api", "--port", "--path=/v1"], { env }).stdout).toBe("4133\n");
    const listing = JSON.parse(run(["list", "--json"], { env }).stdout);
    expect(listing[0].upstream_protocol).toBe("https");
    expect(run(["alias", "api", "4101", "--https", "--h2c"], { env }).status).toBe(1);
    const remove = run(["alias", "--remove", "api.localhost", "--path=/v1"], {
      env: { ...env, PORTLESS_SUFFIX: "test" },
    });
    expect(remove.status, remove.stderr).toBe(0);
  });
  // This integration test scans the machine's legacy path as well as HOME.
  // Local preview coverage uses isolated candidate directories in clean-utils.test.
  itOnHostedCI("previews managed cleanup without changing state", () => {
    const file = path.join(dir, "routes.json");
    fs.writeFileSync(file, "[]", { mode: 0o600 });
    const preview = run(["clean", "--dry-run"], { env });
    expect(preview.status, preview.stderr).toBe(0);
    expect(preview.stdout).toContain(file);
    expect(fs.readFileSync(file, "utf8")).toBe("[]");
  });
  it("reports JSON diagnostics without changing state", () => {
    const file = path.join(dir, "routes.json");
    fs.writeFileSync(file, "[]", { mode: 0o600 });
    const doctor = run(["doctor", "--json"], { env });
    expect(fs.readFileSync(file, "utf8")).toBe("[]");
    expect(JSON.parse(doctor.stdout)).toMatchObject({
      exitCode: doctor.status,
      findings: expect.any(Array),
    });
  });
  it("holds the proxy through an app lease and preserves the idle restart settings", async () => {
    const port = Number(env.PORTLESS_PORT);
    const start = run(["proxy", "start", "--no-tls", "--idle-exit=1"], { env });
    try {
      expect(start.status, start.stderr).toBe(0);
      expect(JSON.parse(run(["proxy", "status", "--json"], { env }).stdout).idleExit).toBe(1);
      const child = run(
        ["app", "--quiet", "--no-stdin", "node", "-e", "console.log('child output')"],
        { env }
      );
      expect(child.status, child.stderr).toBe(0);
      expect(child.stdout.trim()).toBe("child output");
      await waitForProxyGone(port, 7000);
      expect(JSON.parse(fs.readFileSync(path.join(dir, "proxy.state.json"), "utf8"))).toMatchObject(
        { idleExit: 1, idlePort: port, pid: null }
      );
    } finally {
      run(["proxy", "stop"], { env });
    }
  }, 25000);
});
