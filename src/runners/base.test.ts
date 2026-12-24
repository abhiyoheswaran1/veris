import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Capability, Check } from "../core/model.js";
import { computeVerdict, verdictExitCode } from "../core/verdict.js";
import { runViaExec, TAIL_MAX_CHARS, tailOutput } from "./base.js";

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
});
