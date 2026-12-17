import * as fs from "node:fs";
import * as path from "node:path";

import { randomUUID, createHash } from "node:crypto";
import { withEnsuredStateDir, withTrustedStateDir } from "./state-dir.js";
import { resolveScript } from "./config.js";

export interface ManifestEntry {
  PORT: string;
  HOST: string;
  PORTLESS_URL: string;
  __VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS?: string;
  NODE_EXTRA_CA_CERTS?: string;
  /**
   * `PORTLESS_URL_<BASE_NAME>` for every app in the run, the entry's own app
   * included. See buildPeerUrlEnv in auto.ts.
   */
  [peerUrl: `PORTLESS_URL_${string}`]: string | undefined;
}

/** Each run owns one immutable loader, even for the same workspace and state directory. */
export function publishTurboEnv(baseDir: string, entries: Record<string, ManifestEntry>) {
  const name = `turbo-env-${randomUUID()}.cjs`;
  const source = `"use strict";
const entries = JSON.parse(${JSON.stringify(JSON.stringify(entries))});
const dir = process.cwd();
if (Object.hasOwn(entries,dir)) Object.assign(process.env,entries[dir]);
`;
  withEnsuredStateDir(baseDir, (dir) => dir.writeAtomicFile(name, source, 0o600));
  const file = path.resolve(baseDir, name);
  return {
    file,
    nodeOptions: buildNodeOptions(file),
    dispose() {
      withTrustedStateDir(baseDir, (dir) => dir.removeFile(name));
    },
  };
}

export function buildNodeOptions(file: string): string {
  const arg = /[\s"]/.test(file) ? JSON.stringify(file) : file;
  return [`--require ${arg}`, process.env.NODE_OPTIONS].filter(Boolean).join(" ");
}

export function canRunRootScript(script: string, root: string): boolean {
  const visited = new Set<string>();
  while (!visited.has(script)) {
    visited.add(script);
    const tokens = resolveScript(script, root);
    if (!tokens?.length) return false;
    if (tokens.some((token) => /^portless(?:\.cmd)?$/i.test(path.basename(token)))) return false;
    if (!/^(bun|npm|pnpm|yarn)$/.test(tokens[0]!) || tokens[1] !== "run" || !tokens[2]) return true;
    script = tokens[2];
  }
  return false;
}

/** Preserve a caller-provided CA bundle. Node reads this before executing a loader. */
export function childCaBundle(
  dir: string,
  inherited = process.env.NODE_EXTRA_CA_CERTS
): string | undefined {
  try {
    return withTrustedStateDir(dir, (handle) => {
      const ca = handle.readFile("ca.pem");
      if (!ca?.length) return inherited;
      const local = path.resolve(dir, "ca.pem");
      if (!inherited || path.resolve(inherited) === local) return local;
      const existing = fs.readFileSync(inherited, "utf8");
      const pem = ca.toString().trim();
      if (existing.includes(pem)) return path.resolve(inherited);
      const combined = existing.trimEnd() + "\n" + pem + "\n";
      const hash = createHash("sha256").update(combined).digest("hex");
      const name = `ca-bundle-${hash}.pem`;
      handle.writeAtomicFile(name, combined, 0o600);
      return path.resolve(dir, name);
    });
  } catch {
    return inherited;
  }
}

/** Check whether a readable turbo.json or turbo.jsonc exists at the given workspace root. */
export function hasTurboConfig(wsRoot: string): boolean {
  for (const configName of ["turbo.json", "turbo.jsonc"]) {
    try {
      fs.accessSync(path.join(wsRoot, configName), fs.constants.R_OK);
      return true;
    } catch {
      // Try the next supported Turbo configuration filename.
    }
  }

  return false;
}
