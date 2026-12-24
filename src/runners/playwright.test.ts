import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import type { Capability, Project } from "../core/model.js";
import { parsePlaywrightStats, playwrightRunner } from "./playwright.js";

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
});
