import { describe, expect, it } from "vitest";
import type { VerificationRun } from "../core/model.js";
import { computeVerdict } from "../core/verdict.js";
import { buildRecord } from "../evidence/record.js";
import { renderMarkdown } from "./markdown.js";

const run: VerificationRun = {
  id: "abc",
  startedAt: "2026-07-08T00:00:00.000Z",
  project: {
    root: "/x",
    packageManager: "npm",
    frameworks: [],
    languages: ["typescript"],
    scripts: {},
    capabilities: [],
  },
  results: [
    {
      checkId: "types",
      status: "passed",
      durationMs: 4200,
      summary: "no type errors",
      logRef: "/x/.veris/runs/abc/types.log",
    },
    {
      checkId: "unit",
      status: "failed",
      durationMs: 1200,
      summary: "unit tests failed | see log",
      logRef: "/x/.veris/runs/abc/unit.log",
      outputTail: "FAIL src/a.test.ts\nexpected 1 to be 2",
    },
    {
      checkId: "lint",
      status: "skipped",
      durationMs: 0,
      summary: "no linter configured",
    },
  ],
  verdict: {
    state: "failed",
    verifiedCapabilities: ["types"],
    skipped: ["lint"],
    reasons: ["lint skipped — no linter configured"],
  },
  env: {
    os: "darwin",
    node: "v26.0.0",
    pm: "npm",
    ci: false,
    timestamp: "2026-07-08T00:00:00.000Z",
  },
};

describe("renderMarkdown", () => {
  it("includes verdict, each check, and the skipped list with reasons", () => {
    const md = renderMarkdown(run);
    expect(md).toContain("# VerisKit Verification Report");
    expect(md).toContain("types");
    expect(md).toContain("no linter configured");
    expect(md).toContain("v26.0.0");
  });

  it("references per-check logs relative to the project root", () => {
    const md = renderMarkdown(run);
    expect(md).toContain(".veris/runs/abc/types.log");
  });

  it("escapes pipe characters in summary cells", () => {
    const md = renderMarkdown(run);
    expect(md).toContain("unit tests failed \\| see log");
  });

  it("renders failed outputTail in a Failure output code block", () => {
    const md = renderMarkdown(run);
    expect(md).toContain("## Failure output");
    expect(md).toContain("### unit");
    expect(md).toContain("expected 1 to be 2");
  });

  it("renders the git anchor and evidence digest when a record is given", () => {
    const record = buildRecord(
      run,
      {
        commit: "4fa33a9aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        branch: "main",
        dirty: false,
        changedFiles: 0,
      },
      {},
      "0.4.0",
    );
    const md = renderMarkdown(run, record);
    expect(md).toContain("**Commit:** 4fa33a9 (main)");
    expect(md).toContain("tree clean");
    expect(md).toContain(record.digest);
    expect(md).toContain("Integrity digest");
    expect(md).toContain("not forgery-proof");
  });
});

describe("renderMarkdown — polyglot", () => {
  it("qualifies the Check column with the language across languages", () => {
    const polyRun = {
      id: "p",
      startedAt: "2026-07-17T00:00:00.000Z",
      project: {
        root: "/x",
        packageManager: "npm",
        frameworks: [],
        languages: ["javascript", "go"],
        scripts: {},
        capabilities: [],
      },
      results: [
        { checkId: "unit:js", status: "passed", durationMs: 100, summary: "" },
        {
          checkId: "unit:go",
          status: "failed",
          durationMs: 100,
          summary: "",
          outputTail: "FAIL x_test.go",
        },
      ],
      verdict: {
        state: "failed",
        verifiedCapabilities: ["unit:js"],
        skipped: [],
        reasons: [],
      },
      env: {
        os: "linux",
        node: "v24",
        pm: "npm",
        ci: false,
        timestamp: "2026-07-17T00:00:00.000Z",
      },
    } as unknown as import("../core/model.js").VerificationRun;
    const out = renderMarkdown(polyRun);
    expect(out).toContain("unit (js)");
    expect(out).toContain("unit (go)");
    // failure heading also qualified
    expect(out).toContain("### unit (go)");
  });

  it("uses a dynamic backtick fence longer than any backtick run in outputTail", () => {
    const fencedRun: VerificationRun = {
      ...run,
      results: [
        {
          checkId: "unit",
          status: "failed",
          durationMs: 100,
          summary: "failed",
          outputTail: "error:\n```js\nconst x = 1;\n```\n````\nstill inside",
        },
      ],
    };
    const md = renderMarkdown(fencedRun);
    expect(md).toContain("\n`````\nerror:");
    expect(md).toContain("\nstill inside\n`````");
  });

  it("excludes failure reasons from the Skipped section", () => {
    const results: VerificationRun["results"] = [
      {
        checkId: "unit:js",
        status: "failed",
        durationMs: 500,
        summary: "unit tests failed",
      },
      {
        checkId: "lint:js",
        status: "skipped",
        durationMs: 0,
        summary: "no linter configured",
      },
    ];
    const verdict = computeVerdict(results, [
      { id: "unit", language: "js", available: true },
      {
        id: "lint",
        language: "js",
        available: false,
        reason: "no linter configured",
      },
    ]);
    expect(verdict.reasons).toEqual([
      "unit failed — unit tests failed",
      "lint skipped — no linter configured",
    ]);
    const md = renderMarkdown({ ...run, results, verdict });
    const skippedSection = md.split("## Skipped")[1]?.split("## ")[0] ?? "";
    expect(skippedSection).toContain("lint skipped — no linter configured");
    expect(skippedSection).not.toContain("unit failed — unit tests failed");
  });

  it("omits Skipped section when reasons only contain failures", () => {
    const md = renderMarkdown({
      ...run,
      verdict: {
        state: "failed",
        verifiedCapabilities: [],
        skipped: ["lint"],
        reasons: ["unit failed — unit tests failed"],
      },
    });
    expect(md).not.toContain("## Skipped");
  });

  it("collapses newlines and escapes backslashes before pipes in table cells", () => {
    const md = renderMarkdown({
      ...run,
      results: [
        {
          checkId: "unit",
          status: "failed",
          durationMs: 100,
          summary: "line1\nline2\r\nline3 | a\\|b | c\\\\|d",
        },
      ],
      verdict: {
        state: "failed",
        verifiedCapabilities: [],
        skipped: [],
        reasons: [],
      },
    });
    const row = md.split("\n").find((line) => line.startsWith("| unit |"));
    expect(row).toBe(
      "| unit | failed | 0.1s | line1 line2 line3 \\| a\\\\\\|b \\| c\\\\\\\\\\|d | — |",
    );
  });

  it("strips ANSI sequences and trims trailing newlines from outputTail", () => {
    const esc = String.fromCharCode(0x1b);
    const bel = String.fromCharCode(0x07);
    const md = renderMarkdown({
      ...run,
      results: [
        {
          checkId: "unit",
          status: "failed",
          durationMs: 100,
          summary: "failed",
          outputTail: `${esc}[31mFAIL${esc}[0m ${esc}]8;;https://example.com${bel}file.ts${esc}]8;;${bel}\r\nline 2\n\n`,
        },
      ],
      verdict: {
        state: "failed",
        verifiedCapabilities: [],
        skipped: [],
        reasons: [],
      },
    });
    expect(md).toContain("```\nFAIL file.ts\nline 2\n```");
    expect(md).not.toContain(esc);
  });
});
