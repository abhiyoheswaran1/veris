import {
  type Capability,
  type CheckResult,
  checkKey,
  type Verdict,
} from "./model.js";

const STATUS_PRIORITY: Record<CheckResult["status"], number> = {
  passed: 0,
  skipped: 1,
  unknown: 2,
  failed: 3,
};

export function computeVerdict(
  results: CheckResult[],
  capabilities: Capability[],
): Verdict {
  const reasons: string[] = [];
  const skipped: string[] = [];
  const verifiedCapabilities: string[] = [];

  const byCheckId = new Map<string, CheckResult>();
  for (const r of results) {
    const existing = byCheckId.get(r.checkId);
    if (
      !existing ||
      STATUS_PRIORITY[r.status] > STATUS_PRIORITY[existing.status]
    ) {
      byCheckId.set(r.checkId, r);
    }
  }

  const anyFailed = [...byCheckId.values()].some((r) => r.status === "failed");
  const spans = new Set(capabilities.map((c) => c.language)).size > 1;
  const labelOf = (cap: Capability) =>
    spans ? `${cap.id} (${cap.language})` : cap.id;

  const matchedKeys = new Set<string>();
  for (const cap of capabilities) {
    const key = checkKey(cap.id, cap.language);
    matchedKeys.add(key);
    const result = byCheckId.get(key);

    if (result?.status === "failed") {
      reasons.push(`${labelOf(cap)} failed — ${result.summary}`);
      continue;
    }
    if (!cap.available) {
      skipped.push(key);
      reasons.push(
        `${labelOf(cap)} skipped — ${cap.reason ?? "not configured"}`,
      );
      continue;
    }
    if (result?.status === "passed") {
      verifiedCapabilities.push(key);
      continue;
    }
    skipped.push(key);
    reasons.push(
      `${labelOf(cap)} skipped — ${result?.summary ?? "did not run"}`,
    );
  }

  for (const [key, result] of byCheckId) {
    if (result.status === "failed" && !matchedKeys.has(key)) {
      reasons.push(`${key} failed — ${result.summary}`);
    }
  }

  let state: Verdict["state"];
  if (anyFailed) {
    state = "failed";
  } else if (skipped.length > 0) {
    state = "partial";
  } else if (verifiedCapabilities.length === 0) {
    state = "partial";
    reasons.push("no capabilities checked");
  } else {
    state = "verified";
  }

  return { state, verifiedCapabilities, skipped, reasons };
}

export function verdictExitCode(
  verdict: Verdict,
  opts: { partialOk?: boolean } = {},
): number {
  if (verdict.state === "failed") return 1;
  if (verdict.state === "partial") return opts.partialOk ? 0 : 2;
  return 0;
}
