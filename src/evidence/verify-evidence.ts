import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import type { EvidenceRecord } from "./record.js";
import { computeDigest, EVIDENCE_SCHEMA } from "./record.js";
import { type Signature, signatureKeyId, verifySignature } from "./signing.js";

export interface EvidenceCheckResult {
  name: string;
  ok: boolean;
  detail: string;
}

export interface VerifyResult {
  ok: boolean;
  kind: "record" | "bundle";
  record: EvidenceRecord;
  checks: EvidenceCheckResult[];
  signed: boolean;
}

export function validateRecordShape(value: unknown): string | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return "not an evidence record object";
  }
  const r = value as Record<string, unknown>;
  if (r.schema !== EVIDENCE_SCHEMA) {
    return `expected schema ${EVIDENCE_SCHEMA}, got ${String(r.schema)}`;
  }
  if (typeof r.digest !== "string" || r.digest.length === 0) {
    return "missing or invalid record digest";
  }
  if (!Array.isArray(r.checks)) {
    return "missing or invalid record checks";
  }
  const verdict = r.verdict as Record<string, unknown> | null | undefined;
  if (
    !verdict ||
    typeof verdict !== "object" ||
    Array.isArray(verdict) ||
    typeof verdict.state !== "string"
  ) {
    return "missing or invalid record verdict";
  }
  if (r.git !== null && r.git !== undefined) {
    const git = r.git as Record<string, unknown>;
    if (
      typeof git !== "object" ||
      Array.isArray(git) ||
      typeof git.commit !== "string"
    ) {
      return "invalid record git anchor";
    }
  }
  return null;
}

export function verifyRecord(record: EvidenceRecord): VerifyResult {
  const shapeError = validateRecordShape(record);
  if (shapeError) {
    return {
      ok: false,
      kind: "record",
      record,
      checks: [{ name: "record schema", ok: false, detail: shapeError }],
      signed: false,
    };
  }
  const recomputed = computeDigest(
    record as unknown as Record<string, unknown>,
  );
  const ok = recomputed === record.digest;
  const checks: EvidenceCheckResult[] = [
    {
      name: "record digest",
      ok,
      detail: ok
        ? "matches the canonical record"
        : `recomputed ${recomputed}, record claims ${record.digest}`,
    },
  ];
  return { ok, kind: "record", record, checks, signed: false };
}

export interface VerifyOptions {
  sigPath?: string;
  expectedKeyId?: string;
  expectedPubKeyPem?: string;
}

export function signatureChecks(
  recordDigest: string,
  sig: Signature,
  opts: { expectedKeyId?: string; expectedPubKeyPem?: string } = {},
): EvidenceCheckResult[] {
  const checks: EvidenceCheckResult[] = [];
  if (
    !sig ||
    typeof sig !== "object" ||
    typeof sig.publicKey !== "string" ||
    typeof sig.signature !== "string" ||
    typeof sig.digest !== "string"
  ) {
    checks.push({
      name: "signature",
      ok: false,
      detail: "invalid or corrupted signature object",
    });
    return checks;
  }
  let kid: string;
  try {
    kid = signatureKeyId(sig);
  } catch {
    checks.push({
      name: "signature",
      ok: false,
      detail: "invalid or corrupted public key in signature",
    });
    return checks;
  }
  const validSig = verifySignature(sig) && sig.digest === recordDigest;
  checks.push({
    name: "signature",
    ok: validSig,
    detail: validSig
      ? `valid ed25519 signature by key ${kid}`
      : "signature does not match this record",
  });

  if (opts.expectedKeyId || opts.expectedPubKeyPem) {
    const pubKeyOk =
      opts.expectedPubKeyPem === undefined ||
      (verifySignature(sig, opts.expectedPubKeyPem) &&
        sig.digest === recordDigest);
    const keyIdOk =
      opts.expectedKeyId === undefined ||
      opts.expectedKeyId.toLowerCase() === kid.toLowerCase();
    const matches = pubKeyOk && keyIdOk;
    checks.push({
      name: "signer",
      ok: matches,
      detail: matches
        ? `signer matches the expected key ${kid}`
        : `signer ${kid} does not match the expected key`,
    });
  }
  return checks;
}

export async function verifyEvidenceFile(
  path: string,
  opts: VerifyOptions = {},
): Promise<VerifyResult> {
  const parsed: unknown = JSON.parse(await readFile(path, "utf8"));
  if (
    parsed &&
    typeof parsed === "object" &&
    !Array.isArray(parsed) &&
    (parsed as { schema?: unknown }).schema === "veriskit/bundle@1"
  ) {
    const { verifyBundle } = await import("./bundle.js");
    return verifyBundle(parsed as Parameters<typeof verifyBundle>[0], opts);
  }

  const result = verifyRecord(parsed as EvidenceRecord);

  // An explicit assertion (--pubkey / --key-id / --sig) demands a signature; it
  // must never be satisfiable by a missing or stripped one.
  const assertedSigner = Boolean(
    opts.expectedKeyId || opts.expectedPubKeyPem || opts.sigPath,
  );
  const sigPath = opts.sigPath ?? `${path}.sig`;
  if (existsSync(sigPath)) {
    const sig = JSON.parse(await readFile(sigPath, "utf8")) as Signature;
    const digest =
      result.record &&
      typeof result.record === "object" &&
      typeof result.record.digest === "string"
        ? result.record.digest
        : "";
    result.checks.push(
      ...signatureChecks(digest, sig, {
        expectedKeyId: opts.expectedKeyId,
        expectedPubKeyPem: opts.expectedPubKeyPem,
      }),
    );
    result.signed = true;
  } else if (assertedSigner) {
    result.checks.push({
      name: "signature",
      ok: false,
      detail:
        "a signature was required (--pubkey/--key-id/--sig) but none was found",
    });
  }
  result.ok = result.checks.every((c) => c.ok);
  return result;
}
