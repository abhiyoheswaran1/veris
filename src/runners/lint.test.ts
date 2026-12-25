import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Capability, Check, Project } from "../core/model.js";
import { computeVerdict, verdictExitCode } from "../core/verdict.js";
import { biomeRunner } from "./biome.js";
import { eslintRunner } from "./eslint.js";
import { runners } from "./index.js";

const project = { root: "/tmp/x" } as Project;

function withTempDir<T>(prefix: string, fn: (dir: string) => Promise<T>) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  return fn(dir).finally(() => rmSync(dir, { recursive: true, force: true }));
}

function makeLintCheck(
  runner: "eslint" | "biome",
  cmd: string,
  args: string[],
): Check {
  return {
    id: "lint",
    language: "js",
    key: "lint:js",
    title: "Lint",
    runner,
    cmd,
    args,
  };
}

describe("lint runners", () => {
  it("biome builds a check under the lint capability", () => {
    const c = biomeRunner.toCheck(project, {
      id: "lint",
      language: "js",
      available: true,
      runner: "biome",
    });
    expect(c.id).toBe("lint");
    expect(c.key).toBe("lint:js");
    expect(c.args.join(" ")).toContain("check");
  });
  it("eslint builds a check under the lint capability", () => {
    const c = eslintRunner.toCheck(project, {
      id: "lint",
      language: "js",
      available: true,
      runner: "eslint",
    });
    expect(c.id).toBe("lint");
    expect(c.key).toBe("lint:js");
  });

  for (const [name, runner] of [
    ["eslint", eslintRunner],
    ["biome", biomeRunner],
  ] as const) {
    it(`${name} returns passed with a readable logRef on exit code 0`, async () => {
      await withTempDir(`veris-${name}-pass-`, async (dir) => {
        const result = await runner.run(
          makeLintCheck(name, process.execPath, [
            "-e",
            `console.log('${name} clean')`,
          ]),
          { root: dir, runDir: dir },
        );
        expect(result.status).toBe("passed");
        expect(result.summary).toBe("no lint errors");
        expect(result.outputTail).toBeUndefined();
        expect(result.logRef).toBeTruthy();
        expect(readFileSync(result.logRef as string, "utf8")).toContain(
          `${name} clean`,
        );
      });
    }, 20000);

    it(`${name} returns failed with summary and outputTail on non-zero exit code`, async () => {
      await withTempDir(`veris-${name}-fail-`, async (dir) => {
        const result = await runner.run(
          makeLintCheck(name, process.execPath, [
            "-e",
            `console.error('${name}: unused variable foo'); process.exit(1);`,
          ]),
          { root: dir, runDir: dir },
        );
        expect(result.status).toBe("failed");
        expect(result.summary).toBe("lint errors found");
        expect(result.outputTail).toContain("unused variable foo");
        expect(result.logRef).toBeTruthy();
        expect(readFileSync(result.logRef as string, "utf8")).toContain(
          "unused variable foo",
        );
      });
    }, 20000);

    it(`${name} returns skipped and yields a partial verdict when binary is missing`, async () => {
      await withTempDir(`veris-${name}-missing-`, async (dir) => {
        const prevPath = process.env.PATH;
        process.env.PATH = "";
        let check: Check;
        try {
          check = runner.toCheck({ root: dir } as Project, {
            id: "lint",
            language: "js",
            available: true,
            runner: name,
          });
        } finally {
          process.env.PATH = prevPath;
        }

        const result = await runner.run(check, { root: dir, runDir: dir });
        expect(result.status).toBe("skipped");
        expect(result.summary).toMatch(/not found/i);
        expect(result.summary).toContain(name);

        const caps: Capability[] = [
          { id: "lint", language: "js", available: true, runner: name },
        ];
        const verdict = computeVerdict([result], caps);
        expect(verdict.state).toBe("partial");
        expect(verdict.skipped).toContain("lint:js");
        expect(verdictExitCode(verdict, { partialOk: true })).toBe(0);
      });
    });
  }

  it("registry exposes all seventeen runners", () => {
    expect(Object.keys(runners).sort()).toEqual(
      [
        "biome",
        "eslint",
        "flake8",
        "go-build",
        "go-test",
        "golangci-lint",
        "go-vet",
        "jest",
        "mypy",
        "node-test",
        "playwright",
        "pylint",
        "pytest",
        "pyright",
        "ruff",
        "tsc",
        "vitest",
      ].sort(),
    );
  });
});
