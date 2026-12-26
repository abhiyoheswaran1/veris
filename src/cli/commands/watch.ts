import { affectedChecks } from "../../affected/gate.js";
import { detectProject } from "../../config/detect.js";
import {
  type CapabilityId,
  type CheckResult,
  checkKey,
  type Project,
} from "../../core/model.js";
import { runChecks } from "../../core/orchestrator.js";
import { computeVerdict } from "../../core/verdict.js";
import { changedFiles } from "../../git/changes.js";
import { renderRun } from "../../reporters/terminal.js";
import { watch } from "../../watch/watcher.js";

export function buildWatchResults(
  project: Project,
  affected: CapabilityId[],
  fresh: CheckResult[],
  cache: Map<string, CheckResult>,
): CheckResult[] {
  const affectedSet = new Set(affected);
  const freshById = new Map(fresh.map((r) => [r.checkId, r]));
  const out: CheckResult[] = [];
  for (const cap of project.capabilities) {
    if (!cap.available || cap.id === "browser") continue;
    const key = checkKey(cap.id, cap.language);
    const f = freshById.get(key);
    if (f) {
      out.push({ ...f, cached: false });
      continue;
    }
    const c = cache.get(key);
    if (c && !affectedSet.has(cap.id)) {
      out.push({ ...c, cached: true });
      continue;
    }
    out.push({
      checkId: key,
      status: "skipped",
      durationMs: 0,
      summary: "not affected by changes",
    });
  }
  return out;
}

export function selectWatchChecks(
  initial: boolean,
  files: string[],
  project: Project,
): CapabilityId[] {
  if (initial) {
    return project.capabilities
      .filter((c) => c.available && c.id !== "browser")
      .map((c) => c.id);
  }
  return affectedChecks(files, project).checks.filter((c) => c !== "browser");
}

export function createWatchScheduler(
  runTick: (initial: boolean, signal: AbortSignal) => Promise<void>,
  onError: (err: unknown) => void = (err) => {
    process.stderr.write(
      `veris watch: ${err instanceof Error ? err.message : String(err)}\n`,
    );
  },
): { trigger: (initial: boolean) => Promise<void>; stop: () => void } {
  let running = false;
  let rerunPending = false;
  let stopped = false;
  let activeController: AbortController | null = null;

  const trigger = async (initial: boolean): Promise<void> => {
    if (stopped) return;
    if (running) {
      rerunPending = true;
      activeController?.abort();
      return;
    }
    running = true;
    const controller = new AbortController();
    activeController = controller;
    try {
      await runTick(initial, controller.signal);
    } catch (err) {
      const isAbortError =
        controller.signal.aborted &&
        err instanceof Error &&
        err.name === "AbortError";
      if (!isAbortError) onError(err);
    } finally {
      if (activeController === controller) {
        activeController = null;
      }
      running = false;
      if (rerunPending && !stopped) {
        rerunPending = false;
        void trigger(false).catch(onError);
      }
    }
  };

  return {
    trigger,
    stop: () => {
      stopped = true;
      rerunPending = false;
      activeController?.abort();
    },
  };
}

export async function runWatch(
  root: string,
  opts: { poll?: boolean } = {},
): Promise<number> {
  const cache = new Map<string, CheckResult>();
  const logError = (err: unknown): void => {
    process.stderr.write(
      `veris watch: ${err instanceof Error ? err.message : String(err)}\n`,
    );
  };

  // `initial` runs a full baseline over all available checks; later ticks run
  // only the checks affected by the current uncommitted changes.
  const scheduler = createWatchScheduler(
    async (initial: boolean, signal: AbortSignal) => {
      const project = await detectProject(root);
      if (signal.aborted) return;
      const { files } = await changedFiles(root);
      if (signal.aborted) return;
      const checks = selectWatchChecks(initial, files, project);

      let targetFiles: Partial<Record<CapabilityId, string[]>> | undefined;
      let narrowedNote = "";
      const unitRunner = project.capabilities.find(
        (c) => c.id === "unit",
      )?.runner;
      const canNarrow = unitRunner === "vitest" || unitRunner === "jest";
      if (!initial && checks.includes("unit") && canNarrow) {
        const { buildGraph } = await import("../../project-graph/graph.js");
        const { selectAffectedTests } = await import(
          "../../affected/select.js"
        );
        const graph = await buildGraph(project);
        if (signal.aborted) return;
        const sel = selectAffectedTests(graph, files);
        if (sel.mode === "graph") {
          targetFiles = { unit: sel.testFiles };
          narrowedNote = `unit narrowed to ${sel.testFiles.length} of ${graph.testFiles.length} test file(s) via ${graph.resolver} graph`;
        } else {
          narrowedNote = `unit ran in full — ${sel.reason}`;
        }
      } else if (!initial && checks.includes("unit") && unitRunner) {
        narrowedNote = `unit ran in full — the ${unitRunner} runner does not support file filtering`;
      }

      let fresh: CheckResult[] = [];
      if (checks.length) {
        const r = await runChecks(project, checks, root, {
          targetFiles,
          signal,
        });
        if (signal.aborted) return;
        fresh = r.results;
        for (const result of fresh) cache.set(result.checkId, { ...result });
      }
      if (signal.aborted) return;
      const results = buildWatchResults(project, checks, fresh, cache);
      const availableCaps = project.capabilities.filter(
        (c) => c.available && c.id !== "browser",
      );
      const verdict = computeVerdict(results, availableCaps);
      const run = {
        id: "watch",
        startedAt: new Date().toISOString(),
        project,
        results,
        verdict,
        env: {
          os: process.platform,
          node: process.version,
          pm: project.packageManager,
          ci: false,
          timestamp: new Date().toISOString(),
        },
        scope: { kind: "watch" as const, changedCount: files.length },
      };
      if (signal.aborted) return;
      process.stdout.write(`${renderRun(run)}\n`);
      if (narrowedNote) process.stdout.write(`${narrowedNote}\n`);
    },
    logError,
  );

  return await new Promise<number>((resolve) => {
    let settled = false;
    let stopWatcher: (() => void) | null = null;
    const onSigint = (): void => {
      if (settled) return;
      settled = true;
      process.off("SIGINT", onSigint);
      scheduler.stop();
      stopWatcher?.();
      process.stdout.write("\nStopped.\n");
      resolve(0);
    };

    process.on("SIGINT", onSigint);

    void (async () => {
      process.stdout.write("veris watch — press Ctrl-C to stop\n");
      await scheduler.trigger(true);
      if (settled) return;
      try {
        stopWatcher = watch(
          root,
          {
            poll: opts.poll,
            onError: (err) => {
              process.stderr.write(
                `veris watch: watcher error: ${err.message} (rerun with --poll if issues persist)\n`,
              );
            },
          },
          () => {
            void scheduler.trigger(false).catch(logError);
          },
        );
      } catch (err) {
        if (settled) return;
        settled = true;
        process.off("SIGINT", onSigint);
        scheduler.stop();
        process.stderr.write(
          `veris: ${err instanceof Error ? err.message : String(err)}\n`,
        );
        resolve(1);
      }
    })().catch((err) => {
      if (settled) return;
      settled = true;
      process.off("SIGINT", onSigint);
      scheduler.stop();
      stopWatcher?.();
      logError(err);
      resolve(1);
    });
  });
}
