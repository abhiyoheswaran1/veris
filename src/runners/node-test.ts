import {
  type Capability,
  type Check,
  type CheckResult,
  checkKey,
  type Project,
} from "../core/model.js";
import { writeLog } from "../evidence/store.js";
import { exec } from "../util/exec.js";
import {
  evaluateUnitCounts,
  type RunContext,
  type Runner,
  tailOutput,
} from "./base.js";

const ANSI_RE = new RegExp(
  `${String.fromCharCode(0x1b)}\\[[0-9;]*[A-Za-z]`,
  "g",
);

export function parseNodeTestCounts(
  output: string,
): { passed: number; failed: number; total: number } | null {
  const clean = output.replace(ANSI_RE, "");
  let tests: number | undefined;
  let pass: number | undefined;
  let fail: number | undefined;

  for (const rawLine of clean.split(/\r?\n/)) {
    const line = rawLine.trim();
    const match = /^(?:ℹ|#)\s+(tests|pass|fail)\s+(\d+)$/.exec(line);
    if (!match) continue;
    const value = Number(match[2]);
    if (match[1] === "tests") tests = value;
    else if (match[1] === "pass") pass = value;
    else if (match[1] === "fail") fail = value;
  }

  if (tests === undefined || pass === undefined || fail === undefined) {
    return null;
  }
  return { passed: pass, failed: fail, total: tests };
}

export const nodeTestRunner: Runner = {
  id: "node-test",
  toCheck(_project: Project, cap: Capability): Check {
    return {
      id: "unit",
      language: cap.language,
      key: checkKey("unit", cap.language),
      title: "Unit tests",
      runner: "node-test",
      cmd: process.execPath,
      args: ["--test"],
    };
  },
  async run(check: Check, ctx: RunContext): Promise<CheckResult> {
    const r = await exec(check.cmd, check.args, {
      cwd: ctx.root,
      timeoutMs: 10 * 60_000,
      signal: ctx.signal,
    });
    if (r.aborted || ctx.signal?.aborted) {
      return {
        checkId: check.key,
        status: "skipped",
        durationMs: r.durationMs,
        summary: "aborted",
      };
    }
    const output = [r.stdout, r.stderr].filter(Boolean).join("\n").trim();
    const logRef = await writeLog(ctx.runDir, check.key, `${output}\n`);
    const counts = parseNodeTestCounts(output);
    const { status, summary } = evaluateUnitCounts(r, counts);
    const result: CheckResult = {
      checkId: check.key,
      status,
      durationMs: r.durationMs,
      summary,
      logRef,
    };
    if (counts) {
      result.counts = counts;
    }
    if (status !== "passed" && output) {
      result.outputTail = tailOutput(output);
    }
    return result;
  },
};
