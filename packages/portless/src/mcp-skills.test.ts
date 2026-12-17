import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";
import { createServer } from "./mcp.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI_PATH = path.resolve(__dirname, "../dist/cli.js");
const SKILLS_DIR = path.resolve(__dirname, "../../../skills");

type SkillEntry = {
  uri: string;
  frontmatter: { name: string; description: string; [key: string]: unknown };
  resources: { uri: string; digest: string; size: number }[];
};

async function call(profiles: string[], method: string, params?: unknown) {
  const server = createServer(profiles);
  const response = await server.handleLine(
    JSON.stringify({ jsonrpc: "2.0", id: 1, method, params })
  );
  return response as {
    result: {
      capabilities: unknown;
      skills: SkillEntry[];
      skill: SkillEntry;
      resources: { uri: string }[];
      contents: { uri: string; mimeType: string; text: string }[];
    };
    error?: { code: number };
  };
}

describe("skills over MCP", () => {
  const SKILL_NAMES = ["oauth", "portless"] as const;
  const skillsExtension = { "io.modelcontextprotocol/skills": { directoryRead: true } };
  const modern = {
    _meta: {
      "io.modelcontextprotocol/protocolVersion": "2026-07-28",
      "io.modelcontextprotocol/clientCapabilities": {},
    },
  };
  const skillUri = (name: string) => `skill://${name}/SKILL.md`;
  function checkout(name: string) {
    const text = fs.readFileSync(path.join(SKILLS_DIR, name, "SKILL.md"), "utf8");
    const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
    const frontmatter = parseYaml(match![1]) as {
      name: string;
      description: string;
    };
    return { text, frontmatter, uri: skillUri(name) };
  }
  it("advertises skills on modern discovery and 2025-11-25 initialize only", async () => {
    const legacyCapabilities = {
      tools: {},
      resources: {},
      extensions: skillsExtension,
    };
    const modernCapabilities = {
      tools: {},
      resources: {},
      extensions: {
        ...skillsExtension,
        "io.modelcontextprotocol/events": { listChanged: false },
      },
    };
    expect((await call(["core"], "server/discover", modern)).result.capabilities).toMatchObject(
      modernCapabilities
    );
    expect(
      (await call(["core"], "initialize", { protocolVersion: "2025-11-25" })).result.capabilities
    ).toMatchObject(legacyCapabilities);
    expect(
      (await call(["core"], "initialize", { protocolVersion: "2025-06-18" })).result.capabilities
    ).toEqual({ tools: {}, resources: {} });
    expect((await call(["core"], "skills/list")).result).toMatchObject({
      resultType: "complete",
      cacheScope: "public",
      ttlMs: expect.any(Number),
    });
  });
  it("round-trips manifests and exact checkout bytes", async () => {
    const listed = await call(["core"], "skills/list", modern);
    expect(listed.result.skills.map((skill) => skill.uri).sort()).toEqual(
      SKILL_NAMES.map(skillUri).sort()
    );
    for (const name of SKILL_NAMES) {
      const { text, frontmatter, uri } = checkout(name);
      const digest = `sha256:${createHash("sha256").update(text).digest("hex")}`;
      const resources = [{ uri, digest, size: Buffer.byteLength(text) }];
      const entry = { uri, frontmatter, resources };
      expect(listed.result.skills.find((skill) => skill.uri === uri)).toEqual(entry);
      expect((await call(["core"], "skills/get", { ...modern, uri })).result.skill).toEqual(entry);
      expect((await call(["core"], "resources/read", { ...modern, uri })).result.contents).toEqual([
        { uri, mimeType: "text/markdown", text },
      ]);
    }
    const resources = await call(["diagnostics"], "resources/list");
    const resourceUris = resources.result.resources.map(({ uri }) => uri).sort();
    expect(resourceUris).toEqual(SKILL_NAMES.map(skillUri));
    const legacyRead = await call(["core"], "resources/read", { uri: skillUri("oauth") });
    expect(legacyRead.result).not.toHaveProperty("resultType");
  });
  it("reads skill directories and returns no resource templates", async () => {
    expect(
      (await call(["core"], "resources/directory/read", { ...modern, uri: "skill://oauth" })).result
    ).toMatchObject({
      resultType: "complete",
      resources: [{ uri: skillUri("oauth"), name: "SKILL.md", mimeType: "text/markdown" }],
    });
    expect((await call(["core"], "resources/templates/list", modern)).result).toMatchObject({
      resultType: "complete",
      resourceTemplates: [],
    });
  });
  it("serves the embedded bytes from the built CLI outside the checkout", () => {
    const { uri, text } = checkout("portless");
    const request = { jsonrpc: "2.0", id: 1, method: "resources/read", params: { uri } };
    const proc = spawnSync(process.execPath, [CLI_PATH, "mcp"], {
      cwd: os.tmpdir(),
      input: JSON.stringify(request) + "\n",
      encoding: "utf8",
      timeout: 10000,
    });
    expect(proc.status, proc.stderr).toBe(0);
    expect(JSON.parse(proc.stdout)).toMatchObject({ id: 1, result: { contents: [{ uri, text }] } });
  });
  it.each([
    ["skills/get", { uri: "skill://missing/SKILL.md" }],
    ["skills/get", { uri: "skill://oauth/../portless/SKILL.md" }],
    ["resources/read", { uri: "skill://missing/SKILL.md" }],
    ["resources/directory/read", { uri: skillUri("oauth") }],
    ["resources/directory/read", { uri: "skill://missing" }],
    ["skills/list", { cursor: "abc" }],
    ["skills/list", { cursor: 3 }],
    ["skills/list", { cursor: "3" }],
    ["resources/read", { uri: "skill://portless-fork-sync/SKILL.md" }],
    ["resources/read", { uri: "file:///etc/hosts" }],
  ])("rejects invalid %s input %j", async (method, params) => {
    expect((await call(["core"], method, { ...modern, ...params })).error?.code).toBe(-32602);
  });
});
