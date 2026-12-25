import { describe, expect, it } from "vitest";
import type { VerificationRun } from "../core/model.js";
import { buildBundle, verifyBundle } from "./bundle.js";
import { buildRecord, canonicalize, sha256 } from "./record.js";

function rec(
  results: VerificationRun["results"] = [],
  logDigests: Record<string, string> = {},
) {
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
    results,
    verdict: {
      state: "verified",
      verifiedCapabilities: [],
      skipped: [],
      reasons: [],
    },
    env: { os: "x", node: "v24", pm: "npm", ci: false, timestamp: "t" },
  } as unknown as VerificationRun;
  return buildRecord(run, null, logDigests, "0.4.0");
}

function reseal<T extends { bundleDigest: string }>(bundle: T): T {
  const { bundleDigest: _omit, ...rest } = bundle;
  return { ...bundle, bundleDigest: sha256(canonicalize(rest)) };
}

describe("bundle", () => {
  it("builds and verifies a self-consistent bundle", () => {
    const bundle = buildBundle(rec(), "# report", { unit: "log body" });
    const result = verifyBundle(bundle);
    expect(result.ok).toBe(true);
    expect(result.kind).toBe("bundle");
  });

  it("fails when an embedded log is tampered", () => {
    const bundle = buildBundle(rec(), "# report", { unit: "log body" });
    bundle.logs.unit = "tampered";
    const result = verifyBundle(bundle);
    expect(result.ok).toBe(false);
    expect(result.checks.find((c) => c.name === "log:unit")?.ok).toBe(false);
  });

  it("fails when the report is tampered", () => {
    const bundle = buildBundle(rec(), "# report", {});
    bundle.report = "# forged";
    expect(verifyBundle(bundle).ok).toBe(false);
  });

  it("fails when manifest.record does not match record.digest even if resealed", () => {
    const bundle = buildBundle(rec(), "# report", {});
    bundle.manifest.record = "sha256:0000000000000000";
    const result = verifyBundle(reseal(bundle));
    expect(result.ok).toBe(false);
    expect(result.checks.find((c) => c.name === "manifest record")?.ok).toBe(
      false,
    );
  });

  it("fails when a log listed in manifest.logs is missing from bundle.logs even if resealed", () => {
    const bundle = buildBundle(rec(), "# report", { unit: "log body" });
    delete bundle.logs.unit;
    const result = verifyBundle(reseal(bundle));
    expect(result.ok).toBe(false);
    expect(result.checks.find((c) => c.name === "log:unit")?.ok).toBe(false);
  });

  it("verifies record check logDigest against bundle.logs and rejects missing or swapped logs", () => {
    const logBody = "all tests passed\n";
    const r = rec(
      [
        {
          checkId: "unit:js",
          status: "passed",
          durationMs: 10,
          summary: "ok",
        },
      ],
      { "unit:js": sha256(logBody) },
    );

    const good = buildBundle(r, "# report", { "unit:js": logBody });
    expect(verifyBundle(good).ok).toBe(true);

    // Missing log referenced by record.checks[].logDigest (even with empty manifest.logs)
    const missing = buildBundle(r, "# report", {});
    const missingRes = verifyBundle(missing);
    expect(missingRes.ok).toBe(false);
    expect(
      missingRes.checks.find((c) => c.name === "record log:unit:js")?.ok,
    ).toBe(false);

    // Swapped log body with manifest.logs + bundleDigest rebuilt to match the swap
    const swapped = buildBundle(r, "# report", { "unit:js": "forged log\n" });
    const swappedRes = verifyBundle(swapped);
    expect(swappedRes.ok).toBe(false);
    expect(
      swappedRes.checks.find((c) => c.name === "record log:unit:js")?.ok,
    ).toBe(false);
  });
});

import { generateKeyPair, signDigest } from "./signing.js";

describe("bundle signatures", () => {
  it("verifies a bundle that carries a valid signature", () => {
    const r = rec();
    const kp = generateKeyPair();
    const sig = signDigest(r.digest, kp.privateKeyPem);
    const bundle = buildBundle(r, "# report", { unit: "log" }, sig);
    const result = verifyBundle(bundle);
    expect(result.signed).toBe(true);
    expect(result.ok).toBe(true);
  });

  it("fails when the carried signature is tampered", () => {
    const r = rec();
    const kp = generateKeyPair();
    const sig = signDigest(r.digest, kp.privateKeyPem);
    const bundle = buildBundle(r, "# report", {}, sig);
    bundle.signature = {
      ...sig,
      signature: Buffer.from("x").toString("base64"),
    };
    expect(verifyBundle(bundle).ok).toBe(false);
  });

  it("stays unsigned when no signature is provided", () => {
    const bundle = buildBundle(rec(), "# report", {});
    expect(verifyBundle(bundle).signed).toBe(false);
  });

  it("fails when sigPath is passed on an unsigned bundle", () => {
    const bundle = buildBundle(rec(), "# report", {});
    const res = verifyBundle(bundle, { sigPath: "x.sig" });
    expect(res.ok).toBe(false);
    expect(res.signed).toBe(false);
    expect(res.checks.find((c) => c.name === "signature")?.ok).toBe(false);
  });

  it("rejects malformed check entries in bundle.record without coercing check.id", () => {
    const r = rec();
    const badRecord = {
      ...r,
      checks: [
        {
          id: { toString: () => "unit" },
          status: "passed",
          durationMs: 1,
          summary: "ok",
          logDigest: sha256("log"),
        },
      ],
    };
    const bundle = buildBundle(
      badRecord as unknown as ReturnType<typeof rec>,
      "# report",
      { unit: "log" },
    );
    const res = verifyBundle(bundle);
    expect(res.ok).toBe(false);
    expect(res.checks.some((c) => c.name.startsWith("record log:"))).toBe(
      false,
    );
  });

  it("fails cleanly on malformed bundles without throwing TypeError", () => {
    for (const bad of [
      null,
      {},
      { schema: "veriskit/bundle@1" },
      { schema: "veriskit/bundle@1", record: null, manifest: null, logs: null },
      {
        schema: "veriskit/bundle@1",
        record: rec(),
        report: 123,
        logs: "not-object",
        manifest: { record: "x", report: "y", logs: [] },
      },
    ]) {
      const res = verifyBundle(
        bad as unknown as ReturnType<typeof buildBundle>,
      );
      expect(res.ok).toBe(false);
      expect(res.kind).toBe("bundle");
    }
  });
});
