import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import type { Check, CheckResult } from "../core/model.js";
import {
  makeExecRunner,
  type RunContext,
  type Runner,
  runViaExec,
} from "./base.js";

export const goTestRunner = makeExecRunner("go", {
  runner: "go-test",
  capId: "unit",
  tool: "go",
  args: ["test", "./..."],
  title: "Unit tests (Go)",
  pass: "go test passed",
  fail: "go test failed",
  timeoutMs: 10 * 60_000,
});

const baseGoBuildRunner = makeExecRunner("go", {
  runner: "go-build",
  capId: "types",
  tool: "go",
  args: ["build", "./..."],
  title: "Compile (go build)",
  pass: "compiles",
  fail: "compile errors",
  timeoutMs: 5 * 60_000,
});

export const goBuildRunner: Runner = {
  id: baseGoBuildRunner.id,
  toCheck: baseGoBuildRunner.toCheck,
  async run(check: Check, ctx: RunContext): Promise<CheckResult> {
    const outDir = await mkdtemp(join(tmpdir(), "veris-go-build-"));
    try {
      const hasOutFlag =
        check.args.includes("-o") ||
        check.args.some((a) => a.startsWith("-o="));
      const args =
        check.args[0] === "build" && !hasOutFlag
          ? ["build", "-o", `${outDir}${sep}`, ...check.args.slice(1)]
          : check.args;
      return await runViaExec({ ...check, args }, ctx, {
        pass: "compiles",
        fail: "compile errors",
        timeoutMs: 5 * 60_000,
      });
    } finally {
      await rm(outDir, { recursive: true, force: true });
    }
  },
};

export const golangciLintRunner = makeExecRunner("go", {
  runner: "golangci-lint",
  capId: "lint",
  tool: "golangci-lint",
  args: ["run"],
  title: "Lint (golangci-lint)",
  pass: "no lint errors",
  fail: "lint errors",
  timeoutMs: 5 * 60_000,
});

export const goVetRunner = makeExecRunner("go", {
  runner: "go-vet",
  capId: "lint",
  tool: "go",
  args: ["vet", "./..."],
  title: "Lint (go vet)",
  pass: "no vet issues",
  fail: "vet issues",
  timeoutMs: 5 * 60_000,
});
