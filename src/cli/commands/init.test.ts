import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runInit } from "./init.js";

describe("runInit", () => {
  it("creates .veris/config.json and a gitignore, idempotently", async () => {
    const dir = mkdtempSync(join(tmpdir(), "veris-"));
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "x" }));
    expect(await runInit(dir)).toBe(0);
    expect(existsSync(join(dir, ".veris", "config.json"))).toBe(true);
    expect(existsSync(join(dir, ".veris", ".gitignore"))).toBe(true);
    // graph.json is untracked build output from `veris scan` — it must be
    // gitignored alongside runs/reports/cache so downstream repos stay clean.
    const gitignore = readFileSync(join(dir, ".veris", ".gitignore"), "utf8");
    expect(gitignore).toContain("graph.json");
    expect(gitignore).toContain("evidence/");
    // second run must not throw or overwrite
    expect(await runInit(dir)).toBe(0);
  });

  it("deduplicates capability IDs in config.json for polyglot repos", async () => {
    const dir = mkdtempSync(join(tmpdir(), "veris-poly-"));
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ name: "poly", devDependencies: { vitest: "^4.0.0" } }),
    );
    mkdirSync(join(dir, "node_modules", ".bin"), { recursive: true });
    writeFileSync(join(dir, "node_modules", ".bin", "vitest"), "#!/bin/sh\n");
    chmodSync(join(dir, "node_modules", ".bin", "vitest"), 0o755);

    writeFileSync(join(dir, "pyproject.toml"), "[project]\nname = 'poly'\n");
    mkdirSync(join(dir, ".venv", "bin"), { recursive: true });
    writeFileSync(join(dir, ".venv", "bin", "pytest"), "#!/bin/sh\n");
    chmodSync(join(dir, ".venv", "bin", "pytest"), 0o755);

    expect(await runInit(dir)).toBe(0);
    const cfg = JSON.parse(
      readFileSync(join(dir, ".veris", "config.json"), "utf8"),
    ) as { checks: string[] };
    expect(cfg.checks.filter((c) => c === "unit")).toHaveLength(1);
    expect(cfg.checks).toEqual([...new Set(cfg.checks)]);
  });
});

describe("runInit — policy", () => {
  it("writes a starter .veris/policy.json", async () => {
    const root = mkdtempSync(join(tmpdir(), "veris-init-pol-"));
    await runInit(root);
    const p = join(root, ".veris", "policy.json");
    expect(existsSync(p)).toBe(true);
    expect(JSON.parse(readFileSync(p, "utf8"))).toHaveProperty("require");
  });
});
