import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import pc from "picocolors";
import { parseEd25519PublicKeyPem } from "../../evidence/signing.js";
import { gateProject } from "../../policy/gate-project.js";
import { isPlain } from "../tty.js";

export async function runGate(
  root: string,
  opts: {
    policy?: string;
    attestation?: string;
    pubkey?: string;
    keyId?: string;
  } = {},
): Promise<number> {
  let pubKeyPem: string | undefined;
  if (opts.pubkey) {
    try {
      pubKeyPem = readFileSync(resolve(root, opts.pubkey), "utf8");
      parseEd25519PublicKeyPem(pubKeyPem);
    } catch {
      process.stderr.write(`veris: cannot read public key at ${opts.pubkey}\n`);
      return 1;
    }
  }

  const outcome = await gateProject(root, {
    policy: opts.policy,
    attestation: opts.attestation,
    pubKeyId: opts.keyId,
    pubKeyPem,
  });

  if (!outcome.ok || !outcome.result) {
    process.stderr.write(`veris: ${outcome.error}\n`);
    return 1;
  }
  const result = outcome.result;

  const plain = isPlain();
  const mark = (ok: boolean) =>
    plain ? (ok ? "ok" : "FAIL") : ok ? pc.green("✓") : pc.red("✗");
  process.stdout.write("Gate checks\n");
  for (const c of result.checks) {
    process.stdout.write(`  ${mark(c.ok)} ${c.label}: ${c.reason}\n`);
  }
  const label = result.passed ? "Gate: passed" : "Gate: FAILED";
  process.stdout.write(
    `\n${plain ? label : result.passed ? pc.green(label) : pc.red(label)}\n`,
  );
  return result.passed ? 0 : 1;
}
