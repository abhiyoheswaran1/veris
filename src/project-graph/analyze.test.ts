import { describe, expect, it } from "vitest";
import { analyze, transitiveDependents } from "./analyze.js";
import type { ProjectGraph } from "./model.js";

// a.ts <- b.ts <- b.test.ts ; c.ts has no test
const graph: ProjectGraph = {
  root: "/x",
  resolver: "scanner",
  sourceFiles: ["a.ts", "b.ts", "c.ts"],
  testFiles: ["b.test.ts"],
  nodes: {
    "a.ts": { file: "a.ts", kind: "source", imports: [], importedBy: ["b.ts"] },
    "b.ts": {
      file: "b.ts",
      kind: "source",
      imports: ["a.ts"],
      importedBy: ["b.test.ts"],
    },
    "c.ts": { file: "c.ts", kind: "source", imports: [], importedBy: [] },
    "b.test.ts": {
      file: "b.test.ts",
      kind: "test",
      imports: ["b.ts"],
      importedBy: [],
    },
  },
};

describe("analyze", () => {
  it("transitiveDependents walks reverse edges", () => {
    expect([...transitiveDependents(graph, "a.ts")].sort()).toEqual([
      "b.test.ts",
      "b.ts",
    ]);
  });
  it("marks source files no test reaches as untested (c.ts) and not a.ts/b.ts", () => {
    const { untested } = analyze(graph);
    expect(untested).toContain("c.ts");
    expect(untested).not.toContain("a.ts");
    expect(untested).not.toContain("b.ts");
  });
  it("blast radius counts transitive dependents", () => {
    const { blastRadius } = analyze(graph);
    expect(blastRadius["a.ts"]).toBe(2); // b.ts + b.test.ts
    expect(blastRadius["c.ts"]).toBe(0);
  });
  it("risky = high blast radius AND (untested OR changed)", () => {
    const { risky } = analyze(graph, ["a.ts"]);
    expect(risky).toContain("a.ts"); // changed + has dependents
  });
  it("excludes the starting file in a 2-node cycle", () => {
    const cycle2: ProjectGraph = {
      root: "/x",
      resolver: "scanner",
      sourceFiles: ["a.ts", "b.ts"],
      testFiles: [],
      nodes: {
        "a.ts": {
          file: "a.ts",
          kind: "source",
          imports: ["b.ts"],
          importedBy: ["b.ts"],
        },
        "b.ts": {
          file: "b.ts",
          kind: "source",
          imports: ["a.ts"],
          importedBy: ["a.ts"],
        },
      },
    };
    const deps = transitiveDependents(cycle2, "a.ts");
    expect(deps.has("a.ts")).toBe(false);
    expect([...deps]).toEqual(["b.ts"]);
    expect(analyze(cycle2).blastRadius["a.ts"]).toBe(1);
    expect(analyze(cycle2).blastRadius["b.ts"]).toBe(1);
  });
  it("excludes the starting file in a 3-node cycle", () => {
    const cycle3: ProjectGraph = {
      root: "/x",
      resolver: "scanner",
      sourceFiles: ["a.ts", "b.ts", "c.ts"],
      testFiles: [],
      nodes: {
        "a.ts": {
          file: "a.ts",
          kind: "source",
          imports: ["b.ts"],
          importedBy: ["c.ts"],
        },
        "b.ts": {
          file: "b.ts",
          kind: "source",
          imports: ["c.ts"],
          importedBy: ["a.ts"],
        },
        "c.ts": {
          file: "c.ts",
          kind: "source",
          imports: ["a.ts"],
          importedBy: ["b.ts"],
        },
      },
    };
    const deps = transitiveDependents(cycle3, "a.ts");
    expect(deps.has("a.ts")).toBe(false);
    expect([...deps].sort()).toEqual(["b.ts", "c.ts"]);
    expect(analyze(cycle3).blastRadius["a.ts"]).toBe(2);
  });
});
