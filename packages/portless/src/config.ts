import * as fs from "node:fs";
import * as path from "node:path";
import { normalizePathPrefix } from "./utils.js";

export class ConfigValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigValidationError";
  }
}

/** How a linked worktree's branch name becomes its hostname prefix. */
export type WorktreeBranchMode = "last-segment" | "full" | "directory";

export const WORKTREE_BRANCH_MODES: readonly WorktreeBranchMode[] = [
  "last-segment",
  "full",
  "directory",
];

/**
 * How an app's port is chosen when `appPort` does not fix it.
 *   - `random`: any free port in the range (default).
 *   - `stable`: a port derived from the app's hostname and path, so a checkout
 *     keeps its port across restarts and different checkouts land elsewhere.
 *   - `sequential`: the lowest free port in the range.
 */
export type AppPortStrategy = "random" | "stable" | "sequential";

export const APP_PORT_STRATEGIES: readonly AppPortStrategy[] = ["random", "stable", "sequential"];

/**
 * Lowest port an automatically picked app port may use. Below it an app
 * cannot bind without privileges, so a range down there would fail on every
 * port instead of picking one.
 */
export const MIN_ASSIGNABLE_APP_PORT = 1024;

export interface AppConfig {
  name?: string;
  script?: string;
  appPort?: number;
  appPortStrategy?: AppPortStrategy;
  /** Inclusive `[min, max]` the strategy picks from. Defaults to 4000 to 4999. */
  appPortRange?: [number, number];
  path?: string;
  proxy?: boolean;
  worktreeFlat?: boolean;
  worktreeBranch?: WorktreeBranchMode;
}

export interface PortlessConfig extends AppConfig {
  apps?: Record<string, AppConfig>;
  turbo?: boolean;
}

export interface LoadedConfig {
  config: PortlessConfig;
  configDir: string;
  sourcePath: string;
}

const CONFIG_FILENAME = "portless.json";
const CONFIG_PATHS = [CONFIG_FILENAME, path.join(".config", CONFIG_FILENAME)] as const;

/**
 * Load portless config from a JSON file. Returns null when the file is absent.
 */
function loadConfigFromFile(configPath: string, configDir: string): LoadedConfig | null {
  try {
    const raw = fs.readFileSync(configPath, "utf-8");
    const parsed = JSON.parse(raw);
    validateConfig(parsed, configPath);
    return { config: parsed, configDir, sourcePath: configPath };
  } catch (err) {
    if (isErrnoException(err) && err.code === "ENOENT") {
      return null;
    }
    if (err instanceof SyntaxError) {
      throw new ConfigValidationError(`Invalid JSON in ${configPath}`);
    }
    throw err;
  }
}

/**
 * Fill an app's missing port strategy and range from the file's top level, so
 * a repo-wide default applies to every app in an `apps` map. An app that fixes
 * its own `appPort` keeps it and takes no strategy.
 */
export function withRootAppPortDefaults(app: AppConfig, root: AppConfig): AppConfig {
  if (app.appPort !== undefined) return app;
  const appPortStrategy = app.appPortStrategy ?? root.appPortStrategy;
  const appPortRange = app.appPortRange ?? root.appPortRange;
  return {
    ...app,
    ...(appPortStrategy !== undefined ? { appPortStrategy } : {}),
    ...(appPortRange !== undefined ? { appPortRange } : {}),
  };
}

/**
 * Load portless config from `cwd`. Checks `portless.json`, then
 * `.config/portless.json`, then falls back to a `"portless"` key in
 * `package.json`. Does not walk up to parent directories.
 */
export function loadConfig(cwd: string = process.cwd()): LoadedConfig | null {
  for (const relativePath of CONFIG_PATHS) {
    const loaded = loadConfigFromFile(path.join(cwd, relativePath), cwd);
    if (loaded) return loaded;
  }
  return loadConfigFromPackageJson(cwd);
}

/** Normalize the raw `"portless"` value: a string is shorthand for `{ name }`. */
function normalizePortlessValue(value: unknown): unknown {
  if (typeof value === "string") {
    return value.trim() ? { name: value.trim() } : null;
  }
  return value;
}

function loadConfigFromPackageJson(dir: string): LoadedConfig | null {
  const pkgPath = path.join(dir, "package.json");
  try {
    const raw = fs.readFileSync(pkgPath, "utf-8");
    const pkg = JSON.parse(raw);
    if (pkg && typeof pkg === "object" && "portless" in pkg) {
      const config = normalizePortlessValue(pkg.portless);
      if (config === null) return null;
      validateConfig(config, `${pkgPath} "portless"`);
      return { config: config as PortlessConfig, configDir: dir, sourcePath: pkgPath };
    }
  } catch (err) {
    if (isErrnoException(err) && err.code === "ENOENT") return null;
    if (err instanceof SyntaxError) return null;
    throw err;
  }
  return null;
}

/**
 * Load the `"portless"` config from a specific directory's package.json
 * (does not walk up). Returns the AppConfig fields or null.
 */
export function loadPackagePortlessConfig(dir: string): AppConfig | null {
  const pkgPath = path.join(dir, "package.json");
  try {
    const raw = fs.readFileSync(pkgPath, "utf-8");
    const pkg = JSON.parse(raw);
    if (pkg && typeof pkg === "object" && "portless" in pkg) {
      const config = normalizePortlessValue(pkg.portless);
      if (config === null) return null;
      if (typeof config === "object" && !Array.isArray(config)) {
        validateAppConfig(config as Record<string, unknown>, "portless", pkgPath);
        return config as AppConfig;
      }
    }
  } catch (err) {
    if (err instanceof ConfigValidationError) throw err;
  }
  return null;
}

/**
 * Resolve the effective AppConfig for a specific package directory.
 * If the config has an `apps` map, match the package dir by walking
 * the relative path upward. Otherwise return the top-level fields.
 */
export function resolveAppConfig(
  config: PortlessConfig,
  configDir: string,
  packageDir: string
): AppConfig {
  if (config.apps) {
    const rel = normalizePath(path.relative(configDir, packageDir));
    if (rel && !rel.startsWith("..")) {
      let candidate = rel;
      while (candidate) {
        if (config.apps[candidate]) {
          return config.apps[candidate];
        }
        const parent = path.dirname(candidate);
        if (parent === "." || parent === candidate) break;
        candidate = normalizePath(parent);
      }
    }
    return {};
  }
  return {
    name: config.name,
    script: config.script,
    appPort: config.appPort,
    ...(config.appPortStrategy !== undefined ? { appPortStrategy: config.appPortStrategy } : {}),
    ...(config.appPortRange !== undefined ? { appPortRange: config.appPortRange } : {}),
    path: config.path,
    proxy: config.proxy,
    ...(config.worktreeFlat !== undefined ? { worktreeFlat: config.worktreeFlat } : {}),
    ...(config.worktreeBranch !== undefined ? { worktreeBranch: config.worktreeBranch } : {}),
  };
}

/**
 * Read a named script from the package.json in `packageDir` and split
 * it into an args array. Returns null if the script doesn't exist.
 */
export function resolveScript(scriptName: string, packageDir: string): string[] | null {
  const pkgPath = path.join(packageDir, "package.json");
  try {
    const raw = fs.readFileSync(pkgPath, "utf-8");
    const pkg = JSON.parse(raw);
    const scriptValue = pkg?.scripts?.[scriptName];
    if (typeof scriptValue !== "string" || !scriptValue.trim()) {
      return null;
    }
    return splitCommand(scriptValue);
  } catch {
    return null;
  }
}

/**
 * Return the raw (untokenized) script string for `scriptName`, or null when it
 * is missing or empty. Unlike resolveScript, this preserves whitespace and
 * shell syntax so callers can decide whether appending arguments is safe.
 */
export function resolveScriptRaw(scriptName: string, packageDir: string): string | null {
  const pkgPath = path.join(packageDir, "package.json");
  try {
    const raw = fs.readFileSync(pkgPath, "utf-8");
    const pkg = JSON.parse(raw);
    const scriptValue = pkg?.scripts?.[scriptName];
    return typeof scriptValue === "string" && scriptValue.trim() ? scriptValue : null;
  } catch {
    return null;
  }
}

/**
 * Check if a package.json in `dir` has a specific script defined.
 */
export function hasScript(scriptName: string, dir: string): boolean {
  const pkgPath = path.join(dir, "package.json");
  try {
    const raw = fs.readFileSync(pkgPath, "utf-8");
    const pkg = JSON.parse(raw);
    return typeof pkg?.scripts?.[scriptName] === "string";
  } catch {
    return false;
  }
}

export type PackageManager = "npm" | "pnpm" | "yarn" | "bun";

const LOCK_FILES: [string, PackageManager][] = [
  ["pnpm-lock.yaml", "pnpm"],
  ["yarn.lock", "yarn"],
  ["bun.lockb", "bun"],
  ["bun.lock", "bun"],
  ["package-lock.json", "npm"],
];

/**
 * Detect the package manager for a project by walking up from `cwd`.
 * Checks `packageManager` field in package.json first, then lock files.
 * Defaults to `npm` if nothing is found.
 */
export function detectPackageManager(cwd: string): PackageManager {
  let dir = cwd;
  for (;;) {
    const pkgPath = path.join(dir, "package.json");
    try {
      const raw = fs.readFileSync(pkgPath, "utf-8");
      const pkg = JSON.parse(raw);
      if (typeof pkg.packageManager === "string") {
        const name = pkg.packageManager.split("@")[0] as string;
        if (name === "pnpm" || name === "yarn" || name === "bun" || name === "npm") {
          return name;
        }
      }
    } catch {
      // no package.json here
    }

    for (const [file, pm] of LOCK_FILES) {
      try {
        fs.accessSync(path.join(dir, file), fs.constants.F_OK);
        return pm;
      } catch {
        // not found
      }
    }

    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return "npm";
}

/**
 * Resolve a named script to a package-manager-delegated command.
 * Returns e.g. `["pnpm", "run", "dev"]` instead of parsing the script contents.
 * Returns null if the script doesn't exist.
 */
export function resolveScriptCommand(scriptName: string, packageDir: string): string[] | null {
  if (!hasScript(scriptName, packageDir)) return null;
  const pm = detectPackageManager(packageDir);
  return [pm, "run", scriptName];
}

/** Split a command string on whitespace, respecting quotes and backslash escapes. */
export function splitCommand(command: string): string[] {
  const args: string[] = [];
  let current = "";
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  for (const ch of command) {
    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (ch === "\\" && !inSingle) {
      escaped = true;
      continue;
    }
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
    } else if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
    } else if (/\s/.test(ch) && !inSingle && !inDouble) {
      if (current) {
        args.push(current);
        current = "";
      }
    } else {
      current += ch;
    }
  }
  if (current) args.push(current);
  return args;
}

/**
 * Commands that are build tools / watchers and never start an HTTP server.
 * Used to auto-detect packages that should run without a proxy route.
 */
const BUILD_ONLY_COMMANDS = new Set([
  "tsup",
  "tsc",
  "esbuild",
  "rollup",
  "babel",
  "swc",
  "unbuild",
  "pkgroll",
  "ncc",
  "microbundle",
]);

/**
 * Returns true if the command looks like it starts an HTTP server
 * (and should be proxied), false if it's a known build-only tool.
 *
 * Uses a denylist: unknown commands are assumed to be servers. This is
 * intentionally permissive so we proxy by default rather than silently
 * skipping a real server. Use `proxy: false` in config to override.
 */
export function isServerCommand(args: string[]): boolean {
  if (args.length === 0) return false;
  const bin = path.basename(args[0]);
  return !BUILD_ONLY_COMMANDS.has(bin);
}

/** Normalize path separators to forward slashes for cross-platform matching. */
function normalizePath(p: string): string {
  return p.replace(/\\/g, "/");
}

function isErrnoException(err: unknown): err is NodeJS.ErrnoException {
  return err instanceof Error && "code" in err;
}

const KNOWN_TOP_KEYS = new Set([
  "name",
  "script",
  "appPort",
  "appPortStrategy",
  "appPortRange",
  "path",
  "proxy",
  "worktreeFlat",
  "worktreeBranch",
  "apps",
  "turbo",
]);
const KNOWN_APP_KEYS = new Set([
  "name",
  "script",
  "appPort",
  "appPortStrategy",
  "appPortRange",
  "path",
  "proxy",
  "worktreeFlat",
  "worktreeBranch",
]);

function validateWorktreeBranch(obj: Record<string, unknown>, key: string, configPath: string) {
  if (obj.worktreeBranch === undefined) return;
  if (!WORKTREE_BRANCH_MODES.includes(obj.worktreeBranch as WorktreeBranchMode)) {
    throw new ConfigValidationError(
      `"${key}" in ${configPath} must be one of: ${WORKTREE_BRANCH_MODES.map((m) => `"${m}"`).join(", ")}.`
    );
  }
}

/**
 * Validate the port-picking keys. `appPort` fixes the port outright, so a
 * strategy or range next to it in the same object has nothing to decide and is
 * rejected rather than silently ignored.
 */
function validateAppPortKeys(
  obj: Record<string, unknown>,
  prefix: string,
  configPath: string
): void {
  if (obj.appPortStrategy !== undefined) {
    if (
      typeof obj.appPortStrategy !== "string" ||
      !(APP_PORT_STRATEGIES as readonly string[]).includes(obj.appPortStrategy)
    ) {
      throw new ConfigValidationError(
        `"${prefix}appPortStrategy" in ${configPath} must be one of: ${APP_PORT_STRATEGIES.map((s) => `"${s}"`).join(", ")}.`
      );
    }
  }

  if (obj.appPortRange !== undefined) {
    const range = obj.appPortRange;
    const isPort = (value: unknown): value is number =>
      typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 65535;
    if (!Array.isArray(range) || range.length !== 2 || !isPort(range[0]) || !isPort(range[1])) {
      throw new ConfigValidationError(
        `"${prefix}appPortRange" in ${configPath} must be [min, max] with integers between 1 and 65535.`
      );
    }
    if (range[0] > range[1]) {
      throw new ConfigValidationError(
        `"${prefix}appPortRange" in ${configPath} must have min <= max.`
      );
    }
    if (range[0] < MIN_ASSIGNABLE_APP_PORT) {
      throw new ConfigValidationError(
        `"${prefix}appPortRange" in ${configPath} must start at ${MIN_ASSIGNABLE_APP_PORT} or higher, because apps cannot bind lower ports without privileges.`
      );
    }
  }

  if (
    obj.appPort !== undefined &&
    (obj.appPortStrategy !== undefined || obj.appPortRange !== undefined)
  ) {
    const other = obj.appPortStrategy !== undefined ? "appPortStrategy" : "appPortRange";
    throw new ConfigValidationError(
      `"${prefix}appPort" fixes the port, so "${prefix}${other}" has nothing to decide; set one of them in ${configPath}.`
    );
  }
}

function validatePathConfig(obj: Record<string, unknown>, key: string, configPath: string): void {
  if (obj.path === undefined) return;
  if (typeof obj.path !== "string") {
    throw new ConfigValidationError(`"${key}" in ${configPath} must be a string.`);
  }
  try {
    obj.path = normalizePathPrefix(obj.path);
  } catch (err) {
    throw new ConfigValidationError(`"${key}" in ${configPath}: ${(err as Error).message}`);
  }
}

function validateConfig(config: unknown, configPath: string): asserts config is PortlessConfig {
  if (typeof config !== "object" || config === null || Array.isArray(config)) {
    throw new ConfigValidationError(`${configPath} must be a JSON object.`);
  }

  const obj = config as Record<string, unknown>;

  if (obj.name !== undefined) {
    if (typeof obj.name !== "string" || !obj.name.trim()) {
      throw new ConfigValidationError(`"name" in ${configPath} must be a non-empty string.`);
    }
  }

  if (obj.script !== undefined) {
    if (typeof obj.script !== "string" || !obj.script.trim()) {
      throw new ConfigValidationError(`"script" in ${configPath} must be a non-empty string.`);
    }
  }

  if (obj.appPort !== undefined) {
    if (
      typeof obj.appPort !== "number" ||
      !Number.isInteger(obj.appPort) ||
      obj.appPort < 1 ||
      obj.appPort > 65535
    ) {
      throw new ConfigValidationError(
        `"appPort" in ${configPath} must be an integer between 1 and 65535.`
      );
    }
  }

  validateAppPortKeys(obj, "", configPath);
  validatePathConfig(obj, "path", configPath);

  if (obj.proxy !== undefined) {
    if (typeof obj.proxy !== "boolean") {
      throw new ConfigValidationError(`"proxy" in ${configPath} must be a boolean.`);
    }
  }

  if (obj.worktreeFlat !== undefined) {
    if (typeof obj.worktreeFlat !== "boolean") {
      throw new ConfigValidationError(`"worktreeFlat" in ${configPath} must be a boolean.`);
    }
  }

  validateWorktreeBranch(obj, "worktreeBranch", configPath);

  if (obj.turbo !== undefined) {
    if (typeof obj.turbo !== "boolean") {
      throw new ConfigValidationError(`"turbo" in ${configPath} must be a boolean.`);
    }
  }

  if (obj.apps !== undefined) {
    if (typeof obj.apps !== "object" || obj.apps === null || Array.isArray(obj.apps)) {
      throw new ConfigValidationError(`"apps" in ${configPath} must be an object.`);
    }
    for (const [key, value] of Object.entries(obj.apps as Record<string, unknown>)) {
      if (typeof value !== "object" || value === null || Array.isArray(value)) {
        throw new ConfigValidationError(`"apps.${key}" in ${configPath} must be an object.`);
      }
      validateAppConfig(value as Record<string, unknown>, `apps.${key}`, configPath);
    }
  }

  warnUnknownKeys(obj, KNOWN_TOP_KEYS, configPath);
}

function validateAppConfig(obj: Record<string, unknown>, prefix: string, configPath: string): void {
  if (obj.name !== undefined) {
    if (typeof obj.name !== "string" || !obj.name.trim()) {
      throw new ConfigValidationError(
        `"${prefix}.name" in ${configPath} must be a non-empty string.`
      );
    }
  }
  if (obj.script !== undefined) {
    if (typeof obj.script !== "string" || !obj.script.trim()) {
      throw new ConfigValidationError(
        `"${prefix}.script" in ${configPath} must be a non-empty string.`
      );
    }
  }
  if (obj.appPort !== undefined) {
    if (
      typeof obj.appPort !== "number" ||
      !Number.isInteger(obj.appPort) ||
      obj.appPort < 1 ||
      obj.appPort > 65535
    ) {
      throw new ConfigValidationError(
        `"${prefix}.appPort" in ${configPath} must be an integer between 1 and 65535.`
      );
    }
  }
  validateAppPortKeys(obj, `${prefix}.`, configPath);
  validatePathConfig(obj, `${prefix}.path`, configPath);
  if (obj.proxy !== undefined) {
    if (typeof obj.proxy !== "boolean") {
      throw new ConfigValidationError(`"${prefix}.proxy" in ${configPath} must be a boolean.`);
    }
  }

  if (obj.worktreeFlat !== undefined) {
    if (typeof obj.worktreeFlat !== "boolean") {
      throw new ConfigValidationError(
        `"${prefix}.worktreeFlat" in ${configPath} must be a boolean.`
      );
    }
  }

  validateWorktreeBranch(obj, `${prefix}.worktreeBranch`, configPath);

  warnUnknownKeys(obj, KNOWN_APP_KEYS, configPath, prefix);
}

function warnUnknownKeys(
  obj: Record<string, unknown>,
  known: Set<string>,
  configPath: string,
  prefix?: string
): void {
  for (const key of Object.keys(obj)) {
    if (!known.has(key)) {
      const label = prefix ? `"${prefix}.${key}"` : `"${key}"`;
      console.warn(
        `Warning: Unknown key ${label} in ${configPath}. Known keys: ${[...known].join(", ")}`
      );
    }
  }
}
