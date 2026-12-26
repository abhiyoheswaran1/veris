import { existsSync, mkdtempSync, readFileSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ensureDir, readJsonIfExists, writeIfAbsent } from "./fs-safe.js";

describe("fs-safe", () => {
  it("writeIfAbsent writes once and refuses to overwrite", async () => {
    const dir = mkdtempSync(join(tmpdir(), "veris-"));
    const f = join(dir, "a.txt");
    expect(await writeIfAbsent(f, "first")).toBe(true);
    expect(await writeIfAbsent(f, "second")).toBe(false);
    expect(readFileSync(f, "utf8")).toBe("first");
  });

  it("writeIfAbsent handles concurrent writers atomically without overwriting", async () => {
    const dir = mkdtempSync(join(tmpdir(), "veris-"));
    const f = join(dir, "race.txt");
    const [r1, r2] = await Promise.all([
      writeIfAbsent(f, "a"),
      writeIfAbsent(f, "b"),
    ]);
    expect([r1, r2].filter(Boolean)).toHaveLength(1);
    expect([r1, r2].filter((r) => !r)).toHaveLength(1);
    expect(readFileSync(f, "utf8")).toBe(r1 ? "a" : "b");
  });

  it("writeIfAbsent refuses a dangling symlink without creating its target (POSIX)", async () => {
    if (process.platform === "win32") return;
    const dir = mkdtempSync(join(tmpdir(), "veris-"));
    const outsideTarget = join(dir, "target.txt");
    const link = join(dir, "dangling.txt");
    symlinkSync(outsideTarget, link);
    expect(await writeIfAbsent(link, "secret")).toBe(false);
    expect(existsSync(outsideTarget)).toBe(false);
  });

  it("readJsonIfExists returns null when missing", async () => {
    const dir = mkdtempSync(join(tmpdir(), "veris-"));
    expect(await readJsonIfExists(join(dir, "none.json"))).toBeNull();
  });

  it("ensureDir is idempotent", async () => {
    const dir = mkdtempSync(join(tmpdir(), "veris-"));
    const nested = join(dir, "x", "y");
    await ensureDir(nested);
    await ensureDir(nested);
    expect(await writeIfAbsent(join(nested, "z.txt"), "ok")).toBe(true);
  });
});
