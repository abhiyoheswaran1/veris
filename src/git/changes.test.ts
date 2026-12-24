import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  anchorIgnoringAttestations,
  changedFiles,
  gitAnchor,
} from "./changes.js";

function initRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "veris-git-"));
  const run = (args: string[]) => execFileSync("git", args, { cwd: dir });
  run(["init", "-q"]);
  run(["config", "user.email", "t@t.dev"]);
  run(["config", "user.name", "t"]);
  writeFileSync(join(dir, "a.ts"), "export const a = 1;\n");
  run(["add", "."]);
  run(["commit", "-q", "-m", "init"]);
  return dir;
}

describe("changedFiles", () => {
  it("reports tracked modifications vs HEAD", async () => {
    const dir = initRepo();
    writeFileSync(join(dir, "a.ts"), "export const a = 2;\n");
    const cs = await changedFiles(dir);
    expect(cs.files).toContain("a.ts");
    expect(cs.base).toBeNull();
  }, 30000);

  it("reports untracked files", async () => {
    const dir = initRepo();
    writeFileSync(join(dir, "b.ts"), "export const b = 3;\n");
    const cs = await changedFiles(dir);
    expect(cs.files).toContain("b.ts");
  }, 30000);

  it("returns an empty set for a clean tree", async () => {
    const dir = initRepo();
    const cs = await changedFiles(dir);
    expect(cs.files).toEqual([]);
  }, 30000);

  it("SECURITY: rejects base refs starting with '-' or containing NUL (prevents git option injection like --output=...)", async () => {
    const dir = initRepo();
    const pwn = join(dir, "pwned.txt");
    await expect(
      changedFiles(dir, { base: `--output=${pwn}` }),
    ).rejects.toThrow(/invalid git base ref/);
    expect(existsSync(pwn)).toBe(false);
    await expect(changedFiles(dir, { base: "-p" })).rejects.toThrow(
      /invalid git base ref/,
    );
    await expect(changedFiles(dir, { base: "HEAD\0--stat" })).rejects.toThrow(
      /invalid git base ref/,
    );
  }, 30000);
});

describe("gitAnchor", () => {
  it("records a clean tree with commit and branch", async () => {
    const dir = initRepo();
    const anchor = await gitAnchor(dir);
    expect(anchor).not.toBeNull();
    expect(anchor?.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(anchor?.dirty).toBe(false);
    expect(anchor?.changedFiles).toBe(0);
  }, 30000);

  it("records a dirty tree with the changed-file count", async () => {
    const dir = initRepo();
    writeFileSync(join(dir, "a.ts"), "export const a = 2;\n");
    const anchor = await gitAnchor(dir);
    expect(anchor?.dirty).toBe(true);
    expect(anchor?.changedFiles).toBe(1);
  }, 30000);

  it("returns null outside a git repo", async () => {
    const dir = mkdtempSync(join(tmpdir(), "veris-nogit-"));
    expect(await gitAnchor(dir)).toBeNull();
  });
});

describe("anchorIgnoringAttestations", () => {
  it("stays clean when only a .veris/attestations/ file is untracked", async () => {
    const dir = initRepo();
    mkdirSync(join(dir, ".veris", "attestations"), { recursive: true });
    writeFileSync(join(dir, ".veris", "attestations", "x.att.json"), "{}\n");
    const anchor = await anchorIgnoringAttestations(dir);
    expect(anchor?.dirty).toBe(false);
    expect(anchor?.changedFiles).toBe(0);
  }, 30000);

  it("is dirty when a tracked source file changed", async () => {
    const dir = initRepo();
    mkdirSync(join(dir, ".veris", "attestations"), { recursive: true });
    writeFileSync(join(dir, ".veris", "attestations", "x.att.json"), "{}\n");
    writeFileSync(join(dir, "a.ts"), "export const a = 2;\n");
    const anchor = await anchorIgnoringAttestations(dir);
    expect(anchor?.dirty).toBe(true);
  }, 30000);

  it("returns null outside a git repo", async () => {
    const dir = mkdtempSync(join(tmpdir(), "veris-nogit-"));
    expect(await anchorIgnoringAttestations(dir)).toBeNull();
  });

  it("reports dirty when a staged change is reverted in the working tree (index differs from HEAD)", async () => {
    const dir = initRepo();
    const run = (args: string[]) => execFileSync("git", args, { cwd: dir });
    writeFileSync(join(dir, "a.ts"), "export const a = 999;\n");
    run(["add", "a.ts"]);
    // Restore working tree to HEAD while leaving the staged change in the index.
    writeFileSync(join(dir, "a.ts"), "export const a = 1;\n");
    const anchor = await anchorIgnoringAttestations(dir);
    expect(anchor?.dirty).toBe(true);
  }, 30000);

  it("reports dirty when an attestation file is staged instead of untracked", async () => {
    const dir = initRepo();
    const run = (args: string[]) => execFileSync("git", args, { cwd: dir });
    mkdirSync(join(dir, ".veris", "attestations"), { recursive: true });
    writeFileSync(join(dir, ".veris", "attestations", "x.att.json"), "{}\n");
    run(["add", ".veris/attestations/x.att.json"]);
    const anchor = await anchorIgnoringAttestations(dir);
    expect(anchor?.dirty).toBe(true);
  }, 30000);

  it("stays clean in a monorepo subdirectory when only that subdir's .veris/attestations/ is untracked", async () => {
    const dir = initRepo();
    const sub = join(dir, "packages", "app");
    mkdirSync(sub, { recursive: true });
    writeFileSync(join(sub, "index.ts"), "export const app = 1;\n");
    const run = (args: string[]) => execFileSync("git", args, { cwd: dir });
    run(["add", "."]);
    run(["commit", "-q", "-m", "add subpackage"]);

    mkdirSync(join(sub, ".veris", "attestations"), { recursive: true });
    writeFileSync(join(sub, ".veris", "attestations", "x.att.json"), "{}\n");
    const anchor = await anchorIgnoringAttestations(sub);
    expect(anchor?.dirty).toBe(false);
    expect(anchor?.changedFiles).toBe(0);
  }, 30000);
});
