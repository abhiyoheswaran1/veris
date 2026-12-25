import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Project } from "./model.js";
import {
  affectedProject,
  resolveChecks,
  verifyProject,
} from "./orchestrate.js";

function project(browserAvailable: boolean): Project {
  return {
    root: "/x",
    packageManager: "npm",
    frameworks: [],
    languages: [],
    scripts: {},
    capabilities: [
      { id: "unit", language: "js", available: true, runner: "vitest" },
      {
        id: "browser",
        language: "js",
        available: browserAvailable,
        runner: "playwright",
      },
    ],
  };
}

describe("resolveChecks", () => {
  it("uses the default set by default", () => {
    expect(resolveChecks(undefined, project(true), {})).toEqual([
      "types",
      "lint",
      "unit",
    ]);
  });
  it("appends browser only when --browser and available", () => {
    expect(
      resolveChecks(undefined, project(true), { browser: true }),
    ).toContain("browser");
    expect(
      resolveChecks(undefined, project(false), { browser: true }),
    ).not.toContain("browser");
  });
});

describe("verifyProject / affectedProject on a tiny git repo", () => {
  function tinyRepo(): string {
    const dir = mkdtempSync(join(tmpdir(), "veris-orch-"));
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "t" }));
    writeFileSync(join(dir, "a.js"), "export const a = 1;\n");
    const run = (args: string[]) => execFileSync("git", args, { cwd: dir });
    run(["init", "-q"]);
    run(["config", "user.email", "t@t.co"]);
    run(["config", "user.name", "t"]);
    run(["add", "."]);
    run(["commit", "-qm", "init"]);
    return dir;
  }

  it("verifyProject returns a run and a matching record", async () => {
    const dir = tinyRepo();
    const { run, record } = await verifyProject(dir);
    expect(run.verdict.state).toBeDefined();
    expect(record.digest).toMatch(/^sha256:/);
    expect(record.id).toBe(run.id);
  }, 30000);

  it("affectedProject reports nothing affected on a clean tree", async () => {
    const dir = tinyRepo();
    const outcome = await affectedProject(dir);
    expect(outcome.nothingAffected).toBe(true);
    expect(outcome.note).toContain("Nothing affected");
  }, 30000);

  it("verifyProject does not count an untracked attestation as dirty", async () => {
    const dir = tinyRepo();
    mkdirSync(join(dir, ".veris", "attestations"), { recursive: true });
    writeFileSync(
      join(dir, ".veris", "attestations", "x.att.json"),
      JSON.stringify({ fake: true }),
    );
    const { record } = await verifyProject(dir);
    expect(record.git?.dirty).toBe(false);
  }, 30000);

  it("verifyProject records dirty when a real source file is dirty", async () => {
    const dir = tinyRepo();
    writeFileSync(join(dir, "a.js"), "export const a = 2;\n");
    const { record } = await verifyProject(dir);
    expect(record.git?.dirty).toBe(true);
  }, 30000);

  function polyglotRepo(config?: { checks: string[] }): string {
    const dir = mkdtempSync(join(tmpdir(), "veris-orch-poly-"));
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "t" }));
    writeFileSync(join(dir, "pyproject.toml"), '[project]\nname = "t"\n');
    writeFileSync(join(dir, "a.js"), "export const a = 1;\n");
    mkdirSync(join(dir, ".venv", "bin"), { recursive: true });
    for (const bin of ["pytest", "ruff"]) {
      const binPath = join(dir, ".venv", "bin", bin);
      writeFileSync(binPath, "#!/bin/sh\nexit 0\n");
      chmodSync(binPath, 0o755);
    }
    if (config) {
      mkdirSync(join(dir, ".veris"), { recursive: true });
      writeFileSync(
        join(dir, ".veris", "config.json"),
        JSON.stringify(config),
      );
    }
    const run = (args: string[]) => execFileSync("git", args, { cwd: dir });
    run(["init", "-q"]);
    run(["config", "user.email", "t@t.co"]);
    run(["config", "user.name", "t"]);
    run(["add", "."]);
    run(["commit", "-qm", "init"]);
    return dir;
  }

  it("affectedProject runs affected checks on a dirty tree and resolves available polyglot unitRunner", async () => {
    const dir = polyglotRepo();
    writeFileSync(join(dir, "a.js"), "export const a = 2;\n");
    const outcome = await affectedProject(dir);
    expect(outcome.nothingAffected).toBe(false);
    expect(outcome.changedCount).toBe(1);
    expect(outcome.run?.scope).toEqual({ kind: "affected", changedCount: 1 });
    expect(outcome.record?.digest).toMatch(/^sha256:/);
    expect(outcome.run?.results.map((r) => r.checkId).sort()).toEqual([
      "lint:js",
      "lint:python",
      "unit:js",
      "unit:python",
    ]);
    expect(
      outcome.run?.results.find((r) => r.checkId === "unit:python")?.status,
    ).toBe("passed");
    expect(
      outcome.run?.results.find((r) => r.checkId === "lint:python")?.status,
    ).toBe("passed");
    expect(outcome.note).toContain("pytest");
    expect(outcome.note).toContain("does not support file filtering");
  }, 30000);

  it("affectedProject respects .veris/config.json checks filter", async () => {
    const dir = polyglotRepo({ checks: ["unit"] });
    writeFileSync(join(dir, "a.js"), "export const a = 2;\n");
    const outcome = await affectedProject(dir);
    expect(outcome.nothingAffected).toBe(false);
    expect(outcome.run?.results.map((r) => r.checkId).sort()).toEqual([
      "unit:js",
      "unit:python",
    ]);
    expect(
      outcome.run?.results.find((r) => r.checkId === "unit:python")?.status,
    ).toBe("passed");
    expect(
      outcome.run?.results.find((r) => r.checkId === "unit:js")?.status,
    ).toBe("skipped");
    expect(outcome.note).toContain("pytest");
  }, 30000);

  it("affectedProject returns nothingAffected when config.checks filters out all affected checks", async () => {
    const dir = polyglotRepo({ checks: ["types"] });
    writeFileSync(join(dir, "a.js"), "export const a = 2;\n");
    const outcome = await affectedProject(dir);
    expect(outcome.nothingAffected).toBe(true);
    expect(outcome.changedCount).toBe(1);
    expect(outcome.run).toBeUndefined();
  }, 30000);
});
