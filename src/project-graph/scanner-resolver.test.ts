import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { extractSpecifiers, scannerImports } from "./scanner-resolver.js";

const fx = fileURLToPath(
  new URL("../../test/fixtures/graph-basic", import.meta.url),
);

const tmpDirs: string[] = [];
afterEach(() => {
  while (tmpDirs.length) {
    const d = tmpDirs.pop();
    if (d) rmSync(d, { recursive: true, force: true });
  }
});

describe("scanner-resolver", () => {
  it("extracts import/require/dynamic specifiers", () => {
    const specs = extractSpecifiers(
      `import x from "./a.js";\nconst y = require("./b");\nawait import("./c.js");\nexport { z } from "./d.js";`,
    );
    expect(specs).toEqual(["./a.js", "./b", "./c.js", "./d.js"]);
  });

  it("resolves a relative .js import to its .ts sibling", () => {
    // b.ts imports "./a.js" which is really a.ts
    expect(scannerImports(fx, "b.ts")).toEqual(["a.ts"]);
  });

  it("ignores bare (node_modules) specifiers", () => {
    // a.test.ts imports "vitest" (bare) + "./a.js" (relative) → only a.ts resolves
    expect(scannerImports(fx, "a.test.ts")).toEqual(["a.ts"]);
  });

  it("ignores relative imports escaping root, symlinks escaping root, and node_modules paths", () => {
    const base = mkdtempSync(join(tmpdir(), "veris-scanner-"));
    tmpDirs.push(base);
    const repo = join(base, "repo");
    const outside = join(base, "outside");
    mkdirSync(join(repo, "src", "node_modules_compat"), { recursive: true });
    mkdirSync(join(repo, "node_modules", "pkg"), { recursive: true });
    mkdirSync(outside, { recursive: true });

    writeFileSync(join(outside, "secret.js"), "export const s = 1;\n");
    writeFileSync(
      join(repo, "node_modules", "pkg", "index.js"),
      "export {};\n",
    );
    writeFileSync(
      join(repo, "src", "node_modules_compat", "ok.ts"),
      "export const ok = 1;\n",
    );
    symlinkSync(join(outside, "secret.js"), join(repo, "src", "leak.js"));
    writeFileSync(
      join(repo, "src", "entry.ts"),
      [
        'import { s } from "../../outside/secret.js";',
        'import { s as l } from "./leak.js";',
        'import {} from "../node_modules/pkg/index.js";',
        'import { ok } from "./node_modules_compat/ok.js";',
      ].join("\n"),
    );

    expect(scannerImports(repo, "src/entry.ts")).toEqual([
      "src/node_modules_compat/ok.ts",
    ]);
  });
});
