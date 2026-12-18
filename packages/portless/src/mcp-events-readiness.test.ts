import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { probeAppReadiness, type AppTarget } from "./mcp-events-readiness.js";
import { RouteStore } from "./routes.js";

describe("MCP event readiness probes", () => {
  let target: AppTarget;
  let proxy: Server;
  let requests: string[];

  beforeEach(async () => {
    requests = [];
    proxy = createServer((req, res) => {
      requests.push(`${req.method} ${req.headers.host}${req.url}`);
      if (req.url === "/unrelated") return res.writeHead(200).end();
      if (req.url === "/stall") return;
      res.setHeader("X-Portless", "1");
      if (req.url === "/api/private") {
        res.writeHead(401, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ error: "unauthorized" }));
      }
      res.writeHead(204).end();
    });
    await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
    const addr = proxy.address();
    if (!addr || typeof addr === "string") throw new Error("Missing test listener");
    target = {
      name: "app",
      hostname: "app.localhost",
      url: `http://app.localhost:${addr.port}`,
      stateDir: mkdtempSync(join(tmpdir(), "portless-event-probe-")),
      proxyPort: addr.port,
      tls: false,
    };
  });

  afterEach(async () => {
    proxy.closeAllConnections();
    await new Promise<void>((resolve) => proxy.close(() => resolve()));
    rmSync(target.stateDir, { recursive: true, force: true });
  });

  it("only sends HTTP when a matching route and path were supplied", async () => {
    const store = new RouteStore(target.stateDir);
    store.addRoute(target.hostname, target.proxyPort, 0, false, { pathPrefix: "/api" });
    expect(await probeAppReadiness(target, { path: "/other" })).toMatchObject({
      phase: "waiting_for_route",
    });
    store.addRoute(target.hostname, target.proxyPort, 0);
    expect(await probeAppReadiness(target)).toMatchObject({ phase: "listening", ready: true });
    expect(requests).toEqual([]);
    expect(await probeAppReadiness(target, { path: "/api/live" })).toMatchObject({
      phase: "ready",
      httpStatus: 204,
      ready: true,
    });
    expect(requests).toEqual(["GET app.localhost/api/live"]);
  });

  it("honors expectedStatus and ignores responses from an unrelated listener", async () => {
    new RouteStore(target.stateDir).addRoute(target.hostname, target.proxyPort, 0);
    const path = "/api/private";
    expect(await probeAppReadiness(target, { path })).toMatchObject({
      phase: "waiting_for_http",
      httpStatus: 401,
      ready: false,
    });
    expect(await probeAppReadiness(target, { path, expectedStatus: 401 })).toMatchObject({
      phase: "ready",
      httpStatus: 401,
      ready: true,
    });
    expect(await probeAppReadiness(target, { path: "/unrelated" })).toMatchObject({
      phase: "waiting_for_proxy",
      ready: false,
    });
  });

  it("bounds a stalled HTTP probe and stops on cancellation", async () => {
    new RouteStore(target.stateDir).addRoute(target.hostname, target.proxyPort, 0);
    expect(await probeAppReadiness(target, { path: "/stall", timeoutMs: 50 })).toMatchObject({
      phase: "waiting_for_http",
      detail: expect.stringContaining("timed out"),
    });
    expect(
      await probeAppReadiness(target, { path: "/stall", signal: AbortSignal.abort() })
    ).toMatchObject({
      ready: false,
      detail: expect.stringContaining("aborted"),
    });
  });
});
