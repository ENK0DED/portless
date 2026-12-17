import * as fs from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { releaseComposePorts, reserveComposePorts } from "./compose-state.js";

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
    await releaseComposePorts(dir, "b");
    expect(await reserve("a")).toEqual(a);
    expect(await reserve("a", [a.get("web:80")!])).not.toEqual(a);
    await releaseComposePorts(dir, "a");
    expect(fs.existsSync(path.join(dir, "compose-ports.json"))).toBe(false);
  });

  it("rejects colliding DNS labels, including stopped projects", async () => {
    await reserve("my_shop");
    await expect(reserve("my-shop")).rejects.toThrow("same hostname suffix");
    await releaseComposePorts(dir, "my_shop");
    expect((await reserve("my-shop")).size).toBe(1);
  });

  it("refuses corrupt reservations before probing unexpected host ports", async () => {
    const file = path.join(dir, "compose-ports.json");
    const raw = JSON.stringify({ a: { "web:80": 80 } });
    fs.writeFileSync(file, raw, { mode: 0o600 });
    await expect(reserve("a")).rejects.toThrow("Invalid Docker Compose port reservations");
    expect(fs.readFileSync(file, "utf8")).toBe(raw);
  });
});
