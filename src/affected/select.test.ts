import { describe, expect, it } from "vitest";
import type { ProjectGraph } from "../project-graph/model.js";
import { selectAffectedTests } from "./select.js";

const graph = {
  root: "/x",
  resolver: "typescript",
  sourceFiles: ["a.ts", "u.ts"],
  testFiles: ["a.test.ts"],
  nodes: {
    "a.ts": {
      file: "a.ts",
      kind: "source",
      imports: [],
      importedBy: ["a.test.ts"],
    },
    "u.ts": { file: "u.ts", kind: "source", imports: [], importedBy: [] },
    "a.test.ts": {
      file: "a.test.ts",
      kind: "test",
      imports: ["a.ts"],
      importedBy: [],
    },
  },
} as unknown as ProjectGraph;

const unsafeGraph = {
  root: "/x",
  resolver: "typescript",
  sourceFiles: ["b.ts"],
  testFiles: ["-danger.test.ts"],
  nodes: {
    "b.ts": {
      file: "b.ts",
      kind: "source",
      imports: [],
      importedBy: ["-danger.test.ts"],
    },
    "-danger.test.ts": {
      file: "-danger.test.ts",
      kind: "test",
      imports: ["b.ts"],
      importedBy: [],
    },
  },
} as unknown as ProjectGraph;

describe("selectAffectedTests", () => {
  it("narrows to the test files reaching a changed source file", () => {
    const s = selectAffectedTests(graph, ["a.ts"]);
    expect(s.mode).toBe("graph");
    expect(s.testFiles).toEqual(["a.test.ts"]);
  });
  it("falls back to full on a config/global change", () => {
    expect(selectAffectedTests(graph, ["package.json"]).mode).toBe("full");
    expect(selectAffectedTests(graph, ["tsconfig.json"]).mode).toBe("full");
  });
  it("falls back to full on an unresolved changed file", () => {
    expect(selectAffectedTests(graph, ["not-in-graph.ts"]).mode).toBe("full");
  });
  it("falls back to full when the change has no reaching tests (untested)", () => {
    const s = selectAffectedTests(graph, ["u.ts"]);
    expect(s.mode).toBe("full");
    expect(s.reason).toContain("no tests");
  });
  it("falls back to full when a reaching test path starts with '-' (argv flag smuggling)", () => {
    const s = selectAffectedTests(unsafeGraph, ["b.ts"]);
    expect(s.mode).toBe("full");
    expect(s.testFiles).toEqual([]);
    expect(s.reason).toContain("unsafe");
  });
  it("falls back to full on a scanner-resolved graph, even when a test reaches the change", () => {
    const scannerGraph = {
      ...graph,
      resolver: "scanner",
    } as unknown as ProjectGraph;
    const s = selectAffectedTests(scannerGraph, ["a.ts"]);
    expect(s.mode).toBe("full");
    expect(s.testFiles).toEqual([]);
    expect(s.reason).toContain("scanner");
  });
  it("ignores DOC_RE-matching files alongside changed code files instead of falling back to full", () => {
    const s = selectAffectedTests(graph, [
      "a.ts",
      "README.md",
      "docs/logo.png",
    ]);
    expect(s.mode).toBe("graph");
    expect(s.testFiles).toEqual(["a.test.ts"]);
  });
  it("follows multi-hop transitive dependents (a.ts -> b.ts -> b.test.ts)", () => {
    const multiHop = {
      root: "/x",
      resolver: "typescript",
      sourceFiles: ["a.ts", "b.ts"],
      testFiles: ["b.test.ts", "other.test.ts"],
      nodes: {
        "a.ts": {
          file: "a.ts",
          kind: "source",
          imports: [],
          importedBy: ["b.ts"],
        },
        "b.ts": {
          file: "b.ts",
          kind: "source",
          imports: ["a.ts"],
          importedBy: ["b.test.ts"],
        },
        "b.test.ts": {
          file: "b.test.ts",
          kind: "test",
          imports: ["b.ts"],
          importedBy: [],
        },
        "other.test.ts": {
          file: "other.test.ts",
          kind: "test",
          imports: [],
          importedBy: [],
        },
      },
    } as unknown as ProjectGraph;
    const s = selectAffectedTests(multiHop, ["a.ts"]);
    expect(s.mode).toBe("graph");
    expect(s.testFiles).toEqual(["b.test.ts"]);
  });
  it("selects a test file when edited directly", () => {
    const s = selectAffectedTests(graph, ["a.test.ts"]);
    expect(s.mode).toBe("graph");
    expect(s.testFiles).toEqual(["a.test.ts"]);
  });
  it("falls back to full on *.config.* and *.setup.* GLOBAL_RE changes", () => {
    expect(selectAffectedTests(graph, ["vitest.config.ts"]).mode).toBe("full");
    expect(selectAffectedTests(graph, ["jest.setup.ts"]).mode).toBe("full");
  });
  it("handles paths containing spaces and non-ASCII characters", () => {
    const src = "src/my utils/café.ts";
    const test = "src/my utils/café.test.ts";
    const specialGraph = {
      root: "/x",
      resolver: "typescript",
      sourceFiles: [src],
      testFiles: [test],
      nodes: {
        [src]: {
          file: src,
          kind: "source",
          imports: [],
          importedBy: [test],
        },
        [test]: {
          file: test,
          kind: "test",
          imports: [src],
          importedBy: [],
        },
      },
    } as unknown as ProjectGraph;
    const s = selectAffectedTests(specialGraph, [src]);
    expect(s.mode).toBe("graph");
    expect(s.testFiles).toEqual([test]);
  });
});
