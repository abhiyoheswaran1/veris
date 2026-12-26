import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { Capability, Project } from "../core/model.js";
import * as execMod from "../util/exec.js";
import { jestRunner } from "./jest.js";

vi.mock("../util/exec.js", { spy: true });

const project = { root: "/tmp/x", packageManager: "npm" } as Project;
const cap: Capability = {
  id: "unit",
  language: "js",
  available: true,
  runner: "jest",
};

function freshDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function writeMockJest(dir: string, body: string): string {
  const scriptPath = join(dir, "mock-jest.cjs");
  writeFileSync(scriptPath, body);
  return scriptPath;
}

describe("jestRunner", () => {
  it("omits --runTestsByPath when targetFiles is omitted or empty", () => {
    const checkDefault = jestRunner.toCheck(project, cap);
    expect(checkDefault.id).toBe("unit");
    expect(checkDefault.key).toBe("unit:js");
    expect(checkDefault.cmd).toContain(join("node_modules", ".bin", "jest"));
    expect(checkDefault.args).toEqual(["--ci"]);

    const checkEmpty = jestRunner.toCheck(project, cap, { targetFiles: [] });
    expect(checkEmpty.args).toEqual(["--ci"]);
  });

  it("passes --runTestsByPath -- before targetFiles so regex metacharacters in paths match exact files", () => {
    const check = jestRunner.toCheck(project, cap, {
      targetFiles: ["app/(auth)/[id]/page.test.tsx"],
    });
    expect(check.args).toEqual([
      "--ci",
      "--runTestsByPath",
      "--",
      "app/(auth)/[id]/page.test.tsx",
    ]);
  });

  it("inserts --json and --outputFile before -- when invoking exec", async () => {
    const dir = freshDir("veris-jest-args-");
    try {
      const spy = vi
        .mocked(execMod.exec)
        .mockImplementationOnce(async (_cmd, args) => {
          const outArg = args.find((a) => a.startsWith("--outputFile="));
          expect(outArg).toBeTruthy();
          expect(args.indexOf("--json")).toBeLessThan(args.indexOf("--"));
          expect(args.indexOf(outArg as string)).toBeLessThan(
            args.indexOf("--"),
          );
          writeFileSync(
            (outArg as string).slice("--outputFile=".length),
            JSON.stringify({
              numTotalTests: 1,
              numPassedTests: 1,
              numFailedTests: 0,
              success: true,
            }),
          );
          return {
            code: 0,
            stdout: "PASS app/(auth)/[id]/page.test.tsx",
            stderr: "",
            durationMs: 12,
            timedOut: false,
          };
        });
      const check = jestRunner.toCheck(project, cap, {
        targetFiles: ["app/(auth)/[id]/page.test.tsx"],
      });
      const result = await jestRunner.run(check, { root: dir, runDir: dir });
      expect(spy).toHaveBeenCalled();
      expect(result.status).toBe("passed");
      expect(result.counts).toEqual({ passed: 1, failed: 0, total: 1 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("parses counts from the JSON output file on pass and writes a readable log", async () => {
    const dir = freshDir("veris-jest-pass-");
    try {
      const script = writeMockJest(
        dir,
        `
        const fs = require("node:fs");
        const flag = process.argv.find((a) => a.startsWith("--outputFile="));
        if (!flag || !process.argv.includes("--json")) {
          process.stderr.write("missing jest json flags");
          process.exit(2);
        }
        fs.writeFileSync(
          flag.slice("--outputFile=".length),
          JSON.stringify({ numTotalTests: 4, numPassedTests: 4, numFailedTests: 0, success: true }),
        );
        console.error("Tests: 4 passed, 4 total");
        `,
      );
      const result = await jestRunner.run(
        {
          id: "unit",
          language: "js",
          key: "unit:js",
          title: "Unit tests",
          runner: "jest",
          cmd: process.execPath,
          args: [script],
        },
        { root: dir, runDir: dir },
      );
      expect(result.status).toBe("passed");
      expect(result.counts).toEqual({ passed: 4, failed: 0, total: 4 });
      expect(result.logRef).toBeTruthy();
      expect(readFileSync(result.logRef as string, "utf8")).toContain(
        "Tests: 4 passed, 4 total",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 20000);

  it("does not return passed when numTotalTests is 0 even on exit 0", async () => {
    const dir = freshDir("veris-jest-zero-");
    try {
      const script = writeMockJest(
        dir,
        `
        const fs = require("node:fs");
        const flag = process.argv.find((a) => a.startsWith("--outputFile="));
        fs.writeFileSync(
          flag.slice("--outputFile=".length),
          JSON.stringify({ numTotalTests: 0, numPassedTests: 0, numFailedTests: 0, success: true }),
        );
        console.error("No tests found, exiting with code 0");
        `,
      );
      const result = await jestRunner.run(
        {
          id: "unit",
          language: "js",
          key: "unit:js",
          title: "Unit tests",
          runner: "jest",
          cmd: process.execPath,
          args: [script],
        },
        { root: dir, runDir: dir },
      );
      expect(result.status).toBe("failed");
      expect(result.summary).toBe("no tests found");
      expect(result.counts).toEqual({ passed: 0, failed: 0, total: 0 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 20000);

  it("records failed status, counts, and readable outputTail on test failure", async () => {
    const dir = freshDir("veris-jest-fail-");
    try {
      const script = writeMockJest(
        dir,
        `
        const fs = require("node:fs");
        const flag = process.argv.find((a) => a.startsWith("--outputFile="));
        fs.writeFileSync(
          flag.slice("--outputFile=".length),
          JSON.stringify({ numTotalTests: 2, numPassedTests: 1, numFailedTests: 1, success: false }),
        );
        console.error("FAIL src/app.test.ts\\nExpected: 2\\nReceived: 1");
        process.exitCode = 1;
        `,
      );
      const result = await jestRunner.run(
        {
          id: "unit",
          language: "js",
          key: "unit:js",
          title: "Unit tests",
          runner: "jest",
          cmd: process.execPath,
          args: [script],
        },
        { root: dir, runDir: dir },
      );
      expect(result.status).toBe("failed");
      expect(result.counts).toEqual({ passed: 1, failed: 1, total: 2 });
      expect(result.outputTail).toContain("FAIL src/app.test.ts");
      expect(result.outputTail).toContain("Expected: 2");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 20000);

  it("returns unknown on unparseable exit-0 output", async () => {
    const dir = freshDir("veris-jest-unknown-");
    try {
      const script = writeMockJest(dir, "process.stdout.write('not json');");
      const result = await jestRunner.run(
        {
          id: "unit",
          language: "js",
          key: "unit:js",
          title: "Unit tests",
          runner: "jest",
          cmd: process.execPath,
          args: [script],
        },
        { root: dir, runDir: dir },
      );
      expect(result.status).toBe("unknown");
      expect(result.counts).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 20000);

  it("reports timed-out runs as failed with summary 'timed out'", async () => {
    const dir = freshDir("veris-jest-timeout-");
    try {
      vi.mocked(execMod.exec).mockResolvedValueOnce({
        code: 1,
        stdout: "",
        stderr: "",
        durationMs: 150,
        timedOut: true,
      });
      const result = await jestRunner.run(jestRunner.toCheck(project, cap), {
        root: dir,
        runDir: dir,
      });
      expect(result.status).toBe("failed");
      expect(result.summary).toBe("timed out");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
