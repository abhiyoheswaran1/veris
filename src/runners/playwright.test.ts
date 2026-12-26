import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Capability, Project } from "../core/model.js";
import * as execMod from "../util/exec.js";
import { parsePlaywrightStats, playwrightRunner } from "./playwright.js";

vi.mock("../util/exec.js", { spy: true });

afterEach(() => {
  vi.restoreAllMocks();
});

const project = { root: "/tmp/x", packageManager: "npm" } as Project;
const cap: Capability = {
  id: "browser",
  language: "js",
  available: true,
  runner: "playwright",
};

describe("parsePlaywrightStats", () => {
  it("reads the stats block", () => {
    const s = parsePlaywrightStats(
      JSON.stringify({
        stats: { expected: 3, unexpected: 0, flaky: 0, skipped: 1 },
      }),
    );
    expect(s).toEqual({ expected: 3, unexpected: 0, flaky: 0, skipped: 1 });
  });
  it("returns null on non-JSON", () => {
    expect(parsePlaywrightStats("not json")).toBeNull();
  });
  it("returns null when stats is not a plain object", () => {
    expect(parsePlaywrightStats(JSON.stringify({ stats: [] }))).toBeNull();
    expect(parsePlaywrightStats(JSON.stringify({ stats: "bad" }))).toBeNull();
    expect(parsePlaywrightStats(JSON.stringify([]))).toBeNull();
  });
});

describe("playwrightRunner", () => {
  it("builds a check invoking playwright test with the json reporter", () => {
    const check = playwrightRunner.toCheck(project, cap);
    expect(check.id).toBe("browser");
    expect(check.key).toBe("browser:js");
    expect(check.args).toEqual(["test", "--reporter=json"]);
    expect(check.cmd).toContain(join("node_modules", ".bin", "playwright"));
  });

  it("classifies a zero exit with no unexpected as passed and sets counts", async () => {
    const runDir = mkdtempSync(join(tmpdir(), "veris-pw-"));
    const result = await playwrightRunner.run(
      {
        id: "browser",
        language: "js",
        key: "browser:js",
        title: "Browser tests",
        runner: "playwright",
        cmd: process.execPath,
        args: [
          "-e",
          "process.stdout.write(JSON.stringify({stats:{expected:2,unexpected:0,flaky:0,skipped:0}}))",
        ],
      },
      { root: runDir, runDir },
    );
    expect(result.status).toBe("passed");
    expect(result.counts).toEqual({ passed: 2, failed: 0, total: 2 });
    expect(result.logRef?.endsWith("browser-js.log")).toBe(true);
  }, 20000);

  it("does not claim passed when the output is unparseable, even on a zero exit", async () => {
    const runDir = mkdtempSync(join(tmpdir(), "veris-pw-bad-"));
    const result = await playwrightRunner.run(
      {
        id: "browser",
        language: "js",
        key: "browser:js",
        title: "Browser tests",
        runner: "playwright",
        cmd: process.execPath,
        args: ["-e", "process.stdout.write('not json at all')"],
      },
      { root: runDir, runDir },
    );
    expect(result.status).toBe("unknown");
    expect(result.counts).toBeUndefined();
  }, 20000);

  it("reads JSON stats from PLAYWRIGHT_JSON_OUTPUT_NAME even when stdout has noisy logs", async () => {
    const runDir = mkdtempSync(join(tmpdir(), "veris-pw-file-"));
    const script = `
      const fs = require("node:fs");
      console.log("noisy dotenv banner before json");
      fs.writeFileSync(
        process.env.PLAYWRIGHT_JSON_OUTPUT_NAME,
        JSON.stringify({ stats: { expected: 4, unexpected: 0, flaky: 1, skipped: 0 } }),
      );
    `;
    const result = await playwrightRunner.run(
      {
        id: "browser",
        language: "js",
        key: "browser:js",
        title: "Browser tests",
        runner: "playwright",
        cmd: process.execPath,
        args: ["-e", script],
      },
      { root: runDir, runDir },
    );
    expect(result.status).toBe("passed");
    expect(result.counts).toEqual({ passed: 4, failed: 0, total: 5 });
  }, 20000);

  it("passes an absolute PLAYWRIGHT_JSON_OUTPUT_NAME even when ctx.runDir is relative", async () => {
    const absRunDir = mkdtempSync(join(tmpdir(), "veris-pw-rel-"));
    const otherRoot = mkdtempSync(join(tmpdir(), "veris-pw-root-"));
    const relRunDir = relative(process.cwd(), absRunDir);
    expect(isAbsolute(relRunDir)).toBe(false);
    const script = `
      const fs = require("node:fs");
      const path = require("node:path");
      const out = process.env.PLAYWRIGHT_JSON_OUTPUT_NAME;
      if (!out || !path.isAbsolute(out)) {
        process.stderr.write("expected absolute path, got: " + String(out));
        process.exit(2);
      }
      fs.writeFileSync(
        out,
        JSON.stringify({ stats: { expected: 1, unexpected: 0, flaky: 0, skipped: 0 } }),
      );
    `;
    const result = await playwrightRunner.run(
      {
        id: "browser",
        language: "js",
        key: "browser:js",
        title: "Browser tests",
        runner: "playwright",
        cmd: process.execPath,
        args: ["-e", script],
      },
      { root: otherRoot, runDir: relRunDir },
    );
    expect(result.status).toBe("passed");
    expect(result.counts).toEqual({ passed: 1, failed: 0, total: 1 });
  }, 20000);

  it("caps 100KB single-line failure output in outputTail", async () => {
    const runDir = mkdtempSync(join(tmpdir(), "veris-pw-tail-"));
    const result = await playwrightRunner.run(
      {
        id: "browser",
        language: "js",
        key: "browser:js",
        title: "Browser tests",
        runner: "playwright",
        cmd: process.execPath,
        args: [
          "-e",
          "process.stderr.write('z'.repeat(100000) + 'PW_END'); process.exitCode = 1;",
        ],
      },
      { root: runDir, runDir },
    );
    expect(result.status).toBe("failed");
    expect(result.outputTail?.length).toBeLessThanOrEqual(4000);
    expect(result.outputTail?.endsWith("PW_END")).toBe(true);
  }, 20000);

  it("extracts failure details from PLAYWRIGHT_JSON_OUTPUT_NAME when stdout and stderr are empty", async () => {
    const runDir = mkdtempSync(join(tmpdir(), "veris-pw-fail-report-"));
    try {
      const report = {
        stats: { expected: 0, unexpected: 1, flaky: 0, skipped: 0 },
        suites: [
          {
            title: "auth.spec.ts",
            specs: [
              {
                title: "logs in user",
                ok: false,
                tests: [
                  {
                    status: "unexpected",
                    results: [
                      {
                        status: "failed",
                        error: {
                          message: "Expected dashboard heading to be visible",
                        },
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      };
      const script = `
        const fs = require("node:fs");
        fs.writeFileSync(process.env.PLAYWRIGHT_JSON_OUTPUT_NAME, ${JSON.stringify(JSON.stringify(report))});
        process.exitCode = 1;
      `;
      const result = await playwrightRunner.run(
        {
          id: "browser",
          language: "js",
          key: "browser:js",
          title: "Browser tests",
          runner: "playwright",
          cmd: process.execPath,
          args: ["-e", script],
        },
        { root: runDir, runDir },
      );
      expect(result.status).toBe("failed");
      expect(result.outputTail).toContain("auth.spec.ts > logs in user");
      expect(result.outputTail).toContain(
        "Expected dashboard heading to be visible",
      );
      expect(result.logRef).toBeTruthy();
      const logContent = readFileSync(result.logRef as string, "utf8");
      expect(logContent).toContain("auth.spec.ts > logs in user");
      expect(logContent).toContain("Expected dashboard heading to be visible");
    } finally {
      rmSync(runDir, { recursive: true, force: true });
    }
  }, 20000);

  it("falls back to stdout JSON when PLAYWRIGHT_JSON_OUTPUT_NAME is empty", async () => {
    const runDir = mkdtempSync(join(tmpdir(), "veris-pw-empty-file-"));
    try {
      const script = `
        const fs = require("node:fs");
        fs.writeFileSync(process.env.PLAYWRIGHT_JSON_OUTPUT_NAME, "");
        process.stdout.write(JSON.stringify({ stats: { expected: 2, unexpected: 0, flaky: 0, skipped: 0 } }));
      `;
      const result = await playwrightRunner.run(
        {
          id: "browser",
          language: "js",
          key: "browser:js",
          title: "Browser tests",
          runner: "playwright",
          cmd: process.execPath,
          args: ["-e", script],
        },
        { root: runDir, runDir },
      );
      expect(result.status).toBe("passed");
      expect(result.counts).toEqual({ passed: 2, failed: 0, total: 2 });
    } finally {
      rmSync(runDir, { recursive: true, force: true });
    }
  }, 20000);

  it("includes flaky and skipped counts in the passed summary", async () => {
    const runDir = mkdtempSync(join(tmpdir(), "veris-pw-flaky-"));
    try {
      const result = await playwrightRunner.run(
        {
          id: "browser",
          language: "js",
          key: "browser:js",
          title: "Browser tests",
          runner: "playwright",
          cmd: process.execPath,
          args: [
            "-e",
            "process.stdout.write(JSON.stringify({stats:{expected:3,unexpected:0,flaky:1,skipped:2}}))",
          ],
        },
        { root: runDir, runDir },
      );
      expect(result.status).toBe("passed");
      expect(result.summary).toBe("browser tests passed (1 flaky, 2 skipped)");
      expect(result.counts).toEqual({ passed: 3, failed: 0, total: 6 });
    } finally {
      rmSync(runDir, { recursive: true, force: true });
    }
  }, 20000);

  it("reports all-skipped and zero-test runs as skipped instead of passed", async () => {
    const runDir = mkdtempSync(join(tmpdir(), "veris-pw-skipped-"));
    try {
      const allSkipped = await playwrightRunner.run(
        {
          id: "browser",
          language: "js",
          key: "browser:js",
          title: "Browser tests",
          runner: "playwright",
          cmd: process.execPath,
          args: [
            "-e",
            "process.stdout.write(JSON.stringify({stats:{expected:0,unexpected:0,flaky:0,skipped:3}}))",
          ],
        },
        { root: runDir, runDir },
      );
      expect(allSkipped.status).toBe("skipped");
      expect(allSkipped.summary).toBe("all browser tests skipped");
      expect(allSkipped.counts).toEqual({ passed: 0, failed: 0, total: 3 });

      const noneRan = await playwrightRunner.run(
        {
          id: "browser",
          language: "js",
          key: "browser:js",
          title: "Browser tests",
          runner: "playwright",
          cmd: process.execPath,
          args: [
            "-e",
            "process.stdout.write(JSON.stringify({stats:{expected:0,unexpected:0,flaky:0,skipped:0}}))",
          ],
        },
        { root: runDir, runDir },
      );
      expect(noneRan.status).toBe("skipped");
      expect(noneRan.summary).toBe("no browser tests ran");
    } finally {
      rmSync(runDir, { recursive: true, force: true });
    }
  }, 20000);

  it("reports timed-out runs as failed with summary 'timed out'", async () => {
    const runDir = mkdtempSync(join(tmpdir(), "veris-pw-timeout-"));
    try {
      vi.mocked(execMod.exec).mockResolvedValueOnce({
        code: 1,
        stdout: "",
        stderr: "",
        durationMs: 1000,
        timedOut: true,
      });
      const result = await playwrightRunner.run(
        playwrightRunner.toCheck(project, cap),
        { root: runDir, runDir },
      );
      expect(result.status).toBe("failed");
      expect(result.summary).toBe("timed out");
    } finally {
      rmSync(runDir, { recursive: true, force: true });
    }
  });

  it("fails when unexpected > 0 regardless of exit code, or on non-zero exit with unexpected === 0", async () => {
    const runDir = mkdtempSync(join(tmpdir(), "veris-pw-fail-cases-"));
    try {
      const unexpectedExit0 = await playwrightRunner.run(
        {
          id: "browser",
          language: "js",
          key: "browser:js",
          title: "Browser tests",
          runner: "playwright",
          cmd: process.execPath,
          args: [
            "-e",
            "process.stdout.write(JSON.stringify({stats:{expected:1,unexpected:1,flaky:0,skipped:0}}))",
          ],
        },
        { root: runDir, runDir },
      );
      expect(unexpectedExit0.status).toBe("failed");
      expect(unexpectedExit0.summary).toBe("browser tests failed");

      const unexpectedExit1 = await playwrightRunner.run(
        {
          id: "browser",
          language: "js",
          key: "browser:js",
          title: "Browser tests",
          runner: "playwright",
          cmd: process.execPath,
          args: [
            "-e",
            "process.stdout.write(JSON.stringify({stats:{expected:1,unexpected:1,flaky:0,skipped:0}})); process.exitCode = 1;",
          ],
        },
        { root: runDir, runDir },
      );
      expect(unexpectedExit1.status).toBe("failed");

      const crashExit1 = await playwrightRunner.run(
        {
          id: "browser",
          language: "js",
          key: "browser:js",
          title: "Browser tests",
          runner: "playwright",
          cmd: process.execPath,
          args: [
            "-e",
            "process.stdout.write(JSON.stringify({stats:{expected:2,unexpected:0,flaky:0,skipped:0}})); process.exitCode = 1;",
          ],
        },
        { root: runDir, runDir },
      );
      expect(crashExit1.status).toBe("failed");
      expect(crashExit1.summary).toBe("browser tests failed");
    } finally {
      rmSync(runDir, { recursive: true, force: true });
    }
  }, 20000);
});
