import { describe, expect, it } from "vitest";
import type { CheckStatus } from "../core/model.js";
import type { EvidenceRecord } from "../evidence/record.js";
import { detectFlaky } from "./flaky.js";

function recWith(unit: CheckStatus): EvidenceRecord {
  return {
    schema: "veriskit/evidence@1",
    id: "x",
    startedAt: "t",
    tool: { name: "veriskit", version: "0.5.0" },
    git: null,
    env: { os: "x", node: "v24", pm: "npm", ci: false, timestamp: "t" },
    project: {
      name: "n",
      packageManager: "npm",
      frameworks: [],
      languages: [],
    },
    scope: { kind: "full", changedCount: 0 },
    checks: [{ id: "unit", status: unit, durationMs: 1, summary: "" }],
    verdict: {
      state: "verified",
      verifiedCapabilities: [],
      skipped: [],
      reasons: [],
    },
    digest: "sha256:0",
  };
}

describe("detectFlaky", () => {
  it("flags a check that both passed and failed", () => {
    const flaky = detectFlaky([
      recWith("passed"),
      recWith("failed"),
      recWith("passed"),
    ]);
    expect(flaky.map((f) => f.id)).toEqual(["unit"]);
  });
  it("does not flag an always-passing check", () => {
    expect(detectFlaky([recWith("passed"), recWith("passed")])).toEqual([]);
  });
  it("does not flag a skipped-only check", () => {
    expect(detectFlaky([recWith("skipped"), recWith("skipped")])).toEqual([]);
  });
  it("returns empty array for empty input", () => {
    expect(detectFlaky([])).toEqual([]);
  });
  it("does not flag an always-failing check", () => {
    expect(detectFlaky([recWith("failed"), recWith("failed")])).toEqual([]);
  });
  it("does not flag mixed passed and skipped checks", () => {
    expect(detectFlaky([recWith("passed"), recWith("skipped")])).toEqual([]);
  });
  it("preserves status order across multiple checks and flags only flaky ones", () => {
    const r1 = recWith("passed");
    r1.checks = [
      { id: "unit:js", status: "passed", durationMs: 1, summary: "" },
      { id: "lint:js", status: "passed", durationMs: 1, summary: "" },
      { id: "type:js", status: "failed", durationMs: 1, summary: "" },
    ];
    const r2 = recWith("failed");
    r2.checks = [
      { id: "unit:js", status: "skipped", durationMs: 1, summary: "" },
      { id: "lint:js", status: "passed", durationMs: 1, summary: "" },
      { id: "type:js", status: "passed", durationMs: 1, summary: "" },
    ];
    const r3 = recWith("passed");
    r3.checks = [
      { id: "unit:js", status: "failed", durationMs: 1, summary: "" },
      { id: "lint:js", status: "skipped", durationMs: 1, summary: "" },
      { id: "type:js", status: "failed", durationMs: 1, summary: "" },
    ];
    expect(detectFlaky([r1, r2, r3])).toEqual([
      { id: "unit:js", statuses: ["passed", "skipped", "failed"] },
      { id: "type:js", statuses: ["failed", "passed", "failed"] },
    ]);
  });
  it("safely ignores malformed or non-array checks", () => {
    const nonArrayStr = {
      ...recWith("passed"),
      checks: "oops",
    } as unknown as EvidenceRecord;
    const nonArrayObj = {
      ...recWith("passed"),
      checks: { unit: "passed" },
    } as unknown as EvidenceRecord;
    const malformedEntries = {
      ...recWith("passed"),
      checks: [
        null,
        { id: "unit" },
        { status: "failed" },
        { id: 1, status: "passed" },
      ],
    } as unknown as EvidenceRecord;
    expect(
      detectFlaky([
        nonArrayStr,
        nonArrayObj,
        malformedEntries,
        recWith("passed"),
        recWith("failed"),
      ]),
    ).toEqual([{ id: "unit", statuses: ["passed", "failed"] }]);
  });
});
