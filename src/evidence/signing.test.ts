import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  generateKeyPair,
  keyId,
  signatureKeyId,
  signDigest,
  verifySignature,
} from "./signing.js";

describe("signing", () => {
  it("round-trips: sign a digest then verify it", () => {
    const kp = generateKeyPair();
    const sig = signDigest("sha256:abc", kp.privateKeyPem);
    expect(sig.schema).toBe("veriskit/signature@1");
    expect(sig.alg).toBe("ed25519");
    expect(verifySignature(sig)).toBe(true);
    expect(verifySignature(sig, kp.publicKeyPem)).toBe(true);
  });

  it("rejects a mismatched trusted public key PEM and non-ed25519 keys", () => {
    const kp1 = generateKeyPair();
    const kp2 = generateKeyPair();
    const sig = signDigest("sha256:abc", kp1.privateKeyPem);
    expect(verifySignature(sig, kp2.publicKeyPem)).toBe(false);

    const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const rsaPem = rsa.publicKey.export({
      type: "spki",
      format: "pem",
    }) as string;
    expect(verifySignature(sig, rsaPem)).toBe(false);
    expect(() => keyId(rsaPem)).toThrow(/ed25519/);
  });

  it("keyId is stable and matches the embedded key", () => {
    const kp = generateKeyPair();
    const sig = signDigest("sha256:abc", kp.privateKeyPem);
    expect(sig.keyId).toBe(kp.keyId);
    expect(signatureKeyId(sig)).toBe(kp.keyId);
    expect(keyId(kp.publicKeyPem)).toBe(kp.keyId);
    expect(kp.keyId).toMatch(/^[0-9a-f]{8}$/);
  });

  it("fails when the signature bytes are tampered", () => {
    const kp = generateKeyPair();
    const sig = signDigest("sha256:abc", kp.privateKeyPem);
    const tampered = {
      ...sig,
      signature: Buffer.from("nope").toString("base64"),
    };
    expect(verifySignature(tampered)).toBe(false);
  });

  it("fails when the signed digest is changed", () => {
    const kp = generateKeyPair();
    const sig = signDigest("sha256:abc", kp.privateKeyPem);
    expect(verifySignature({ ...sig, digest: "sha256:def" })).toBe(false);
  });

  it("fails when schema, alg, or keyId is altered", () => {
    const kp = generateKeyPair();
    const sig = signDigest("sha256:abc", kp.privateKeyPem);
    expect(verifySignature({ ...sig, schema: "other/schema@1" })).toBe(false);
    expect(verifySignature({ ...sig, alg: "none" })).toBe(false);
    expect(verifySignature({ ...sig, keyId: "deadbeef" })).toBe(false);
    expect(verifySignature([] as unknown as typeof sig)).toBe(false);
  });
});
