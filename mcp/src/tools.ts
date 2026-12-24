import {
  affectedProject,
  analyze,
  attestProject,
  buildGraph,
  changedFiles,
  detectFlaky,
  detectProject,
  gateProject,
  getEnvironmentInfo,
  loadRuns,
  verifyEvidenceFile,
  verifyProject,
} from "veriskit";
import { fail, json, root, type ToolResult } from "./format.js";

export async function doctorHandler(input: {
  path?: string;
}): Promise<ToolResult> {
  const project = await detectProject(root(input));
  return json({
    project: project.name ?? null,
    capabilities: project.capabilities,
    environment: getEnvironmentInfo(project.packageManager),
  });
}

export async function scanHandler(input: {
  path?: string;
}): Promise<ToolResult> {
  const project = await detectProject(root(input));
  const graph = await buildGraph(project);
  const analysis = analyze(graph);
  return json({
    resolver: graph.resolver,
    sourceFiles: graph.sourceFiles.length,
    testFiles: graph.testFiles.length,
    untested: analysis.untested.slice(0, 20),
  });
}

export async function planHandler(input: {
  path?: string;
  base?: string;
}): Promise<ToolResult> {
  const dir = root(input);
  let files: string[];
  try {
    ({ files } = await changedFiles(dir, { base: input.base }));
  } catch (err) {
    return fail(err instanceof Error ? err.message : String(err));
  }
  const project = await detectProject(dir);
  const graph = await buildGraph(project);
  const analysis = analyze(graph, files);
  return json({
    resolver: graph.resolver,
    changedCount: files.length,
    recommendUntested: analysis.untested.slice(0, 20),
    risky: analysis.risky,
  });
}

export async function logHandler(input: {
  path?: string;
  limit?: number;
  flaky?: boolean;
}): Promise<ToolResult> {
  const rawLimit = input.limit;
  const limit =
    typeof rawLimit === "number" && Number.isFinite(rawLimit) && rawLimit > 0
      ? Math.floor(rawLimit)
      : 20;
  const records = loadRuns(root(input), limit);
  if (input.flaky) {
    return json({ flaky: detectFlaky(records) });
  }
  return json({
    runs: records.map((r) => ({
      startedAt: r.startedAt,
      verdict: r.verdict.state,
      checks: r.checks.map((c) => ({ id: c.id, status: c.status })),
      commit: r.git?.commit?.slice(0, 7) ?? null,
    })),
  });
}

export async function evidenceVerifyHandler(input: {
  file: string;
}): Promise<ToolResult> {
  if (!input.file) return fail("evidence_verify requires a `file` path.");
  try {
    const result = await verifyEvidenceFile(input.file);
    return json({
      ok: result.ok,
      kind: result.kind,
      signed: result.signed,
      verdict: result.record?.verdict?.state ?? "unknown",
      checks: result.checks,
    });
  } catch (err) {
    return fail(
      `cannot read evidence at ${input.file}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

export async function verifyHandler(input: {
  path?: string;
  partialOk?: boolean;
  browser?: boolean;
}): Promise<ToolResult> {
  const { run, record } = await verifyProject(root(input), {
    partialOk: input.partialOk,
    browser: input.browser,
  });
  const passed =
    run.verdict.state === "verified" ||
    (Boolean(input.partialOk) && run.verdict.state === "partial");
  return json({
    passed,
    verdict: run.verdict.state,
    skipped: run.verdict.skipped,
    reasons: run.verdict.reasons,
    checks: run.results.map((r) => ({
      id: r.checkId,
      status: r.status,
      durationMs: r.durationMs,
      summary: r.summary,
    })),
    digest: record.digest,
    git: record.git,
  });
}

export async function attestHandler(input: {
  path?: string;
}): Promise<ToolResult> {
  const o = await attestProject(root(input));
  if (!o.ok) return fail(o.error ?? "attest failed");
  return json({
    path: o.path,
    subjectCommit: o.subjectCommit,
    verdict: o.verdict,
    signer: o.signerKeyId ?? null,
  });
}

export async function gateHandler(input: {
  path?: string;
  policy?: string;
  attestation?: string;
}): Promise<ToolResult> {
  const o = await gateProject(root(input), {
    policy: input.policy,
    attestation: input.attestation,
  });
  if (!o.ok || !o.result) return fail(o.error ?? "gate failed");
  return json({ passed: o.result.passed, checks: o.result.checks });
}

export async function affectedHandler(input: {
  path?: string;
  base?: string;
}): Promise<ToolResult> {
  let outcome: Awaited<ReturnType<typeof affectedProject>>;
  try {
    outcome = await affectedProject(root(input), { base: input.base });
  } catch (err) {
    return fail(err instanceof Error ? err.message : String(err));
  }
  if (outcome.nothingAffected || !outcome.run || !outcome.record) {
    return json({
      nothingAffected: true,
      note: outcome.note,
      changedCount: outcome.changedCount,
    });
  }
  return json({
    verdict: outcome.run.verdict.state,
    note: outcome.note,
    changedCount: outcome.changedCount,
    checks: outcome.run.results.map((r) => ({
      id: r.checkId,
      status: r.status,
      summary: r.summary,
    })),
    digest: outcome.record.digest,
  });
}
