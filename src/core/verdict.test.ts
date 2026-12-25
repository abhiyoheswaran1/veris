import { describe, expect, it } from "vitest";
import type { Capability, CheckResult } from "./model.js";
import { computeVerdict, verdictExitCode } from "./verdict.js";

const caps: Capability[] = [
  { id: "types", language: "js", available: true, runner: "tsc" },
  { id: "unit", language: "js", available: true, runner: "vitest" },
  {
    id: "lint",
    language: "js",
    available: false,
    reason: "no linter configured",
  },
];

const res = (
  checkId: CheckResult["checkId"],
  status: CheckResult["status"],
): CheckResult => ({
  checkId,
  status,
  durationMs: 1,
  summary: "",
});

describe("computeVerdict", () => {
  it("failed when any check failed", () => {
    const v = computeVerdict(
      [res("types:js", "passed"), res("unit:js", "failed")],
      caps,
    );
    expect(v.state).toBe("failed");
    expect(verdictExitCode(v)).toBe(1);
  });

  it("partial when a capability was skipped/unavailable", () => {
    const v = computeVerdict(
      [res("types:js", "passed"), res("unit:js", "passed")],
      caps,
    );
    expect(v.state).toBe("partial");
    expect(v.skipped).toContain("lint:js");
    expect(verdictExitCode(v)).toBe(2);
    expect(verdictExitCode(v, { partialOk: true })).toBe(0);
  });

  it("verified only when all available capabilities passed and none skipped", () => {
    const allCaps: Capability[] = [
      { id: "types", language: "js", available: true, runner: "tsc" },
      { id: "unit", language: "js", available: true, runner: "vitest" },
    ];
    const v = computeVerdict(
      [res("types:js", "passed"), res("unit:js", "passed")],
      allCaps,
    );
    expect(v.state).toBe("verified");
    expect(verdictExitCode(v)).toBe(0);
  });

  it("partial when an available capability's runner is unregistered (skipped result)", () => {
    const availableCaps: Capability[] = [
      { id: "types", language: "js", available: true, runner: "tsc" },
      { id: "unit", language: "js", available: true, runner: "vitest" },
      { id: "lint", language: "js", available: true, runner: "biome" },
    ];
    const v = computeVerdict(
      [
        res("types:js", "passed"),
        res("unit:js", "passed"),
        {
          checkId: "lint:js",
          status: "skipped",
          durationMs: 0,
          summary: "no runner registered for biome",
        },
      ],
      availableCaps,
    );
    expect(v.state).toBe("partial");
    expect(v.skipped).toContain("lint:js");
    expect(v.verifiedCapabilities).not.toContain("lint:js");
  });

  it("partial when a requested capability outside the old CHECKED set is unavailable", () => {
    const v = computeVerdict(
      [],
      [
        {
          id: "browser",
          language: "js",
          available: false,
          reason: "deferred to v0.5",
        },
      ],
    );
    expect(v.state).toBe("partial");
    expect(v.skipped).toContain("browser:js");
  });

  it("partial when an available capability produced no result at all", () => {
    const availableCaps: Capability[] = [
      { id: "types", language: "js", available: true, runner: "tsc" },
      { id: "unit", language: "js", available: true, runner: "vitest" },
      { id: "lint", language: "js", available: true, runner: "biome" },
    ];
    const v = computeVerdict(
      [res("types:js", "passed"), res("unit:js", "passed")],
      availableCaps,
    );
    expect(v.state).toBe("partial");
    expect(v.skipped).toContain("lint:js");
  });

  it("partial when capabilities is empty and there are no failures", () => {
    const v = computeVerdict([], []);
    expect(v.state).toBe("partial");
    expect(v.verifiedCapabilities).toEqual([]);
    expect(v.reasons.length).toBeGreaterThan(0);
    expect(verdictExitCode(v)).toBe(2);
    expect(verdictExitCode(v, { partialOk: true })).toBe(0);
  });

  it("partial when a check result has status unknown", () => {
    const availableCaps: Capability[] = [
      { id: "types", language: "js", available: true, runner: "tsc" },
    ];
    const v = computeVerdict(
      [
        {
          checkId: "types:js",
          status: "unknown",
          durationMs: 1,
          summary: "timed out",
        },
      ],
      availableCaps,
    );
    expect(v.state).toBe("partial");
    expect(v.skipped).toContain("types:js");
    expect(v.verifiedCapabilities).not.toContain("types:js");
    expect(verdictExitCode(v)).toBe(2);
    expect(verdictExitCode(v, { partialOk: true })).toBe(0);
  });

  it("exits 1 on failed even when partialOk is true", () => {
    const v = computeVerdict(
      [res("types:js", "passed"), res("unit:js", "failed")],
      caps,
    );
    expect(v.state).toBe("failed");
    expect(verdictExitCode(v, { partialOk: true })).toBe(1);
  });

  it("gives failure precedence for duplicate checkId results (passed then failed)", () => {
    const availableCaps: Capability[] = [
      { id: "types", language: "js", available: true, runner: "tsc" },
      { id: "unit", language: "js", available: true, runner: "vitest" },
    ];
    const v = computeVerdict(
      [
        res("types:js", "passed"),
        res("unit:js", "passed"),
        {
          checkId: "unit:js",
          status: "failed",
          durationMs: 5,
          summary: "1 failed",
        },
      ],
      availableCaps,
    );
    expect(v.state).toBe("failed");
    expect(v.verifiedCapabilities).toEqual(["types:js"]);
    expect(v.verifiedCapabilities).not.toContain("unit:js");
    expect(
      v.reasons.some(
        (r) => r.includes("unit failed") && r.includes("1 failed"),
      ),
    ).toBe(true);
  });

  it("gives unknown/skipped precedence over passed for duplicate checkId results", () => {
    const availableCaps: Capability[] = [
      { id: "unit", language: "js", available: true, runner: "vitest" },
    ];
    const v = computeVerdict(
      [
        res("unit:js", "passed"),
        {
          checkId: "unit:js",
          status: "unknown",
          durationMs: 2,
          summary: "inconclusive",
        },
      ],
      availableCaps,
    );
    expect(v.state).toBe("partial");
    expect(v.verifiedCapabilities).not.toContain("unit:js");
    expect(v.skipped).toContain("unit:js");
    expect(v.reasons.some((r) => r.includes("inconclusive"))).toBe(true);
  });

  it("emits a failure reason for an unmatched failed CheckResult", () => {
    const availableCaps: Capability[] = [
      { id: "types", language: "js", available: true, runner: "tsc" },
    ];
    const v = computeVerdict(
      [
        res("types:js", "passed"),
        {
          checkId: "extra:js",
          status: "failed",
          durationMs: 1,
          summary: "crashed",
        },
      ],
      availableCaps,
    );
    expect(v.state).toBe("failed");
    expect(
      v.reasons.some(
        (r) =>
          r.includes("extra:js") &&
          r.includes("failed") &&
          r.includes("crashed"),
      ),
    ).toBe(true);
  });

  it("emits a failure reason when an unavailable capability has a failed CheckResult", () => {
    const v = computeVerdict(
      [
        res("types:js", "passed"),
        res("unit:js", "passed"),
        {
          checkId: "lint:js",
          status: "failed",
          durationMs: 1,
          summary: "unexpected lint failure",
        },
      ],
      caps,
    );
    expect(v.state).toBe("failed");
    expect(v.verifiedCapabilities).not.toContain("lint:js");
    expect(v.skipped).not.toContain("lint:js");
    expect(
      v.reasons.some(
        (r) =>
          r.includes("lint failed") && r.includes("unexpected lint failure"),
      ),
    ).toBe(true);
  });
});

describe("computeVerdict — polyglot reasons", () => {
  it("qualifies reasons with the language when the run spans languages", () => {
    const caps: Capability[] = [
      { id: "unit", language: "js", available: true, runner: "vitest" },
      {
        id: "unit",
        language: "python",
        available: false,
        reason: "Python detected; pytest not installed",
      },
    ];
    const v = computeVerdict([res("unit:js", "passed")], caps);
    expect(v.state).toBe("partial");
    expect(v.reasons.some((r) => r.startsWith("unit (python) skipped"))).toBe(
      true,
    );
  });

  it("does not qualify reasons for a single-language run", () => {
    const caps: Capability[] = [
      {
        id: "lint",
        language: "js",
        available: false,
        reason: "no linter configured",
      },
    ];
    const v = computeVerdict([], caps);
    expect(v.reasons.some((r) => r.startsWith("lint skipped"))).toBe(true);
    expect(v.reasons.some((r) => r.includes("(js)"))).toBe(false);
  });
});
