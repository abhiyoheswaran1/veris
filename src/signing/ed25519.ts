import {
  createPrivateKey,
  createPublicKey,
  sign as cryptoSign,
  verify as cryptoVerify,
  type KeyObject,
} from "node:crypto";
import type { DsseSignature } from "../evidence/dsse.js";
import {
  assertEd25519PublicKey,
  keyId,
  parseEd25519PublicKeyDerBase64,
  parseEd25519PublicKeyPem,
  publicKeysEqual,
} from "../evidence/signing.js";
import type { Signer, SignerTrust, Verifier } from "./signer.js";

function spkiDer(pub: KeyObject): Buffer {
  return pub.export({ type: "spki", format: "der" }) as Buffer;
}

export function ed25519Signer(privateKeyPem: string): Signer {
  return {
    backend: "ed25519",
    async sign(pae: Buffer): Promise<DsseSignature> {
      const priv = createPrivateKey(privateKeyPem);
      const pub = assertEd25519PublicKey(
        createPublicKey(
          priv as unknown as Parameters<typeof createPublicKey>[0],
        ),
      );
      return {
        backend: "ed25519",
        sig: cryptoSign(null, pae, priv).toString("base64"),
        keyid: keyId(pub),
        publicKey: spkiDer(pub).toString("base64"),
      };
    },
  };
}

export const ed25519Verifier: Verifier = {
  async verify(pae, sig, trust: SignerTrust) {
    if (
      !sig ||
      typeof sig !== "object" ||
      sig.backend !== "ed25519" ||
      typeof sig.publicKey !== "string" ||
      sig.publicKey.length === 0
    ) {
      return { ok: false, reason: "not an ed25519 signature" };
    }
    if (typeof sig.sig !== "string") {
      return { ok: false, reason: "missing or invalid signature encoding" };
    }
    try {
      const pub = parseEd25519PublicKeyDerBase64(sig.publicKey);
      let verifyKey = pub;
      let pubKeyMatches = true;
      if (trust.pubKeyPem !== undefined) {
        try {
          const trustedKey = parseEd25519PublicKeyPem(trust.pubKeyPem);
          pubKeyMatches = publicKeysEqual(pub, trustedKey);
          verifyKey = trustedKey;
        } catch {
          return { ok: false, reason: "invalid trusted public key" };
        }
      }
      const cryptoOk = cryptoVerify(
        null,
        pae,
        verifyKey,
        Buffer.from(sig.sig, "base64"),
      );
      if (!cryptoOk) {
        return {
          ok: false,
          reason: pubKeyMatches
            ? "signature does not verify"
            : `signer ${keyId(pub)} not accepted`,
        };
      }
      const kid = keyId(verifyKey);
      // Empty `signers` means "no signer-allowlist constraint" — matches the
      // @1 semantics where an absent/empty allowlist defers entirely to
      // trust.pubKeyPem / trust.pubKeyId (or, with none set, accepts any valid
      // signature). A non-empty allowlist is still enforced exactly as before.
      const allowed =
        trust.signers.length === 0 ||
        trust.signers.some(
          (s) =>
            s === "*" ||
            (typeof s === "string" && s.toLowerCase() === kid.toLowerCase()),
        );
      const trustIdOk =
        trust.pubKeyId === undefined ||
        trust.pubKeyId.toLowerCase() === kid.toLowerCase();
      const ok = pubKeyMatches && allowed && trustIdOk;
      return {
        ok,
        keyid: kid,
        reason: ok ? `signed by ${kid}` : `signer ${kid} not accepted`,
      };
    } catch {
      return { ok: false, reason: "invalid public key" };
    }
  },
};
