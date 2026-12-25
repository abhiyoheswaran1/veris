import { existsSync } from "node:fs";
import type { Check, CheckResult } from "../core/model.js";
import { writeLog } from "../evidence/store.js";
import { exec } from "../util/exec.js";
import {
  makeExecRunner,
  type RunContext,
  type Runner,
  tailOutput,
} from "./base.js";

const basePytestRunner = makeExecRunner("python", {
  runner: "pytest",
  capId: "unit",
  tool: "pytest",
  args: ["-q"],
  title: "Unit tests (Python)",
  pass: "pytest passed",
  fail: "pytest failed",
  timeoutMs: 10 * 60_000,
});

export const pytestRunner: Runner = {
  id: basePytestRunner.id,
  toCheck: basePytestRunner.toCheck,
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
    const missingBinary =
      !r.timedOut && r.spawnErrorCode === "ENOENT" && existsSync(ctx.root);
    const noTestsCollected = !r.timedOut && !missingBinary && r.code === 5;
    const status: CheckResult["status"] = r.timedOut
      ? "failed"
      : missingBinary || noTestsCollected
        ? "skipped"
        : r.code === 0
          ? "passed"
          : "failed";
    const output = [r.stdout, r.stderr].filter(Boolean).join("\n").trim();
    const logRef = await writeLog(ctx.runDir, check.key, `${output}\n`);
    const result: CheckResult = {
      checkId: check.key,
      status,
      durationMs: r.durationMs,
      summary: r.timedOut
        ? "timed out"
        : missingBinary
          ? `${check.runner} binary not found (${check.cmd})`
          : noTestsCollected
            ? "no tests collected"
            : status === "passed"
              ? "pytest passed"
              : "pytest failed",
      logRef,
    };
    if (status !== "passed" && output) {
      result.outputTail = tailOutput(output);
    }
    return result;
  },
};

export const mypyRunner = makeExecRunner("python", {
  runner: "mypy",
  capId: "types",
  tool: "mypy",
  args: ["."],
  title: "Type check (mypy)",
  pass: "no type errors",
  fail: "type errors",
  timeoutMs: 5 * 60_000,
});

export const pyrightRunner = makeExecRunner("python", {
  runner: "pyright",
  capId: "types",
  tool: "pyright",
  args: [],
  title: "Type check (pyright)",
  pass: "no type errors",
  fail: "type errors",
  timeoutMs: 5 * 60_000,
});

export const ruffRunner = makeExecRunner("python", {
  runner: "ruff",
  capId: "lint",
  tool: "ruff",
  args: ["check", "."],
  title: "Lint (ruff)",
  pass: "no lint errors",
  fail: "lint errors",
  timeoutMs: 5 * 60_000,
});

export const flake8Runner = makeExecRunner("python", {
  runner: "flake8",
  capId: "lint",
  tool: "flake8",
  args: ["."],
  title: "Lint (flake8)",
  pass: "no lint errors",
  fail: "lint errors",
  timeoutMs: 5 * 60_000,
});

export const pylintRunner = makeExecRunner("python", {
  runner: "pylint",
  capId: "lint",
  tool: "pylint",
  args: ["--recursive=y", "."],
  title: "Lint (pylint)",
  pass: "no lint errors",
  fail: "lint errors",
  timeoutMs: 5 * 60_000,
});
