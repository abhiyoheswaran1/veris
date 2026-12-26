import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { binExists, resolveBin, searchDirs } from "./resolve-bin.js";

function tmp(): string {
  return mkdtempSync(join(tmpdir(), "veris-bin-"));
}

describe("resolveBin", () => {
  it("returns the node_modules/.bin path for js when not found anywhere", () => {
    const root = tmp();
    const prev = process.env.PATH;
    process.env.PATH = "";
    try {
      expect(resolveBin(root, "js", "tsc")).toBe(
        join(root, "node_modules", ".bin", "tsc"),
      );
    } finally {
      process.env.PATH = prev;
    }
  });

  it("prefers a .venv path for python when it is executable", () => {
    const root = tmp();
    mkdirSync(join(root, ".venv", "bin"), { recursive: true });
    const binPath = join(root, ".venv", "bin", "pytest");
    writeFileSync(binPath, "#!/bin/sh\n");
    chmodSync(binPath, 0o755);
    expect(resolveBin(root, "python", "pytest")).toBe(binPath);
  });

  it("falls back to the bare name for python without a venv or PATH match", () => {
    const root = tmp();
    const prev = process.env.PATH;
    process.env.PATH = "";
    try {
      expect(resolveBin(root, "python", "pytest")).toBe("pytest");
    } finally {
      process.env.PATH = prev;
    }
  });

  it("returns the bare name for go when not on PATH", () => {
    const prev = process.env.PATH;
    process.env.PATH = "";
    try {
      expect(resolveBin(tmp(), "go", "go")).toBe("go");
    } finally {
      process.env.PATH = prev;
    }
  });

  it("skips a directory colliding with the tool name and resolves an executable on PATH", () => {
    const root = tmp();
    mkdirSync(join(root, ".venv", "bin", "pytest"), { recursive: true });
    const pathDir = mkdtempSync(join(tmpdir(), "veris-path-"));
    const realBin = join(pathDir, "pytest");
    writeFileSync(realBin, "#!/bin/sh\n");
    chmodSync(realBin, 0o755);
    const prev = process.env.PATH;
    process.env.PATH = pathDir;
    try {
      expect(resolveBin(root, "python", "pytest")).toBe(realBin);
    } finally {
      process.env.PATH = prev;
    }
  });

  it("resolves PATH-installed .cmd tools with extension on win32", () => {
    const root = tmp();
    const pathDir = mkdtempSync(join(tmpdir(), "veris-win-path-"));
    const cmdBin = join(pathDir, "pyright.cmd");
    writeFileSync(cmdBin, "@ECHO off\r\n");
    const prev = process.env.PATH;
    process.env.PATH = pathDir;
    try {
      expect(resolveBin(root, "python", "pyright", "win32")).toBe(cmdBin);
    } finally {
      process.env.PATH = prev;
    }
  });

  it("includes .venv/Scripts and venv/Scripts for python on win32", () => {
    const root = tmp();
    const dirs = searchDirs(root, "python", "win32");
    expect(dirs.slice(0, 2)).toEqual([
      join(root, ".venv", "Scripts"),
      join(root, "venv", "Scripts"),
    ]);
  });

  it("walks ancestor node_modules/.bin directories for hoisted monorepo bins", () => {
    const repoRoot = tmp();
    const pkgDir = join(repoRoot, "packages", "web");
    mkdirSync(pkgDir, { recursive: true });
    mkdirSync(join(repoRoot, "node_modules", ".bin"), { recursive: true });
    const hoisted = join(repoRoot, "node_modules", ".bin", "vitest");
    writeFileSync(hoisted, "#!/bin/sh\n");
    chmodSync(hoisted, 0o755);

    const dirs = searchDirs(pkgDir, "js");
    expect(dirs[0]).toBe(join(pkgDir, "node_modules", ".bin"));
    expect(dirs).toContain(join(repoRoot, "node_modules", ".bin"));
    expect(resolveBin(pkgDir, "js", "vitest")).toBe(hoisted);
    expect(binExists(pkgDir, "js", "vitest")).toBe(true);
  });
});

describe("binExists", () => {
  it("finds a python tool inside .venv/bin", () => {
    const root = tmp();
    const bin = join(root, ".venv", "bin");
    mkdirSync(bin, { recursive: true });
    const p = join(bin, "mypy");
    writeFileSync(p, "#!/bin/sh\n");
    chmodSync(p, 0o755);
    expect(binExists(root, "python", "mypy")).toBe(true);
  });

  it("returns false when the tool is nowhere", () => {
    expect(binExists(tmp(), "python", "definitely-not-installed-xyz")).toBe(
      false,
    );
  });

  it("finds a tool on PATH", () => {
    const root = tmp();
    const dir = mkdtempSync(join(tmpdir(), "veris-path-"));
    const p = join(dir, "faketool");
    writeFileSync(p, "#!/bin/sh\n");
    chmodSync(p, 0o755);
    const prev = process.env.PATH;
    process.env.PATH = `${dir}`;
    try {
      expect(binExists(root, "go", "faketool")).toBe(true);
    } finally {
      process.env.PATH = prev;
    }
  });
});

describe("binExists — executability", () => {
  it("returns false for a present but non-executable file (POSIX)", () => {
    if (process.platform === "win32") return; // extension implies executable on win32
    const root = tmp();
    const bin = join(root, ".venv", "bin");
    mkdirSync(bin, { recursive: true });
    const p = join(bin, "ruff");
    writeFileSync(p, "#!/bin/sh\n");
    chmodSync(p, 0o644); // not executable
    expect(binExists(root, "python", "ruff")).toBe(false);
  });

  it("returns false for a directory named like the tool", () => {
    const root = tmp();
    mkdirSync(join(root, ".venv", "bin", "pytest"), { recursive: true });
    expect(binExists(root, "python", "pytest")).toBe(false);
  });

  it("rejects extensionless POSIX shims on win32 and falls back", () => {
    const root = tmp();
    const pyBinDir = join(root, ".venv", "bin");
    mkdirSync(pyBinDir, { recursive: true });
    writeFileSync(join(pyBinDir, "pytest"), "#!/bin/sh\n");
    const jsBinDir = join(root, "node_modules", ".bin");
    mkdirSync(jsBinDir, { recursive: true });
    writeFileSync(join(jsBinDir, "vitest"), "#!/bin/sh\n");
    const prev = process.env.PATH;
    process.env.PATH = "";
    try {
      expect(binExists(root, "python", "pytest", "win32")).toBe(false);
      expect(resolveBin(root, "python", "pytest", "win32")).toBe("pytest");
      expect(binExists(root, "js", "vitest", "win32")).toBe(false);
    } finally {
      process.env.PATH = prev;
    }
  });
});
