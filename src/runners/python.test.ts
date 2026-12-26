import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Capability, Project } from "../core/model.js";
import { runners } from "./index.js";
import {
  flake8Runner,
  mypyRunner,
  pylintRunner,
  pyrightRunner,
  pytestRunner,
  ruffRunner,
} from "./python.js";

const project = { root: "/tmp/pyproj" } as Project;
const cap = (): Capability => ({
  id: "unit",
  language: "python",
  available: true,
  runner: "pytest",
});

describe("pytestRunner", () => {
  it("builds a python:unit check that runs pytest", () => {
    const check = pytestRunner.toCheck(project, cap());
    expect(check.id).toBe("unit");
    expect(check.language).toBe("python");
    expect(check.key).toBe("unit:python");
    expect(check.runner).toBe("pytest");
    // resolveBin with no .venv falls back to the bare tool name
    expect(check.cmd).toBe("pytest");
    expect(check.args).toEqual(["-q"]);
  });

  it("prefers a .venv/bin/pytest when the project has one", () => {
    const tmpProject = mkdtempSync(join(tmpdir(), "veris-py-venv-"));
    try {
      const binDir =
        process.platform === "win32"
          ? join(tmpProject, ".venv", "Scripts")
          : join(tmpProject, ".venv", "bin");
      const pytestBin =
        process.platform === "win32"
          ? join(binDir, "pytest.exe")
          : join(binDir, "pytest");
      mkdirSync(binDir, { recursive: true });
      writeFileSync(pytestBin, "#!/bin/sh\nexit 0\n");
      if (process.platform !== "win32") {
        chmodSync(pytestBin, 0o755);
      }
      const check = pytestRunner.toCheck(
        { root: tmpProject } as Project,
        cap(),
      );
      expect(check.cmd).toBe(pytestBin);
    } finally {
      rmSync(tmpProject, { recursive: true, force: true });
    }
  });

  it("reports pytest exit code 5 as skipped with no tests collected", async () => {
    const runDir = mkdtempSync(join(tmpdir(), "veris-py-exit5-"));
    try {
      const result = await pytestRunner.run(
        {
          id: "unit",
          language: "python",
          key: "unit:python",
          title: "Unit tests (Python)",
          runner: "pytest",
          cmd: process.execPath,
          args: [
            "-e",
            "process.stdout.write('no tests ran'); process.exitCode = 5;",
          ],
        },
        { root: runDir, runDir },
      );
      expect(result.status).toBe("skipped");
      expect(result.summary).toBe("no tests collected");
      expect(result.logRef).toBeTruthy();
    } finally {
      rmSync(runDir, { recursive: true, force: true });
    }
  }, 20000);

  it("reports pytest exit code 1 as failed", async () => {
    const runDir = mkdtempSync(join(tmpdir(), "veris-py-exit1-"));
    try {
      const result = await pytestRunner.run(
        {
          id: "unit",
          language: "python",
          key: "unit:python",
          title: "Unit tests (Python)",
          runner: "pytest",
          cmd: process.execPath,
          args: [
            "-e",
            "process.stderr.write('1 failed'); process.exitCode = 1;",
          ],
        },
        { root: runDir, runDir },
      );
      expect(result.status).toBe("failed");
      expect(result.summary).toBe("pytest failed");
      expect(result.outputTail).toContain("1 failed");
    } finally {
      rmSync(runDir, { recursive: true, force: true });
    }
  }, 20000);

  it("is registered under its runner name", () => {
    expect(runners.pytest).toBe(pytestRunner);
  });
});

describe("python types runners", () => {
  const typesCap = (runner: string): Capability => ({
    id: "types",
    language: "python",
    available: true,
    runner,
  });

  it("mypy builds a types:python check", () => {
    const check = mypyRunner.toCheck(project, typesCap("mypy"));
    expect(check.key).toBe("types:python");
    expect(check.cmd.endsWith("mypy")).toBe(true);
    expect(check.args).toEqual(["."]);
    expect(runners.mypy).toBe(mypyRunner);
  });

  it("pyright builds a types:python check", () => {
    const check = pyrightRunner.toCheck(project, typesCap("pyright"));
    expect(check.key).toBe("types:python");
    expect(check.cmd.endsWith("pyright")).toBe(true);
    expect(check.args).toEqual([]);
    expect(runners.pyright).toBe(pyrightRunner);
  });
});

describe("python lint runners", () => {
  const lintCap = (runner: string): Capability => ({
    id: "lint",
    language: "python",
    available: true,
    runner,
  });

  it("ruff builds a lint:python check", () => {
    const check = ruffRunner.toCheck(project, lintCap("ruff"));
    expect(check.key).toBe("lint:python");
    expect(check.cmd.endsWith("ruff")).toBe(true);
    expect(check.args).toEqual(["check", "."]);
  });

  it("flake8 and pylint build lint:python checks", () => {
    expect(flake8Runner.toCheck(project, lintCap("flake8")).args).toEqual([
      ".",
    ]);
    expect(pylintRunner.toCheck(project, lintCap("pylint")).args).toEqual([
      "--recursive=y",
      ".",
    ]);
  });

  it("all python lint runners are registered", () => {
    expect(runners.ruff).toBe(ruffRunner);
    expect(runners.flake8).toBe(flake8Runner);
    expect(runners.pylint).toBe(pylintRunner);
  });
});

describe("python runner integration", () => {
  it("every python runner name emitted by detection has a registered runner", () => {
    for (const name of [
      "pytest",
      "mypy",
      "pyright",
      "ruff",
      "flake8",
      "pylint",
    ]) {
      expect(runners[name]).toBeDefined();
    }
  });
});
