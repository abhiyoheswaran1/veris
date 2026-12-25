import { readFile } from "node:fs/promises";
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
import { localBin, type RunContext, type Runner, tailOutput } from "./base.js";

interface PwStats {
  expected?: number;
  unexpected?: number;
  flaky?: number;
  skipped?: number;
}

interface PwError {
  message?: string;
}

interface PwTestResult {
  status?: string;
  error?: PwError;
  errors?: PwError[];
}

interface PwTest {
  status?: string;
  results?: PwTestResult[];
}

interface PwSpec {
  title?: string;
  ok?: boolean;
  tests?: PwTest[];
}

interface PwSuite {
  title?: string;
  suites?: PwSuite[];
  specs?: PwSpec[];
}

interface PwReport {
  stats?: unknown;
  suites?: PwSuite[];
  errors?: PwError[];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function parsePlaywrightReport(raw: string): PwReport | null {
  if (!raw) return null;
  try {
    const json: unknown = JSON.parse(raw);
    return isPlainObject(json) ? (json as PwReport) : null;
  } catch {
    return null;
  }
}

function extractStats(report: PwReport | null): PwStats | null {
  if (!report || !isPlainObject(report.stats)) return null;
  return report.stats as PwStats;
}

export function parsePlaywrightStats(stdout: string): PwStats | null {
  return extractStats(parsePlaywrightReport(stdout));
}

function extractErrorMessages(errors: unknown): string[] {
  if (!Array.isArray(errors)) return [];
  const messages: string[] = [];
  for (const err of errors) {
    if (isPlainObject(err) && typeof err.message === "string") {
      const trimmed = err.message.trim();
      if (trimmed) messages.push(trimmed);
    }
  }
  return messages;
}

function collectSuiteFailures(
  suites: unknown,
  parentTitles: string[],
  out: string[],
): void {
  if (!Array.isArray(suites)) return;
  for (const suite of suites) {
    if (!isPlainObject(suite)) continue;
    const title = typeof suite.title === "string" ? suite.title.trim() : "";
    const titles = title ? [...parentTitles, title] : parentTitles;
    if (Array.isArray(suite.specs)) {
      for (const spec of suite.specs) {
        if (!isPlainObject(spec)) continue;
        const specTitle =
          typeof spec.title === "string" ? spec.title.trim() : "";
        let failed = spec.ok === false;
        const errorLines: string[] = [];
        if (Array.isArray(spec.tests)) {
          for (const test of spec.tests) {
            if (!isPlainObject(test)) continue;
            const testFailed = test.status === "unexpected";
            if (testFailed) failed = true;
            if (!Array.isArray(test.results)) continue;
            for (const res of test.results) {
              if (!isPlainObject(res)) continue;
              const resFailed =
                res.status === "failed" ||
                res.status === "timedOut" ||
                res.status === "interrupted";
              if (resFailed) failed = true;
              if (
                resFailed ||
                (spec.ok === false && isPlainObject(res.error))
              ) {
                if (
                  isPlainObject(res.error) &&
                  typeof res.error.message === "string"
                ) {
                  const trimmed = res.error.message.trim();
                  if (trimmed) errorLines.push(trimmed);
                }
                errorLines.push(...extractErrorMessages(res.errors));
              }
            }
          }
        }
        if (failed) {
          const fullTitle = [...titles, specTitle].filter(Boolean).join(" > ");
          if (fullTitle) out.push(`FAIL ${fullTitle}`);
          out.push(...errorLines);
        }
      }
    }
    collectSuiteFailures(suite.suites, titles, out);
  }
}

function extractPlaywrightFailures(report: PwReport | null): string {
  if (!report) return "";
  const lines = extractErrorMessages(report.errors);
  collectSuiteFailures(report.suites, [], lines);
  return lines.join("\n").trim();
}

export const playwrightRunner: Runner = {
  id: "playwright",
  toCheck(project: Project, cap: Capability): Check {
    return {
      id: "browser",
      language: cap.language,
      key: checkKey("browser", cap.language),
      title: "Browser tests",
      runner: "playwright",
      cmd: localBin(project.root, "playwright"),
      args: ["test", "--reporter=json"],
    };
  },
  async run(check: Check, ctx: RunContext): Promise<CheckResult> {
    const reportPath = resolve(ctx.runDir, "playwright-report.json");
    const r = await exec(check.cmd, check.args, {
      cwd: ctx.root,
      timeoutMs: 15 * 60_000,
      env: { ...process.env, PLAYWRIGHT_JSON_OUTPUT_NAME: reportPath },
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
    let reportRaw: string | null = null;
    try {
      reportRaw = await readFile(reportPath, "utf8");
    } catch {
      reportRaw = null;
    }
    const fileReport =
      reportRaw !== null ? parsePlaywrightReport(reportRaw) : null;
    const fileStats = extractStats(fileReport);
    const stdoutReport = fileStats ? null : parsePlaywrightReport(r.stdout);
    const stdoutStats = extractStats(stdoutReport);
    const stats = fileStats ?? stdoutStats;
    const report = fileStats
      ? fileReport
      : stdoutStats
        ? stdoutReport
        : (fileReport ?? stdoutReport);

    const passed = stats?.expected ?? 0;
    const failed = stats?.unexpected ?? 0;
    const flaky = stats?.flaky ?? 0;
    const skipped = stats?.skipped ?? 0;

    let status: CheckResult["status"];
    let summary: string;
    if (r.timedOut) {
      status = "failed";
      summary = "timed out";
    } else if (stats) {
      if (r.code !== 0 || failed > 0) {
        status = "failed";
        summary = "browser tests failed";
      } else if (passed === 0 && flaky === 0) {
        status = "skipped";
        summary =
          skipped > 0 ? "all browser tests skipped" : "no browser tests ran";
      } else {
        status = "passed";
        const notes: string[] = [];
        if (flaky > 0) notes.push(`${flaky} flaky`);
        if (skipped > 0) notes.push(`${skipped} skipped`);
        summary =
          notes.length > 0
            ? `browser tests passed (${notes.join(", ")})`
            : "browser tests passed";
      }
    } else {
      // Exit code alone cannot confirm a pass without parseable results.
      status = r.code === 0 ? "unknown" : "failed";
      summary =
        status === "unknown"
          ? "browser tests ran but the results could not be parsed"
          : "browser tests failed";
    }

    const failureDetails =
      status !== "passed" ? extractPlaywrightFailures(report) : "";
    const logOutput = [output, failureDetails]
      .filter(Boolean)
      .join("\n")
      .trim();
    const logRef = await writeLog(ctx.runDir, check.key, `${logOutput}\n`);

    const result: CheckResult = {
      checkId: check.key,
      status,
      durationMs: r.durationMs,
      summary,
      logRef,
    };
    if (stats) {
      result.counts = {
        passed,
        failed,
        total: passed + failed + flaky + skipped,
      };
    }
    if (status !== "passed" && logOutput) {
      result.outputTail = tailOutput(logOutput);
    }
    return result;
  },
};
