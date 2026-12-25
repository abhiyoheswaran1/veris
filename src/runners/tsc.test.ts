import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Capability, Check, Project } from "../core/model.js";
import { computeVerdict, verdictExitCode } from "../core/verdict.js";
import { tscRunner } from "./tsc.js";

function withTempDir<T>(prefix: string, fn: (dir: string) => Promise<T>) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  return fn(dir).finally(() => rmSync(dir, { recursive: true, force: true }));
}

function makeCheck(cmd: string, args: string[]): Check {
  return {
    id: "types",
    language: "js",
    key: "types:js",
    title: "Types",
    runner: "tsc",
    cmd,
    args,
  };
}

describe("tscRunner", () => {
  it("builds a --noEmit check", () => {
    const check = tscRunner.toCheck({ root: "/tmp/x" } as Project, {
      id: "types",
      language: "js",
      available: true,
      runner: "tsc",
    });
    expect(check.args).toContain("--noEmit");
    expect(check.id).toBe("types");
    expect(check.key).toBe("types:js");
    expect(check.cmd).toContain(join("node_modules", ".bin", "tsc"));
  });

  it("returns passed with a readable logRef on exit code 0", async () => {
    await withTempDir("veris-tsc-pass-", async (dir) => {
      const result = await tscRunner.run(
        makeCheck(process.execPath, ["-e", "console.log('tsc ok')"]),
        { root: dir, runDir: dir },
      );
      expect(result.status).toBe("passed");
      expect(result.summary).toBe("no type errors");
      expect(result.outputTail).toBeUndefined();
      expect(result.logRef).toBeTruthy();
      expect(readFileSync(result.logRef as string, "utf8")).toContain("tsc ok");
    });
  }, 20000);

  it("returns failed with summary and outputTail on non-zero exit code", async () => {
    await withTempDir("veris-tsc-fail-", async (dir) => {
      const result = await tscRunner.run(
        makeCheck(process.execPath, [
          "-e",
          "console.error('error TS2322: Type string is not assignable'); process.exit(2);",
        ]),
        { root: dir, runDir: dir },
      );
      expect(result.status).toBe("failed");
      expect(result.summary).toBe("type errors found");
      expect(result.outputTail).toContain("TS2322");
      expect(result.logRef).toBeTruthy();
      expect(readFileSync(result.logRef as string, "utf8")).toContain("TS2322");
    });
  }, 20000);

  it("still reports failed when an existing binary exits with code 127", async () => {
    await withTempDir("veris-tsc-127-", async (dir) => {
      const result = await tscRunner.run(
        makeCheck(process.execPath, [
          "-e",
          "console.error('tool exited 127'); process.exit(127);",
        ]),
        { root: dir, runDir: dir },
      );
      expect(result.status).toBe("failed");
      expect(result.summary).toBe("type errors found");
      expect(result.outputTail).toContain("tool exited 127");
    });
  }, 20000);

  it("returns skipped and yields a partial verdict when tsc binary is missing", async () => {
    await withTempDir("veris-tsc-missing-", async (dir) => {
      const prevPath = process.env.PATH;
      process.env.PATH = "";
      let check: Check;
      try {
        check = tscRunner.toCheck({ root: dir } as Project, {
          id: "types",
          language: "js",
          available: true,
          runner: "tsc",
        });
      } finally {
        process.env.PATH = prevPath;
      }

      const result = await tscRunner.run(check, { root: dir, runDir: dir });
      expect(result.status).toBe("skipped");
      expect(result.summary).toMatch(/not found/i);
      expect(result.summary).toContain("tsc");

      const caps: Capability[] = [
        { id: "types", language: "js", available: true, runner: "tsc" },
      ];
      const verdict = computeVerdict([result], caps);
      expect(verdict.state).toBe("partial");
      expect(verdict.skipped).toContain("types:js");
      expect(verdictExitCode(verdict, { partialOk: true })).toBe(0);
    });
  });
});
