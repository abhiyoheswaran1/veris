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

  it("ignores inline triple-backtick lines and 4-space indented fences when truncating", () => {
    const inlineInput = `\`\`\`foo\`\`\` text\n${"a".repeat(200)}\n</details>`;
    const inlineOut = truncateMarkdown(inlineInput, 120);
    expect(inlineOut.length).toBeLessThanOrEqual(120);
    expect(inlineOut.endsWith("</details>")).toBe(true);
    expect(inlineOut).not.toMatch(/\n```\n\n_Output truncated/);

    const indentedInput = `    \`\`\`\n${"b".repeat(200)}\n</details>`;
    const indentedOut = truncateMarkdown(indentedInput, 120);
    expect(indentedOut.length).toBeLessThanOrEqual(120);
    expect(indentedOut.endsWith("</details>")).toBe(true);
    expect(indentedOut).not.toMatch(/\n```\n\n_Output truncated/);
  });

  it("does not split a UTF-16 surrogate pair when truncating", () => {
    const input = "🔥".repeat(200);
    // Test both even and odd maxLen values so cut hits inside a surrogate pair.
    for (const maxLen of [100, 101]) {
      const out = truncateMarkdown(input, maxLen);
      expect(out.length).toBeLessThanOrEqual(maxLen);
      expect(out).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
    }
  });
});
