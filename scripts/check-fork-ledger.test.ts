import { describe, expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { analyzeForkLedger, parseLedgerCommitHashes, type ForkCommit } from "./check-fork-ledger";

const ledger = (rows: string) => `# Portless Fork Notes

## Fork-Only Commit Ledger

Current fork-owned commits and what they protect:

| Commit | Purpose |
| ------ | ------- |
${rows}

## Fork-Owned Invariants

The rest of the file can mention \`1234567\` without affecting the ledger.
`;

const commit = (
  hash: string,
  subject = "feat(proxy): add behavior",
  files: string[] = ["packages/portless/src/proxy.ts"]
): ForkCommit => ({ hash, subject, files });

describe("parseLedgerCommitHashes", () => {
  test("reads commit hashes only from the fork-only commit ledger table", () => {
    expect(
      parseLedgerCommitHashes(
        ledger(
          [
            "| `abc1234` | Added one fork behavior. |",
            "| `def5678` | Added another fork behavior. |",
          ].join("\n")
        )
      )
    ).toEqual(new Set(["abc1234", "def5678"]));
  });
});

describe("analyzeForkLedger", () => {
  test("reports fork commits missing from FORK.md", () => {
    const result = analyzeForkLedger({
      forkCommits: [commit("abc1234"), commit("def5678")],
      ledgerHashes: new Set(["abc1234"]),
      headHash: "def5678",
    });

    expect(result.missing).toEqual([commit("def5678")]);
    expect(result.unexpected).toEqual([]);
  });

  test("allows the current HEAD to be absent when it is a ledger-maintenance commit touching FORK.md", () => {
    const result = analyzeForkLedger({
      forkCommits: [
        commit("abc1234"),
        commit("def5678", "docs(fork): update fork-only ledger", ["FORK.md"]),
      ],
      ledgerHashes: new Set(["abc1234"]),
      headHash: "def5678",
    });

    expect(result.missing).toEqual([]);
    expect(result.allowedMissingHead?.hash).toBe("def5678");
  });

  test("does not exempt non-ledger HEAD commits", () => {
    const result = analyzeForkLedger({
      forkCommits: [commit("abc1234", "feat(proxy): add route guard", ["FORK.md"])],
      ledgerHashes: new Set(),
      headHash: "abc1234",
    });

    expect(result.missing).toEqual([
      commit("abc1234", "feat(proxy): add route guard", ["FORK.md"]),
    ]);
    expect(result.allowedMissingHead).toBeUndefined();
  });

  test("reports ledger hashes that are not in fork-only history", () => {
    const result = analyzeForkLedger({
      forkCommits: [commit("abc1234")],
      ledgerHashes: new Set(["abc1234", "def5678"]),
      headHash: "abc1234",
    });

    expect(result.missing).toEqual([]);
    expect(result.unexpected).toEqual(["def5678"]);
  });
});

test("defers only a content-free merge of an up-to-date ledger until the next sweep", () => {
  const cwd = mkdtempSync(join(tmpdir(), "portless-ledger-"));
  // A test run from a Git hook must never inherit the caller's index or working tree.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_"))
  );
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd, env, encoding: "utf8" }).trim();
  const check = () =>
    spawnSync(process.execPath, [join(import.meta.dir, "check-fork-ledger.ts")], {
      cwd,
      env,
      encoding: "utf8",
    });

  try {
    git("init", "-q", "-b", "main");
    git("config", "user.name", "Ledger Test");
    git("config", "user.email", "ledger@example.test");
    git("config", "commit.gpgsign", "false");
    git("commit", "--allow-empty", "-qm", "base");
    git("update-ref", "refs/remotes/upstream/main", "HEAD");
    const base = git("rev-parse", "HEAD");
    git("commit", "--allow-empty", "-qm", "feature");
    const feature = git("rev-parse", "--short", "HEAD");
    writeFileSync(join(cwd, "FORK.md"), ledger(`| \`${feature}\` | Feature. |`));
    git("add", "FORK.md");
    git("commit", "-qm", "docs(fork): update ledger");
    const tip = git("rev-parse", "HEAD");
    const merge = (tree: string, parent = base) =>
      git("commit-tree", tree, "-p", parent, "-p", tip, "-m", "Merge pull request");

    git("update-ref", "HEAD", merge("HEAD^{tree}"));
    expect(check().status).toBe(0);
    writeFileSync(join(cwd, "FORK.md"), ledger(""));
    expect(check().stderr).toContain(`${feature} feature`);
    git("restore", "FORK.md");
    git("commit", "--allow-empty", "-qm", "next change");
    const next = check();
    expect(next.stderr).toContain("Merge pull request");
    expect(next.stderr).toContain("docs(fork): update ledger");

    git("update-ref", "HEAD", merge(`${base}^{tree}`));
    expect(check().stderr).toContain("Merge pull request");
    const extra = git("commit-tree", `${base}^{tree}`, "-p", base, "-m", "extra work");
    git("update-ref", "HEAD", merge(`${tip}^{tree}`, extra));
    const divergent = check();
    expect(divergent.stderr).toContain("extra work");
    expect(divergent.stderr).toContain("Merge pull request");
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
