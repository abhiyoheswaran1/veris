import type { EvidenceRecord } from "./record.js";
import { canonicalize, sha256 } from "./record.js";
import type { Signature } from "./signing.js";
import {
  type EvidenceCheckResult,
  signatureChecks,
  type VerifyOptions,
  type VerifyResult,
  verifyRecord,
} from "./verify-evidence.js";

export const BUNDLE_SCHEMA = "veriskit/bundle@1";

export interface Bundle {
  schema: string;
  record: EvidenceRecord;
  report: string;
  logs: Record<string, string>;
  manifest: { record: string; report: string; logs: Record<string, string> };
  signature?: Signature;
  bundleDigest: string;
}

export function buildBundle(
  record: EvidenceRecord,
  report: string,
  logs: Record<string, string>,
  signature?: Signature,
): Bundle {
  const manifest = {
    record: record.digest,
    report: sha256(report),
    logs: Object.fromEntries(
      Object.entries(logs).map(([k, v]) => [k, sha256(v)]),
    ),
  };
  const base = signature
    ? { schema: BUNDLE_SCHEMA, record, report, logs, manifest, signature }
    : { schema: BUNDLE_SCHEMA, record, report, logs, manifest };
  return { ...base, bundleDigest: sha256(canonicalize(base)) };
}

export function verifyBundle(
  bundle: Bundle,
  opts: VerifyOptions = {},
): VerifyResult {
  const checks: EvidenceCheckResult[] = [];

  const recordResult = verifyRecord(bundle.record);
  checks.push(...recordResult.checks);

  const manifestRecordOk = bundle.manifest.record === bundle.record.digest;
  checks.push({
    name: "manifest record",
    ok: manifestRecordOk,
    detail: manifestRecordOk ? "matches record digest" : "mismatch",
  });

  const reportDigest = sha256(bundle.report);
  checks.push({
    name: "report",
    ok: reportDigest === bundle.manifest.report,
    detail:
      reportDigest === bundle.manifest.report ? "matches manifest" : "mismatch",
  });

  for (const [id, body] of Object.entries(bundle.logs)) {
    const hasManifestEntry = Object.hasOwn(bundle.manifest.logs, id);
    const d = sha256(body);
    const matches = hasManifestEntry && d === bundle.manifest.logs[id];
    checks.push({
      name: `log:${id}`,
      ok: matches,
      detail: !hasManifestEntry
        ? "missing from manifest"
        : matches
          ? "matches manifest"
          : "mismatch",
    });
  }

  for (const id of Object.keys(bundle.manifest.logs)) {
    if (!Object.hasOwn(bundle.logs, id)) {
      checks.push({
        name: `log:${id}`,
        ok: false,
        detail: "missing from bundle logs",
      });
    }
  }

  for (const check of bundle.record.checks) {
    if (!check.logDigest) continue;
    const hasLog = Object.hasOwn(bundle.logs, check.id);
    const body = hasLog ? bundle.logs[check.id] : undefined;
    const matches = body !== undefined && sha256(body) === check.logDigest;
    checks.push({
      name: `record log:${check.id}`,
      ok: matches,
      detail: !hasLog
        ? "missing from bundle logs"
        : matches
          ? "matches record logDigest"
          : "mismatch with record logDigest",
    });
  }

  const { bundleDigest: _omit, ...rest } = bundle;
  const recomputed = sha256(canonicalize(rest));
  checks.push({
    name: "bundle digest",
    ok: recomputed === bundle.bundleDigest,
    detail: recomputed === bundle.bundleDigest ? "matches" : "mismatch",
  });

  let signed = false;
  if (bundle.signature) {
    signed = true;
    checks.push(
      ...signatureChecks(bundle.record.digest, bundle.signature, {
        expectedKeyId: opts.expectedKeyId,
        expectedPubKeyPem: opts.expectedPubKeyPem,
      }),
    );
  } else if (opts.expectedKeyId || opts.expectedPubKeyPem) {
    // An explicit signer assertion must not pass on an unsigned bundle.
    checks.push({
      name: "signature",
      ok: false,
      detail:
        "a signature was required (--pubkey/--key-id) but the bundle is unsigned",
    });
  }

  return {
    ok: checks.every((c) => c.ok),
    kind: "bundle",
    record: bundle.record,
    checks,
    signed,
  };
}
