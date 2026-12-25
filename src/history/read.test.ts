import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { VerificationRun } from "../core/model.js";
import { buildRecord } from "../evidence/record.js";
import { createRunDir, writeEvidence } from "../evidence/store.js";
import { loadRuns } from "./read.js";

function rec(id: string, startedAt: string): ReturnType<typeof buildRecord> {
  const run = {
    id,
    startedAt,
    project: {
      root: "/x",
      name: "n",
      packageManager: "npm",
      frameworks: [],
      languages: [],
      scripts: {},
      capabilities: [],
    },
    results: [],
    verdict: {
      state: "verified",
      verifiedCapabilities: [],
      skipped: [],
      reasons: [],
    },
    env: { os: "x", node: "v24", pm: "npm", ci: false, timestamp: startedAt },
  } as unknown as VerificationRun;
  return buildRecord(run, null, {}, "0.5.0");
}

describe("loadRuns", () => {
  it("returns records newest first and skips invalid ones", async () => {
    const root = mkdtempSync(join(tmpdir(), "veris-hist-"));
    const a = await createRunDir(root, "a");
    await writeEvidence(a, rec("a", "2026-07-10T00:00:00.000Z"));
    const b = await createRunDir(root, "b");
    await writeEvidence(b, rec("b", "2026-07-12T00:00:00.000Z"));
    const bad = await createRunDir(root, "bad");
    writeFileSync(join(bad, "evidence.json"), "{ not json");
    const runs = loadRuns(root);
    expect(runs.map((r) => r.id)).toEqual(["b", "a"]);
  });

  it("respects the limit", async () => {
    const root = mkdtempSync(join(tmpdir(), "veris-hist2-"));
    for (const [id, t] of [
      ["a", "2026-07-10T00:00:00.000Z"],
      ["b", "2026-07-11T00:00:00.000Z"],
    ] as const) {
      const d = await createRunDir(root, id);
      await writeEvidence(d, rec(id, t));
    }
    expect(loadRuns(root, 1)).toHaveLength(1);
    expect(loadRuns(root, 1.9)).toHaveLength(1);
    expect(loadRuns(root, Number.POSITIVE_INFINITY)).toHaveLength(2);
    expect(loadRuns(root, 0)).toEqual([]);
    expect(loadRuns(root, -1)).toEqual([]);
    expect(loadRuns(root, Number.NaN)).toEqual([]);
  });

  it("returns empty array when .veris/runs is missing", () => {
    const root = mkdtempSync(join(tmpdir(), "veris-hist-missing-"));
    expect(loadRuns(root)).toEqual([]);
  });

  it("excludes watch directory, non-directory files, and wrong-schema records", async () => {
    const root = mkdtempSync(join(tmpdir(), "veris-hist-excl-"));
    const good = await createRunDir(root, "good");
    await writeEvidence(good, rec("good", "2026-07-10T00:00:00.000Z"));
    const watch = await createRunDir(root, "watch");
    await writeEvidence(watch, rec("watch", "2026-07-12T00:00:00.000Z"));
    writeFileSync(join(root, ".veris", "runs", "notes.txt"), "not a dir");
    const wrongSchema = await createRunDir(root, "wrong-schema");
    writeFileSync(
      join(wrongSchema, "evidence.json"),
      JSON.stringify({
        ...rec("wrong-schema", "2026-07-13T00:00:00.000Z"),
        schema: "other/schema@1",
      }),
    );

    expect(loadRuns(root).map((r) => r.id)).toEqual(["good"]);
  });

  it("skips records with matching schema but invalid structure without breaking sort order", async () => {
    const root = mkdtempSync(join(tmpdir(), "veris-hist-struct-"));
    const a = await createRunDir(root, "a");
    await writeEvidence(a, rec("a", "2026-07-10T00:00:00.000Z"));
    const c = await createRunDir(root, "c");
    await writeEvidence(c, rec("c", "2026-07-12T00:00:00.000Z"));

    const noStartedAt = await createRunDir(root, "no-started");
    writeFileSync(
      join(noStartedAt, "evidence.json"),
      JSON.stringify({
        schema: "veriskit/evidence@1",
        id: "no-started",
        verdict: { state: "verified" },
        checks: [],
      }),
    );
    const noVerdictState = await createRunDir(root, "no-verdict-state");
    writeFileSync(
      join(noVerdictState, "evidence.json"),
      JSON.stringify({
        schema: "veriskit/evidence@1",
        id: "no-verdict-state",
        startedAt: "2026-07-11T00:00:00.000Z",
        verdict: {},
        checks: [],
      }),
    );
    const badChecks = await createRunDir(root, "bad-checks");
    writeFileSync(
      join(badChecks, "evidence.json"),
      JSON.stringify({
        schema: "veriskit/evidence@1",
        id: "bad-checks",
        startedAt: "2026-07-11T00:00:00.000Z",
        verdict: { state: "verified" },
        checks: "not-an-array",
      }),
    );
    const missingChecks = await createRunDir(root, "missing-checks");
    writeFileSync(
      join(missingChecks, "evidence.json"),
      JSON.stringify({
        schema: "veriskit/evidence@1",
        id: "missing-checks",
        startedAt: "2026-07-11T00:00:00.000Z",
        verdict: { state: "verified" },
      }),
    );

    expect(loadRuns(root).map((r) => r.id)).toEqual(["c", "a"]);
  });
});
