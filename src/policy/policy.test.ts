import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  type Attestation,
  attestationStatement,
  buildAttestation,
  buildAttestationV2,
  signAttestation,
  signAttestationV2,
} from "../evidence/attestation.js";
import type { AttestationV2, DsseSignature } from "../evidence/dsse.js";
import type { EvidenceRecord } from "../evidence/record.js";
import { computeDigest } from "../evidence/record.js";
import { generateKeyPair, signatureKeyId } from "../evidence/signing.js";
import {
  DEFAULT_POLICY,
  evaluatePolicy,
  loadPolicy,
  loadPolicyFile,
  type Policy,
} from "./policy.js";

const COMMIT = "a".repeat(40);

function record(
  over: Partial<EvidenceRecord["verdict"]> = {},
  commit = COMMIT,
): EvidenceRecord {
  const base = {
    schema: "veriskit/evidence@1",
    id: "r1",
    startedAt: "t",
    tool: { name: "veriskit", version: "0.6.1" },
    git: { commit, branch: "main", dirty: false, changedFiles: 0 },
    env: { os: "linux", node: "v24", pm: "npm", ci: false, timestamp: "t" },
    project: {
      name: "demo",
      packageManager: "npm",
      frameworks: [],
      languages: ["js"],
    },
    scope: { kind: "full" as const, changedCount: 0 },
    checks: [],
    verdict: {
      state: "verified" as const,
      verifiedCapabilities: ["unit:js", "types:js"],
      skipped: [],
      reasons: [],
      ...over,
    },
  };
  return { ...base, digest: computeDigest(base) } as EvidenceRecord;
}

const git = { commit: COMMIT, dirty: false };

describe("evaluatePolicy — @1 legacy attestations", () => {
  it("passes a signed, fresh, verified attestation meeting coverage (legacy @1 back-compat)", async () => {
    const kp = generateKeyPair();
    const att = signAttestation(buildAttestation(record()), kp.privateKeyPem);
    if (!att.signature) throw new Error("expected a signature");
    const policy: Policy = {
      require: {
        verdict: "verified",
        capabilities: ["unit"],
        languages: ["js"],
        signers: [signatureKeyId(att.signature)],
      },
      freshness: "head",
    };
    const r = await evaluatePolicy(att, policy, git);
    expect(r.passed).toBe(true);
  });

  it("fails on a tampered predicate (integrity)", async () => {
    const att = buildAttestation(record());
    att.statement.predicate.verdict.state = "failed"; // digest no longer matches
    const r = await evaluatePolicy(att, DEFAULT_POLICY, git);
    expect(r.passed).toBe(false);
    expect(r.checks.find((c) => c.label === "integrity")?.ok).toBe(false);
  });

  it("fails a stale commit (freshness)", async () => {
    const att = buildAttestation(record({}, "b".repeat(40)));
    const r = await evaluatePolicy(att, DEFAULT_POLICY, git);
    expect(r.checks.find((c) => c.label === "freshness")?.ok).toBe(false);
    expect(r.passed).toBe(false);
  });

  it("fails a dirty tree (freshness)", async () => {
    const att = buildAttestation(record());
    const r = await evaluatePolicy(att, DEFAULT_POLICY, {
      commit: COMMIT,
      dirty: true,
    });
    expect(r.checks.find((c) => c.label === "freshness")?.ok).toBe(false);
  });

  it("fails a partial verdict under require verified, passes under partial-ok", async () => {
    const att = buildAttestation(record({ state: "partial" }));
    expect(
      (
        await evaluatePolicy(
          att,
          { require: { verdict: "verified" }, freshness: "off" },
          git,
        )
      ).passed,
    ).toBe(false);
    expect(
      (
        await evaluatePolicy(
          att,
          { require: { verdict: "partial-ok" }, freshness: "off" },
          git,
        )
      ).passed,
    ).toBe(true);
  });

  it("fails when a required capability×language is not verified", async () => {
    const att = buildAttestation(record());
    const r = await evaluatePolicy(
      att,
      {
        require: { capabilities: ["unit"], languages: ["python"] },
        freshness: "off",
      },
      git,
    );
    expect(r.checks.find((c) => c.label === "coverage")?.ok).toBe(false);
    expect(r.checks.find((c) => c.label === "coverage")?.reason).toContain(
      "unit:python",
    );
  });

  it("requires a valid signature when signers is set; unsigned fails", async () => {
    const att = buildAttestation(record()); // unsigned
    const r = await evaluatePolicy(
      att,
      { require: { signers: ["*"] }, freshness: "off" },
      git,
    );
    expect(r.checks.find((c) => c.label === "signature")?.ok).toBe(false);
  });

  it("rejects an untrusted signer", async () => {
    const kp = generateKeyPair();
    const att = signAttestation(buildAttestation(record()), kp.privateKeyPem);
    const r = await evaluatePolicy(
      att,
      { require: { signers: ["deadbeef"] }, freshness: "off" },
      git,
    );
    expect(r.checks.find((c) => c.label === "signature")?.ok).toBe(false);
  });

  it("rejects a forged subject that no longer matches the digest-protected evidence commit", async () => {
    // Unsigned attestation whose real (digest-protected) evidence is for a
    // stale commit. An attacker edits ONLY the subject (which lives outside
    // the predicate digest) to point at current HEAD.
    const att = buildAttestation(record({}, "b".repeat(40)));
    const subject = att.statement.subject[0];
    if (subject) subject.digest.gitCommit = COMMIT;
    const r = await evaluatePolicy(att, DEFAULT_POLICY, git);
    expect(r.passed).toBe(false);
    expect(r.checks.find((c) => c.label === "integrity")?.ok).toBe(false);
  });

  it("matches a capability-only requirement against composite verifiedCapabilities keys", async () => {
    const att = buildAttestation(record());
    const r = await evaluatePolicy(
      att,
      { require: { capabilities: ["unit"] }, freshness: "off" },
      git,
    );
    expect(r.passed).toBe(true);
  });

  it("treats a lone string signer as an exact-match single-element list, not a substring match", async () => {
    const kp = generateKeyPair();
    const att = signAttestation(buildAttestation(record()), kp.privateKeyPem);
    if (!att.signature) throw new Error("expected a signature");
    const kid = signatureKeyId(att.signature);

    // Hand-edited policy where `signers` is a bare string, not an array.
    const policy = {
      require: { signers: kid as unknown as string[] },
      freshness: "off",
    } satisfies Policy;
    expect((await evaluatePolicy(att, policy, git)).passed).toBe(true);

    // A different id must NOT pass just because it shares characters with kid.
    const otherPolicy = {
      require: { signers: `x${kid}` as unknown as string[] },
      freshness: "off",
    } satisfies Policy;
    expect((await evaluatePolicy(att, otherPolicy, git)).passed).toBe(false);
  });
});

describe("evaluatePolicy — @2 DSSE/ed25519 attestations", () => {
  it("passes a signed @2 attestation whose signer matches policy.require.signers", async () => {
    const kp = generateKeyPair();
    const att = await signAttestationV2(
      buildAttestationV2(record()),
      kp.privateKeyPem,
    );
    const kid = att.envelope.signatures[0]?.keyid;
    if (!kid) throw new Error("expected a signature");
    const policy: Policy = {
      require: {
        verdict: "verified",
        capabilities: ["unit"],
        languages: ["js"],
        signers: [kid],
      },
      freshness: "head",
    };
    const r = await evaluatePolicy(att, policy, git);
    expect(r.passed).toBe(true);
  });

  it("fails an unsigned @2 attestation when a signer is required", async () => {
    const att = buildAttestationV2(record());
    const r = await evaluatePolicy(
      att,
      { require: { signers: ["*"] }, freshness: "off" },
      git,
    );
    expect(r.checks.find((c) => c.label === "signature")?.ok).toBe(false);
    expect(r.passed).toBe(false);
  });

  it("fails closed on a @2 signature with backend:cosign (not yet supported)", async () => {
    const att = buildAttestationV2(record());
    att.envelope.signatures.push({
      backend: "cosign",
      sig: "not-a-real-signature",
      cert: "not-a-real-cert",
    });
    const r = await evaluatePolicy(
      att,
      { require: { signers: ["*"] }, freshness: "off" },
      git,
    );
    const sigCheck = r.checks.find((c) => c.label === "signature");
    expect(sigCheck?.ok).toBe(false);
    expect(sigCheck?.reason).toMatch(/cosign verification not yet supported/);
  });

  it("rejects an untrusted @2 signer", async () => {
    const kp = generateKeyPair();
    const att = await signAttestationV2(
      buildAttestationV2(record()),
      kp.privateKeyPem,
    );
    const r = await evaluatePolicy(
      att,
      { require: { signers: ["deadbeef"] }, freshness: "off" },
      git,
    );
    expect(r.checks.find((c) => c.label === "signature")?.ok).toBe(false);
  });

  it("passes a @2 attestation with no policy.require.signers when --pubkey matches the signer", async () => {
    const kp = generateKeyPair();
    const att = await signAttestationV2(
      buildAttestationV2(record()),
      kp.privateKeyPem,
    );
    const kid = att.envelope.signatures[0]?.keyid;
    if (!kid) throw new Error("expected a signature");
    const r = await evaluatePolicy(
      att,
      { require: {}, freshness: "off" },
      git,
      { pubKeyId: kid },
    );
    expect(r.checks.find((c) => c.label === "signature")?.ok).toBe(true);
    expect(r.passed).toBe(true);
  });

  it("fails a @2 attestation with no policy.require.signers when --pubkey does not match the signer", async () => {
    const kp = generateKeyPair();
    const att = await signAttestationV2(
      buildAttestationV2(record()),
      kp.privateKeyPem,
    );
    const r = await evaluatePolicy(
      att,
      { require: {}, freshness: "off" },
      git,
      { pubKeyId: "deadbeef" },
    );
    expect(r.checks.find((c) => c.label === "signature")?.ok).toBe(false);
    expect(r.passed).toBe(false);
  });

  it("displays the verifier-derived key id, not the attacker-claimed sig.keyid", async () => {
    const kp = generateKeyPair();
    const att = await signAttestationV2(
      buildAttestationV2(record()),
      kp.privateKeyPem,
    );
    const realKid = att.envelope.signatures[0]?.keyid;
    if (!realKid) throw new Error("expected a signature");
    // Tamper the claimed keyid on the signature; the cryptographic
    // recomputation inside the verifier must still be what gets displayed.
    const claimedSig = att.envelope.signatures[0];
    if (!claimedSig) throw new Error("expected a signature");
    claimedSig.keyid = "claimed-not-real";
    const r = await evaluatePolicy(
      att,
      { require: { signers: [realKid] }, freshness: "off" },
      git,
    );
    const sigCheck = r.checks.find((c) => c.label === "signature");
    expect(sigCheck?.ok).toBe(true);
    expect(sigCheck?.reason).toBe(`signed by ${realKid}`);
    expect(sigCheck?.reason).not.toContain("claimed-not-real");
  });

  it("SECURITY (@2 tamper): fails when the envelope payload is mutated after signing", async () => {
    const kp = generateKeyPair();
    const signed = await signAttestationV2(
      buildAttestationV2(record()),
      kp.privateKeyPem,
    );

    // Decode, tamper the predicate verdict WITHOUT recomputing the embedded
    // digest, re-encode — the original ed25519 signature (over the original
    // envelope bytes) is now stale either way.
    const stmt = JSON.parse(
      Buffer.from(signed.envelope.payload, "base64").toString("utf8"),
    );
    stmt.predicate.verdict.state = "failed";
    const tampered = {
      ...signed,
      envelope: {
        ...signed.envelope,
        payload: Buffer.from(JSON.stringify(stmt), "utf8").toString("base64"),
      },
    };

    const kid = signed.envelope.signatures[0]?.keyid;
    const r = await evaluatePolicy(
      tampered,
      { require: { signers: kid ? [kid] : ["*"] }, freshness: "off" },
      git,
    );
    expect(r.passed).toBe(false);
    // Either the integrity check (digest/canonical mismatch) or the
    // signature check (PAE no longer matches) must catch this — both are
    // acceptable, but at least one must fail.
    const integrity = r.checks.find((c) => c.label === "integrity");
    const signature = r.checks.find((c) => c.label === "signature");
    expect(integrity?.ok === false || signature?.ok === false).toBe(true);
  });

  it("matches the same subject/predicate whether read via @1 or @2 (attestationStatement parity)", async () => {
    const rec = record();
    const v1 = buildAttestation(rec);
    const v2 = buildAttestationV2(rec);
    expect(attestationStatement(v1).subject).toEqual(
      attestationStatement(v2).subject,
    );
  });
});

describe("evaluatePolicy — SECURITY regressions", () => {
  it("parser-differential: ignores a malicious `envelope` bolted onto a legitimately-signed @1 attestation", async () => {
    const kp = generateKeyPair();
    // Honestly-signed @1 statement — the real, digest-protected verdict is
    // FAILED, and the signature covers exactly that.
    const benign = signAttestation(
      buildAttestation(record({ state: "failed" })),
      kp.privateKeyPem,
    );
    if (!benign.signature) throw new Error("expected a signature");

    // Attacker crafts a favorable but forged statement (failed -> verified)
    // and bolts it on as `envelope`, hoping a heuristic reader treats
    // "has an envelope" as "read the @2 path" while the (still-valid)
    // signature check runs over the untouched, honestly-attested @1
    // `statement`.
    const maliciousStatement = {
      ...benign.statement,
      predicate: {
        ...benign.statement.predicate,
        verdict: { ...benign.statement.predicate.verdict, state: "verified" },
      },
    };
    const forged = {
      ...benign,
      envelope: {
        payloadType: "application/vnd.in-toto+json",
        payload: Buffer.from(
          JSON.stringify(maliciousStatement),
          "utf8",
        ).toString("base64"),
        signatures: [],
      },
    } as unknown as Attestation;

    // attestationStatement must return the SIGNED @1 statement (failed),
    // never the forged envelope's (verified).
    expect(attestationStatement(forged).predicate.verdict.state).toBe("failed");

    const kid = signatureKeyId(benign.signature);
    const r = await evaluatePolicy(
      forged,
      { require: { verdict: "verified", signers: [kid] }, freshness: "head" },
      git,
    );
    // The differential must not flip the verdict: gate correctly fails on
    // the real (failed) verdict instead of trusting the malicious envelope.
    expect(r.passed).toBe(false);
    expect(r.checks.find((c) => c.label === "verdict")?.ok).toBe(false);
  });

  it("throws (fails closed) on an attestation with an unknown schema — never guesses a format", async () => {
    const att = buildAttestation(record());
    const unknown = { ...att, schema: "veriskit/attestation@9" };
    await expect(evaluatePolicy(unknown, DEFAULT_POLICY, git)).rejects.toThrow(
      /unknown attestation schema/,
    );
  });

  it("rejects empty/missing subject gitCommit and missing predicate git (no undefined === undefined bypass)", async () => {
    const baseRec = record();
    const noGit = { ...baseRec, git: null };
    noGit.digest = computeDigest(noGit as unknown as Record<string, unknown>);
    const att = buildAttestation(record());
    att.statement.predicate = noGit;
    att.statement.subject = [
      { name: "demo", digest: { gitCommit: undefined as unknown as string } },
    ];
    const r = await evaluatePolicy(
      att,
      { require: { verdict: "verified" }, freshness: "off" },
      git,
    );
    expect(r.passed).toBe(false);
    expect(r.checks.find((c) => c.label === "integrity")?.ok).toBe(false);
  });

  it("rejects unexpected DSSE payloadType, statement _type, predicateType, and predicate schema", async () => {
    const v2BadPayload = buildAttestationV2(record());
    v2BadPayload.envelope.payloadType = "application/evil+json";
    await expect(
      evaluatePolicy(v2BadPayload, { freshness: "off" }, git),
    ).rejects.toThrow(/payloadType/);

    const badStmtType = buildAttestation(record());
    badStmtType.statement._type = "https://example.com/fake";
    expect(
      (
        await evaluatePolicy(badStmtType, { freshness: "off" }, git)
      ).checks.find((c) => c.label === "integrity")?.ok,
    ).toBe(false);

    const badPredType = buildAttestation(record());
    badPredType.statement.predicateType = "https://example.com/fake";
    expect(
      (
        await evaluatePolicy(badPredType, { freshness: "off" }, git)
      ).checks.find((c) => c.label === "integrity")?.ok,
    ).toBe(false);

    const badSchemaRec = { ...record(), schema: "other/schema@1" };
    badSchemaRec.digest = computeDigest(
      badSchemaRec as unknown as Record<string, unknown>,
    );
    const badSchemaAtt = buildAttestation(badSchemaRec);
    expect(
      (
        await evaluatePolicy(badSchemaAtt, { freshness: "off" }, git)
      ).checks.find((c) => c.label === "integrity")?.ok,
    ).toBe(false);
  });

  it("fails freshness when evidence was captured from a dirty tree even if live tree is clean", async () => {
    const dirtyRec = {
      ...record(),
      git: { commit: COMMIT, branch: "main", dirty: true, changedFiles: 1 },
    };
    dirtyRec.digest = computeDigest(
      dirtyRec as unknown as Record<string, unknown>,
    );
    const att = buildAttestationV2(dirtyRec);
    const r = await evaluatePolicy(att, DEFAULT_POLICY, {
      commit: COMMIT,
      dirty: false,
    });
    expect(r.passed).toBe(false);
    expect(r.checks.find((c) => c.label === "freshness")?.ok).toBe(false);
  });

  it("enforces require.languages even when require.capabilities is omitted", async () => {
    const att = buildAttestationV2(record()); // has unit:js, types:js
    const missing = await evaluatePolicy(
      att,
      { require: { languages: ["python"] }, freshness: "off" },
      git,
    );
    expect(missing.passed).toBe(false);
    expect(missing.checks.find((c) => c.label === "coverage")?.ok).toBe(false);

    const satisfied = await evaluatePolicy(
      att,
      { require: { languages: ["js"] }, freshness: "off" },
      git,
    );
    expect(satisfied.passed).toBe(true);
  });

  it("enforces trusted pubKeyPem directly and enforces both pubKeyPem and pubKeyId for @1 and @2", async () => {
    const kp1 = generateKeyPair();
    const kp2 = generateKeyPair();
    const attV2 = await signAttestationV2(
      buildAttestationV2(record()),
      kp1.privateKeyPem,
    );
    const attV1 = signAttestation(
      buildAttestation(record()),
      kp1.privateKeyPem,
    );

    for (const att of [attV1, attV2]) {
      expect(
        (
          await evaluatePolicy(att, { require: {}, freshness: "off" }, git, {
            pubKeyPem: kp1.publicKeyPem,
          })
        ).passed,
      ).toBe(true);
      expect(
        (
          await evaluatePolicy(att, { require: {}, freshness: "off" }, git, {
            pubKeyPem: kp2.publicKeyPem,
          })
        ).passed,
      ).toBe(false);
      expect(
        (
          await evaluatePolicy(att, { require: {}, freshness: "off" }, git, {
            pubKeyPem: kp1.publicKeyPem,
            pubKeyId: "deadbeef",
          })
        ).passed,
      ).toBe(false);
    }
  });

  it("fails closed when trust.pubKeyId or trust.pubKeyPem is empty string", async () => {
    const kp = generateKeyPair();
    const unsignedV1 = buildAttestation(record());
    const unsignedV2 = buildAttestationV2(record());
    const signedV1 = signAttestation(
      buildAttestation(record()),
      kp.privateKeyPem,
    );
    const signedV2 = await signAttestationV2(
      buildAttestationV2(record()),
      kp.privateKeyPem,
    );

    for (const att of [unsignedV1, unsignedV2, signedV1, signedV2]) {
      for (const trust of [{ pubKeyId: "" }, { pubKeyPem: "" }]) {
        const r = await evaluatePolicy(
          att,
          { require: {}, freshness: "off" },
          git,
          trust,
        );
        expect(r.passed).toBe(false);
        expect(r.checks.find((c) => c.label === "signature")?.ok).toBe(false);
      }
    }

    for (const att of [signedV1, signedV2]) {
      const r = await evaluatePolicy(
        att,
        { require: { signers: ["*"] }, freshness: "off" },
        git,
        { pubKeyId: "" },
      );
      expect(r.passed).toBe(false);
      expect(r.checks.find((c) => c.label === "signature")?.ok).toBe(false);
    }
  });

  it("fails closed when evaluatePolicy is called with an unknown freshness value", async () => {
    const att = buildAttestation(record());
    for (const badFreshness of [
      "HEAD",
      "strict",
      "always",
      true,
      false,
      null,
    ]) {
      const r = await evaluatePolicy(
        att,
        {
          require: { verdict: "verified" },
          freshness: badFreshness as unknown as Policy["freshness"],
        },
        git,
      );
      expect(r.passed).toBe(false);
      expect(r.checks.find((c) => c.label === "freshness")?.ok).toBe(false);
    }
  });

  it("fails gracefully instead of throwing on non-string @1 signer entries", async () => {
    const kp = generateKeyPair();
    const att = signAttestation(buildAttestation(record()), kp.privateKeyPem);
    const r = await evaluatePolicy(
      att,
      {
        require: { signers: [123 as unknown as string] },
        freshness: "off",
      },
      git,
    );
    expect(r.passed).toBe(false);
    expect(r.checks.find((c) => c.label === "signature")?.ok).toBe(false);
  });

  it("returns failed checks instead of throwing TypeError on malformed attestation subfields", async () => {
    // 1. non-string truthy predicate.git.commit
    const badCommitRec = {
      ...record(),
      git: {
        commit: 123 as unknown as string,
        branch: "main",
        dirty: false,
        changedFiles: 0,
      },
    };
    badCommitRec.digest = computeDigest(
      badCommitRec as unknown as Record<string, unknown>,
    );
    const badCommitAtt = buildAttestation(badCommitRec);
    const r1 = await evaluatePolicy(badCommitAtt, DEFAULT_POLICY, git);
    expect(r1.passed).toBe(false);
    const f1 = r1.checks.find((c) => c.label === "freshness");
    expect(f1?.ok).toBe(false);
    expect(f1?.reason).toContain("(none)");

    // 2. non-string elements in verifiedCapabilities
    const badCapsRec = record({
      verifiedCapabilities: [123 as unknown as string],
    });
    const badCapsAtt = buildAttestation(badCapsRec);
    const r2 = await evaluatePolicy(
      badCapsAtt,
      {
        require: { capabilities: ["unit"], languages: ["js"] },
        freshness: "off",
      },
      git,
    );
    expect(r2.passed).toBe(false);
    expect(r2.checks.find((c) => c.label === "coverage")?.ok).toBe(false);

    const r2CapOnly = await evaluatePolicy(
      badCapsAtt,
      { require: { capabilities: ["unit"] }, freshness: "off" },
      git,
    );
    expect(r2CapOnly.passed).toBe(false);
    expect(r2CapOnly.checks.find((c) => c.label === "coverage")?.ok).toBe(
      false,
    );

    const r2LangOnly = await evaluatePolicy(
      badCapsAtt,
      { require: { languages: ["js"] }, freshness: "off" },
      git,
    );
    expect(r2LangOnly.passed).toBe(false);
    expect(r2LangOnly.checks.find((c) => c.label === "coverage")?.ok).toBe(
      false,
    );

    // 3. null / non-object entry in envelope.signatures
    const badSigAtt: AttestationV2 = buildAttestationV2(record());
    badSigAtt.envelope.signatures = [null as unknown as DsseSignature];
    const r3 = await evaluatePolicy(
      badSigAtt,
      { require: { signers: ["*"] }, freshness: "off" },
      git,
    );
    expect(r3.passed).toBe(false);
    expect(r3.checks.find((c) => c.label === "signature")?.ok).toBe(false);
  });
});

describe("loadPolicy / loadPolicyFile", () => {
  function tmpRoot(): string {
    return mkdtempSync(join(tmpdir(), "veris-policy-"));
  }

  it("returns DEFAULT_POLICY when .veris/policy.json is absent", async () => {
    const root = tmpRoot();
    await expect(loadPolicy(root)).resolves.toEqual(DEFAULT_POLICY);
  });

  it("rejects (fails closed) when .veris/policy.json exists but does not parse", async () => {
    const root = tmpRoot();
    mkdirSync(join(root, ".veris"), { recursive: true });
    writeFileSync(join(root, ".veris", "policy.json"), "{{{bad json");
    await expect(loadPolicy(root)).rejects.toThrow(/malformed/);
  });

  it("loadPolicyFile rejects when the named file is missing", async () => {
    const root = tmpRoot();
    await expect(loadPolicyFile(join(root, "nope.json"))).rejects.toThrow(
      /cannot read policy/,
    );
  });

  it("loadPolicyFile rejects when the named file does not parse", async () => {
    const root = tmpRoot();
    const path = join(root, "policy.json");
    writeFileSync(path, "not json");
    await expect(loadPolicyFile(path)).rejects.toThrow(/malformed/);
  });

  it("loadPolicyFile returns the parsed policy when valid", async () => {
    const root = tmpRoot();
    const path = join(root, "policy.json");
    writeFileSync(path, JSON.stringify(DEFAULT_POLICY));
    await expect(loadPolicyFile(path)).resolves.toEqual(DEFAULT_POLICY);
  });

  it("rejects non-object JSON values (null, arrays, primitives) as malformed policy", async () => {
    for (const raw of ["null", "[]", '"strict"', "42"]) {
      const root = tmpRoot();
      mkdirSync(join(root, ".veris"), { recursive: true });
      const p = join(root, ".veris", "policy.json");
      writeFileSync(p, raw);
      await expect(loadPolicy(root)).rejects.toThrow(/malformed/);
      await expect(loadPolicyFile(p)).rejects.toThrow(/malformed/);
    }
  });

  it("rejects invalid policy field types and values as malformed policy", async () => {
    const invalidPolicies = [
      { freshness: "HEAD" },
      { freshness: "strict" },
      { freshness: false },
      { freshness: null },
      { require: "verified" },
      { require: [] },
      { require: null },
      { require: { verdict: "partial" } },
      { require: { verdict: true } },
      { require: { capabilities: "unit" } },
      { require: { capabilities: {} } },
      { require: { capabilities: [123] } },
      { require: { languages: "js" } },
      { require: { languages: 123 } },
      { require: { languages: [null] } },
      { require: { signers: 123 } },
      { require: { signers: {} } },
      { require: { signers: [123] } },
      { require: { signers: ["abc", null] } },
    ];
    for (const obj of invalidPolicies) {
      const root = tmpRoot();
      mkdirSync(join(root, ".veris"), { recursive: true });
      const p = join(root, ".veris", "policy.json");
      writeFileSync(p, JSON.stringify(obj));
      await expect(loadPolicy(root)).rejects.toThrow(/malformed policy/);
      await expect(loadPolicyFile(p)).rejects.toThrow(/malformed policy/);
    }
  });

  it("accepts a lone string for require.signers", async () => {
    const root = tmpRoot();
    const p = join(root, "policy.json");
    writeFileSync(p, JSON.stringify({ require: { signers: "deadbeef" } }));
    await expect(loadPolicyFile(p)).resolves.toEqual({
      require: { signers: "deadbeef" },
    });
  });
});
