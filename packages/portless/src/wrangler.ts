import * as fs from "node:fs";
import * as path from "node:path";

function optionName(token: string): string {
  const eq = token.indexOf("=");
  return eq === -1 ? token : token.slice(0, eq);
}

function optionInlineValue(token: string): string | undefined {
  const eq = token.indexOf("=");
  return eq === -1 ? undefined : token.slice(eq + 1);
}

function findWranglerConfig(cwd: string): string | undefined {
  let dir = path.resolve(cwd);
  for (;;) {
    for (const name of ["wrangler.json", "wrangler.jsonc", "wrangler.toml"]) {
      const config = path.join(dir, name);
      if (fs.existsSync(config)) return config;
    }
    const parent = path.dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

type WranglerConfig = {
  dev?: { inspector_port?: unknown };
};

function jsonSetsInspectorPort(content: string): boolean {
  const withoutComments = content.replace(
    /"(?:\\[\s\S]|[^"\\])*"|\/\/[^\r\n]*|\/\*[\s\S]*?(?:\*\/|$)/g,
    (token) => (token.startsWith('"') ? token : " ")
  );
  const json = withoutComments.replace(/"(?:\\[\s\S]|[^"\\])*"|,(?=\s*[}\]])/g, (token) =>
    token === "," ? "" : token
  );
  try {
    const config = JSON.parse(json) as WranglerConfig | null;
    return config?.dev?.inspector_port !== undefined;
  } catch {
    return /(?:^|[\s{,"'.])inspector_port["']?\s*[:=]/m.test(withoutComments);
  }
}

const TOML_KEY_PART = String.raw`(?:[\w-]+|"(?:\\.|[^"\\])*"|'[^']*')`;
const TOML_KEY_PATH = String.raw`${TOML_KEY_PART}(?:\s*\.\s*${TOML_KEY_PART})*`;
const TOML_SECTION = new RegExp(String.raw`^\[\s*(${TOML_KEY_PATH})\s*\]$`);
const TOML_ASSIGNMENT = new RegExp(String.raw`^(${TOML_KEY_PATH})\s*=`);

function tomlKeyParts(key: string): string[] {
  return Array.from(key.matchAll(new RegExp(TOML_KEY_PART, "g")), ([part]) =>
    part.startsWith('"') || part.startsWith("'") ? part.slice(1, -1) : part
  );
}

function isWranglerDevPath(parts: readonly string[]): boolean {
  return parts.length === 1 && parts[0] === "dev";
}

function inlineDevTableSetsInspectorPort(value: string): boolean {
  if (!value.startsWith("{")) return false;
  let depth = 0;
  for (const match of value.matchAll(/"(?:\\.|[^"\\])*"|'[^']*'|[{},[\]]/g)) {
    const token = match[0];
    if (token === "{" || token === "[") depth++;
    if (token === "}" || token === "]") depth--;
    if (depth === 0) break;
    if (depth !== 1 || (token !== "{" && token !== ",")) continue;
    const key = TOML_ASSIGNMENT.exec(value.slice(match.index + 1).trimStart())?.[1];
    if (key !== undefined && tomlKeyParts(key).join(".") === "inspector_port") return true;
  }
  return false;
}

function tomlSetsInspectorPort(content: string): boolean {
  const source = content.replace(
    /"""(?:\\[\s\S]|(?!""")[^\\])*(?:"""|$)|'{3}(?:(?!'{3})[\s\S])*(?:'{3}|$)|"(?:\\.|[^"\\\r\n])*"|'[^'\r\n]*'|#[^\r\n]*/g,
    (token) =>
      token.startsWith("#") ? "" : token.includes("\n") ? token.replace(/[^\r\n]+/g, "?") : token
  );
  let section: string[] | null = [];
  for (const raw of source.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith("[")) {
      const header = TOML_SECTION.exec(line)?.[1];
      section = header === undefined ? null : tomlKeyParts(header);
      continue;
    }
    if (!section) continue;
    const assignment = TOML_ASSIGNMENT.exec(line);
    if (!assignment) continue;
    const parts = [...section, ...tomlKeyParts(assignment[1])];
    if (parts.at(-1) === "inspector_port" && isWranglerDevPath(parts.slice(0, -1))) return true;
    if (
      isWranglerDevPath(parts) &&
      inlineDevTableSetsInspectorPort(line.slice(assignment[0].length).trimStart())
    )
      return true;
  }
  return false;
}

export function wranglerConfigSetsInspectorPort(
  frameworkArgs: readonly string[],
  cwd: string
): boolean {
  let explicitConfig = false;
  let configPath: string | undefined;
  let wranglerCwd: string | undefined;
  for (let i = 0; i < frameworkArgs.length; i++) {
    const token = frameworkArgs[i];
    const option = optionName(token);
    if (option !== "-c" && option !== "--config" && option !== "--cwd") continue;
    let value = optionInlineValue(token);
    if (
      value === undefined &&
      frameworkArgs[i + 1] !== undefined &&
      !frameworkArgs[i + 1].startsWith("-")
    ) {
      value = frameworkArgs[++i];
    }
    if (option === "--cwd") {
      wranglerCwd = value;
    } else {
      explicitConfig = true;
      configPath = value;
    }
  }

  const effectiveCwd = wranglerCwd ? path.resolve(cwd, wranglerCwd) : cwd;
  const config = explicitConfig
    ? configPath
      ? path.resolve(effectiveCwd, configPath)
      : undefined
    : findWranglerConfig(effectiveCwd);
  if (!config) return false;
  try {
    const content = fs.readFileSync(config, "utf8");
    const ext = path.extname(config).toLowerCase();
    return ext === ".json" || ext === ".jsonc"
      ? jsonSetsInspectorPort(content)
      : tomlSetsInspectorPort(content);
  } catch {
    return false;
  }
}
