import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Capability, Project } from "../core/model.js";
import { vitestRunner } from "./vitest.js";

const project = { root: "/tmp/x", packageManager: "npm" } as Project;
const cap: Capability = {
  id: "unit",
  language: "js",
  available: true,
  runner: "vitest",
};

let runDir: string;

beforeAll(() => {
  // spawn() requires cwd to exist even when the child command doesn't touch it.
  runDir = mkdtempSync(join(tmpdir(), "veris-vitest-"));
});

afterAll(() => {
  rmSync(runDir, { recursive: true, force: true });
});

function freshDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function writeMockVitest(dir: string, body: string): string {
  const scriptPath = join(dir, "mock-vitest.cjs");
  writeFileSync(scriptPath, body);
  return scriptPath;
}

describe("vitestRunner", () => {
  it("builds a check invoking vitest run with default and json reporters", () => {
    const check = vitestRunner.toCheck(project, cap);
    expect(check.id).toBe("unit");
    expect(check.key).toBe("unit:js");
    expect(check.args).toEqual([
      "run",
      "--reporter=default",
      "--reporter=json",
    ]);
    expect(check.cmd).toContain(join("node_modules", ".bin", "vitest"));
  });

  it("prefixes relative targetFiles starting with - with ./ instead of inserting --", () => {
    const check = vitestRunner.toCheck(project, cap, {
      targetFiles: ["-weird.test.ts", "normal.test.ts"],
    });
    expect(check.args).toEqual([
      "run",
      "--reporter=default",
      "--reporter=json",
      "./-weird.test.ts",
      "normal.test.ts",
    ]);
    expect(check.args).not.toContain("--");
  });

  // Spawns a real node subprocess; startup can exceed the default 5s test
  // timeout when the whole suite runs in parallel, so give it room.
  it("parses JSON report from --outputFile, sets counts, and writes a readable log", async () => {
    const dir = freshDir("veris-vitest-pass-");
    try {
      const script = writeMockVitest(
        dir,
        `
        const fs = require("node:fs");
        const flag = process.argv.find((a) => a.startsWith("--outputFile="));
        if (!flag) { process.stderr.write("missing --outputFile"); process.exit(2); }
        fs.writeFileSync(
          flag.slice("--outputFile=".length),
          JSON.stringify({ numTotalTests: 3, numPassedTests: 3, numFailedTests: 0, success: true }),
        );
        console.log("Tests  3 passed (3)");
        `,
      );
      const result = await vitestRunner.run(
        {
          id: "unit",
          language: "js",
          key: "unit:js",
          title: "Unit tests",
          runner: "vitest",
          cmd: process.execPath,
          args: [script],
        },
        { root: dir, runDir: dir },
      );
      expect(result.status).toBe("passed");
      expect(result.counts).toEqual({ passed: 3, failed: 0, total: 3 });
      expect(result.logRef).toBeTruthy();
      expect(readFileSync(result.logRef as string, "utf8")).toContain(
        "Tests  3 passed (3)",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 20000);

  it("does not return passed when numTotalTests is 0 even on exit 0", async () => {
    const dir = freshDir("veris-vitest-zero-");
    try {
      const script = writeMockVitest(
        dir,
        `
        const fs = require("node:fs");
        const flag = process.argv.find((a) => a.startsWith("--outputFile="));
        fs.writeFileSync(
          flag.slice("--outputFile=".length),
          JSON.stringify({ numTotalTests: 0, numPassedTests: 0, numFailedTests: 0, success: true }),
        );
        console.log("No test files found, exiting with code 0");
        `,
      );
      const result = await vitestRunner.run(
        {
          id: "unit",
          language: "js",
          key: "unit:js",
          title: "Unit tests",
          runner: "vitest",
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

  it("keeps human-readable outputTail on failure instead of truncated single-line JSON", async () => {
    const dir = freshDir("veris-vitest-fail-");
    try {
      const script = writeMockVitest(
        dir,
        `
        const fs = require("node:fs");
        const flag = process.argv.find((a) => a.startsWith("--outputFile="));
        fs.writeFileSync(
          flag.slice("--outputFile=".length),
          JSON.stringify({
            numTotalTests: 2,
            numPassedTests: 1,
            numFailedTests: 1,
            success: false,
            padding: "x".repeat(10000),
          }),
        );
        console.error("FAIL math.test.ts > adds\\nAssertionError: expected 1 to be 2");
        process.exitCode = 1;
        `,
      );
      const result = await vitestRunner.run(
        {
          id: "unit",
          language: "js",
          key: "unit:js",
          title: "Unit tests",
          runner: "vitest",
          cmd: process.execPath,
          args: [script],
        },
        { root: dir, runDir: dir },
      );
      expect(result.status).toBe("failed");
      expect(result.counts).toEqual({ passed: 1, failed: 1, total: 2 });
      expect(result.outputTail).toContain("FAIL math.test.ts > adds");
      expect(result.outputTail).toContain("AssertionError: expected 1 to be 2");
      expect(result.outputTail).not.toContain('"padding"');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 20000);

  it("returns unknown on unparseable exit-0 output and ignores stale report files", async () => {
    const dir = freshDir("veris-vitest-unknown-");
    try {
      writeFileSync(
        join(dir, "vitest-report.json"),
        JSON.stringify({
          numTotalTests: 1,
          numPassedTests: 1,
          numFailedTests: 0,
          success: true,
        }),
      );
      const script = writeMockVitest(dir, "process.stdout.write('not json');");
      const result = await vitestRunner.run(
        {
          id: "unit",
          language: "js",
          key: "unit:js",
          title: "Unit tests",
          runner: "vitest",
          cmd: process.execPath,
          args: [script],
        },
        { root: dir, runDir: dir },
      );
      expect(result.status).toBe("unknown");
      expect(result.counts).toBeUndefined();
      expect(result.logRef).toBeTruthy();
      expect(() => readFileSync(result.logRef as string, "utf8")).not.toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 20000);
});
