import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Capability, Check } from "../core/model.js";
import { computeVerdict, verdictExitCode } from "../core/verdict.js";
import {
  evaluateUnitCounts,
  parseJsonTestCounts,
  runViaExec,
  TAIL_MAX_CHARS,
  tailOutput,
} from "./base.js";

describe("tailOutput", () => {
  it("caps a 100KB single-line output to TAIL_MAX_CHARS while keeping the tail", () => {
    const huge = `${"a".repeat(100_000)}END_MARKER`;
    const tailed = tailOutput(huge);
    expect(tailed.length).toBeLessThanOrEqual(TAIL_MAX_CHARS);
    expect(tailed).toContain("truncated");
    expect(tailed.endsWith("END_MARKER")).toBe(true);
  });
});

describe("runViaExec", () => {
  it("caps 100KB single-line failure output in outputTail", async () => {
    const runDir = mkdtempSync(join(tmpdir(), "veris-base-tail-"));
    const check: Check = {
      id: "unit",
      language: "js",
      key: "unit:js",
      title: "Unit tests",
      runner: "vitest",
      cmd: process.execPath,
      args: [
        "-e",
        "process.stderr.write('x'.repeat(100000) + 'TAIL_END'); process.exitCode = 1;",
      ],
    };
    const res = await runViaExec(
      check,
      { root: runDir, runDir },
      {
        pass: "ok",
        fail: "failed",
        timeoutMs: 10_000,
      },
    );
    expect(res.status).toBe("failed");
    expect(res.outputTail?.length).toBeLessThanOrEqual(TAIL_MAX_CHARS);
    expect(res.outputTail?.endsWith("TAIL_END")).toBe(true);
  }, 20000);

  it("reports timed-out checks as status:'failed' so verdict fails even under --partial-ok", async () => {
    const runDir = mkdtempSync(join(tmpdir(), "veris-base-timeout-"));
    const check: Check = {
      id: "unit",
      language: "js",
      key: "unit:js",
      title: "Unit tests",
      runner: "vitest",
      cmd: process.execPath,
      args: ["-e", "setTimeout(() => {}, 10000)"],
    };
    const res = await runViaExec(
      check,
      { root: runDir, runDir },
      {
        pass: "ok",
        fail: "failed",
        timeoutMs: 150,
      },
    );
    expect(res.status).toBe("failed");
    expect(res.summary).toBe("timed out");

    const caps: Capability[] = [
      { id: "unit", language: "js", available: true, runner: "vitest" },
    ];
    const verdict = computeVerdict([res], caps);
    expect(verdict.state).toBe("failed");
    expect(verdictExitCode(verdict, { partialOk: true })).toBe(1);
  }, 20000);

  it("reports failed (not skipped) when ctx.root itself does not exist", async () => {
    const runDir = mkdtempSync(join(tmpdir(), "veris-base-nocwd-"));
    const missingRoot = join(runDir, "does-not-exist");
    const check: Check = {
      id: "types",
      language: "js",
      key: "types:js",
      title: "Types",
      runner: "tsc",
      cmd: process.execPath,
      args: ["-v"],
    };
    const res = await runViaExec(
      check,
      { root: missingRoot, runDir },
      {
        pass: "no type errors",
        fail: "type errors found",
        timeoutMs: 10_000,
      },
    );
    expect(res.status).toBe("failed");
    expect(res.summary).toBe("type errors found");
  });
});

describe("parseJsonTestCounts", () => {
  it("parses valid Vitest/Jest JSON counts", () => {
    expect(
      parseJsonTestCounts(
        JSON.stringify({
          numTotalTests: 5,
          numPassedTests: 4,
          numFailedTests: 1,
          success: false,
        }),
      ),
    ).toEqual({
      numTotalTests: 5,
      numPassedTests: 4,
      numFailedTests: 1,
      success: false,
    });
  });

  it("returns null for non-JSON or malformed shapes", () => {
    expect(parseJsonTestCounts("not json")).toBeNull();
    expect(parseJsonTestCounts("{}")).toBeNull();
    expect(
      parseJsonTestCounts(
        JSON.stringify({ numTotalTests: 2, numPassedTests: "2" }),
      ),
    ).toBeNull();
  });
});

describe("evaluateUnitCounts", () => {
  it("fails exit-0 zero-test runs with 'no tests found'", () => {
    expect(
      evaluateUnitCounts(
        { code: 0, timedOut: false },
        { passed: 0, failed: 0, total: 0 },
        { success: true },
      ),
    ).toEqual({ status: "failed", summary: "no tests found" });
  });

  it("returns 'unit tests failed' when a zero-test run exits nonzero", () => {
    expect(
      evaluateUnitCounts(
        { code: 1, timedOut: false },
        { passed: 0, failed: 0, total: 0 },
        { success: false },
      ),
    ).toEqual({ status: "failed", summary: "unit tests failed" });
  });

  it("returns unknown on unparseable exit-0 output", () => {
    expect(evaluateUnitCounts({ code: 0, timedOut: false }, null)).toEqual({
      status: "unknown",
      summary: "unit tests ran but the results could not be parsed",
    });
  });
});
