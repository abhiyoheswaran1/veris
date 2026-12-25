import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Capability, CheckResult, Project } from "../../core/model.js";
import { computeVerdict } from "../../core/verdict.js";

const mockDetectProject = vi.hoisted(() => vi.fn());
const mockChangedFiles = vi.hoisted(() => vi.fn());
const mockRunChecks = vi.hoisted(() => vi.fn());
const mockWatch = vi.hoisted(() => vi.fn());

vi.mock("../../config/detect.js", () => ({
  detectProject: mockDetectProject,
}));
vi.mock("../../git/changes.js", () => ({
  changedFiles: mockChangedFiles,
}));
vi.mock("../../core/orchestrator.js", () => ({
  runChecks: mockRunChecks,
}));
vi.mock("../../watch/watcher.js", () => ({
  watch: mockWatch,
}));

import {
  buildWatchResults,
  createWatchScheduler,
  runWatch,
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

  it("aborts the in-flight AbortSignal when superseded by trigger() and suppresses AbortError", async () => {
    const signals: AbortSignal[] = [];
    const errors: unknown[] = [];
    let releaseFirst: () => void = () => {};

    const scheduler = createWatchScheduler(
      async (_initial, signal) => {
        signals.push(signal);
        if (signals.length === 1) {
          await new Promise<void>((res) => {
            releaseFirst = res;
          });
          const abortErr = new Error("aborted");
          abortErr.name = "AbortError";
          throw abortErr;
        }
      },
      (err) => errors.push(err),
    );

    const first = scheduler.trigger(true);
    expect(signals[0]?.aborted).toBe(false);

    await scheduler.trigger(false);
    expect(signals[0]?.aborted).toBe(true);

    releaseFirst();
    await first;
    await new Promise((res) => setTimeout(res, 20));

    expect(signals).toHaveLength(2);
    expect(signals[1]?.aborted).toBe(false);
    expect(errors).toHaveLength(0);
  });

  it("aborts the in-flight signal and suppresses a queued rerunPending run on stop()", async () => {
    const signals: AbortSignal[] = [];
    let releaseFirst: () => void = () => {};

    const scheduler = createWatchScheduler(async (_initial, signal) => {
      signals.push(signal);
      if (signals.length === 1) {
        await new Promise<void>((res) => {
          releaseFirst = res;
        });
      }
    });

    const first = scheduler.trigger(false);
    await scheduler.trigger(false);
    scheduler.stop();
    expect(signals[0]?.aborted).toBe(true);

    releaseFirst();
    await first;
    await new Promise((res) => setTimeout(res, 20));

    expect(signals).toHaveLength(1);
  });
});

describe("runWatch", () => {
  beforeEach(() => {
    mockDetectProject.mockReset();
    mockChangedFiles.mockReset();
    mockRunChecks.mockReset();
    mockWatch.mockReset();
  });

  it("registers SIGINT before baseline, aborts in-flight checks on SIGINT, suppresses stale output, and detaches the SIGINT listener", async () => {
    const sigintCountBefore = process.listenerCount("SIGINT");
    const stdoutWrites: string[] = [];
    const stderrWrites: string[] = [];
    const stdoutSpy = vi
      .spyOn(process.stdout, "write")
      .mockImplementation((chunk) => {
        stdoutWrites.push(String(chunk));
        return true;
      });
    const stderrSpy = vi
      .spyOn(process.stderr, "write")
      .mockImplementation((chunk) => {
        stderrWrites.push(String(chunk));
        return true;
      });

    let baselineSignal: AbortSignal | undefined;
    let releaseBaseline: () => void = () => {};
    let sigintCountDuringBaseline = 0;

    mockDetectProject.mockResolvedValue(project);
    mockChangedFiles.mockResolvedValue({ files: ["src/a.ts"] });
    mockRunChecks.mockImplementation(
      async (
        _p: Project,
        _ids: string[],
        _root: string,
        opts: { signal?: AbortSignal },
      ) => {
        baselineSignal = opts.signal;
        sigintCountDuringBaseline = process.listenerCount("SIGINT");
        await new Promise<void>((res) => {
          releaseBaseline = res;
        });
        return {
          results: [
            {
              checkId: "types:js",
              status: "passed",
              durationMs: 10,
              summary: "STALE_BASELINE_RESULT",
            },
          ],
        };
      },
    );

    try {
      const exitPromise = runWatch("/x");
      await new Promise((res) => setTimeout(res, 20));

      expect(sigintCountDuringBaseline).toBe(sigintCountBefore + 1);
      expect(baselineSignal?.aborted).toBe(false);

      process.emit("SIGINT");
      const code = await exitPromise;
      expect(code).toBe(0);
      expect(baselineSignal?.aborted).toBe(true);
      expect(process.listenerCount("SIGINT")).toBe(sigintCountBefore);
      expect(mockWatch).not.toHaveBeenCalled();

      // Even if the aborted check resolves later, it must not print stale output.
      releaseBaseline();
      await new Promise((res) => setTimeout(res, 20));

      const output = stdoutWrites.join("");
      expect(output).toContain("Stopped.");
      expect(output).not.toContain("STALE_BASELINE_RESULT");
      expect(stderrWrites).toEqual([]);
    } finally {
      stdoutSpy.mockRestore();
      stderrSpy.mockRestore();
    }
  });

  it("surfaces runtime watcher errors and suppresses stale output/cache writes from an aborted tick", async () => {
    const sigintCountBefore = process.listenerCount("SIGINT");
    const stdoutWrites: string[] = [];
    const stderrWrites: string[] = [];
    const stdoutSpy = vi
      .spyOn(process.stdout, "write")
      .mockImplementation((chunk) => {
        stdoutWrites.push(String(chunk));
        return true;
      });
    const stderrSpy = vi
      .spyOn(process.stderr, "write")
      .mockImplementation((chunk) => {
        stderrWrites.push(String(chunk));
        return true;
      });

    let onBatch: (() => void) | undefined;
    let onWatcherError: ((err: Error) => void) | undefined;
    const stopWatcher = vi.fn();
    let runCall = 0;
    let releaseSecond: () => void = () => {};
    const signals: (AbortSignal | undefined)[] = [];

    mockDetectProject.mockResolvedValue(project);
    mockChangedFiles.mockResolvedValue({ files: ["package.json"] });
    mockWatch.mockImplementation(
      (
        _root: string,
        opts: { onError?: (err: Error) => void },
        cb: () => void,
      ) => {
        onWatcherError = opts.onError;
        onBatch = cb;
        return stopWatcher;
      },
    );
    mockRunChecks.mockImplementation(
      async (
        _p: Project,
        _ids: string[],
        _root: string,
        opts: { signal?: AbortSignal },
      ) => {
        runCall += 1;
        signals.push(opts.signal);
        if (runCall === 2) {
          await new Promise<void>((res) => {
            releaseSecond = res;
          });
          return {
            results: [
              {
                checkId: "types:js",
                status: "failed",
                durationMs: 10,
                summary: "STALE_SECOND_RESULT",
              },
            ],
          };
        }
        return {
          results: [
            runCall === 1
              ? {
                  checkId: "types:js",
                  status: "passed",
                  durationMs: 10,
                  summary: "BASELINE_OK",
                }
              : {
                  checkId: "lint:js",
                  status: "passed",
                  durationMs: 10,
                  summary: "THIRD_OK",
                },
          ],
        };
      },
    );

    try {
      const exitPromise = runWatch("/x");
      await new Promise((res) => setTimeout(res, 20));
      expect(mockWatch).toHaveBeenCalledTimes(1);

      // Trigger runtime watcher error.
      onWatcherError?.(new Error("EMFILE"));
      expect(stderrWrites.join("")).toContain("EMFILE");

      // Trigger run 2, then supersede it with run 3 (unaffected files so types:js comes from cache).
      onBatch?.();
      await new Promise((res) => setTimeout(res, 20));
      mockChangedFiles.mockResolvedValue({ files: [] });
      onBatch?.();
      expect(signals[1]?.aborted).toBe(true);

      releaseSecond();
      await new Promise((res) => setTimeout(res, 30));

      expect(runCall).toBe(2);
      const output = stdoutWrites.join("");
      expect(output).not.toContain("STALE_SECOND_RESULT");
      expect(output).not.toContain("✗ types");
      expect(output).toMatch(/✓\s+types\s+⟳ cached/);

      process.emit("SIGINT");
      const code = await exitPromise;
      expect(code).toBe(0);
      expect(stopWatcher).toHaveBeenCalledTimes(1);
      expect(process.listenerCount("SIGINT")).toBe(sigintCountBefore);
    } finally {
      stdoutSpy.mockRestore();
      stderrSpy.mockRestore();
    }
  });
});
