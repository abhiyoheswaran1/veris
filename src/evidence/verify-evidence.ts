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

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

export function validateRecordShape(value: unknown): string | null {
  if (!isPlainObject(value)) {
    return "not an evidence record object";
  }
  const r = value;
  if (r.schema !== EVIDENCE_SCHEMA) {
    return `expected schema ${EVIDENCE_SCHEMA}, got ${String(r.schema)}`;
  }
  if (typeof r.id !== "string" || r.id.length === 0) {
    return "missing or invalid record id";
  }
  if (typeof r.startedAt !== "string" || r.startedAt.length === 0) {
    return "missing or invalid record startedAt";
  }
  if (
    !isPlainObject(r.tool) ||
    typeof r.tool.name !== "string" ||
    typeof r.tool.version !== "string"
  ) {
    return "missing or invalid record tool";
  }
  if (!isPlainObject(r.env)) {
    return "missing or invalid record env";
  }
  if (!isPlainObject(r.project) || typeof r.project.name !== "string") {
    return "missing or invalid record project";
  }
  if (
    !isPlainObject(r.scope) ||
    typeof r.scope.kind !== "string" ||
    typeof r.scope.changedCount !== "number"
  ) {
    return "missing or invalid record scope";
  }
  if (typeof r.digest !== "string" || r.digest.length === 0) {
    return "missing or invalid record digest";
  }
  if (!Array.isArray(r.checks)) {
    return "missing or invalid record checks";
  }
  for (const check of r.checks) {
    if (
      !isPlainObject(check) ||
      typeof check.id !== "string" ||
      check.id.length === 0 ||
      typeof check.status !== "string"
    ) {
      return "invalid record check entry";
    }
    if (check.logDigest !== undefined && typeof check.logDigest !== "string") {
      return "invalid record check logDigest";
    }
  }
  if (!isPlainObject(r.verdict) || typeof r.verdict.state !== "string") {
    return "missing or invalid record verdict";
  }
  if (r.git !== null && r.git !== undefined) {
    if (!isPlainObject(r.git) || typeof r.git.commit !== "string") {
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

async function checkDetachedSignature(
  sigPath: string,
  recordDigest: string,
  opts: VerifyOptions,
  required: boolean,
): Promise<{ checks: EvidenceCheckResult[]; signed: boolean }> {
  let raw: string;
  try {
    raw = await readFile(sigPath, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return required
        ? {
            checks: [
              {
                name: "signature",
                ok: false,
                detail:
                  "a signature was required (--pubkey/--key-id/--sig) but none was found",
              },
            ],
            signed: false,
          }
        : { checks: [], signed: false };
    }
    return {
      checks: [
        {
          name: "signature",
          ok: false,
          detail: "invalid or unreadable signature file",
        },
      ],
      signed: false,
    };
  }
  let sig: Signature;
  try {
    sig = JSON.parse(raw) as Signature;
  } catch {
    return {
      checks: [
        {
          name: "signature",
          ok: false,
          detail: "invalid or unreadable signature file",
        },
      ],
      signed: false,
    };
  }
  const checks = signatureChecks(recordDigest, sig, {
    expectedKeyId: opts.expectedKeyId,
    expectedPubKeyPem: opts.expectedPubKeyPem,
  });
  return { checks, signed: checks.every((c) => c.ok) };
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
    const bundle = parsed as Parameters<typeof verifyBundle>[0];
    if (!opts.sigPath) {
      return verifyBundle(bundle, opts);
    }
    const result = verifyBundle(
      bundle,
      bundle.signature
        ? {
            expectedKeyId: opts.expectedKeyId,
            expectedPubKeyPem: opts.expectedPubKeyPem,
          }
        : {},
    );
    const digest =
      result.record &&
      typeof result.record === "object" &&
      typeof result.record.digest === "string"
        ? result.record.digest
        : "";
    const sigRes = await checkDetachedSignature(
      opts.sigPath,
      digest,
      opts,
      true,
    );
    result.checks.push(...sigRes.checks);
    if (sigRes.signed) result.signed = true;
    result.ok = result.checks.every((c) => c.ok);
    return result;
  }

  const result = verifyRecord(parsed as EvidenceRecord);

  // An explicit assertion (--pubkey / --key-id / --sig) demands a signature; it
  // must never be satisfiable by a missing or stripped one.
  const assertedSigner = Boolean(
    opts.expectedKeyId || opts.expectedPubKeyPem || opts.sigPath,
  );
  const sigPath = opts.sigPath ?? `${path}.sig`;
  const digest =
    result.record &&
    typeof result.record === "object" &&
    typeof result.record.digest === "string"
      ? result.record.digest
      : "";
  const sigRes = await checkDetachedSignature(
    sigPath,
    digest,
    opts,
    assertedSigner,
  );
  result.checks.push(...sigRes.checks);
  if (sigRes.signed) result.signed = true;
  result.ok = result.checks.every((c) => c.ok);
  return result;
}
