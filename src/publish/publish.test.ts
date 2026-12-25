import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { VerificationRun } from "../core/model.js";
import { publishToGitHub } from "./publish.js";

const run = {
  id: "r1",
  startedAt: "t",
  project: {
    root: "/x",
    packageManager: "npm",
    frameworks: [],
    languages: [],
    scripts: [],
    capabilities: [],
  },
  results: [],
  verdict: {
    state: "verified",
    verifiedCapabilities: [],
    skipped: [],
    reasons: [],
  },
  env: { os: "x", node: "v24", pm: "npm", ci: true, timestamp: "t" },
} as unknown as VerificationRun;

function stubPrEnv(): void {
  const dir = mkdtempSync(join(tmpdir(), "veris-pub-"));
  const eventPath = join(dir, "event.json");
  writeFileSync(
    eventPath,
    JSON.stringify({
      pull_request: { number: 7, head: { sha: "deadbeef" } },
    }),
  );
  vi.stubEnv("GITHUB_REPOSITORY", "acme/widgets");
  vi.stubEnv("GITHUB_TOKEN", "sekret");
  vi.stubEnv("GITHUB_EVENT_PATH", eventPath);
  vi.stubEnv("GITHUB_REF", "");
  vi.stubEnv("GITHUB_SHA", "");
  vi.stubEnv("GITHUB_API_URL", "");
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("publishToGitHub", () => {
  it("prints a notice and does not throw when there is no context", async () => {
    for (const k of [
      "GITHUB_REPOSITORY",
      "GITHUB_TOKEN",
      "GITHUB_REF",
      "GITHUB_EVENT_PATH",
    ]) {
      vi.stubEnv(k, "");
    }
    const out = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    await expect(publishToGitHub(run)).resolves.toBeUndefined();
    expect(out.mock.calls.join("")).toContain("skipping publish");
  });

  it("still creates a check run when PR comment fails with 403 and prints a permission hint", async () => {
    stubPrEnv();
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        calls.push(url);
        if (url.includes("/issues/")) {
          return {
            ok: false,
            status: 403,
            json: async () => ({
              message: "Resource not accessible by integration",
            }),
          };
        }
        return { ok: true, status: 201, json: async () => ({}) };
      }),
    );
    const out = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    const err = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    await publishToGitHub(run);
    expect(calls.some((u) => u.includes("/check-runs"))).toBe(true);
    expect(out.mock.calls.join("")).toContain("published check run");
    expect(err.mock.calls.join("")).toContain("pull-requests: write");
  });

  it("still upserts PR comment when check run fails with 403 and prints a permission hint", async () => {
    stubPrEnv();
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit = {}) => {
        calls.push(`${init.method ?? "GET"} ${url}`);
        if (url.includes("/check-runs")) {
          return {
            ok: false,
            status: 403,
            json: async () => ({
              message: "Resource not accessible by integration",
            }),
          };
        }
        if (init.method === "GET" || init.method === undefined) {
          return { ok: true, status: 200, json: async () => [] };
        }
        return { ok: true, status: 201, json: async () => ({}) };
      }),
    );
    const out = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    const err = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    await publishToGitHub(run);
    expect(
      calls.some(
        (c) => c.startsWith("POST ") && c.includes("/issues/7/comments"),
      ),
    ).toBe(true);
    expect(out.mock.calls.join("")).toContain("published PR comment");
    expect(err.mock.calls.join("")).toContain("checks: write");
  });

  it("surfaces an aborted/timed-out fetch cleanly without throwing", async () => {
    stubPrEnv();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new DOMException(
          "The operation was aborted due to timeout",
          "TimeoutError",
        );
      }),
    );
    const err = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    await expect(publishToGitHub(run)).resolves.toBeUndefined();
    const output = err.mock.calls.join("");
    expect(output).toContain("PR comment failed:");
    expect(output).toContain("check run failed:");
    expect(output).toContain("timeout");
  });
});
