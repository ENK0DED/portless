import * as fs from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { pruneComposeState, reserveComposePorts } from "./compose-state.js";
import { parseContainers } from "./compose.js";
import { RouteStore } from "./routes.js";

describe("Compose port reservations", () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(tmpdir(), "compose-reservations-"));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function reserve(project: string, reserved: number[] = []) {
    return reserveComposePorts(dir, project, ["web:80"], new Set(), new Set(reserved));
  }

  it("keeps reservations distinct under concurrent updates and releases only one project", async () => {
    const [a, b] = await Promise.all([reserve("a"), reserve("b")]);
    expect(a.get("web:80")).not.toBe(b.get("web:80"));
    await pruneComposeState(dir, "b", parseContainers(""));
    expect(await reserve("a")).toEqual(a);
    expect(await reserve("a", [a.get("web:80")!])).not.toEqual(a);
    await pruneComposeState(dir, "a", parseContainers(""));
    expect(fs.existsSync(path.join(dir, "compose-ports.json"))).toBe(false);
  });

  it("rejects colliding DNS labels, including stopped projects", async () => {
    await reserve("my_shop");
    await expect(reserve("my-shop")).rejects.toThrow("same hostname suffix");
    await pruneComposeState(dir, "my_shop", parseContainers(""));
    expect((await reserve("my-shop")).size).toBe(1);
  });

  it("preserves stopped siblings without published ports and releases removed services", async () => {
    const saved = await reserveComposePorts(
      dir,
      "shop",
      ["frontend:80", "api:3000"],
      new Set(),
      new Set()
    );
    const store = new RouteStore(dir);
    const webPort = saved.get("frontend:80")!;
    store.addRoute("web.shop.localhost", webPort, 0, false, { composeProject: "shop" });
    store.addRoute("api.shop.localhost", saved.get("api:3000")!, 0, false, {
      composeProject: "shop",
    });
    const after = parseContainers(
      '{"Project":"shop","Service":"frontend","State":"exited","Publishers":null}'
    );
    await pruneComposeState(dir, "shop", after);
    expect(store.loadRoutes().map((route) => route.hostname)).toEqual(["web.shop.localhost"]);
    expect(JSON.parse(fs.readFileSync(path.join(dir, "compose-ports.json"), "utf8"))).toEqual({
      shop: { "frontend:80": webPort },
    });
    await pruneComposeState(dir, "shop", parseContainers(""));
    expect(store.loadRoutes()).toEqual([]);
    expect(fs.existsSync(path.join(dir, "compose-ports.json"))).toBe(false);
  });

  it("refuses corrupt reservations before probing unexpected host ports", async () => {
    const file = path.join(dir, "compose-ports.json");
    const raw = JSON.stringify({ a: { "web:80": 80 } });
    fs.writeFileSync(file, raw, { mode: 0o600 });
    await expect(reserve("a")).rejects.toThrow("Invalid Docker Compose port reservations");
    expect(fs.readFileSync(file, "utf8")).toBe(raw);
  });
});
