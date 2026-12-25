import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Capability, Project } from "../core/model.js";
import * as execMod from "../util/exec.js";
import {
  goBuildRunner,
  golangciLintRunner,
  goTestRunner,
  goVetRunner,
} from "./go.js";
import { runners } from "./index.js";

vi.mock("../util/exec.js", { spy: true });

afterEach(() => {
  vi.restoreAllMocks();
});

const project = { root: "/tmp/goproj" } as Project;
const cap = (id: "unit" | "types" | "lint", runner: string): Capability => ({
  id,
  language: "go",
  available: true,
  runner,
});

describe("goTestRunner", () => {
  it("builds a unit:go check that runs `go test ./...`", () => {
    const check = goTestRunner.toCheck(project, cap("unit", "go-test"));
    expect(check.id).toBe("unit");
    expect(check.language).toBe("go");
    expect(check.key).toBe("unit:go");
    expect(check.runner).toBe("go-test");
    expect(check.cmd.endsWith("go")).toBe(true);
    expect(check.args).toEqual(["test", "./..."]);
  });

  it("is registered under go-test", () => {
    expect(runners["go-test"]).toBe(goTestRunner);
  });
});

describe("goBuildRunner", () => {
  it("builds a types:go check that runs `go build ./...`", () => {
    const check = goBuildRunner.toCheck(project, cap("types", "go-build"));
    expect(check.key).toBe("types:go");
    expect(check.cmd.endsWith("go")).toBe(true);
    expect(check.args).toEqual(["build", "./..."]);
  });

  it("is registered under go-build", () => {
    expect(runners["go-build"]).toBe(goBuildRunner);
  });

  it("directs go build output to a temp dir outside root and removes it", async () => {
    const root = mkdtempSync(join(tmpdir(), "veris-go-root-"));
    const runDir = mkdtempSync(join(tmpdir(), "veris-go-run-"));
    let capturedOutDir: string | undefined;
    try {
      vi.mocked(execMod.exec).mockImplementationOnce(async (_cmd, args) => {
        const idx = args.indexOf("-o");
        expect(idx).toBe(1);
        const outArg = args[idx + 1];
        expect(outArg?.endsWith(sep)).toBe(true);
        capturedOutDir = outArg?.slice(0, -sep.length);
        expect(capturedOutDir).toBeDefined();
        expect(existsSync(capturedOutDir as string)).toBe(true);
        expect(relative(root, capturedOutDir as string).startsWith("..")).toBe(
          true,
        );
        return {
          code: 0,
          stdout: "",
          stderr: "",
          durationMs: 10,
          timedOut: false,
        };
      });
      const check = goBuildRunner.toCheck(
        { root } as Project,
        cap("types", "go-build"),
      );
      const result = await goBuildRunner.run(check, { root, runDir });
      expect(result.status).toBe("passed");
      expect(capturedOutDir).toBeDefined();
      expect(existsSync(capturedOutDir as string)).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(runDir, { recursive: true, force: true });
    }
  });

  it("cleans up the temp output dir even when go build fails", async () => {
    const root = mkdtempSync(join(tmpdir(), "veris-go-fail-root-"));
    const runDir = mkdtempSync(join(tmpdir(), "veris-go-fail-run-"));
    let capturedOutDir: string | undefined;
    try {
      vi.mocked(execMod.exec).mockImplementationOnce(async (_cmd, args) => {
        const idx = args.indexOf("-o");
        capturedOutDir = args[idx + 1]?.slice(0, -sep.length);
        expect(capturedOutDir).toBeDefined();
        expect(existsSync(capturedOutDir as string)).toBe(true);
        return {
          code: 1,
          stdout: "",
          stderr: "undefined: missingSym",
          durationMs: 10,
          timedOut: false,
        };
      });
      const check = goBuildRunner.toCheck(
        { root } as Project,
        cap("types", "go-build"),
      );
      const result = await goBuildRunner.run(check, { root, runDir });
      expect(result.status).toBe("failed");
      expect(capturedOutDir).toBeDefined();
      expect(existsSync(capturedOutDir as string)).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(runDir, { recursive: true, force: true });
    }
  });
});

describe("go lint runners", () => {
  it("golangci-lint builds a lint:go check running `golangci-lint run`", () => {
    const check = golangciLintRunner.toCheck(
      project,
      cap("lint", "golangci-lint"),
    );
    expect(check.key).toBe("lint:go");
    expect(check.cmd.endsWith("golangci-lint")).toBe(true);
    expect(check.args).toEqual(["run"]);
  });

  it("go-vet builds a lint:go check running `go vet ./...`", () => {
    const check = goVetRunner.toCheck(project, cap("lint", "go-vet"));
    expect(check.key).toBe("lint:go");
    expect(check.cmd.endsWith("go")).toBe(true);
    expect(check.args).toEqual(["vet", "./..."]);
  });

  it("every go runner name emitted by detection has a registered runner", () => {
    for (const name of ["go-test", "go-build", "golangci-lint", "go-vet"]) {
      expect(runners[name]).toBeDefined();
    }
  });
});
