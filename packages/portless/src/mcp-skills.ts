import { createHash } from "node:crypto";

declare const __PORTLESS_SKILLS__: {
  frontmatter: { name: string; description: string; [key: string]: unknown };
  text: string;
}[];

export const SKILLS_EXTENSION = { "io.modelcontextprotocol/skills": { directoryRead: true } };

// Only the two public, build-time resources are addressable. Never resolve a
// client-supplied URI against the filesystem or the calling project's cwd.
const catalog = __PORTLESS_SKILLS__.map(({ frontmatter, text }) => {
  const directory = `skill://${frontmatter.name}`;
  const uri = `${directory}/SKILL.md`;
  const size = Buffer.byteLength(text);
  const digest = `sha256:${createHash("sha256").update(text).digest("hex")}`;
  const resource = { uri, mimeType: "text/markdown", size };
  return {
    directory,
    manifest: { uri, frontmatter, resources: [{ uri, size, digest }] },
    resource: { ...resource, name: frontmatter.name, description: frontmatter.description },
    child: { ...resource, name: "SKILL.md" },
    contents: [{ uri, mimeType: resource.mimeType, text }],
  };
});

type SkillResponse = { payload: Record<string, unknown>; extension: boolean } | { error: string };

export function skillResponse(method: string, params: unknown): SkillResponse | undefined {
  const args = params && typeof params === "object" ? (params as Record<string, unknown>) : {};
  const extension = method.startsWith("skills/") || method === "resources/directory/read";
  function list(key: string, items: unknown[]): SkillResponse {
    const cursor = args.cursor;
    if (
      cursor != null &&
      (typeof cursor !== "string" || !/^\d+$/.test(cursor) || Number(cursor) > items.length)
    ) {
      return { error: `Invalid ${method} cursor` };
    }
    return { payload: { [key]: items.slice(Number(cursor ?? 0)) }, extension };
  }
  switch (method) {
    case "skills/get":
    case "resources/read": {
      const entry = catalog.find((skill) => skill.manifest.uri === args.uri);
      if (!entry) return { error: "Expected a bundled skill URI" };
      return {
        payload: method === "skills/get" ? { skill: entry.manifest } : { contents: entry.contents },
        extension,
      };
    }
    case "skills/list":
      return list(
        "skills",
        catalog.map((skill) => skill.manifest)
      );
    case "resources/list":
      return list(
        "resources",
        catalog.map((skill) => skill.resource)
      );
    case "resources/templates/list":
      return list("resourceTemplates", []);
    case "resources/directory/read": {
      const entry = catalog.find((skill) => skill.directory === args.uri);
      return entry ? list("resources", [entry.child]) : { error: "Unknown skill directory URI" };
    }
  }
}
