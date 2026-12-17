import { describe, it, expect, vi } from "vitest";
import { spawn, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as net from "node:net";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import {
  TOOLS,
  OMITTED_COMMANDS,
  OMITTED_FLAGS,
  PROFILES,
  buildArgv,
  parseToolsFlag,
  toToolResult,
  createServer,
  type ToolDef,
} from "./mcp.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI_PATH = path.resolve(__dirname, "../dist/cli.js");

async function call(profiles: string[], method: string, params?: unknown) {
  const server = createServer(profiles);
  const res = await server.handleLine(JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }));
  return res as {
    result: {
      tools: typeof TOOLS;
      content: { text: string }[];
      isError: boolean;
      structuredContent?: unknown;
      protocolVersion: string;
      serverInfo: { name: string };
      capabilities: unknown;
    };
    error?: { code: number; message: string };
  };
}

/** Valid arguments built from a tool's schema: true, 1, ["sample"], or "Sample". */
function sampleArgs(tool: ToolDef, requiredOnly: boolean): Record<string, unknown> {
  const required = tool.inputSchema.required ?? [];
  const args: Record<string, unknown> = {};
  for (const [key, schema] of Object.entries(tool.inputSchema.properties)) {
    if (["cwd", "extraArgs", "timeoutMs"].includes(key)) continue;
    if (requiredOnly && !required.includes(key)) continue;
    const { type } = schema as { type: string };
    args[key] =
      type === "boolean" ? true : type === "integer" ? 1 : type === "array" ? ["sample"] : "Sample";
  }
  return args;
}

const CHILD_TOOLS = TOOLS.filter((t) => !["tools_profiles", "wait_for_app"].includes(t.name));

describe("tool registry", () => {
  it("has unique names, each in a non-all profile, and buildArgv covers them", () => {
    const names = TOOLS.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    const inProfile = new Set<string>();
    for (const [name, p] of Object.entries(PROFILES)) {
      if (name !== "all" && p.tools !== "all") p.tools.forEach((t) => inProfile.add(t));
    }
    for (const name of names) {
      expect(inProfile.has(name)).toBe(true);
      if (name !== "tools_profiles") {
        expect(() =>
          buildArgv(
            name,
            sampleArgs(
              TOOLS.find((t) => t.name === name)!,
              true
            )
          )
        ).not.toThrow();
      }
    }
  });
});

describe("buildArgv", () => {
  it.each([
    [
      "wait_for_app",
      { name: "backend", path: "/v1", noWorktree: true },
      ["get", "backend", "--no-worktree", "--path", "/v1", "--port"],
    ],
    ["get", { name: "backend", active: true }, ["get", "backend", "--active"]],
    ["get", { name: "backend", port: true }, ["get", "backend", "--port"]],
    [
      "alias_add",
      { name: "backend", https: true, port: 8443 },
      ["alias", "backend", "8443", "--https"],
    ],
    [
      "alias_remove",
      { name: "web.test", path: "/api" },
      ["alias", "--remove", "web.test", "--path", "/api"],
    ],
    ["proxy_start", { idleExit: 0 }, ["proxy", "start", "--idle-exit", "0"]],
    ["proxy_start", { idleExit: 60 }, ["proxy", "start", "--idle-exit", "60"]],
    ["doctor", { json: true }, ["doctor", "--json"]],
    ["get", { name: "backend", noWorktree: true }, ["get", "backend", "--no-worktree"]],
    ["get", { name: "backend", noWorktree: false }, ["get", "backend"]],
    ["alias_add", { name: "db", port: 5432, force: true }, ["alias", "db", "5432", "--force"]],
    ["alias_remove", { name: "db" }, ["alias", "--remove", "db"]],
    [
      "proxy_start",
      { port: 1355, noTls: true, suffix: ["test", "localhost"] },
      ["proxy", "start", "-p", "1355", "--no-tls", "--suffix", "test", "--suffix", "localhost"],
    ],
    ["proxy_start", { unprivileged: true }, ["proxy", "start", "--unprivileged"]],
    [
      "proxy_start",
      { skipTrust: true, routesCleanupInterval: 0 },
      ["proxy", "start", "--skip-trust", "--routes-cleanup-interval", "0"],
    ],
    ["list", { json: true }, ["list", "--json"]],
    ["get", { name: "api", path: "/v1", json: true }, ["get", "api", "--path", "/v1", "--json"]],
    [
      "alias_add",
      { name: "grpc", port: 50051, path: "/rpc", h2c: true },
      ["alias", "grpc", "50051", "--path", "/rpc", "--h2c"],
    ],
    ["bg_list", { json: true }, ["bg", "list", "--json"]],
    ["bg_status", {}, ["bg", "status"]],
    [
      "bg_status",
      { name: "web", path: "/api", json: true },
      ["bg", "status", "web", "--path", "/api", "--json"],
    ],
    [
      "bg_logs",
      { name: "web", tail: 20, errors: true },
      ["bg", "logs", "web", "--tail", "20", "--errors"],
    ],
    ["bg_logs", { all: true, lifecycle: true }, ["bg", "logs", "--all", "--bg"]],
    [
      "bg_start",
      {
        name: "web",
        path: "/api",
        appPort: 4100,
        h2c: true,
        force: true,
        wait: 60,
        keep: true,
        json: true,
        command: ["bun", "run", "dev"],
      },
      [
        "bg",
        "start",
        "--name",
        "web",
        "--path",
        "/api",
        "--app-port",
        "4100",
        "--h2c",
        "--force",
        "--wait",
        "60",
        "--keep",
        "--json",
        "--",
        "bun",
        "run",
        "dev",
      ],
    ],
    ["bg_start", { noWait: true }, ["bg", "start", "--no-wait"]],
    ["bg_stop", { name: "web", force: true }, ["bg", "stop", "web", "--force"]],
    [
      "bg_restart",
      { name: "web", force: true, noWait: true },
      ["bg", "restart", "web", "--force", "--no-wait"],
    ],
    ["version", {}, ["--version"]],
    ["list", { extraArgs: ["--x"], cwd: "/tmp", timeoutMs: 5 }, ["list", "--x"]],
    ["proxy_stop", { port: 1356 }, ["proxy", "stop", "-p", "1356"]],
    ["proxy_status", {}, ["proxy", "status"]],
    ["proxy_status", { json: true }, ["proxy", "status", "--json"]],
    ["prune", { force: true }, ["prune", "--force"]],
  ] as const)(
    "builds %s argv without cwd or timeoutMs and appends extraArgs last",
    (tool, args, argv) => {
      expect(buildArgv(tool, args)).toEqual(argv);
    }
  );

  it("rejects a flag-shaped name so it cannot become a CLI flag", () => {
    expect(() => buildArgv("alias_add", { name: "--remove", port: 5432 })).toThrow(
      expect.objectContaining({ code: -32602 })
    );
  });

  it("keeps bg_start extraArgs ahead of the command so they never reach the child", () => {
    expect(
      buildArgv("bg_start", { command: ["node", "server.js"], extraArgs: ["--keep"] })
    ).toEqual(["bg", "start", "--keep", "--", "node", "server.js"]);
  });

  it.each([
    "--cloudflare",
    "--tunnel",
    "--tunnel=cloudflare",
    "--tunnel-hostname",
    "--tailscale",
    "--tailscale-http",
    "--tailscale-service",
    "--tailscale-service-name=web",
    "--funnel",
    "--ngrok",
    "--netbird",
    "--netbird-password",
    "--netbird-pin",
    "--netbird-groups=dev",
  ])("rejects the sharing flag %s in extraArgs with -32602", (flag) => {
    for (const tool of ["bg_start", "bg_restart", "get"]) {
      expect(() =>
        buildArgv(tool, { name: "web", command: ["node", "server.js"], extraArgs: [flag] })
      ).toThrow(expect.objectContaining({ code: -32602 }));
    }
  });

  it("maps the worktree prefix options for get and bg_start", () => {
    expect(buildArgv("get", { name: "web", worktreePrefix: "qa" })).toEqual([
      "get",
      "web",
      "--worktree-prefix",
      "qa",
    ]);
    expect(buildArgv("get", { name: "web", noWorktree: true })).toEqual([
      "get",
      "web",
      "--no-worktree",
    ]);
    expect(buildArgv("bg_start", { worktreePrefix: "qa", command: ["npm", "run", "dev"] })).toEqual(
      ["bg", "start", "--worktree-prefix", "qa", "--", "npm", "run", "dev"]
    );
    expect(buildArgv("bg_start", { noWorktree: true })).toEqual(["bg", "start", "--no-worktree"]);
  });

  it("rejects a flag-shaped worktree prefix", () => {
    expect(() => buildArgv("get", { name: "web", worktreePrefix: "--force" })).toThrow(
      expect.objectContaining({ code: -32602 })
    );
  });

  it("rejects a flag-shaped bg name or path so it cannot become a CLI flag", () => {
    for (const tool of ["bg_status", "bg_stop", "bg_logs", "bg_restart"]) {
      expect(() => buildArgv(tool, { name: "--all" })).toThrow(
        expect.objectContaining({ code: -32602 })
      );
      expect(() => buildArgv(tool, { path: "--all" })).toThrow(
        expect.objectContaining({ code: -32602 })
      );
    }
    expect(() => buildArgv("bg_start", { name: "--force" })).toThrow(
      expect.objectContaining({ code: -32602 })
    );
    expect(() => buildArgv("bg_start", { command: [] })).toThrow(
      expect.objectContaining({ code: -32602 })
    );
  });

  it("rejects --follow for bg logs with -32602 because streaming would block", () => {
    expect(() => buildArgv("bg_logs", { extraArgs: ["--follow"] })).toThrow(
      expect.objectContaining({ code: -32602 })
    );
  });

  it("rejects --foreground for proxy start with -32602", () => {
    expect(() => buildArgv("proxy_start", { extraArgs: ["--foreground"] })).toThrow(
      expect.objectContaining({ code: -32602 })
    );
  });
});

describe("profiles", () => {
  it("parses the tools flag", () => {
    expect(parseToolsFlag(" core, ,proxy ")).toEqual(["core", "proxy"]);
    expect(parseToolsFlag("full")).toEqual(["all"]);
    expect(parseToolsFlag("default")).toEqual(["core"]);
    expect(() => parseToolsFlag("nope")).toThrow(/core/);
    expect(() => parseToolsFlag(" , ")).toThrow();
  });

  it("lists only enabled tools: default excludes proxy, core,proxy includes it", async () => {
    const names = async (p: string[]) =>
      (await call(p, "tools/list")).result.tools.map((t: { name: string }) => t.name);
    const core = await names(["core"]);
    expect(core).toContain("get");
    expect(core).not.toContain("proxy_start");
    expect(core).not.toContain("tunnel_map");
    expect(await names(["core", "proxy"])).toContain("proxy_start");
    expect(await names(["all"])).toHaveLength(TOOLS.length);
  });

  it("offers the read-only proxy_status tool in core and in the proxy profile", async () => {
    const names = async (p: string[]) =>
      (await call(p, "tools/list")).result.tools.map((t: { name: string }) => t.name);
    expect(await names(["core"])).toContain("proxy_status");
    expect(await names(["proxy"])).toContain("proxy_status");
    const tool = TOOLS.find((t) => t.name === "proxy_status")!;
    expect(tool.annotations.readOnlyHint).toBe(true);
    expect(tool.annotations.destructiveHint).toBe(false);
  });

  it("keeps read-only bg tools in core and mutating bg tools in the background profile", async () => {
    const names = async (p: string[]) =>
      (await call(p, "tools/list")).result.tools.map((t: { name: string }) => t.name);
    const core = await names(["core"]);
    expect(core).toEqual(expect.arrayContaining(["bg_list", "bg_status", "bg_logs"]));
    for (const name of ["bg_start", "bg_stop", "bg_restart"]) expect(core).not.toContain(name);
    expect(await names(["background"])).toEqual(["bg_start", "bg_stop", "bg_restart"]);
    for (const tool of TOOLS.filter((t) => PROFILES.core.tools.includes(t.name))) {
      if (tool.name.startsWith("bg_")) expect(tool.annotations.readOnlyHint).toBe(true);
    }
  });

  it("returns an error result for a disabled tool", async () => {
    const res = await call(["core"], "tools/call", { name: "proxy_start", arguments: {} });
    expect(res.error).toBeUndefined();
    expect(res.result.isError).toBe(true);
    expect(res.result.content[0].text).toContain("not enabled");
    const bg = await call(["core"], "tools/call", { name: "bg_stop", arguments: {} });
    expect(bg.result.isError).toBe(true);
    expect(bg.result.content[0].text).toContain("not enabled");
  });
});

describe("tools/call validation", () => {
  it("names sorted unknown keys and only the tool's own fields", async () => {
    const res = await call(["core"], "tools/call", {
      name: "get",
      arguments: { zeta: 1, alpha: 2, cwd: "/tmp", timeoutMs: 5, name: "x" },
    });
    expect(res.result.isError).toBe(true);
    expect(res.result.content[0].text).toContain("alpha, zeta");
    expect(res.result.content[0].text).toContain(
      "Tool arguments: name, worktreePrefix, noWorktree, path, json"
    );
    expect(res.result.content[0].text).not.toMatch(/Unknown argument\(s\)[^.]*cwd/);

    const none = await call(["core", "diagnostics"], "tools/call", {
      name: "doctor",
      arguments: { bogus: 1 },
    });
    expect(none.result.isError).toBe(true);
    expect(none.result.content[0].text).toContain("Tool arguments: json");
  });

  it("returns -32602 for an unknown tool and -32700 for a non-JSON line", async () => {
    const unknown = await call(["core"], "tools/call", {
      name: "nope",
      arguments: {},
    });
    expect(unknown.error?.code).toBe(-32602);

    const malformed = await createServer(["core"]).handleLine("not json");
    expect(Array.isArray(malformed)).toBe(false);
    const response = malformed as Record<string, unknown>;
    expect(response.id).toBeNull();
    expect((response.error as { code: number }).code).toBe(-32700);
  });

  it("returns an error result when the child cannot spawn", async () => {
    const cwd = "/definitely/not/a/real/dir-portless-mcp";
    const res = await call(["core"], "tools/call", {
      name: "list",
      arguments: { cwd },
    });
    expect(res.result.isError).toBe(true);
    expect(res.result.content[0].text).toContain(cwd);
  });

  it("rejects timeoutMs above the 32-bit maximum", async () => {
    const res = await call(["core"], "tools/call", {
      name: "list",
      arguments: { timeoutMs: 2147483648 },
    });
    expect(res.result.isError).toBe(true);
  });
});

describe("concurrent MCP calls", () => {
  const send = (
    server: ReturnType<typeof createServer>,
    id: number | string,
    name: string,
    args: Record<string, unknown> = {}
  ) =>
    server.handleLine(
      JSON.stringify({
        jsonrpc: "2.0",
        id,
        method: "tools/call",
        params: { name, arguments: args },
      })
    );
  const cancel = (server: ReturnType<typeof createServer>, requestId: number | string) =>
    server.handleLine(
      JSON.stringify({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId } })
    );
  const success = { exitCode: 0, stdout: "4800\n", stderr: "" };

  it("rechecks the registered port until the listener accepts connections", async () => {
    const probe = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const run = vi
      .fn()
      .mockResolvedValueOnce({ exitCode: 1, stdout: "", stderr: "missing route" })
      .mockResolvedValueOnce(success)
      .mockResolvedValue({ ...success, stdout: "4801\n" });
    const server = createServer(["core"], run, probe);
    const waiting = send(server, 1, "wait_for_app", { name: "web", path: "/api", timeoutMs: 2500 });
    expect(await server.handleLine('{"id":2,"method":"ping"}')).toMatchObject({
      id: 2,
      result: {},
    });
    expect(await waiting).toMatchObject({
      result: { structuredContent: { ready: true, port: 4801 }, isError: false },
    });
    expect(run.mock.calls[0][0]).toEqual(["get", "web", "--path", "/api", "--port"]);
    expect(probe.mock.calls.map(([port]) => port)).toEqual([4800, 4801]);
  });

  it("never probes a URL, arbitrary port or unregistered target", async () => {
    const probe = vi.fn();
    const run = vi.fn().mockResolvedValue({ ...success, stdout: "https://example.test" });
    const server = createServer(["core"], run, probe);
    for (const args of [
      { timeoutMs: 0 },
      { timeoutMs: 120001 },
      { extraArgs: ["--port"] },
      { port: 4000 },
      { name: "--help" },
      {},
    ]) {
      expect(await send(server, 1, "wait_for_app", { name: "web", ...args })).toMatchObject({
        result: { isError: true },
      });
    }
    expect(run).toHaveBeenCalledTimes(1);
    expect(probe).not.toHaveBeenCalled();
  });

  it("reports the last readiness state on timeout", async () => {
    const server = createServer(
      ["core"],
      async () => success,
      async () => false
    );
    expect(await send(server, 1, "wait_for_app", { name: "web", timeoutMs: 35 })).toMatchObject({
      result: {
        isError: true,
        content: [{ text: expect.stringMatching(/Timed out.*loopback port 4800/) }],
      },
    });
  });

  it("handles cancellation and duplicate IDs without cancelling unrelated reads", async () => {
    const run = vi.fn().mockImplementation(
      (_argv, _cwd, _timeout, signal: AbortSignal) =>
        new Promise((resolve) => {
          signal.addEventListener("abort", () => resolve(success), { once: true });
        })
    );
    const server = createServer(["core"], run);
    const one = send(server, 1, "wait_for_app", { name: "web" });
    const two = send(server, "1", "list");
    expect(await send(server, 1, "list")).toMatchObject({ error: { code: -32600 } });
    expect(await cancel(server, 1)).toBeNull();
    expect(await one).toBeNull();
    expect(run.mock.calls[1][3].aborted).toBe(false);
    expect(await cancel(server, "1")).toBeNull();
    expect(await two).toBeNull();
    expect(await cancel(server, 99)).toBeNull();
  });

  it("serializes mutations, skips cancelled queued writes and lets reads overlap", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const started: string[] = [];
    const server = createServer(["core"], async (argv) => {
      started.push(argv.at(-1)!);
      if (argv.at(-1) === "one") await gate;
      return success;
    });
    const first = send(server, 1, "alias_remove", { name: "one" });
    const second = send(server, 2, "alias_remove", { name: "two" });
    const third = send(server, 3, "alias_remove", { name: "three" });
    await cancel(server, 2);
    expect(await send(server, 4, "list")).toMatchObject({ result: { isError: false } });
    expect(started).toEqual(["one", "list"]);
    release();
    expect(await second).toBeNull();
    await Promise.all([first, third]);
    expect(started).toEqual(["one", "list", "three"]);
  });

  it("preserves batch order and omits the cancelled response", async () => {
    const server = createServer(
      ["core"],
      async () => success,
      async () => false
    );
    const batch = server.handleLine(
      JSON.stringify([
        {
          id: 1,
          method: "tools/call",
          params: { name: "wait_for_app", arguments: { name: "api" } },
        },
        { id: 2, method: "ping" },
        { id: 3, method: "ping" },
      ])
    );
    await cancel(server, 1);
    expect(await batch).toMatchObject([{ id: 2 }, { id: 3 }]);
  });
});

describe("JSON-RPC batches", () => {
  it("answers ping and tools/list in request order", async () => {
    const res = await createServer(["core"]).handleLine(
      JSON.stringify([
        { jsonrpc: "2.0", id: 2, method: "ping" },
        { jsonrpc: "2.0", id: 3, method: "tools/list" },
      ])
    );
    expect(Array.isArray(res)).toBe(true);
    const batch = res as { id: number; jsonrpc: string }[];
    expect(batch).toHaveLength(2);
    expect(batch.map((item) => item.id)).toEqual([2, 3]);
    expect(batch.every((item) => item.jsonrpc === "2.0")).toBe(true);
  });

  it("keeps a one-request batch wrapped in an array", async () => {
    const res = await createServer(["core"]).handleLine(
      JSON.stringify([{ jsonrpc: "2.0", id: 2, method: "ping" }])
    );
    expect(Array.isArray(res)).toBe(true);
    expect(res).toHaveLength(1);
    expect(res).not.toHaveProperty("id");
    expect((res as { id: number; jsonrpc: string }[])[0]).toMatchObject({
      jsonrpc: "2.0",
      id: 2,
    });
  });

  it("omits a notification from the batch response", async () => {
    const res = await createServer(["core"]).handleLine(
      JSON.stringify([
        { jsonrpc: "2.0", id: 2, method: "ping" },
        { jsonrpc: "2.0", method: "notifications/initialized" },
      ])
    );
    expect(Array.isArray(res)).toBe(true);
    expect(res).toHaveLength(1);
    expect((res as { id: number }[])[0].id).toBe(2);
  });

  it("returns null for a notification-only batch", async () => {
    const res = await createServer(["core"]).handleLine(
      JSON.stringify([
        { jsonrpc: "2.0", method: "notifications/initialized" },
        { jsonrpc: "2.0", method: "notifications/cancelled" },
      ])
    );
    expect(res).toBeNull();
  });

  it("rejects an empty batch with one invalid-request object", async () => {
    const res = await createServer(["core"]).handleLine("[]");
    expect(Array.isArray(res)).toBe(false);
    const response = res as Record<string, unknown>;
    expect(response.id).toBeNull();
    expect((response.error as { code: number; message: string }).code).toBe(-32600);
    expect((response.error as { message: string }).message).toBe("Invalid Request");
  });

  it("reports a non-object entry and still answers the request after it", async () => {
    const res = await createServer(["core"]).handleLine(
      JSON.stringify([1, { jsonrpc: "2.0", id: 2, method: "ping" }])
    );
    expect(Array.isArray(res)).toBe(true);
    const batch = res as { id: unknown; error?: { code: number } }[];
    expect(batch).toHaveLength(2);
    expect(batch[0].id).toBeNull();
    expect(batch[0].error?.code).toBe(-32600);
    expect(batch[1].id).toBe(2);
  });
});

describe("initialize and tools/list", () => {
  it("echoes a supported version and falls back to the latest", async () => {
    expect(
      (await call(["core"], "initialize", { protocolVersion: "2024-11-05" })).result.protocolVersion
    ).toBe("2024-11-05");
    const res = await call(["core"], "initialize", { protocolVersion: "1999-01-01" });
    expect(res.result.protocolVersion).toBe("2025-11-25");
    expect(res.result.serverInfo.name).toBe("portless");
    expect(res.result.capabilities).toEqual({ tools: {} });
  });

  it("rejects a bad cursor with -32602", async () => {
    for (const cursor of ["abc", "-1", "9999", 3]) {
      const res = await call(["core"], "tools/list", { cursor });
      expect(res.error?.code).toBe(-32602);
      expect(res.error?.message).toContain("Invalid tools/list cursor");
    }
  });
});

describe("toToolResult", () => {
  it("appends stderr, flags non-zero exit, and fills empty output", () => {
    const ok = toToolResult({ exitCode: 0, stdout: "hi\n", stderr: "" });
    expect(ok.content[0].text).toBe("hi");
    expect(ok.isError).toBe(false);

    const bad = toToolResult({ exitCode: 1, stdout: "out", stderr: "boom\n" });
    expect(bad.content[0].text).toBe("out\n\nstderr:\nboom");
    expect(bad.isError).toBe(true);
    expect(bad.structuredContent.exitCode).toBe(1);

    expect(toToolResult({ exitCode: 0, stdout: "", stderr: "" }).content[0].text).toBe(
      "(no output)"
    );
  });
});

/** Leading command words and flags of a help line or argv, e.g. "alias --remove". */
function commandWords(tokens: string[]): string[] {
  const words: string[] = [];
  for (const token of tokens) {
    if (!/^(--)?[a-z][a-z-]*$/.test(token)) break;
    words.push(token);
  }
  return words;
}

function commandOf(tool: ToolDef): string[] {
  return commandWords(buildArgv(tool.name, sampleArgs(tool, true)));
}

function cliHelp(...args: string[]): string[] {
  const env: Record<string, string | undefined> = { ...process.env, NO_COLOR: "1" };
  delete env.PNPM_SCRIPT_SRC_DIR;
  if (env.npm_command === "exec") delete env.npm_command;
  const res = spawnSync(process.execPath, [CLI_PATH, ...args, "--help"], {
    encoding: "utf-8",
    timeout: 10_000,
    env,
  });
  expect(res.error).toBeUndefined();
  expect(res.status, res.stderr).toBe(0);
  expect(res.stdout.trim()).not.toBe("");
  return res.stdout.split("\n").map((line) => line.trim());
}

describe("CLI coverage", () => {
  it("maps every command in portless --help to a tool or an omission", () => {
    const help = cliHelp();
    const start = help.indexOf("Usage:");
    expect(start).toBeGreaterThanOrEqual(0);
    const end = help.indexOf("", start);
    expect(end).toBeGreaterThan(start + 1);
    const tools = new Set(CHILD_TOOLS.map((t) => ["portless", ...commandOf(t)].join(" ")));
    for (const line of help.slice(start + 1, end)) {
      const command = ["portless", ...commandWords(line.split(/\s+/).slice(1))].join(" ");
      expect(
        tools.has(command) || command in OMITTED_COMMANDS,
        `"${command}" is in --help but has no MCP tool. Add one in mcp.ts or list it as omitted.`
      ).toBe(true);
    }
  });

  const pages = new Map<string, ToolDef[]>();
  for (const tool of CHILD_TOOLS) {
    const [page] = commandOf(tool);
    if (!page.startsWith("-")) pages.set(page, [...(pages.get(page) ?? []), tool]);
  }
  it.each([...pages])("types or deliberately rejects every flag in %s --help", (page, tools) => {
    for (const line of cliHelp(page)) {
      const words = line.startsWith("portless ") ? commandWords(line.split(/\s+/).slice(1)) : [];
      const owner = line.startsWith("-")
        ? tools.length === 1
          ? tools[0]
          : undefined
        : tools
            .filter((t) => commandOf(t).every((word, i) => words[i] === word))
            .sort((a, b) => commandOf(b).length - commandOf(a).length)[0];
      if (!owner) continue;
      const emitted = buildArgv(owner.name, sampleArgs(owner, false));
      for (const flag of line.match(/(?<=^|\s)(-p|--[a-z][a-z-]*)\b/g) ?? []) {
        if (flag === "--help" || emitted.includes(flag)) continue;
        if (OMITTED_FLAGS[owner.name]?.[flag]) continue;
        expect(
          () => buildArgv(owner.name, { ...sampleArgs(owner, true), extraArgs: [flag] }),
          `"${flag}" is in "portless ${page} --help" but the ${owner.name} tool does not handle it. Type it in mcp.ts or reject it.`
        ).toThrow();
      }
    }
  });
});

describe("bg subcommand coverage", () => {
  const bgTools = CHILD_TOOLS.filter((t) => commandOf(t)[0] === "bg");
  it("covers every supported bg subcommand", () => {
    expect(bgTools.map((t) => commandOf(t)[1])).toEqual([
      "list",
      "status",
      "logs",
      "start",
      "stop",
      "restart",
    ]);
  });
  it.each(bgTools)("types, omits, or rejects every flag for $name", (tool) => {
    const sub = commandOf(tool)[1];
    const emitted = buildArgv(tool.name, sampleArgs(tool, false));
    for (const line of cliHelp("bg", sub)) {
      for (const flag of line.match(/(?<=^|\s)(--[a-z][a-z-]*)\b/g) ?? []) {
        if (flag === "--help" || emitted.includes(flag)) continue;
        if (OMITTED_FLAGS[tool.name]?.[flag]) continue;
        expect(
          () => buildArgv(tool.name, { ...sampleArgs(tool, true), extraArgs: [flag] }),
          `"${flag}" is in "portless bg ${sub} --help" but the ${tool.name} tool does not handle it.`
        ).toThrow();
      }
    }
  });

  it("leaves bg clean as a stated omission", () => {
    expect(OMITTED_COMMANDS["portless bg clean"]).toBeTruthy();
  });
});

describe("portless mcp end to end", () => {
  it("answers over stdio and matches the CLI output", async () => {
    const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "portless-mcp-"));
    const env: Record<string, string | undefined> = {
      ...process.env,
      PORTLESS_STATE_DIR: stateDir,
      NO_COLOR: "1",
    };
    delete env.PNPM_SCRIPT_SRC_DIR;
    if (env.npm_command === "exec") delete env.npm_command;

    try {
      const cli = spawnSync(process.execPath, [CLI_PATH, "get", "backend", "--no-worktree"], {
        encoding: "utf-8",
        timeout: 10_000,
        env,
      });
      const expected = cli.stdout.trim();
      expect(expected).not.toBe("");

      const lines = [
        { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } },
        { jsonrpc: "2.0", method: "notifications/initialized" },
        {
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: "get", arguments: { name: "backend", noWorktree: true } },
        },
        {
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: { name: "get", arguments: { name: "backend", bogus: 1 } },
        },
        { jsonrpc: "2.0", id: 4, method: "shutdown" },
      ];

      const out = await new Promise<{ stdout: string; code: number | null }>((resolve, reject) => {
        const child = spawn(process.execPath, [CLI_PATH, "mcp"], {
          env: { ...env, PORTLESS: "0" },
          stdio: ["pipe", "pipe", "pipe"],
        });
        let stdout = "";
        const timer = setTimeout(() => {
          child.kill("SIGKILL");
          reject(new Error("mcp server did not exit"));
        }, 20_000);
        child.stdout.on("data", (d) => (stdout += d));
        child.on("close", (code) => {
          clearTimeout(timer);
          resolve({ stdout, code });
        });
        child.stdin.write(lines.map((l) => JSON.stringify(l)).join("\n") + "\n");
      });

      const responses = out.stdout
        .split("\n")
        .filter((l) => l.trim())
        .map((l) => JSON.parse(l));
      expect(responses.at(-1).id).toBe(4);
      responses.sort((a, b) => a.id - b.id);
      expect(responses.map((r) => r.id)).toEqual([1, 2, 3, 4]);
      expect(responses[1].result.content[0].text).toBe(expected);
      expect(responses[2].error).toBeUndefined();
      expect(responses[2].result.isError).toBe(true);
      expect(responses[2].result.content[0].text).toContain("bogus");
      expect(out.code).toBe(0);
    } finally {
      fs.rmSync(stateDir, { recursive: true, force: true });
    }
  }, 40_000);

  it("resolves a path-scoped active registration over stdio and probes only its loopback listener", async () => {
    const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "portless-mcp-ready-"));
    const listener = net.createServer((socket) => socket.end());
    try {
      await new Promise<void>((resolve, reject) => {
        listener.once("error", reject);
        listener.listen(0, "127.0.0.1", resolve);
      });
      const { port } = listener.address() as net.AddressInfo;
      fs.writeFileSync(
        path.join(stateDir, "routes.json"),
        JSON.stringify([
          { hostname: "web.localhost", pathPrefix: "/api", pid: 0, port },
          { hostname: "web.localhost", pathPrefix: "/", pid: 0, port: 1 },
        ]),
        { mode: 0o600 }
      );
      const child = spawn(process.execPath, [CLI_PATH, "mcp"], {
        env: {
          ...process.env,
          PORTLESS_STATE_DIR: stateDir,
          PORTLESS_SUFFIX: "localhost",
          PORTLESS_PORT: "45177",
          PORTLESS_SYNC_HOSTS: "0",
        },
        stdio: ["pipe", "pipe", "pipe"],
        timeout: 8000,
      });
      let stdout = "",
        stderr = "";
      child.stdout.on("data", (chunk) => {
        stdout += chunk;
      });
      child.stderr.on("data", (chunk) => {
        stderr += chunk;
      });
      child.stdin.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: {
            name: "wait_for_app",
            arguments: { name: "web", path: "/api", noWorktree: true, timeoutMs: 5000 },
          },
        }) + "\n"
      );
      const code = await new Promise<number | null>((resolve, reject) => {
        child.on("error", reject);
        child.on("close", resolve);
      });
      expect(code, stderr).toBe(0);
      expect(JSON.parse(stdout), stdout).toMatchObject({
        id: 1,
        result: { isError: false, structuredContent: { ready: true, port } },
      });
    } finally {
      listener.close();
      fs.rmSync(stateDir, { recursive: true, force: true });
    }
  }, 10000);

  it("accepts ping and cancellation over stdio while a wait is pending", async () => {
    const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "portless-mcp-cancel-"));
    try {
      const messages = [
        {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "wait_for_app", arguments: { name: "missing", timeoutMs: 60000 } },
        },
        { jsonrpc: "2.0", id: 2, method: "ping" },
        { jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 1 } },
      ];
      const child = spawnSync(process.execPath, [CLI_PATH, "mcp"], {
        env: {
          ...process.env,
          PORTLESS_STATE_DIR: stateDir,
          PORTLESS_PORT: "45177",
          PORTLESS_SYNC_HOSTS: "0",
        },
        input: messages.map((m) => JSON.stringify(m)).join("\n") + "\n",
        timeout: 5000,
        encoding: "utf8",
      });
      expect(child.error).toBeUndefined();
      expect(child.status, child.stderr).toBe(0);
      expect(JSON.parse(child.stdout)).toMatchObject({ id: 2, result: {} });
    } finally {
      fs.rmSync(stateDir, { recursive: true, force: true });
    }
  }, 10000);

  it("answers the reported 2025-03-26 batch script over stdio", async () => {
    const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "portless-mcp-batch-"));
    const env: Record<string, string | undefined> = {
      ...process.env,
      PORTLESS_STATE_DIR: stateDir,
      NO_COLOR: "1",
    };
    delete env.PNPM_SCRIPT_SRC_DIR;
    if (env.npm_command === "exec") delete env.npm_command;

    const lines = [
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-03-26",
          capabilities: {},
          clientInfo: { name: "t", version: "1" },
        },
      }),
      JSON.stringify([
        { jsonrpc: "2.0", id: 2, method: "ping" },
        { jsonrpc: "2.0", id: 3, method: "tools/list" },
      ]),
      JSON.stringify({ jsonrpc: "2.0", id: 4, method: "ping" }),
    ];

    const out = await new Promise<{ stdout: string; code: number | null }>((resolve, reject) => {
      const child = spawn(process.execPath, [CLI_PATH, "mcp"], {
        env: { ...env, PORTLESS: "0" },
        stdio: ["pipe", "pipe", "pipe"],
      });
      let stdout = "";
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        reject(new Error("mcp server did not exit"));
      }, 20_000);
      child.stdout.on("data", (d) => (stdout += d));
      child.on("close", (code) => {
        clearTimeout(timer);
        resolve({ stdout, code });
      });
      child.stdin.write(`${lines.join("\n")}\n`);
      child.stdin.end();
    }).finally(() => fs.rmSync(stateDir, { recursive: true, force: true }));

    const responses = out.stdout
      .split("\n")
      .filter((line) => line.trim())
      .map((line) => JSON.parse(line));
    expect(responses).toHaveLength(3);
    const firstId = (response: { id: number } | { id: number }[]) =>
      Array.isArray(response) ? response[0].id : response.id;
    responses.sort((a, b) => firstId(a) - firstId(b));
    expect(Array.isArray(responses[0])).toBe(false);
    expect(responses[0].id).toBe(1);
    expect(responses[0].result.protocolVersion).toBe("2025-03-26");
    expect(responses[1].map((item: { id: number }) => item.id)).toEqual([2, 3]);
    expect(responses[1].every((item: { jsonrpc: string }) => item.jsonrpc === "2.0")).toBe(true);
    expect(Array.isArray(responses[2])).toBe(false);
    expect(responses[2].id).toBe(4);
    expect(out.code).toBe(0);
  }, 40_000);
});
