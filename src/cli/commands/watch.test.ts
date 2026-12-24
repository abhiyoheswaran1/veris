import { describe, expect, it } from "vitest";
import type { Capability, CheckResult, Project } from "../../core/model.js";
import { computeVerdict } from "../../core/verdict.js";
import {
  buildWatchResults,
  createWatchScheduler,
  selectWatchChecks,
} from "./watch.js";

const project = {
  root: "/x",
  packageManager: "npm",
  frameworks: [],
  languages: [],
  scripts: {},
  capabilities: (["types", "lint", "unit"] as const).map((id) => ({
    id,
    language: "js",
    available: true,
  })) as Capability[],
} as Project;

describe("buildWatchResults", () => {
  it("returns fresh results for affected and cached for the rest", () => {
    const fresh: CheckResult[] = [
      {
        checkId: "unit:js",
        status: "passed",
        durationMs: 1200,
        summary: "unit tests passed",
      },
    ];
    const cache = new Map<string, CheckResult>([
      [
        "types:js",
        {
          checkId: "types:js",
          status: "passed",
          durationMs: 300,
          summary: "no type errors",
        },
      ],
    ]);
    const out = buildWatchResults(project, ["unit"], fresh, cache);
    const byId = Object.fromEntries(out.map((r) => [r.checkId, r]));
    expect(byId["unit:js"]?.cached).toBeFalsy();
    expect(byId["types:js"]?.cached).toBe(true);
    // lint has neither fresh nor cache → shown as skipped "not affected"
    expect(byId["lint:js"]?.status).toBe("skipped");
    expect(byId["lint:js"]?.summary).toContain("not affected");
  });
});

describe("watch tick verdict", () => {
  it("keeps the verdict failed when a cached check is still broken, even though this tick's affected checks passed", () => {
    const twoCapProject = {
      ...project,
      capabilities: (["types", "unit"] as const).map((id) => ({
        id,
        language: "js",
        available: true,
      })) as Capability[],
    } as Project;
    const fresh: CheckResult[] = [
      {
        checkId: "unit:js",
        status: "passed",
        durationMs: 500,
        summary: "unit tests passed",
      },
    ];
    const cache = new Map<string, CheckResult>([
      [
        "types:js",
        {
          checkId: "types:js",
          status: "failed",
          durationMs: 300,
          summary: "type error in src/a.ts",
        },
      ],
    ]);
    const results = buildWatchResults(twoCapProject, ["unit"], fresh, cache);
    const availableCaps = twoCapProject.capabilities.filter(
      (c) => c.available && c.id !== "browser",
    );
    const verdict = computeVerdict(results, availableCaps);
    expect(verdict.state).toBe("failed");
  });

  it("filters browser out of affected checks in watch mode", () => {
    const withBrowser = {
      ...project,
      capabilities: (["types", "lint", "unit", "browser"] as const).map(
        (id) => ({
          id,
          language: "js",
          available: true,
        }),
      ) as Capability[],
    } as Project;
    expect(selectWatchChecks(false, ["package.json"], withBrowser)).toEqual([
      "types",
      "lint",
      "unit",
    ]);
    expect(selectWatchChecks(true, [], withBrowser)).toEqual([
      "types",
      "lint",
      "unit",
    ]);
  });
});

describe("createWatchScheduler", () => {
  it("coalesces triggers during an in-flight run into one trailing rerun and catches errors cleanly", async () => {
    let calls = 0;
    let releaseFirst: () => void = () => {};
    const errors: unknown[] = [];

    const scheduler = createWatchScheduler(
      async () => {
        calls += 1;
        if (calls === 1) {
          await new Promise<void>((res) => {
            releaseFirst = res;
          });
          throw new Error("boom on first run");
        }
      },
      (err) => errors.push(err),
    );

    const first = scheduler.trigger(false);
    // Multiple edits arrive while the first run is in-flight.
    await scheduler.trigger(false);
    await scheduler.trigger(false);
    expect(calls).toBe(1);

    releaseFirst();
    await first;
    // Allow trailing rerun microtask to settle.
    await new Promise((res) => setTimeout(res, 20));

    expect(calls).toBe(2);
    expect(errors).toHaveLength(1);
    expect((errors[0] as Error).message).toBe("boom on first run");
  });
});
