import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { Statement } from "../evidence/attestation.js";
import { buildEnvelope, envelopePae } from "../evidence/dsse.js";
import { generateKeyPair } from "../evidence/signing.js";
import { ed25519Signer, ed25519Verifier } from "./ed25519.js";

const statement = {
  _type: "s",
  subject: [{ name: "d", digest: { gitCommit: "a".repeat(40) } }],
  predicateType: "p",
  predicate: {},
} as unknown as Statement;

describe("ed25519 backend", () => {
  it("signs and verifies the PAE", async () => {
    const kp = generateKeyPair();
    const env = buildEnvelope(statement);
    const sig = await ed25519Signer(kp.privateKeyPem).sign(envelopePae(env));
    expect(sig.backend).toBe("ed25519");
    if (!sig.keyid) throw new Error("expected a keyid");
    const r = await ed25519Verifier.verify(envelopePae(env), sig, {
      signers: [sig.keyid],
    });
    expect(r.ok).toBe(true);
  });

  it("rejects a signature over different bytes", async () => {
    const kp = generateKeyPair();
    const sig = await ed25519Signer(kp.privateKeyPem).sign(Buffer.from("A"));
    const r = await ed25519Verifier.verify(Buffer.from("B"), sig, {
      signers: ["*"],
    });
    expect(r.ok).toBe(false);
  });

  it("rejects an untrusted key id (non-empty signers allowlist)", async () => {
    const kp = generateKeyPair();
    const env = buildEnvelope(statement);
    const sig = await ed25519Signer(kp.privateKeyPem).sign(envelopePae(env));
    const r = await ed25519Verifier.verify(envelopePae(env), sig, {
      signers: ["deadbeef"],
    });
    expect(r.ok).toBe(false);
  });

  it("accepts an empty signers allowlist when pubKeyId matches the signer (--pubkey path)", async () => {
    const kp = generateKeyPair();
    const env = buildEnvelope(statement);
    const sig = await ed25519Signer(kp.privateKeyPem).sign(envelopePae(env));
    const r = await ed25519Verifier.verify(envelopePae(env), sig, {
      signers: [],
      pubKeyId: sig.keyid,
    });
    expect(r.ok).toBe(true);
    expect(r.keyid).toBe(sig.keyid);
  });

  it("rejects an empty signers allowlist when pubKeyId does not match the signer", async () => {
    const kp = generateKeyPair();
    const env = buildEnvelope(statement);
    const sig = await ed25519Signer(kp.privateKeyPem).sign(envelopePae(env));
    const r = await ed25519Verifier.verify(envelopePae(env), sig, {
      signers: [],
      pubKeyId: "deadbeef",
    });
    expect(r.ok).toBe(false);
  });

  it("fails closed when pubKeyId is an empty string", async () => {
    const kp = generateKeyPair();
    const env = buildEnvelope(statement);
    const sig = await ed25519Signer(kp.privateKeyPem).sign(envelopePae(env));
    const r = await ed25519Verifier.verify(envelopePae(env), sig, {
      signers: ["*"],
      pubKeyId: "",
    });
    expect(r.ok).toBe(false);

    const rEmptySigners = await ed25519Verifier.verify(envelopePae(env), sig, {
      signers: [],
      pubKeyId: "",
    });
    expect(rEmptySigners.ok).toBe(false);
  });

  it("rejects malformed signature entries without throwing", async () => {
    const kp = generateKeyPair();
    const env = buildEnvelope(statement);
    const pae = envelopePae(env);
    const valid = await ed25519Signer(kp.privateKeyPem).sign(pae);

    const nullRes = await ed25519Verifier.verify(
      pae,
      null as unknown as typeof valid,
      { signers: ["*"] },
    );
    expect(nullRes.ok).toBe(false);

    const missingSigRes = await ed25519Verifier.verify(
      pae,
      {
        backend: "ed25519",
        publicKey: valid.publicKey,
        sig: undefined,
      } as unknown as typeof valid,
      { signers: ["*"] },
    );
    expect(missingSigRes.ok).toBe(false);
    expect(missingSigRes.reason).toBe("missing or invalid signature encoding");

    const nonStringKeyRes = await ed25519Verifier.verify(
      pae,
      {
        backend: "ed25519",
        publicKey: 123,
        sig: valid.sig,
      } as unknown as typeof valid,
      { signers: ["*"] },
    );
    expect(nonStringKeyRes.ok).toBe(false);

    const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const rsaDerB64 = (
      rsa.publicKey.export({ type: "spki", format: "der" }) as Buffer
    ).toString("base64");
    const rsaEmbeddedRes = await ed25519Verifier.verify(
      pae,
      {
        backend: "ed25519",
        publicKey: rsaDerB64,
        sig: valid.sig,
      },
      { signers: ["*"] },
    );
    expect(rsaEmbeddedRes.ok).toBe(false);
  });

  it("verifies directly against trusted pubKeyPem, rejects non-ed25519 keys, and enforces both pubKeyPem and pubKeyId", async () => {
    const kp1 = generateKeyPair();
    const kp2 = generateKeyPair();
    const env = buildEnvelope(statement);
    const pae = envelopePae(env);
    const sig = await ed25519Signer(kp1.privateKeyPem).sign(pae);

    expect(
      (
        await ed25519Verifier.verify(pae, sig, {
          signers: [],
          pubKeyPem: kp1.publicKeyPem,
        })
      ).ok,
    ).toBe(true);

    expect(
      (
        await ed25519Verifier.verify(pae, sig, {
          signers: [],
          pubKeyPem: kp2.publicKeyPem,
        })
      ).ok,
    ).toBe(false);

    expect(
      (
        await ed25519Verifier.verify(pae, sig, {
          signers: [],
          pubKeyPem: kp1.publicKeyPem,
          pubKeyId: "deadbeef",
        })
      ).ok,
    ).toBe(false);

    const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const rsaPem = rsa.publicKey.export({
      type: "spki",
      format: "pem",
    }) as string;
    expect(
      (
        await ed25519Verifier.verify(pae, sig, {
          signers: [],
          pubKeyPem: rsaPem,
        })
      ).ok,
    ).toBe(false);
  });
});
