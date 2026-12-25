import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { detectPython } from "./detect-python.js";

function pyRepo(markers: string[] = ["pyproject.toml"]): string {
  const root = mkdtempSync(join(tmpdir(), "veris-py-"));
  for (const m of markers) writeFileSync(join(root, m), "");
  return root;
}

function installVenvTool(
  root: string,
  name: string,
  venvDir = ".venv",
): void {
  const bin = join(root, venvDir, "bin");
  mkdirSync(bin, { recursive: true });
  const p = join(bin, name);
  writeFileSync(p, "#!/bin/sh\n");
  chmodSync(p, 0o755);
}

function withIsolatedPath(tools: string[], fn: () => void): void {
  const dir = mkdtempSync(join(tmpdir(), "veris-pypath-"));
  for (const name of tools) {
    const p = join(dir, name);
    writeFileSync(p, "#!/bin/sh\n");
    chmodSync(p, 0o755);
  }
  const prev = process.env.PATH;
  process.env.PATH = dir;
  try {
    fn();
  } finally {
    if (prev === undefined) delete process.env.PATH;
    else process.env.PATH = prev;
  }
}

describe("detectPython", () => {
  it("returns [] when there is no python marker", () => {
    const root = mkdtempSync(join(tmpdir(), "veris-none-"));
    expect(detectPython(root)).toEqual([]);
  });

  it("returns [] when pyproject.toml is a directory", () => {
    const root = mkdtempSync(join(tmpdir(), "veris-pydir-"));
    mkdirSync(join(root, "pyproject.toml"));
    expect(detectPython(root)).toEqual([]);
  });

  it("returns [] when python is disabled in config", () => {
    const root = pyRepo();
    expect(detectPython(root, { languages: { python: false } })).toEqual([]);
  });

  it("marks unit available with pytest when pytest is installed", () => {
    const root = pyRepo();
    installVenvTool(root, "pytest");
    const caps = detectPython(root);
    const unit = caps.find((c) => c.id === "unit");
    expect(unit).toMatchObject({
      id: "unit",
      language: "python",
      available: true,
      runner: "pytest",
    });
  });

  it("marks unit unavailable with a reason when pytest is missing", () => {
    const root = pyRepo();
    withIsolatedPath([], () => {
      const caps = detectPython(root);
      const unit = caps.find((c) => c.id === "unit");
      expect(unit?.available).toBe(false);
      expect(unit?.reason).toContain("pytest");
      expect(caps.find((c) => c.id === "types")).toMatchObject({
        available: false,
        reason:
          "Python detected; no types tool installed (looked for mypy / pyright)",
      });
      expect(caps.find((c) => c.id === "lint")).toMatchObject({
        available: false,
        reason:
          "Python detected; no lint tool installed (looked for ruff / flake8 / pylint)",
      });
    });
  });

  it("prefers mypy over pyright for types", () => {
    const root = pyRepo();
    installVenvTool(root, "mypy");
    installVenvTool(root, "pyright");
    const types = detectPython(root).find((c) => c.id === "types");
    expect(types?.runner).toBe("mypy");
  });

  it("prefers ruff > flake8 > pylint for lint", () => {
    withIsolatedPath([], () => {
      const all = pyRepo();
      installVenvTool(all, "pylint");
      installVenvTool(all, "flake8");
      installVenvTool(all, "ruff");
      expect(detectPython(all).find((c) => c.id === "lint")?.runner).toBe(
        "ruff",
      );

      const flake8AndPylint = pyRepo();
      installVenvTool(flake8AndPylint, "pylint");
      installVenvTool(flake8AndPylint, "flake8");
      expect(
        detectPython(flake8AndPylint).find((c) => c.id === "lint")?.runner,
      ).toBe("flake8");

      const pylintOnly = pyRepo();
      installVenvTool(pylintOnly, "pylint");
      expect(
        detectPython(pylintOnly).find((c) => c.id === "lint")?.runner,
      ).toBe("pylint");
    });
  });

  it("prefers project .venv tools over higher-priority tools on PATH", () => {
    const root = pyRepo();
    installVenvTool(root, "flake8");
    installVenvTool(root, "pyright");
    withIsolatedPath(["ruff", "mypy"], () => {
      const caps = detectPython(root);
      expect(caps.find((c) => c.id === "lint")).toMatchObject({
        available: true,
        runner: "flake8",
      });
      expect(caps.find((c) => c.id === "types")).toMatchObject({
        available: true,
        runner: "pyright",
      });
    });
  });

  it("resolves tools from venv/bin", () => {
    const root = pyRepo();
    installVenvTool(root, "pytest", "venv");
    installVenvTool(root, "ruff", "venv");
    withIsolatedPath([], () => {
      const caps = detectPython(root);
      expect(caps.find((c) => c.id === "unit")).toMatchObject({
        available: true,
        runner: "pytest",
      });
      expect(caps.find((c) => c.id === "lint")).toMatchObject({
        available: true,
        runner: "ruff",
      });
    });
  });

  it("honors a tools override for lint", () => {
    const root = pyRepo();
    installVenvTool(root, "flake8");
    const lint = detectPython(root, {
      tools: { python: { lint: "flake8" } },
    }).find((c) => c.id === "lint");
    expect(lint).toMatchObject({ runner: "flake8", available: true });
  });

  it("marks configured override unavailable with a reason when missing", () => {
    const root = pyRepo();
    withIsolatedPath([], () => {
      const lint = detectPython(root, {
        tools: { python: { lint: "pylint" } },
      }).find((c) => c.id === "lint");
      expect(lint).toMatchObject({
        available: false,
        runner: "pylint",
        reason: "Python detected; configured pylint not installed",
      });
    });
  });

  it("detects via requirements.txt, setup.py, and setup.cfg too", () => {
    expect(detectPython(pyRepo(["requirements.txt"])).length).toBe(3);
    expect(detectPython(pyRepo(["setup.py"])).length).toBe(3);
    expect(detectPython(pyRepo(["setup.cfg"])).length).toBe(3);
  });
});
