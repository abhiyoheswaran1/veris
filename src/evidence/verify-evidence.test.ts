import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { VerificationRun } from "../core/model.js";
import { buildRecord } from "./record.js";
import { generateKeyPair, signDigest } from "./signing.js";
import {
  signatureChecks,
  verifyEvidenceFile,
  verifyRecord,
} from "./verify-evidence.js";

function run(): VerificationRun {
  return {
    id: "r1",
    startedAt: "t",
    project: {
      root: "/x",
      name: "n",
      packageManager: "npm",
      frameworks: [],
      languages: [],
      scripts: {},
      capabilities: [
        { id: "unit", language: "js", available: true, runner: "vitest" },
      ],
    },
    results: [
      { checkId: "unit", status: "passed", durationMs: 1, summary: "ok" },
    ],
    verdict: {
      state: "verified",
      verifiedCapabilities: ["unit"],
      skipped: [],
      reasons: [],
    },
    env: { os: "x", node: "v24", pm: "npm", ci: false, timestamp: "t" },
  };
}

describe("verifyRecord", () => {
  it("passes for an untouched record", () => {
    const result = verifyRecord(buildRecord(run(), null, {}, "0.4.0"));
    expect(result.ok).toBe(true);
    expect(result.kind).toBe("record");
  });

  it("fails when a field was edited after signing", () => {
    const rec = buildRecord(run(), null, {}, "0.4.0");
    rec.verdict.state = "failed"; // tamper, digest not recomputed
    const result = verifyRecord(rec);
    expect(result.ok).toBe(false);
    expect(result.checks.find((c) => c.name === "record digest")?.ok).toBe(
      false,
    );
  });
});

describe("signatureChecks", () => {
  it("passes for a valid signature over the record digest", () => {
    const kp = generateKeyPair();
    const rec = buildRecord(run(), null, {}, "0.4.1");
    const sig = signDigest(rec.digest, kp.privateKeyPem);
    const checks = signatureChecks(rec.digest, sig);
    expect(checks.find((c) => c.name === "signature")?.ok).toBe(true);
  });

  it("fails when the signature is over a different digest", () => {
    const kp = generateKeyPair();
    const rec = buildRecord(run(), null, {}, "0.4.1");
    const sig = signDigest("sha256:somethingelse", kp.privateKeyPem);
    const checks = signatureChecks(rec.digest, sig);
    expect(checks.find((c) => c.name === "signature")?.ok).toBe(false);
  });

  it("adds a signer check that fails on a key-id mismatch", () => {
    const kp = generateKeyPair();
    const rec = buildRecord(run(), null, {}, "0.4.1");
    const sig = signDigest(rec.digest, kp.privateKeyPem);
    const checks = signatureChecks(rec.digest, sig, {
      expectedKeyId: "deadbeef",
    });
    expect(checks.find((c) => c.name === "signer")?.ok).toBe(false);
  });

  it("signer check passes when the expected key-id matches", () => {
    const kp = generateKeyPair();
    const rec = buildRecord(run(), null, {}, "0.4.1");
    const sig = signDigest(rec.digest, kp.privateKeyPem);
    const checks = signatureChecks(rec.digest, sig, {
      expectedKeyId: kp.keyId,
    });
    expect(checks.find((c) => c.name === "signer")?.ok).toBe(true);
  });

  it("returns a failed signature check instead of throwing on a corrupted publicKey", () => {
    const kp = generateKeyPair();
    const rec = buildRecord(run(), null, {}, "0.4.1");
    const sig = {
      ...signDigest(rec.digest, kp.privateKeyPem),
      publicKey: "not-valid-der-base64!!!",
    };
    const checks = signatureChecks(rec.digest, sig);
    expect(checks).toHaveLength(1);
    expect(checks[0]?.name).toBe("signature");
    expect(checks[0]?.ok).toBe(false);
  });
});

describe("verifyEvidenceFile signer assertion vs missing signature", () => {
  it("returns ok:false instead of throwing when the .sig file has a corrupted publicKey", async () => {
    const dir = mkdtempSync(join(tmpdir(), "veris-bad-pk-"));
    const kp = generateKeyPair();
    const rec = buildRecord(run(), null, {}, "0.4.1");
    const sig = {
      ...signDigest(rec.digest, kp.privateKeyPem),
      publicKey: "corrupted-der",
    };
    const path = join(dir, "evidence.json");
    writeFileSync(path, JSON.stringify(rec));
    writeFileSync(`${path}.sig`, JSON.stringify(sig));
    const result = await verifyEvidenceFile(path);
    expect(result.ok).toBe(false);
    expect(result.checks.find((c) => c.name === "signature")?.ok).toBe(false);
  });
  it("fails when a signer is asserted but no signature exists", async () => {
    const dir = mkdtempSync(join(tmpdir(), "veris-assert-"));
    const rec = buildRecord(run(), null, {}, "0.4.1");
    const path = join(dir, "evidence.json");
    writeFileSync(path, JSON.stringify(rec));
    const result = await verifyEvidenceFile(path, {
      expectedKeyId: "abcd1234",
    });
    expect(result.ok).toBe(false);
    expect(result.signed).toBe(false);
    expect(result.checks.find((c) => c.name === "signature")?.ok).toBe(false);
  });

  it("verifies integrity only when unsigned and nothing is asserted", async () => {
    const dir = mkdtempSync(join(tmpdir(), "veris-plain-"));
    const rec = buildRecord(run(), null, {}, "0.4.1");
    const path = join(dir, "evidence.json");
    writeFileSync(path, JSON.stringify(rec));
    const result = await verifyEvidenceFile(path);
    expect(result.ok).toBe(true);
    expect(result.signed).toBe(false);
  });
});
