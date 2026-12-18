import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TunnelAliasStore, normalizeTunnelHostname } from "./tunnel-aliases.js";

describe("TunnelAliasStore", () => {
  let tmpDir: string;
  let store: TunnelAliasStore;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "portless-tunnel-aliases-"));
    store = new TunnelAliasStore(tmpDir);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it("returns an empty list when no alias file exists", () => {
    expect(store.loadAliases()).toEqual([]);
  });

  it("aborts an alias mutation on corrupt JSON without changing the file", () => {
    store.ensureDir();
    const raw = "{ not json";
    fs.writeFileSync(store.getAliasesPath(), raw, { mode: 0o644 });

    expect(() =>
      store.setAlias({
        externalHostname: "public.example.com",
        targetHostname: "myapp.localhost",
      })
    ).toThrow(`Refusing to modify a corrupt tunnel aliases file: ${store.getAliasesPath()}`);
    expect(fs.readFileSync(store.getAliasesPath(), "utf-8")).toBe(raw);
  });

  it.skipIf(process.platform === "win32")(
    "refuses a symlinked alias registry even on writes",
    () => {
      const target = path.join(tmpDir, "other");
      fs.writeFileSync(target, "[]", { mode: 0o600 });
      fs.symlinkSync(target, store.getAliasesPath());
      expect(() =>
        store.setAlias({ externalHostname: "public.example.com", targetHostname: "app.localhost" })
      ).toThrow(/symlink/);
      expect(fs.readFileSync(target, "utf8")).toBe("[]");
    }
  );

  it("persists and updates exact tunnel aliases", () => {
    store.setAlias({
      externalHostname: "Public.Example.com",
      targetHostname: "myapp.localhost",
    });
    store.setAlias({
      externalHostname: "public.example.com",
      targetHostname: "api.localhost",
      targetPathPrefix: "/v1",
    });

    expect(store.loadAliases()).toEqual([
      {
        externalHostname: "public.example.com",
        targetHostname: "api.localhost",
        targetPathPrefix: "/v1",
      },
    ]);
  });

  it("removes aliases by external hostname", () => {
    store.setAlias({
      externalHostname: "public.example.com",
      targetHostname: "myapp.localhost",
    });

    expect(store.removeAlias("public.example.com")).toBe(true);
    expect(store.removeAlias("public.example.com")).toBe(false);
    expect(store.loadAliases()).toEqual([]);
  });

  it("rejects invalid external hostnames", () => {
    for (const value of [
      "",
      "https://public.example.com",
      "public.example.com/path",
      "*.example.com",
      "bad host.example",
      "public.example.com:443",
      "public\n.example.com",
    ]) {
      expect(() => normalizeTunnelHostname(value)).toThrow("Invalid tunnel hostname");
    }
  });

  it("keeps managed aliases whose owner process the caller cannot signal (EPERM)", () => {
    store.setAlias({
      externalHostname: "public.example.com",
      targetHostname: "myapp.localhost",
      managed: true,
      routeOwnerPid: 123456789,
      tunnelPid: 123456790,
      provider: "cloudflare",
      url: "https://public.example.com",
    });
    vi.spyOn(process, "kill").mockImplementation(() => {
      throw Object.assign(new Error("EPERM"), { code: "EPERM" });
    });

    const stop = vi.fn();
    expect(store.pruneManagedAliases(stop)).toEqual({ removed: [], failed: 0 });
    expect(stop).not.toHaveBeenCalled();
    expect(store.loadAliases()).toHaveLength(1);
  });

  it("removes managed aliases for stale owner pids", () => {
    store.setAlias({
      externalHostname: "public.example.com",
      targetHostname: "myapp.localhost",
      managed: true,
      routeOwnerPid: 123456789,
      tunnelPid: 123456790,
      provider: "cloudflare",
      url: "https://public.example.com",
    });
    store.setAlias({
      externalHostname: "manual.example.com",
      targetHostname: "myapp.localhost",
    });

    const stop = vi.fn();
    const { removed: stale, failed } = store.pruneManagedAliases(stop);

    expect(stop).toHaveBeenCalledExactlyOnceWith(123456790);
    expect(failed).toBe(0);
    expect(stale).toHaveLength(1);
    expect(stale[0].externalHostname).toBe("public.example.com");
    expect(store.loadAliases()).toEqual([
      {
        externalHostname: "manual.example.com",
        targetHostname: "myapp.localhost",
        targetPathPrefix: "/",
      },
    ]);
  });

  it("keeps denied helpers on disk, stops other helpers and retries only failures", () => {
    const onWarning = vi.fn();
    store = new TunnelAliasStore(tmpDir, { onWarning });
    const alias = {
      targetHostname: "app.localhost",
      managed: true,
      routeOwnerPid: 123456789,
    };
    store.setAlias({ ...alias, externalHostname: "failed.example", tunnelPid: 1001 });
    store.setAlias({ ...alias, externalHostname: "ok.example", tunnelPid: 1002 });
    store.setAlias({ ...alias, externalHostname: "other.example", tunnelPid: 1002 });
    store.setAlias({ ...alias, externalHostname: "done.example", tunnelPid: 1003 });
    const stopped = new Set([1003]);
    const stop = vi.fn((pid: number) => {
      // The record is durable until the stop actually succeeds.
      expect(store.loadAliases().some((entry) => entry.tunnelPid === pid)).toBe(true);
      if (pid === 1001) throw Object.assign(new Error("not permitted"), { code: "EPERM" });
    });

    const { removed, failed } = store.pruneManagedAliases(stop, stopped);
    expect(failed).toBe(1);
    expect(removed.map((entry) => entry.externalHostname)).toEqual([
      "ok.example",
      "other.example",
      "done.example",
    ]);
    expect(stop.mock.calls).toEqual([[1001], [1002]]);
    expect(onWarning).toHaveBeenCalledWith(expect.stringMatching(/failed.example.*not permitted/));
    expect(stopped).toEqual(new Set([1002, 1003]));
    expect(store.loadAliases()).toEqual([expect.objectContaining({ tunnelPid: 1001 })]);
    const retry = vi.fn();
    expect(store.pruneManagedAliases(retry).failed).toBe(0);
    expect(retry).toHaveBeenCalledExactlyOnceWith(1001);
    expect(store.loadAliases()).toEqual([]);
  });

  it("retains a managed alias whose helper was not stopped with its route", () => {
    store.setAlias({
      externalHostname: "external.example",
      targetHostname: "app.localhost",
      managed: true,
      routeOwnerPid: 123456789,
      tunnelPid: 123456790,
    });
    const stopped = new Set([123456791]);
    expect(store.removeManagedAlias("external.example", 123456789, stopped)).toBe(false);
    stopped.add(123456790);
    expect(store.removeManagedAlias("external.example", 123456789, stopped)).toBe(true);
  });
});
