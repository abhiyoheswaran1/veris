import { describe, expect, it } from "vitest";
import type { VerificationRun } from "../core/model.js";
import { renderRun } from "./terminal.js";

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
    },
    {
      checkId: "unit",
      status: "failed",
      durationMs: 1200,
      summary: "unit tests failed",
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

describe("renderRun", () => {
  it("shows each check, the verdict, and the skip reason", () => {
    const out = renderRun(run);
    expect(out).toContain("types");
    expect(out).toContain("lint");
    expect(out).toContain("skipped");
    expect(out.toLowerCase()).toContain("failed");
  });

  it("surfaces a failed check's outputTail inline", () => {
    const out = renderRun(run);
    expect(out).toContain("FAIL src/a.test.ts");
    expect(out).toContain("expected 1 to be 2");
  });
});

describe("renderRun — cached results", () => {
  it("does not hide a cached failure behind a neutral glyph", () => {
    const cachedFailRun = {
      ...run,
      // overall verdict is "verified" so any ✗ found is unambiguously from
      // the per-check glyph, not the top-level verdict label
      verdict: {
        state: "verified",
        verifiedCapabilities: ["types"],
        skipped: [],
        reasons: [],
      },
      results: [
        {
          checkId: "types",
          status: "failed",
          durationMs: 300,
          summary: "no type errors",
          cached: true,
        },
      ],
    } as unknown as VerificationRun;
    const out = renderRun(cachedFailRun);
    const checkLine = out.split("\n").find((line) => line.includes("types"));
    expect(checkLine).toBeDefined();
    expect(checkLine).toContain("✗");
    expect(checkLine?.toLowerCase()).toContain("cached");
  });
});

describe("renderRun — affected scope", () => {
  it("uses affected wording and shows a not-affected check", () => {
    const run = {
      id: "a",
      startedAt: "2026-07-09T00:00:00.000Z",
      project: {
        root: "/x",
        packageManager: "npm",
        frameworks: [],
        languages: [],
        scripts: [],
        capabilities: [],
      },
      results: [
        {
          checkId: "types",
          status: "passed",
          durationMs: 300,
          summary: "no type errors",
        },
        {
          checkId: "lint",
          status: "skipped",
          durationMs: 0,
          summary: "not affected by changes",
        },
      ],
      verdict: {
        state: "verified",
        verifiedCapabilities: ["types"],
        skipped: [],
        reasons: [],
      },
      env: {
        os: "darwin",
        node: "v26",
        pm: "npm",
        ci: false,
        timestamp: "2026-07-09T00:00:00.000Z",
      },
      scope: { kind: "affected", changedCount: 2 },
    } as unknown as import("../core/model.js").VerificationRun;
    const out = renderRun(run);
    expect(out.toLowerCase()).toContain("affected");
    expect(out).toContain("2 changed");
    expect(out).toContain("not affected by changes");
    expect(out).not.toContain("✓ Verified"); // scoped wording, not bare Verified
  });
});

describe("renderRun — polyglot", () => {
  it("qualifies rows with the language when the run spans languages", () => {
    const polyRun = {
      id: "p",
      startedAt: "2026-07-17T00:00:00.000Z",
      project: {
        root: "/x",
        packageManager: "npm",
        frameworks: [],
        languages: ["javascript", "python"],
        scripts: {},
        capabilities: [],
      },
      results: [
        { checkId: "unit:js", status: "passed", durationMs: 100, summary: "" },
        {
          checkId: "unit:python",
          status: "passed",
          durationMs: 100,
          summary: "",
        },
      ],
      verdict: {
        state: "verified",
        verifiedCapabilities: ["unit:js", "unit:python"],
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
    const out = renderRun(polyRun);
    expect(out).toContain("unit (js)");
    expect(out).toContain("unit (python)");
  });
});

describe("renderRun — path, unknown, zero duration, and ANSI handling", () => {
  it("extracts project name when root has a trailing slash", () => {
    const out = renderRun({
      ...run,
      project: { ...run.project, root: "/path/to/repo/" },
    });
    expect(out).toContain("Project     repo");
  });

  it("falls back to root when root is '/'", () => {
    const out = renderRun({
      ...run,
      project: { ...run.project, root: "/" },
    });
    expect(out).toContain("Project     /");
  });

  it("displays summary for unknown status checks without outputTail", () => {
    const out = renderRun({
      ...run,
      results: [
        {
          checkId: "browser",
          status: "unknown",
          durationMs: 1200,
          summary: "could not parse playwright output",
        },
      ],
    });
    const line = out.split("\n").find((l) => l.includes("browser"));
    expect(line).toContain("?");
    expect(line).toContain("could not parse playwright output");
    expect(line).toContain("1.2s");
  });

  it("does not emit trailing whitespace for zero-duration passed checks", () => {
    const out = renderRun({
      ...run,
      results: [
        {
          checkId: "types",
          status: "passed",
          durationMs: 0,
          summary: "ok",
        },
      ],
    });
    const line = out.split("\n").find((l) => l.includes("types"));
    expect(line).toBeDefined();
    expect(line).toBe(line?.trimEnd());
  });

  it("strips ANSI escapes and trailing newlines from outputTail in plain mode", () => {
    const esc = String.fromCharCode(0x1b);
    const bel = String.fromCharCode(0x07);
    const prevCI = process.env.CI;
    process.env.CI = "true";
    try {
      const out = renderRun({
        ...run,
        results: [
          {
            checkId: "unit",
            status: "failed",
            durationMs: 100,
            summary: "failed",
            outputTail: `${esc}[31mFAIL${esc}[0m ${esc}]8;;https://example.com${bel}a.test.ts${esc}]8;;${bel}\r\nsecond line\n`,
          },
        ],
      });
      expect(out).toContain("    FAIL a.test.ts\n    second line\n\nResult");
      expect(out).not.toContain(esc);
    } finally {
      if (prevCI === undefined) delete process.env.CI;
      else process.env.CI = prevCI;
    }
  });
});
