import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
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
    await expect(changedFiles(dir, { base: "" })).rejects.toThrow(
      /invalid git base ref/,
    );
  }, 30000);

  it("reports changes against a valid --base ref", async () => {
    const dir = initRepo();
    const run = (args: string[]) => execFileSync("git", args, { cwd: dir });
    writeFileSync(join(dir, "b.ts"), "export const b = 2;\n");
    run(["add", "b.ts"]);
    run(["commit", "-q", "-m", "second"]);
    const cs = await changedFiles(dir, { base: "HEAD~1" });
    expect(cs.files).toEqual(["b.ts"]);
    expect(cs.base).toBe("HEAD~1");
  }, 30000);

  it("rejects when --base ref does not exist", async () => {
    const dir = initRepo();
    await expect(
      changedFiles(dir, { base: "refs/heads/does-not-exist" }),
    ).rejects.toThrow(/git diff failed/);
  }, 30000);

  it("rejects in a shallow clone when HEAD~1 is missing", async () => {
    const origin = initRepo();
    const runOrigin = (args: string[]) =>
      execFileSync("git", args, { cwd: origin });
    writeFileSync(join(origin, "b.ts"), "export const b = 2;\n");
    runOrigin(["add", "b.ts"]);
    runOrigin(["commit", "-q", "-m", "second"]);

    const shallow = mkdtempSync(join(tmpdir(), "veris-shallow-"));
    execFileSync("git", [
      "clone",
      "-q",
      "--depth=1",
      "--no-local",
      origin,
      shallow,
    ]);
    await expect(changedFiles(shallow, { base: "HEAD~1" })).rejects.toThrow(
      /git diff failed/,
    );
  }, 30000);

  it("returns staged and untracked files on an unborn HEAD", async () => {
    const dir = mkdtempSync(join(tmpdir(), "veris-unborn-"));
    const run = (args: string[]) => execFileSync("git", args, { cwd: dir });
    run(["init", "-q"]);
    writeFileSync(join(dir, "staged.ts"), "export const s = 1;\n");
    run(["add", "staged.ts"]);
    writeFileSync(join(dir, "untracked.ts"), "export const u = 1;\n");
    const cs = await changedFiles(dir);
    expect(cs.files).toEqual(["staged.ts", "untracked.ts"]);
    expect(cs.base).toBeNull();
  }, 30000);

  it("rejects outside a git repository", async () => {
    const dir = mkdtempSync(join(tmpdir(), "veris-nogit-"));
    await expect(changedFiles(dir)).rejects.toThrow(/not a git repository/);
  }, 30000);

  it("emits both old and new paths on renames (.ts -> .ts and .ts -> .md)", async () => {
    const dir = initRepo();
    const run = (args: string[]) => execFileSync("git", args, { cwd: dir });
    run(["mv", "a.ts", "renamed.ts"]);
    const csTs = await changedFiles(dir);
    expect(csTs.files).toEqual(["a.ts", "renamed.ts"]);

    mkdirSync(join(dir, "docs"), { recursive: true });
    run(["mv", "renamed.ts", "docs/a.md"]);
    const csMd = await changedFiles(dir);
    expect(csMd.files).toEqual(["a.ts", "docs/a.md"]);
  }, 30000);

  it("reports deleted tracked files", async () => {
    const dir = initRepo();
    unlinkSync(join(dir, "a.ts"));
    const cs = await changedFiles(dir);
    expect(cs.files).toEqual(["a.ts"]);
  }, 30000);

  it("preserves filenames with internal, leading, and trailing spaces and non-ASCII UTF-8", async () => {
    const dir = initRepo();
    const run = (args: string[]) => execFileSync("git", args, { cwd: dir });
    const spaced = " lead and trail .ts";
    const utf8 = "src/café.ts";
    mkdirSync(join(dir, "src"), { recursive: true });
    writeFileSync(join(dir, spaced), "export const s = 1;\n");
    writeFileSync(join(dir, utf8), "export const c = 1;\n");
    run(["add", spaced, utf8]);
    run(["commit", "-q", "-m", "add special names"]);

    writeFileSync(join(dir, spaced), "export const s = 2;\n");
    writeFileSync(join(dir, utf8), "export const c = 2;\n");
    const cs = await changedFiles(dir);
    expect(cs.files).toEqual([spaced, utf8].sort());
  }, 30000);

  it("reports tracked and untracked files on a detached HEAD", async () => {
    const dir = initRepo();
    const run = (args: string[]) => execFileSync("git", args, { cwd: dir });
    run(["checkout", "-q", "--detach", "HEAD"]);
    writeFileSync(join(dir, "a.ts"), "export const a = 2;\n");
    writeFileSync(join(dir, "b.ts"), "export const b = 3;\n");
    const cs = await changedFiles(dir);
    expect(cs.files).toEqual(["a.ts", "b.ts"]);
    expect(cs.base).toBeNull();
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

  it("records branch as HEAD on a detached HEAD", async () => {
    const dir = initRepo();
    const run = (args: string[]) => execFileSync("git", args, { cwd: dir });
    run(["checkout", "-q", "--detach", "HEAD"]);
    const anchor = await gitAnchor(dir);
    expect(anchor?.branch).toBe("HEAD");
    expect(anchor?.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(anchor?.dirty).toBe(false);
    expect(anchor?.changedFiles).toBe(0);

    writeFileSync(join(dir, "a.ts"), "export const a = 2;\n");
    writeFileSync(join(dir, "u.ts"), "export const u = 1;\n");
    const dirtyAnchor = await gitAnchor(dir);
    expect(dirtyAnchor?.branch).toBe("HEAD");
    expect(dirtyAnchor?.dirty).toBe(true);
    expect(dirtyAnchor?.changedFiles).toBe(2);
  }, 30000);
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

  it("reports dirty count accurately when a tracked file is renamed alongside untracked attestations", async () => {
    const dir = initRepo();
    const run = (args: string[]) => execFileSync("git", args, { cwd: dir });
    mkdirSync(join(dir, ".veris", "attestations"), { recursive: true });
    writeFileSync(join(dir, ".veris", "attestations", "x.att.json"), "{}\n");
    run(["mv", "a.ts", "renamed.ts"]);
    const anchor = await anchorIgnoringAttestations(dir);
    expect(anchor?.dirty).toBe(true);
    expect(anchor?.changedFiles).toBe(1);
  }, 30000);

  it("reports dirty for non-ASCII and space-containing filenames alongside untracked attestations", async () => {
    const dir = initRepo();
    const run = (args: string[]) => execFileSync("git", args, { cwd: dir });
    const utf8 = "src/café.ts";
    const spaced = " lead space .ts";
    mkdirSync(join(dir, "src"), { recursive: true });
    writeFileSync(join(dir, utf8), "export const c = 1;\n");
    writeFileSync(join(dir, spaced), "export const s = 1;\n");
    run(["add", utf8, spaced]);
    run(["commit", "-q", "-m", "add special names"]);

    mkdirSync(join(dir, ".veris", "attestations"), { recursive: true });
    writeFileSync(join(dir, ".veris", "attestations", "x.att.json"), "{}\n");
    run(["mv", utf8, "src/café renamed.ts"]);
    writeFileSync(join(dir, spaced), "export const s = 2;\n");

    const anchor = await anchorIgnoringAttestations(dir);
    expect(anchor?.dirty).toBe(true);
    expect(anchor?.changedFiles).toBe(2);
  }, 30000);
});
