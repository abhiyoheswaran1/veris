import { describe, expect, it } from "vitest";
import type { VerificationRun } from "../core/model.js";
import {
  MARKER,
  MAX_COMMENT_LENGTH,
  renderComment,
  truncateMarkdown,
} from "./comment.js";

const run: VerificationRun = {
  id: "r1",
  startedAt: "2026-07-13T00:00:00.000Z",
  project: {
    root: "/x",
    packageManager: "npm",
    frameworks: [],
    languages: [],
    scripts: {},
    capabilities: [],
  },
  results: [
    { checkId: "unit", status: "passed", durationMs: 1000, summary: "ok" },
  ],
  verdict: {
    state: "verified",
    verifiedCapabilities: ["unit"],
    skipped: [],
    reasons: [],
  },
  env: { os: "x", node: "v24", pm: "npm", ci: true, timestamp: "t" },
};

describe("renderComment", () => {
  it("starts with the marker and shows the verdict inside a details block", () => {
    const body = renderComment(run);
    expect(body.startsWith(MARKER)).toBe(true);
    expect(body).toContain("VerisKit: verified");
    expect(body).toContain("<details>");
  });

  it("truncates a 100KB single-line failure output cleanly within MAX_COMMENT_LENGTH while preserving MARKER, closed fences, and </details>", () => {
    const hugeRun: VerificationRun = {
      ...run,
      verdict: {
        state: "failed",
        verifiedCapabilities: [],
        skipped: [],
        reasons: [],
      },
      results: [
        {
          checkId: "unit",
          status: "failed",
          durationMs: 1000,
          summary: "failed",
          outputTail: "X".repeat(100_000),
        },
      ],
    };
    const body = renderComment(hugeRun);
    expect(body.length).toBeLessThanOrEqual(MAX_COMMENT_LENGTH);
    expect(body.startsWith(MARKER)).toBe(true);
    expect(body.trimEnd().endsWith("</details>")).toBe(true);
    // Code fences must be balanced (even number of ``` lines).
    const fenceLines = body.split("\n").filter((l) => /^`{3,}$/.test(l));
    expect(fenceLines.length % 2).toBe(0);
    expect(truncateMarkdown("short", 100)).toBe("short");
  });
});
