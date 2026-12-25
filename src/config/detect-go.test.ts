import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { describe, expect, it } from "vitest";
import { detectGo } from "./detect-go.js";

function goRepo(): string {
  const root = mkdtempSync(join(tmpdir(), "veris-go-"));
  writeFileSync(join(root, "go.mod"), "module x\n\ngo 1.22\n");
  return root;
}

function withIsolatedPath(tools: string[], fn: () => void): void {
  const dir = mkdtempSync(join(tmpdir(), "veris-gopath-"));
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

function fakeToolOnPath(
  name: string,
  { isolate = false }: { isolate?: boolean } = {},
): { dir: string; restore: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "veris-gopath-"));
  const p = join(dir, name);
  writeFileSync(p, "#!/bin/sh\n");
  chmodSync(p, 0o755);
  const prev = process.env.PATH;
  process.env.PATH = isolate
    ? dir
    : `${dir}${delimiter}${prev ?? ""}`;
  return {
    dir,
    restore: () => {
      if (prev === undefined) delete process.env.PATH;
      else process.env.PATH = prev;
    },
  };
}

describe("detectGo", () => {
  it("returns [] without a go.mod", () => {
    expect(detectGo(mkdtempSync(join(tmpdir(), "veris-nogo-")))).toEqual([]);
  });

  it("returns [] when go.mod is a directory", () => {
    const root = mkdtempSync(join(tmpdir(), "veris-godir-"));
    mkdirSync(join(root, "go.mod"));
    expect(detectGo(root)).toEqual([]);
  });

  it("returns [] when go is disabled in config", () => {
    expect(detectGo(goRepo(), { languages: { go: false } })).toEqual([]);
  });

  it("emits go-test/go-build/lint capabilities when go is installed", () => {
    const { restore } = fakeToolOnPath("go", { isolate: true });
    try {
      const caps = detectGo(goRepo());
      expect(caps.find((c) => c.id === "unit")).toMatchObject({
        language: "go",
        available: true,
        runner: "go-test",
      });
      expect(caps.find((c) => c.id === "types")?.runner).toBe("go-build");
      // no golangci-lint installed → falls back to go-vet
      expect(caps.find((c) => c.id === "lint")?.runner).toBe("go-vet");
    } finally {
      restore();
    }
  });

  it("prefers golangci-lint for lint when installed", () => {
    withIsolatedPath(["go", "golangci-lint"], () => {
      const caps = detectGo(goRepo());
      expect(caps.find((c) => c.id === "lint")).toMatchObject({
        available: true,
        runner: "golangci-lint",
      });
    });
  });

  it("marks capabilities unavailable when the go toolchain is missing", () => {
    withIsolatedPath([], () => {
      const caps = detectGo(goRepo());
      expect(caps.find((c) => c.id === "unit")?.available).toBe(false);
      expect(caps.find((c) => c.id === "unit")?.reason).toContain("go");
      expect(caps.find((c) => c.id === "lint")).toMatchObject({
        available: false,
        runner: "go-vet",
        reason: "Go detected; the go toolchain is not installed",
      });
    });
  });

  it("marks lint unavailable when golangci-lint is on PATH but go is missing", () => {
    withIsolatedPath(["golangci-lint"], () => {
      const caps = detectGo(goRepo());
      expect(caps.find((c) => c.id === "lint")).toMatchObject({
        available: false,
        runner: "golangci-lint",
        reason: "Go detected; the go toolchain is not installed",
      });
    });
  });

  it("falls back to auto-detection when tools.go.lint is empty or whitespace", () => {
    withIsolatedPath(["go"], () => {
      const caps = detectGo(goRepo(), { tools: { go: { lint: "" } } });
      expect(caps.find((c) => c.id === "lint")).toMatchObject({
        available: true,
        runner: "go-vet",
      });
    });

    withIsolatedPath(["go", "golangci-lint"], () => {
      const caps = detectGo(goRepo(), { tools: { go: { lint: "   " } } });
      expect(caps.find((c) => c.id === "lint")).toMatchObject({
        available: true,
        runner: "golangci-lint",
      });
    });
  });

  it("honors tools.go.lint override to go-vet even when golangci-lint is installed", () => {
    withIsolatedPath(["go", "golangci-lint"], () => {
      const caps = detectGo(goRepo(), { tools: { go: { lint: "go-vet" } } });
      expect(caps.find((c) => c.id === "lint")).toMatchObject({
        available: true,
        runner: "go-vet",
      });
    });
  });

  it("marks lint unavailable with tool name when configured linter is missing", () => {
    withIsolatedPath(["go"], () => {
      const caps = detectGo(goRepo(), {
        tools: { go: { lint: "staticcheck" } },
      });
      expect(caps.find((c) => c.id === "lint")).toMatchObject({
        available: false,
        runner: "staticcheck",
        reason: "Go detected; staticcheck is not installed",
      });
    });
  });
});
