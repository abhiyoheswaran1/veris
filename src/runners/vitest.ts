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

export const vitestRunner: Runner = {
  id: "vitest",
  toCheck(
    project: Project,
    cap: Capability,
    opts?: { targetFiles?: string[] },
  ): Check {
    const files = (opts?.targetFiles ?? []).map((f) =>
      f.startsWith("-") ? `./${f}` : f,
    );
    return {
      id: "unit",
      language: cap.language,
      key: checkKey("unit", cap.language),
      title: "Unit tests",
      runner: "vitest",
      cmd: localBin(project.root, "vitest"),
      args: ["run", "--reporter=default", "--reporter=json", ...files],
    };
  },
  async run(check: Check, ctx: RunContext): Promise<CheckResult> {
    const reportPath = resolve(ctx.runDir, "vitest-report.json");
    await rm(reportPath, { force: true }).catch(() => {});
    const args = [...check.args];
    const hasDefaultReporter = args.some(
      (a) => a === "--reporter=default" || a === "--reporter=verbose",
    );
    const hasJsonReporter = args.some((a) => a === "--reporter=json");
    const hasOutputFile = args.some(
      (a) =>
        a === "--outputFile" ||
        a.startsWith("--outputFile=") ||
        a === "--outputFile.json" ||
        a.startsWith("--outputFile.json="),
    );
    const extra: string[] = [];
    if (!hasDefaultReporter) extra.push("--reporter=default");
    if (!hasJsonReporter) extra.push("--reporter=json");
    if (!hasOutputFile) extra.push(`--outputFile=${reportPath}`);
    if (args[0] === "run") {
      args.splice(1, 0, ...extra);
    } else {
      args.push(...extra);
    }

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
