import { once } from "node:events";
import { spawn, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { RouteMapping } from "./routes.js";

const cli = path.resolve(import.meta.dirname, "../dist/cli.js");

// The shim stands in for Docker, including its resolved model and live ps output.
// Record every call so argument forwarding can be checked independently of routing.
const docker = `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync("calls", JSON.stringify(args) + "\\n");
if (process.env.PASS) process.exit(7);
if (args.includes("config")) {
  if (args.includes("-") && fs.readFileSync(0, "utf8") !== "from stdin") process.exit(6);
  console.log(JSON.stringify({name:"shop",services:{
    frontend:{labels:{"portless.name":"web"}, environment:{SECRET:"private$VALUE"},ports:[{target:80,published:"8080"}]},
    api:{ports:[{target:3000}]},
    preview:{profiles:["experimental"], ports:[{target:4000}]},
    db:{ports:[{target:5432,published:"5432"}]}
  }}));
} else if (args.includes("ps")) {
  if (process.env.FAIL_PS) process.exit(2);
  if (fs.existsSync("running")) {
    const rows = JSON.parse(fs.readFileSync("running","utf8"));
    if (process.env.RESTART && (process.env.RESTART === "always" || !fs.existsSync("retried"))) {
      fs.writeFileSync("retried", "yes");
      const api = rows.find(row => row.Service === "api");
      api.State = process.env.PENDING_STATE || "restarting";
      api.Publishers = null;
    }
    console.log(JSON.stringify(args.includes("--all") ? rows : rows.filter(row => row.State === "running")));
  }
} else if (args.includes("up")) {
  const model = JSON.parse(fs.readFileSync(0, "utf8"));
  fs.writeFileSync("model", JSON.stringify(model));
  const noStart = args.includes("--no-start");
  const rows = Object.entries(model.services).filter(([,svc]) => !svc.profiles).map(([Service,svc]) => ({
    Service, Project:"shop", State:noStart ? "created" : "running",
    Publishers:noStart ? null : svc.ports.map(p => ({TargetPort:p.target, PublishedPort:Number(p.published)}))
  }));
  fs.writeFileSync("running", JSON.stringify(rows));
  if (process.env.COUNT_INTERRUPTS) {
    const timeout = setTimeout(() => process.exit(9), 5000);
    process.on("SIGINT", () => {
      fs.appendFileSync("interrupts", "I");
      clearTimeout(timeout);
      setTimeout(() => process.exit(0), 200);
    });
    // Docker can leave terminal signal delivery to the Compose plugin.
    // Count both processes independently, without a Docker daemon.
    const plugin = require("node:child_process").spawn(process.execPath, ["-e", [
      'const timeout = setTimeout(() => process.exit(9), 4000)',
      'process.on("SIGINT", () => {',
      '  require("node:fs").appendFileSync("plugin-interrupts", "I")',
      '  clearTimeout(timeout)',
      '  setTimeout(() => process.exit(0), 100)',
      '})',
      'console.log("ready")',
    ].join("\\n")], { stdio: "inherit" });
    plugin.on("exit", code => {
      if (code !== 0) process.exit(8);
    });
  }
  if (process.env.ATTACHED) {
    const poll = setInterval(() => {
      const file = process.env.PORTLESS_STATE_DIR + "/routes.json";
      if (fs.existsSync(file) && JSON.parse(fs.readFileSync(file, "utf8")).some(r => r.pid > 0)) {
        clearInterval(poll);
        fs.writeFileSync("observed", "yes");
      }
    }, 40);
    setTimeout(() => process.exit(9), 4500).unref();
  }
} else if (args.includes("down")) {
  if (process.env.FAIL_DOWN) process.exit(3);
  const rows = JSON.parse(fs.readFileSync("running","utf8"));
  fs.writeFileSync("running", JSON.stringify(args.includes("api") ? rows.filter(r => r.Service !== "api") : []));
} else process.exit(5);
`;

describe.skipIf(process.platform === "win32")("compose CLI using a fake docker binary", () => {
  let cwd: string;
  let dir: string;
  let port: number;

  function environment(env: Record<string, string>) {
    return {
      PATH: [cwd, path.dirname(process.execPath), process.env.PATH].join(path.delimiter),
      HOME: cwd,
      NO_COLOR: "1",
      PORTLESS_STATE_DIR: dir,
      PORTLESS_PORT: String(port),
      PORTLESS_HTTPS: "0",
      PORTLESS_SYNC_HOSTS: "0",
      PORTLESS_SUFFIX: "localhost,dev.localhost",
      ...env,
    };
  }

  function run(args: string[], env: Record<string, string> = {}, input?: string) {
    return spawnSync(process.execPath, [cli, ...args], {
      encoding: "utf8",
      timeout: 10000,
      cwd,
      env: environment(env),
      input,
    });
  }

  function routes(): RouteMapping[] {
    return JSON.parse(fs.readFileSync(path.join(dir, "routes.json"), "utf8"));
  }

  function calls(): string[][] {
    return fs
      .readFileSync(path.join(cwd, "calls"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
  }

  beforeEach(async () => {
    cwd = fs.mkdtempSync(path.join(tmpdir(), "portless-compose-"));
    dir = path.join(cwd, "state");
    fs.writeFileSync(path.join(cwd, "docker"), docker, { mode: 0o755 });
    const probe = createServer();
    await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
    const address = probe.address();
    if (!address || typeof address === "string") throw new Error("Missing test port");
    port = address.port;
    await new Promise<void>((resolve) => probe.close(() => resolve()));
  });

  afterEach(() => {
    if (fs.existsSync(path.join(dir, "proxy.pid"))) run(["proxy", "stop"]);
    fs.rmSync(cwd, { recursive: true, force: true });
  });

  it("passes through Docker flags, help, dry runs, bypass and exit codes without starting a proxy", () => {
    expect(run(["compose", "--help"]).stdout).toContain("portless.ports");
    for (const [args, env] of [
      [["-p", "shop", "logs", "--tail=2"], {}],
      [["up", "--help"], {}],
      [["--dry-run", "up", "-d"], {}],
      [["up", "--wait"], { PORTLESS: "0" }],
    ] as const) {
      expect(run(["compose", ...args], { ...env, PASS: "1" }).status).toBe(7);
      expect(calls().at(-1)).toEqual(["compose", ...args]);
    }
    expect(calls()).toHaveLength(4);
    expect(fs.existsSync(dir)).toBe(false);
  });

  it.each(["restarting", "created"])(
    "retries a %s service without requiring bindings for inactive profiles",
    (state) => {
      const result = run(["compose", "up", "-d"], { RESTART: "once", PENDING_STATE: state });
      expect(result.status, result.stdout + result.stderr).toBe(0);
      expect(result.stderr).not.toContain("preview.shop");
      expect(routes().some((route) => route.hostname === "api.shop.localhost")).toBe(true);
      expect(calls().filter((args) => args.includes("ps")).length).toBeGreaterThanOrEqual(3);
    }
  );

  it("does not require bindings when a detached up deliberately skips starting containers", () => {
    const result = run(["compose", "up", "-d", "--no-start"]);
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(result.stderr).not.toContain("up --wait");
    expect(calls().filter((args) => args.includes("ps"))).toHaveLength(2);
  });

  it("reports a missing detached binding after retries and keeps ready routes", () => {
    const result = run(["compose", "up", "-d"], { RESTART: "always" });
    expect(result.status, result.stdout + result.stderr).toBe(1);
    expect(result.stderr).toContain("api.shop.localhost");
    expect(result.stderr).toContain("up --wait");
    expect(result.stderr).not.toContain("preview.shop");
    expect(
      routes()
        .map((route) => route.hostname)
        .sort()
    ).toEqual(["web.shop.dev.localhost", "web.shop.localhost"]);
  });

  it("reuses loopback ports, preserves aliases, and removes only deleted project routes", () => {
    const up = ["compose", "-f", "-", "--profile=dev", "up", "--wait"];
    const first = run(up, {}, "from stdin");
    expect(first.status, first.stdout + first.stderr).toBe(0);
    expect(calls()[0]).toEqual([
      "compose",
      "-f",
      "-",
      "--profile=dev",
      "--profile",
      "*",
      "config",
      "--format",
      "json",
    ]);
    expect(calls().find((call) => call.includes("up"))).toEqual([
      "compose",
      "-p",
      "shop",
      "--project-directory",
      cwd,
      "-f",
      "-",
      "--profile=dev",
      "up",
      "--wait",
    ]);
    const model = JSON.parse(fs.readFileSync(path.join(cwd, "model"), "utf8"));
    expect(model.services.frontend.environment.SECRET).toBe("private$$VALUE");
    expect(model.services.db.ports[0].published).toBe("5432");
    const web = model.services.frontend.ports[0];
    expect(web.host_ip).toBe("127.0.0.1");
    expect(web.published).toMatch(/^14\d{3}$/);
    expect(
      routes()
        .map((r) => r.hostname)
        .sort()
    ).toEqual([
      "api.shop.dev.localhost",
      "api.shop.localhost",
      "web.shop.dev.localhost",
      "web.shop.localhost",
    ]);
    expect(routes().every((r) => r.pid === 0 && r.composeProject === "shop")).toBe(true);
    const reservations = path.join(dir, "compose-ports.json");
    expect(fs.readFileSync(reservations, "utf8")).not.toContain("private");
    expect(run(["alias", "manual.shop", "5555"]).status).toBe(0);
    expect(run(["compose", "up", "-d"]).status).toBe(0);
    expect(routes().find((r) => r.hostname === "web.shop.localhost")?.port).toBe(
      Number(web.published)
    );
    const down = ["compose", "-p", "shop", "down"];
    expect(run(down, { FAIL_DOWN: "1" }).status).toBe(3);
    expect(routes()).toHaveLength(6);
    const ps = path.join(cwd, "running");
    const rows = JSON.parse(fs.readFileSync(ps, "utf8"));
    const frontend = rows.find((row: { Service: string }) => row.Service === "frontend");
    frontend.State = "exited";
    frontend.Publishers = null;
    fs.writeFileSync(ps, JSON.stringify(rows));
    expect(run([...down, "api"]).status).toBe(0);
    expect(JSON.parse(fs.readFileSync(reservations, "utf8"))).toEqual({
      shop: { "frontend:80": Number(web.published) },
    });
    expect(
      routes()
        .map((r) => r.hostname)
        .sort()
    ).toEqual([
      "manual.shop.dev.localhost",
      "manual.shop.localhost",
      "web.shop.dev.localhost",
      "web.shop.localhost",
    ]);
    expect(run(down, { FAIL_PS: "1" }).stderr).toContain("left in place");
    expect(routes()).toHaveLength(4);
    expect(run(down).status).toBe(0);
    expect(
      routes()
        .map((r) => r.hostname)
        .sort()
    ).toEqual(["manual.shop.dev.localhost", "manual.shop.localhost"]);
    expect(fs.existsSync(reservations)).toBe(false);
  }, 30000);

  it("does not claim a conflicting static alias or delete it on down", () => {
    expect(run(["alias", "web.shop", "5555"]).status).toBe(0);
    expect(run(["compose", "up", "-d"]).status).toBe(1);
    expect(run(["compose", "down"]).status).toBe(0);
    expect(routes().map((r) => r.port)).toEqual([5555, 5555]);
  }, 15000);

  it("delivers a single terminal interrupt to foreground Compose", async () => {
    // The test owns this isolated process group. Signal it as a terminal would.
    const child = spawn(process.execPath, [cli, "compose", "up"], {
      cwd,
      env: environment({ COUNT_INTERRUPTS: "1" }),
      detached: true,
      timeout: 10000,
    });
    const closed = once(child, "close");
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => {
      output += chunk.toString();
      if (output.includes("ready") && child.pid && child.exitCode === null) {
        child.stdout.removeAllListeners("data");
        process.kill(-child.pid, "SIGINT");
      }
    });
    expect((await closed)[0]).toBe(0);
    expect(fs.readFileSync(path.join(cwd, "interrupts"), "utf8")).toBe("I");
    expect(fs.readFileSync(path.join(cwd, "plugin-interrupts"), "utf8")).toBe("I");
  }, 15000);

  it("registers foreground apps while running and releases them on exit", () => {
    const result = run(["compose", "up"], { ATTACHED: "1" });
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(fs.existsSync(path.join(cwd, "observed"))).toBe(true);
    expect(routes()).toEqual([]);
  }, 15000);
});
