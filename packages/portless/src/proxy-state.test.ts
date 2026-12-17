import * as os from "node:os";
import * as path from "node:path";
import * as fs from "node:fs";
import { describe, it, expect, afterEach, beforeEach } from "vitest";
import { ProxyState, STATE_FILE } from "./proxy-state.js";
import { resolveProxyConfig } from "./proxy-mode.js";

describe("atomic proxy state", () => {
  let dir: string;
  let state: ProxyState;
  const settings = {
    pid: process.pid,
    port: 1443,
    tls: true,
    customCert: false,
    useWildcard: true,
    internalPagesDisabled: true,
    unprivileged: true,
    lanMode: true,
    lanIp: null,
    tlds: ["dev.test", "local"],
    idleExit: 15,
  };
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "portless-proxy-state-"));
    state = new ProxyState(dir);
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("loads an existing marker directory without modifying it", () => {
    fs.writeFileSync(path.join(dir, "proxy.port"), "1337", { mode: 0o644 });
    fs.writeFileSync(path.join(dir, "proxy.lan"), "", { mode: 0o644 });
    expect(state.read()).toMatchObject({ port: 1337, lanMode: true, lanIp: null });
    expect(fs.existsSync(path.join(dir, STATE_FILE))).toBe(false);
  });
  it("commits an ordered snapshot and retains compatibility markers", () => {
    state.publish(settings);
    expect(state.read()).toMatchObject(settings);
    expect(fs.readFileSync(path.join(dir, "proxy.tld"), "utf8")).toBe("dev.test");
    expect(fs.readFileSync(path.join(dir, "proxy.tlds"), "utf8")).toBe("dev.test\nlocal\n");
    fs.rmSync(path.join(dir, "proxy.tls"));
    expect(state.read().tls).toBe(true);
    state.setLanIp("192.0.2.1");
    expect(state.read().lanIp).toBe("192.0.2.1");
  });
  it("never overwrites a future state version", () => {
    const p = path.join(dir, STATE_FILE);
    fs.writeFileSync(p, '{"version":10}', { mode: 0o644 });
    expect(() => state.publish(settings)).toThrow("Unsupported");
    expect(fs.readFileSync(p, "utf8")).toBe('{"version":10}');
  });
  it("preserves the full session on idle exit and drops it on explicit stop", () => {
    state.publish(settings);
    expect(state.reset({ expectedPid: process.pid + 1 })).toBe(false);
    expect(state.read().port).toBe(1443);
    state.reset({ keepSettings: true });
    expect(state.read()).toMatchObject({ ...settings, port: null, pid: null, idlePort: 1443 });
    state.reset();
    expect(state.read()).toMatchObject({
      port: null,
      pid: null,
      idlePort: null,
      tlds: ["localhost"],
      lanMode: false,
      tls: true,
      unprivileged: true,
      idleExit: 15,
    });
  });
  it("remembers unprivileged HTTPS unless flags override it", () => {
    state.publish(settings);
    state.reset();
    const explicit = {
      lanMode: false,
      lanIp: false,
      customCert: false,
      tld: false,
      useWildcard: false,
      useHttps: false,
      unprivileged: false,
    };
    const options = {
      ...settings,
      explicit,
      customCertPath: null,
      customKeyPath: null,
      useHttps: true,
      defaultTlds: ["localhost"],
      persistedTls: state.read().tls,
      persistedLanMode: false,
    };
    expect(resolveProxyConfig(options).useHttps).toBe(true);
    expect(
      resolveProxyConfig({ ...options, explicit: { ...explicit, unprivileged: true } }).useHttps
    ).toBe(false);
    expect(
      resolveProxyConfig({ ...options, useHttps: false, explicit: { ...explicit, useHttps: true } })
        .useHttps
    ).toBe(false);
  });
});
