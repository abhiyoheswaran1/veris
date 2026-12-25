import { readFile, rm } from "node:fs/promises";
import { resolve } from "node:path";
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
  localBin,
  parseJsonTestCounts,
  type RunContext,
  type Runner,
  tailOutput,
} from "./base.js";

export const jestRunner: Runner = {
  id: "jest",
  toCheck(
    project: Project,
    cap: Capability,
    opts?: { targetFiles?: string[] },
  ): Check {
    const files = opts?.targetFiles ?? [];
    const args =
      files.length > 0
        ? ["--ci", "--runTestsByPath", "--", ...files]
        : ["--ci"];
    return {
      id: "unit",
      language: cap.language,
      key: checkKey("unit", cap.language),
      title: "Unit tests",
      runner: "jest",
      cmd: localBin(project.root, "jest"),
      args,
    };
  },
  async run(check: Check, ctx: RunContext): Promise<CheckResult> {
    const reportPath = resolve(ctx.runDir, "jest-report.json");
    await rm(reportPath, { force: true }).catch(() => {});
    const args = [...check.args];
    const ddIdx = args.indexOf("--");
    const insertAt = ddIdx === -1 ? args.length : ddIdx;
    const head = args.slice(0, insertAt);
    const extra: string[] = [];
    if (!head.includes("--json")) {
      extra.push("--json");
    }
    const hasOutputFile = head.some(
      (a) => a === "--outputFile" || a.startsWith("--outputFile="),
    );
    if (!hasOutputFile) {
      extra.push(`--outputFile=${reportPath}`);
    }
    args.splice(insertAt, 0, ...extra);

    const r = await exec(check.cmd, args, {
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
    let reportRaw: string | null = null;
    try {
      reportRaw = await readFile(reportPath, "utf8");
    } catch {
      reportRaw = null;
    }
    const report = parseJsonTestCounts(reportRaw ?? r.stdout);
    const counts = report
      ? {
          passed: report.numPassedTests,
          failed: report.numFailedTests,
          total: report.numTotalTests,
        }
      : null;
    const { status, summary } = evaluateUnitCounts(r, counts, {
      success: report?.success,
    });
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
