import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type * as ts from "typescript";
import { afterEach, describe, expect, it } from "vitest";
import {
  hasClassicApi,
  loadTypeScript,
  selectResolver,
  tsImports,
} from "./ts-resolver.js";

const tmpDirs: string[] = [];
afterEach(() => {
  while (tmpDirs.length) {
    const d = tmpDirs.pop();
    if (d) rmSync(d, { recursive: true, force: true });
  }
});

describe("ts-resolver", () => {
  it("loads the project's own typescript from the repo root", () => {
    const ts = loadTypeScript(process.cwd());
    expect(ts).not.toBeNull();
    expect(typeof ts?.preProcessFile).toBe("function");
  });

  it("loads typescript and selects typescript resolver for relative root", () => {
    const ts = loadTypeScript(".");
    expect(ts).not.toBeNull();
    const choice = selectResolver(".");
    expect(choice.resolver).toBe("typescript");
    const imps = choice.importsOf("src/project-graph/graph.ts");
    expect(imps.some((i) => i.startsWith("src/project-graph/"))).toBe(true);
  });

  it("selects the typescript resolver for a repo that has TS + tsconfig", () => {
    const choice = selectResolver(process.cwd());
    expect(choice.resolver).toBe("typescript");
    // resolve this very file's imports — should include a real intra-repo path
    const imps = choice.importsOf("src/project-graph/graph.ts");
    expect(imps.some((i) => i.startsWith("src/project-graph/"))).toBe(true);
  });

  it("falls back to the scanner when a dir has no tsconfig", () => {
    const choice = selectResolver("/nonexistent-veris-root");
    expect(choice.resolver).toBe("scanner");
  });

  it("hasClassicApi returns false for a TS 7.x-style native stub", () => {
    expect(hasClassicApi({ version: "7.0.0", versionMajorMinor: "7.0" })).toBe(
      false,
    );
  });

  it("hasClassicApi returns false for null", () => {
    expect(hasClassicApi(null)).toBe(false);
  });

  it("hasClassicApi returns true for the real (classic-API) typescript module", () => {
    const ts = loadTypeScript(process.cwd());
    expect(hasClassicApi(ts)).toBe(true);
  });

  it("tsImports returns [] instead of throwing when preProcessFile fails on a single file", () => {
    const fakeTs = {
      preProcessFile: () => {
        throw new Error("boom: simulated per-file TS failure");
      },
    } as unknown as typeof ts;
    expect(() =>
      tsImports(fakeTs, process.cwd(), {}, "src/project-graph/graph.ts"),
    ).not.toThrow();
    expect(
      tsImports(fakeTs, process.cwd(), {}, "src/project-graph/graph.ts"),
    ).toEqual([]);
  });

  it("tsImports resolves intra-root paths with trailing slash and excludes sibling/external paths", () => {
    const root = process.cwd();
    const fakeTs = {
      preProcessFile: () => ({
        importedFiles: [
          { fileName: "./inside" },
          { fileName: "../sibling" },
          { fileName: "pkg" },
        ],
      }),
      resolveModuleName: (spec: string) => {
        if (spec === "./inside") {
          return {
            resolvedModule: {
              resolvedFileName: `${root}/src/project-graph/model.ts`,
            },
          };
        }
        if (spec === "../sibling") {
          return {
            resolvedModule: {
              resolvedFileName: `${root}-sibling/leak.ts`,
            },
          };
        }
        return {
          resolvedModule: {
            resolvedFileName: `${root}/node_modules/pkg/index.d.ts`,
          },
        };
      },
      sys: {},
    } as unknown as typeof ts;

    expect(
      tsImports(fakeTs, `${root}/`, {}, "src/project-graph/graph.ts"),
    ).toEqual(["src/project-graph/model.ts"]);
  });

  it("resolves workspace symlinks when root is itself a symlink", () => {
    const base = mkdtempSync(join(tmpdir(), "veris-ts-symlink-"));
    tmpDirs.push(base);
    const realRepo = join(base, "real-repo");
    const linkRepo = join(base, "link-repo");
    mkdirSync(join(realRepo, "packages", "a", "src"), { recursive: true });
    mkdirSync(join(realRepo, "packages", "b", "src"), { recursive: true });
    mkdirSync(join(realRepo, "node_modules", "@ws"), { recursive: true });
    symlinkSync(
      join(process.cwd(), "node_modules", "typescript"),
      join(realRepo, "node_modules", "typescript"),
    );
    symlinkSync(
      join(realRepo, "packages", "b"),
      join(realRepo, "node_modules", "@ws", "b"),
    );
    symlinkSync(realRepo, linkRepo);

    writeFileSync(
      join(realRepo, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          module: "NodeNext",
          moduleResolution: "NodeNext",
        },
      }),
    );
    writeFileSync(
      join(realRepo, "packages", "b", "package.json"),
      JSON.stringify({ name: "@ws/b", types: "./src/index.ts" }),
    );
    writeFileSync(
      join(realRepo, "packages", "b", "src", "index.ts"),
      "export const b = 1;\n",
    );
    writeFileSync(
      join(realRepo, "packages", "a", "src", "index.ts"),
      'import { b } from "@ws/b";\nexport const a = b;\n',
    );

    const choice = selectResolver(linkRepo);
    expect(choice.resolver).toBe("typescript");
    expect(choice.importsOf("packages/a/src/index.ts")).toEqual([
      "packages/b/src/index.ts",
    ]);
  });

  it("rejects symlinks escaping root even with preserveSymlinks: true", () => {
    const tsmod = loadTypeScript(process.cwd());
    expect(tsmod).not.toBeNull();
    const base = mkdtempSync(join(tmpdir(), "veris-ts-preserve-"));
    tmpDirs.push(base);
    const repo = join(base, "repo");
    const outside = join(base, "outside");
    mkdirSync(join(repo, "src"), { recursive: true });
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(outside, "secret.ts"), "export const secret = 1;\n");
    symlinkSync(join(outside, "secret.ts"), join(repo, "src", "escape.ts"));
    writeFileSync(
      join(repo, "src", "entry.ts"),
      'import { secret } from "./escape.js";\nexport const x = secret;\n',
    );

    expect(
      tsImports(
        tsmod as typeof ts,
        repo,
        {
          preserveSymlinks: true,
          module: tsmod?.ModuleKind.NodeNext,
          moduleResolution: tsmod?.ModuleResolutionKind.NodeNext,
        },
        "src/entry.ts",
      ),
    ).toEqual([]);
  });

  it("keeps node_modules_compat paths and repos under node_modules_compat ancestors while excluding real node_modules segments", () => {
    const tsmod = loadTypeScript(process.cwd());
    expect(tsmod).not.toBeNull();
    const base = mkdtempSync(join(tmpdir(), "veris-ts-nm-compat-"));
    tmpDirs.push(base);
    const repo = join(base, "node_modules_compat", "repo");
    mkdirSync(join(repo, "src", "node_modules_compat"), { recursive: true });
    mkdirSync(join(repo, "node_modules", "realpkg"), { recursive: true });
    writeFileSync(
      join(repo, "src", "node_modules_compat", "helper.ts"),
      "export const h = 1;\n",
    );
    writeFileSync(
      join(repo, "node_modules", "realpkg", "index.d.ts"),
      "export declare const r: number;\n",
    );
    writeFileSync(
      join(repo, "src", "entry.ts"),
      [
        'import { h } from "./node_modules_compat/helper.js";',
        'import { r } from "realpkg";',
        "export const total = h + r;",
      ].join("\n"),
    );

    expect(
      tsImports(
        tsmod as typeof ts,
        repo,
        {
          module: tsmod?.ModuleKind.NodeNext,
          moduleResolution: tsmod?.ModuleResolutionKind.NodeNext,
        },
        "src/entry.ts",
      ),
    ).toEqual(["src/node_modules_compat/helper.ts"]);
  });

  it("discovers per-package tsconfig paths with a root solution tsconfig", () => {
    const base = mkdtempSync(join(tmpdir(), "veris-ts-solution-"));
    tmpDirs.push(base);
    mkdirSync(join(base, "packages", "a", "src"), { recursive: true });
    mkdirSync(join(base, "node_modules"), { recursive: true });
    symlinkSync(
      join(process.cwd(), "node_modules", "typescript"),
      join(base, "node_modules", "typescript"),
    );
    writeFileSync(
      join(base, "tsconfig.json"),
      JSON.stringify({
        files: [],
        references: [{ path: "./packages/a" }],
      }),
    );
    writeFileSync(
      join(base, "packages", "a", "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          baseUrl: ".",
          paths: { "@a/*": ["./src/*"] },
        },
      }),
    );
    writeFileSync(
      join(base, "packages", "a", "src", "util.ts"),
      "export const u = 1;\n",
    );
    writeFileSync(
      join(base, "packages", "a", "src", "index.ts"),
      'import { u } from "@a/util";\nexport const v = u;\n',
    );

    const choice = selectResolver(base);
    expect(choice.resolver).toBe("typescript");
    expect(choice.importsOf("packages/a/src/index.ts")).toEqual([
      "packages/a/src/util.ts",
    ]);
  });

  it("uses typescript resolver when root has no tsconfig.json but a subpackage does", () => {
    const base = mkdtempSync(join(tmpdir(), "veris-ts-subpkg-"));
    tmpDirs.push(base);
    mkdirSync(join(base, "packages", "a", "src"), { recursive: true });
    mkdirSync(join(base, "node_modules"), { recursive: true });
    symlinkSync(
      join(process.cwd(), "node_modules", "typescript"),
      join(base, "node_modules", "typescript"),
    );
    writeFileSync(
      join(base, "packages", "a", "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          baseUrl: ".",
          paths: { "@a/*": ["./src/*"] },
        },
      }),
    );
    writeFileSync(
      join(base, "packages", "a", "src", "util.ts"),
      "export const u = 1;\n",
    );
    writeFileSync(
      join(base, "packages", "a", "src", "index.ts"),
      'import { u } from "@a/util";\nexport const v = u;\n',
    );

    const choice = selectResolver(base);
    expect(choice.resolver).toBe("typescript");
    expect(choice.importsOf("packages/a/src/index.ts")).toEqual([
      "packages/a/src/util.ts",
    ]);
  });
});
