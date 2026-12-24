import {
  existsSync,
  mkdtempSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { VerificationRun } from "../../core/model.js";
import { buildRecord, computeDigest } from "../../evidence/record.js";
import { createRunDir, writeEvidence } from "../../evidence/store.js";
import {
  runEvidenceBundle,
  runEvidenceKeygen,
  runEvidenceShow,
  runEvidenceSign,
  runEvidenceVerify,
} from "./evidence.js";

function record() {
  const run = {
    id: "r1",
    startedAt: "t",
    project: {
      root: "/x",
      name: "n",
      packageManager: "npm",
      frameworks: [],
      languages: [],
      scripts: {},
      capabilities: [],
    },
    results: [],
    verdict: {
      state: "verified",
      verifiedCapabilities: [],
      skipped: [],
      reasons: [],
    },
    env: { os: "x", node: "v24", pm: "npm", ci: false, timestamp: "t" },
  } as unknown as VerificationRun;
  return buildRecord(run, null, {}, "0.4.0");
}

describe("runEvidenceVerify", () => {
  it("returns 0 for an untouched evidence.json", async () => {
    const root = mkdtempSync(join(tmpdir(), "veris-ev-"));
    const dir = await createRunDir(root, "r1");
    const ref = await writeEvidence(dir, record());
    vi.spyOn(process.stdout, "write").mockReturnValue(true);
    expect(await runEvidenceVerify(ref)).toBe(0);
    vi.restoreAllMocks();
  });

  it("returns 1 for a missing file", async () => {
    vi.spyOn(process.stderr, "write").mockReturnValue(true);
    expect(await runEvidenceVerify("/no/such/evidence.json")).toBe(1);
    vi.restoreAllMocks();
  });

  it("returns 1 cleanly for non-evidence JSON (package.json, null, empty {} with matching digest, malformed bundle)", async () => {
    const root = mkdtempSync(join(tmpdir(), "veris-ev-bad-"));
    vi.spyOn(process.stdout, "write").mockReturnValue(true);
    vi.spyOn(process.stderr, "write").mockReturnValue(true);
    try {
      for (const [name, content] of [
        ["package.json", { name: "app", version: "1.0.0" }],
        ["null.json", null],
        ["empty-digest.json", { digest: computeDigest({}) }],
        [
          "bad.bundle.json",
          { schema: "veriskit/bundle@1", record: null, manifest: null },
        ],
      ] as const) {
        const p = join(root, name);
        writeFileSync(p, JSON.stringify(content));
        expect(await runEvidenceVerify(p)).toBe(1);
      }
    } finally {
      vi.restoreAllMocks();
    }
  });
});

describe("runEvidenceKeygen + runEvidenceSign + signed verify", () => {
  it("keygen writes a keypair, sign writes a .sig, verify accepts it", async () => {
    const root = mkdtempSync(join(tmpdir(), "veris-sign-"));
    const dir = await createRunDir(root, "r1");
    const ref = await writeEvidence(dir, record());

    vi.spyOn(process.stdout, "write").mockReturnValue(true);
    const keyPath = join(root, "k.key");
    expect(await runEvidenceKeygen(root, { out: keyPath })).toBe(0);
    expect(readFileSync(`${keyPath}.pub`, "utf8")).toContain("PUBLIC KEY");

    expect(await runEvidenceSign(ref, { key: keyPath })).toBe(0);
    expect(readFileSync(`${ref}.sig`, "utf8")).toContain(
      "veriskit/signature@1",
    );

    expect(await runEvidenceVerify(ref)).toBe(0);
    vi.restoreAllMocks();
  });

  it("keygen refuses to overwrite an existing key", async () => {
    const root = mkdtempSync(join(tmpdir(), "veris-sign2-"));
    const keyPath = join(root, "k.key");
    vi.spyOn(process.stdout, "write").mockReturnValue(true);
    vi.spyOn(process.stderr, "write").mockReturnValue(true);
    expect(await runEvidenceKeygen(root, { out: keyPath })).toBe(0);
    expect(await runEvidenceKeygen(root, { out: keyPath })).toBe(1);
    vi.restoreAllMocks();
  });

  it("keygen refuses to follow or overwrite a dangling symlink at key or pub path (wx atomic create)", async () => {
    if (process.platform === "win32") return;
    const root = mkdtempSync(join(tmpdir(), "veris-sign-sym-"));
    const target = join(root, "victim.txt");
    const keyPath = join(root, "k.key");
    symlinkSync(target, keyPath);
    vi.spyOn(process.stdout, "write").mockReturnValue(true);
    vi.spyOn(process.stderr, "write").mockReturnValue(true);
    try {
      expect(await runEvidenceKeygen(root, { out: keyPath })).toBe(1);
      expect(existsSync(target)).toBe(false);

      const keyPath2 = join(root, "k2.key");
      const pubTarget = join(root, "pub-victim.txt");
      symlinkSync(pubTarget, `${keyPath2}.pub`);
      expect(await runEvidenceKeygen(root, { out: keyPath2 })).toBe(1);
      expect(existsSync(pubTarget)).toBe(false);
      // Private key should be cleaned up when .pub fails with EEXIST.
      expect(existsSync(keyPath2)).toBe(false);
    } finally {
      vi.restoreAllMocks();
    }
  });
});

describe("runEvidenceSign security guards", () => {
  it("refuses to sign when no key is provided", async () => {
    const root = mkdtempSync(join(tmpdir(), "veris-nokey-"));
    const dir = await createRunDir(root, "r1");
    const ref = await writeEvidence(dir, record());
    const prev = process.env.VERISKIT_SIGNING_KEY;
    delete process.env.VERISKIT_SIGNING_KEY;
    vi.spyOn(process.stderr, "write").mockReturnValue(true);
    expect(await runEvidenceSign(ref, {})).toBe(1);
    if (prev !== undefined) process.env.VERISKIT_SIGNING_KEY = prev;
    vi.restoreAllMocks();
  });

  it("refuses to sign a record whose digest does not match its contents", async () => {
    const root = mkdtempSync(join(tmpdir(), "veris-broken-"));
    const dir = await createRunDir(root, "r1");
    const ref = await writeEvidence(dir, record());
    const rec = JSON.parse(readFileSync(ref, "utf8"));
    rec.verdict.state = "failed"; // tamper the body, leaving a stale digest
    writeFileSync(ref, JSON.stringify(rec, null, 2));
    const keyPath = join(root, "k.key");
    vi.spyOn(process.stdout, "write").mockReturnValue(true);
    vi.spyOn(process.stderr, "write").mockReturnValue(true);
    await runEvidenceKeygen(root, { out: keyPath });
    expect(await runEvidenceSign(ref, { key: keyPath })).toBe(1);
    vi.restoreAllMocks();
  });

  it("prefers explicit --key over VERISKIT_SIGNING_KEY and creates parent directories for --out", async () => {
    const root = mkdtempSync(join(tmpdir(), "veris-keypref-"));
    const dir = await createRunDir(root, "r1");
    const ref = await writeEvidence(dir, record());
    const envKeyPath = join(root, "env.key");
    const cliKeyPath = join(root, "cli.key");
    vi.spyOn(process.stdout, "write").mockReturnValue(true);
    await runEvidenceKeygen(root, { out: envKeyPath });
    await runEvidenceKeygen(root, { out: cliKeyPath });

    const prev = process.env.VERISKIT_SIGNING_KEY;
    process.env.VERISKIT_SIGNING_KEY = readFileSync(envKeyPath, "utf8");
    const nestedOut = join(root, "nested", "sig", "out.sig");
    try {
      expect(
        await runEvidenceSign(ref, { key: cliKeyPath, out: nestedOut }),
      ).toBe(0);
      expect(
        await runEvidenceVerify(ref, {
          sig: nestedOut,
          pubkey: `${cliKeyPath}.pub`,
        }),
      ).toBe(0);
    } finally {
      if (prev === undefined) delete process.env.VERISKIT_SIGNING_KEY;
      else process.env.VERISKIT_SIGNING_KEY = prev;
      vi.restoreAllMocks();
    }
  });
});

describe("runEvidenceBundle and runEvidenceShow", () => {
  it("bundles into a nested --out path and runEvidenceShow unwraps veriskit/bundle@1", async () => {
    const root = mkdtempSync(join(tmpdir(), "veris-bundle-show-"));
    const dir = await createRunDir(root, "r1");
    await writeEvidence(dir, record());
    const bundlePath = join(root, "deep", "path", "out.bundle.json");
    const out = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    expect(await runEvidenceBundle(root, { out: bundlePath })).toBe(0);
    expect(await runEvidenceShow(root, bundlePath)).toBe(0);
    const printed = out.mock.calls.join("");
    expect(printed).toContain("Verdict    verified");
    expect(printed).toContain("Project    n");
    vi.restoreAllMocks();
  });

  it("runEvidenceShow fails cleanly on invalid evidence JSON instead of throwing TypeError", async () => {
    const root = mkdtempSync(join(tmpdir(), "veris-bad-show-"));
    const badPath = join(root, "not-evidence.json");
    writeFileSync(badPath, JSON.stringify({ hello: "world" }));
    const err = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    expect(await runEvidenceShow(root, badPath)).toBe(1);
    expect(err.mock.calls.join("")).toContain("invalid evidence file");
    vi.restoreAllMocks();
  });
});
