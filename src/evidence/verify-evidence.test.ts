import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { VerificationRun } from "../core/model.js";
import { buildBundle } from "./bundle.js";
import { buildRecord, computeDigest } from "./record.js";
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

  it("enforces BOTH expectedPubKeyPem and expectedKeyId when both are provided, and rejects non-ed25519 pubkeys", () => {
    const kp = generateKeyPair();
    const kpOther = generateKeyPair();
    const rec = buildRecord(run(), null, {}, "0.4.1");
    const sig = signDigest(rec.digest, kp.privateKeyPem);

    expect(
      signatureChecks(rec.digest, sig, {
        expectedPubKeyPem: kp.publicKeyPem,
        expectedKeyId: kp.keyId,
      }).every((c) => c.ok),
    ).toBe(true);

    // Matching pubkey + mismatched keyId MUST fail (no else-if bypass).
    expect(
      signatureChecks(rec.digest, sig, {
        expectedPubKeyPem: kp.publicKeyPem,
        expectedKeyId: "deadbeef",
      }).find((c) => c.name === "signer")?.ok,
    ).toBe(false);

    // Mismatched pubkey + matching keyId MUST fail.
    expect(
      signatureChecks(rec.digest, sig, {
        expectedPubKeyPem: kpOther.publicKeyPem,
        expectedKeyId: kp.keyId,
      }).find((c) => c.name === "signer")?.ok,
    ).toBe(false);

    // Non-ed25519 key (RSA) MUST fail.
    const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const rsaPem = rsa.publicKey.export({
      type: "spki",
      format: "pem",
    }) as string;
    expect(
      signatureChecks(rec.digest, sig, { expectedPubKeyPem: rsaPem }).find(
        (c) => c.name === "signer",
      )?.ok,
    ).toBe(false);
  });
});

describe("verifyRecord / verifyEvidenceFile shape validation", () => {
  it("rejects non-evidence JSON (null, package.json, empty {} with matching digest) without throwing", async () => {
    expect(
      verifyRecord(null as unknown as ReturnType<typeof buildRecord>).ok,
    ).toBe(false);
    expect(
      verifyRecord({
        digest: computeDigest({}),
      } as unknown as ReturnType<typeof buildRecord>).ok,
    ).toBe(false);

    const dir = mkdtempSync(join(tmpdir(), "veris-shape-"));
    for (const [name, payload] of [
      ["pkg.json", { name: "app", version: "1.0.0" }],
      ["null.json", null],
      ["empty-digest.json", { digest: computeDigest({}) }],
    ] as const) {
      const p = join(dir, name);
      writeFileSync(p, JSON.stringify(payload));
      const res = await verifyEvidenceFile(p);
      expect(res.ok).toBe(false);
    }
  });

  it("rejects records missing required fields or containing malformed checks entries", () => {
    const base = buildRecord(run(), null, {}, "0.4.1") as unknown as Record<
      string,
      unknown
    >;
    const seal = (obj: Record<string, unknown>) => ({
      ...obj,
      digest: computeDigest(obj),
    });
    const cases: Array<[string, Record<string, unknown>]> = [
      ["missing id", (({ id: _omit, ...rest }) => rest)(base)],
      [
        "missing startedAt",
        (({ startedAt: _omit, ...rest }) => rest)(base),
      ],
      ["missing tool", (({ tool: _omit, ...rest }) => rest)(base)],
      ["missing env", (({ env: _omit, ...rest }) => rest)(base)],
      ["missing project", (({ project: _omit, ...rest }) => rest)(base)],
      ["missing scope", (({ scope: _omit, ...rest }) => rest)(base)],
      ["malformed check id", { ...base, checks: [{ id: 123, status: "passed" }] }],
      [
        "malformed check status",
        { ...base, checks: [{ id: "unit", status: 1 }] },
      ],
      [
        "malformed check logDigest",
        { ...base, checks: [{ id: "unit", status: "passed", logDigest: 99 }] },
      ],
    ];
    for (const [label, payload] of cases) {
      const res = verifyRecord(
        seal(payload) as unknown as ReturnType<typeof buildRecord>,
      );
      expect(res.ok, label).toBe(false);
      expect(res.checks[0]?.name).toBe("record schema");
    }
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

  it("returns ok:false instead of throwing when ${path}.sig or opts.sigPath contains invalid JSON", async () => {
    const dir = mkdtempSync(join(tmpdir(), "veris-corrupt-sig-"));
    const rec = buildRecord(run(), null, {}, "0.4.1");
    const path = join(dir, "evidence.json");
    writeFileSync(path, JSON.stringify(rec));
    writeFileSync(`${path}.sig`, "{corrupt");

    const defaultRes = await verifyEvidenceFile(path);
    expect(defaultRes.ok).toBe(false);
    expect(defaultRes.signed).toBe(false);
    expect(defaultRes.checks.find((c) => c.name === "signature")?.ok).toBe(
      false,
    );

    const customSig = join(dir, "custom.sig");
    writeFileSync(customSig, "{corrupt");
    const customRes = await verifyEvidenceFile(path, { sigPath: customSig });
    expect(customRes.ok).toBe(false);
    expect(customRes.signed).toBe(false);
    expect(customRes.checks.find((c) => c.name === "signature")?.ok).toBe(
      false,
    );
  });

  it("verifies detached sigPath against veriskit/bundle@1 bundles and fails when missing/invalid", async () => {
    const dir = mkdtempSync(join(tmpdir(), "veris-bundle-sig-"));
    const kp = generateKeyPair();
    const rec = buildRecord(run(), null, {}, "0.4.1");
    const bundle = buildBundle(rec, "# report", {});
    const bundlePath = join(dir, "evidence.bundle.json");
    writeFileSync(bundlePath, JSON.stringify(bundle));

    // Missing sigPath on unsigned bundle
    const missingRes = await verifyEvidenceFile(bundlePath, {
      sigPath: join(dir, "missing.sig"),
    });
    expect(missingRes.ok).toBe(false);
    expect(missingRes.signed).toBe(false);
    expect(missingRes.checks.find((c) => c.name === "signature")?.ok).toBe(
      false,
    );

    // Corrupt sigPath on unsigned bundle
    const badSigPath = join(dir, "bad.sig");
    writeFileSync(badSigPath, "{corrupt");
    const badRes = await verifyEvidenceFile(bundlePath, {
      sigPath: badSigPath,
    });
    expect(badRes.ok).toBe(false);
    expect(badRes.signed).toBe(false);
    expect(badRes.checks.find((c) => c.name === "signature")?.ok).toBe(false);

    // Mismatched sigPath on unsigned bundle
    const wrongSigPath = join(dir, "wrong.sig");
    writeFileSync(
      wrongSigPath,
      JSON.stringify(signDigest("sha256:other", kp.privateKeyPem)),
    );
    const wrongRes = await verifyEvidenceFile(bundlePath, {
      sigPath: wrongSigPath,
    });
    expect(wrongRes.ok).toBe(false);
    expect(wrongRes.signed).toBe(false);
    expect(wrongRes.checks.find((c) => c.name === "signature")?.ok).toBe(false);

    // Valid detached sigPath on unsigned bundle
    const goodSigPath = join(dir, "good.sig");
    writeFileSync(
      goodSigPath,
      JSON.stringify(signDigest(rec.digest, kp.privateKeyPem)),
    );
    const goodRes = await verifyEvidenceFile(bundlePath, {
      sigPath: goodSigPath,
      expectedKeyId: kp.keyId,
    });
    expect(goodRes.ok).toBe(true);
    expect(goodRes.signed).toBe(true);
    expect(goodRes.checks.find((c) => c.name === "signature")?.ok).toBe(true);
    expect(goodRes.checks.find((c) => c.name === "signer")?.ok).toBe(true);
  });
});
