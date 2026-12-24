import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Capability, Project } from "../core/model.js";
import { jestRunner } from "./jest.js";

const project = { root: "/tmp/x", packageManager: "npm" } as Project;
const cap: Capability = {
  id: "unit",
  language: "js",
  available: true,
  runner: "jest",
};

describe("jestRunner", () => {
  it("omits --runTestsByPath when targetFiles is omitted or empty", () => {
    const checkDefault = jestRunner.toCheck(project, cap);
    expect(checkDefault.id).toBe("unit");
    expect(checkDefault.key).toBe("unit:js");
    expect(checkDefault.cmd).toContain(join("node_modules", ".bin", "jest"));
    expect(checkDefault.args).toEqual(["--ci"]);

    const checkEmpty = jestRunner.toCheck(project, cap, { targetFiles: [] });
    expect(checkEmpty.args).toEqual(["--ci"]);
  });

  it("passes --runTestsByPath -- before targetFiles so regex metacharacters in paths match exact files", () => {
    const check = jestRunner.toCheck(project, cap, {
      targetFiles: ["app/(auth)/[id]/page.test.tsx"],
    });
    expect(check.args).toEqual([
      "--ci",
      "--runTestsByPath",
      "--",
      "app/(auth)/[id]/page.test.tsx",
    ]);
  });
});
