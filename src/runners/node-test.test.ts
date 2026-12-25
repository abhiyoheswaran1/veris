import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { Capability, Project } from "../core/model.js";
import * as execMod from "../util/exec.js";
import { nodeTestRunner, parseNodeTestCounts } from "./node-test.js";

vi.mock("../util/exec.js", { spy: true });

const project = { root: "/tmp/x", packageManager: "npm" } as Project;
const cap: Capability = {
  id: "unit",
  language: "js",
  available: true,
  runner: "node-test",
};

function freshDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

describe("parseNodeTestCounts", () => {
  it("parses spec format summary lines including ANSI escape codes", () => {
    const output = [
      "\u001b[34mℹ tests 3\u001b[39m",
      "\u001b[32mℹ pass 2\u001b[39m",
      "\u001b[31mℹ fail 1\u001b[39m",
    ].join("\n");
    expect(parseNodeTestCounts(output)).toEqual({
      passed: 2,
      failed: 1,
      total: 3,
    });
  });

  it("parses TAP format summary lines", () => {
    const output = [
      "TAP version 13",
      "1..0",
      "# tests 0",
      "# pass 0",
      "# fail 0",
    ].join("\n");
    expect(parseNodeTestCounts(output)).toEqual({
      passed: 0,
      failed: 0,
      total: 0,
    });
  });

  it("uses the last summary block when earlier lines match", () => {
    const output = [
      "# tests 5",
      "# pass 5",
      "# fail 0",
      "ℹ tests 0",
      "ℹ pass 0",
      "ℹ fail 0",
    ].join("\n");
    expect(parseNodeTestCounts(output)).toEqual({
      passed: 0,
      failed: 0,
      total: 0,
    });
  });

  it("returns null when summary lines are missing or incomplete", () => {
    expect(parseNodeTestCounts("no summary here")).toBeNull();
    expect(parseNodeTestCounts("# tests 1\n# pass 1")).toBeNull();
  });
});

describe("nodeTestRunner", () => {
  it("builds a check invoking node --test", () => {
    const check = nodeTestRunner.toCheck(project, cap);
    expect(check.id).toBe("unit");
    expect(check.key).toBe("unit:js");
    expect(check.runner).toBe("node-test");
    expect(check.cmd).toBe(process.execPath);
    expect(check.args).toEqual(["--test"]);
  });

  it("fails with 'no tests found' when node --test discovers zero tests in an empty directory", async () => {
    const dir = freshDir("veris-node-empty-");
    try {
      const result = await nodeTestRunner.run(
        nodeTestRunner.toCheck(project, cap),
        { root: dir, runDir: dir },
      );
      expect(result.status).toBe("failed");
      expect(result.summary).toBe("no tests found");
      expect(result.counts).toEqual({ passed: 0, failed: 0, total: 0 });
      expect(result.logRef).toBeTruthy();
      expect(() => readFileSync(result.logRef as string, "utf8")).not.toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 20000);

  it("fails on spec-formatted zero-test output even with exit code 0", async () => {
    const dir = freshDir("veris-node-spec-zero-");
    try {
      const result = await nodeTestRunner.run(
        {
          id: "unit",
          language: "js",
          key: "unit:js",
          title: "Unit tests",
          runner: "node-test",
          cmd: process.execPath,
          args: ["-e", "console.log('ℹ tests 0\\nℹ pass 0\\nℹ fail 0')"],
        },
        { root: dir, runDir: dir },
      );
      expect(result.status).toBe("failed");
      expect(result.summary).toBe("no tests found");
      expect(result.counts).toEqual({ passed: 0, failed: 0, total: 0 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 20000);

  it("passes and populates counts for passing tests", async () => {
    const dir = freshDir("veris-node-pass-");
    try {
      writeFileSync(
        join(dir, "sample.test.mjs"),
        [
          'import test from "node:test";',
          'import assert from "node:assert";',
          'test("one", () => assert.equal(1, 1));',
          'test("two", () => assert.equal(2, 2));',
        ].join("\n"),
      );
      const result = await nodeTestRunner.run(
        nodeTestRunner.toCheck(project, cap),
        { root: dir, runDir: dir },
      );
      expect(result.status).toBe("passed");
      expect(result.counts).toEqual({ passed: 2, failed: 0, total: 2 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 20000);

  it("fails with counts and outputTail for failing tests", async () => {
    const dir = freshDir("veris-node-fail-");
    try {
      writeFileSync(
        join(dir, "broken.test.mjs"),
        [
          'import test from "node:test";',
          'import assert from "node:assert";',
          'test("bad", () => assert.equal(1, 2));',
        ].join("\n"),
      );
      const result = await nodeTestRunner.run(
        nodeTestRunner.toCheck(project, cap),
        { root: dir, runDir: dir },
      );
      expect(result.status).toBe("failed");
      expect(result.counts).toEqual({ passed: 0, failed: 1, total: 1 });
      expect(result.outputTail).toBeTruthy();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 20000);

  it("returns unknown on unparseable exit-0 output", async () => {
    const dir = freshDir("veris-node-unknown-");
    try {
      const result = await nodeTestRunner.run(
        {
          id: "unit",
          language: "js",
          key: "unit:js",
          title: "Unit tests",
          runner: "node-test",
          cmd: process.execPath,
          args: ["-e", "console.log('unexpected output')"],
        },
        { root: dir, runDir: dir },
      );
      expect(result.status).toBe("unknown");
      expect(result.counts).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 20000);

  it("reports timed-out runs as failed with summary 'timed out'", async () => {
    const dir = freshDir("veris-node-timeout-");
    try {
      vi.mocked(execMod.exec).mockResolvedValueOnce({
        code: 1,
        stdout: "",
        stderr: "",
        durationMs: 150,
        timedOut: true,
      });
      const result = await nodeTestRunner.run(
        nodeTestRunner.toCheck(project, cap),
        { root: dir, runDir: dir },
      );
      expect(result.status).toBe("failed");
      expect(result.summary).toBe("timed out");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
