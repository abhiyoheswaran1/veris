import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { runners } from "../runners/index.js";
import { detectProject } from "./detect.js";

const tempDirs: string[] = [];
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

const fx = (name: string) =>
  fileURLToPath(new URL(`../../test/fixtures/${name}`, import.meta.url));

const cap = (p: Awaited<ReturnType<typeof detectProject>>, id: string) =>
  // biome-ignore lint/style/noNonNullAssertion: test helper, fixtures guarantee the capability exists
  p.capabilities.find((c) => c.id === id)!;

describe("detectProject", () => {
  it("detects vitest, tsc, and biome in a TS project", async () => {
    const p = await detectProject(fx("vitest-ts"));
    expect(cap(p, "unit")).toMatchObject({ available: true, runner: "vitest" });
    expect(cap(p, "types")).toMatchObject({ available: true, runner: "tsc" });
    expect(cap(p, "lint")).toMatchObject({ available: true, runner: "biome" });
  });

  it("marks capabilities unavailable with a reason in a bare JS project", async () => {
    const p = await detectProject(fx("bare-js"));
    expect(cap(p, "unit").available).toBe(false);
    expect(cap(p, "unit").reason).toBeTruthy();
    expect(cap(p, "types").available).toBe(false);
    expect(cap(p, "lint").available).toBe(false);
  });
});

describe("detectBrowser", () => {
  it("marks browser available with the playwright runner when a config exists", async () => {
    const dir = mkdtempSync(join(tmpdir(), "veris-pw-detect-"));
    writeFileSync(join(dir, "playwright.config.ts"), "export default {};\n");
    const project = await detectProject(dir);
    const browser = project.capabilities.find((c) => c.id === "browser");
    expect(browser?.available).toBe(true);
    expect(browser?.runner).toBe("playwright");
  });

  it("marks browser unavailable without playwright", async () => {
    const dir = mkdtempSync(join(tmpdir(), "veris-nopw-"));
    const project = await detectProject(dir);
    const browser = project.capabilities.find((c) => c.id === "browser");
    expect(browser?.available).toBe(false);
  });
});

describe("detectProject — polyglot", () => {
  it("adds go capabilities and language when go.mod is present", async () => {
    const root = mkdtempSync(join(tmpdir(), "veris-poly-"));
    writeFileSync(join(root, "package.json"), JSON.stringify({ name: "x" }));
    writeFileSync(join(root, "go.mod"), "module x\n\ngo 1.22\n");
    const project = await detectProject(root);
    expect(project.languages).toContain("go");
    expect(
      project.capabilities.some((c) => c.language === "go" && c.id === "unit"),
    ).toBe(true);
  });

  it("omits a disabled language entirely", async () => {
    const root = mkdtempSync(join(tmpdir(), "veris-poly2-"));
    writeFileSync(join(root, "package.json"), JSON.stringify({ name: "x" }));
    writeFileSync(join(root, "go.mod"), "module x\n\ngo 1.22\n");
    const project = await detectProject(root, { languages: { go: false } });
    expect(project.languages).not.toContain("go");
    expect(project.capabilities.some((c) => c.language === "go")).toBe(false);
  });

  it("leaves a pure-js repo's capabilities unchanged (js only)", async () => {
    const root = mkdtempSync(join(tmpdir(), "veris-js-"));
    writeFileSync(join(root, "package.json"), JSON.stringify({ name: "x" }));
    const project = await detectProject(root);
    expect(project.capabilities.every((c) => c.language === "js")).toBe(true);
    expect(project.languages).not.toContain("python");
    expect(project.languages).not.toContain("go");
  });
});

describe("detectProject — explicit null config", () => {
  it("treats an explicit null config as 'no config' without crashing", async () => {
    const root = mkdtempSync(join(tmpdir(), "veris-null-"));
    writeFileSync(join(root, "package.json"), JSON.stringify({ name: "x" }));
    const project = await detectProject(root, null);
    expect(project.capabilities.every((c) => c.language === "js")).toBe(true);
  });
});

describe("detectProject — polyglot fixture end to end", () => {
  it("detects all three languages and every emitted runner name is registered", async () => {
    const project = await detectProject(fx("polyglot"));

    // all three languages present
    for (const lang of ["javascript", "python", "go"]) {
      expect(project.languages).toContain(lang);
    }
    // capabilities exist for python and go (availability depends on the host,
    // so we assert presence, not availability)
    expect(project.capabilities.some((c) => c.language === "python")).toBe(
      true,
    );
    expect(project.capabilities.some((c) => c.language === "go")).toBe(true);

    // detection ↔ registry handshake: every runner name a capability names is
    // a registered runner (no "no runner registered" surprises).
    for (const c of project.capabilities) {
      if (c.runner) expect(runners[c.runner]).toBeDefined();
    }
  });
});

describe("detectProject — pure non-JS repos and language opt-out", () => {
  it("does not emit JS capabilities or javascript language for a pure Python project", async () => {
    const root = mkdtempSync(join(tmpdir(), "veris-pure-py-"));
    writeFileSync(join(root, "pyproject.toml"), "[project]\nname = 'pyapp'\n");
    const project = await detectProject(root);
    expect(project.languages).toEqual(["python"]);
    expect(project.capabilities.every((c) => c.language === "python")).toBe(
      true,
    );
  });

  it("does not emit JS capabilities or javascript language for a pure Go project", async () => {
    const root = mkdtempSync(join(tmpdir(), "veris-pure-go-"));
    writeFileSync(join(root, "go.mod"), "module example.com/app\n\ngo 1.22\n");
    const project = await detectProject(root);
    expect(project.languages).toEqual(["go"]);
    expect(project.capabilities.every((c) => c.language === "go")).toBe(true);
  });

  it("honors languages.js === false even when package.json is present", async () => {
    const root = mkdtempSync(join(tmpdir(), "veris-no-js-"));
    writeFileSync(
      join(root, "package.json"),
      JSON.stringify({ name: "x", devDependencies: { vitest: "^1.0.0" } }),
    );
    writeFileSync(join(root, "go.mod"), "module x\n\ngo 1.22\n");
    const project = await detectProject(root, { languages: { js: false } });
    expect(project.languages).toEqual(["go"]);
    expect(project.capabilities.some((c) => c.language === "js")).toBe(false);
  });
});

describe("detectProject — modern JS config file detection", () => {
  it("detects bun.lock, biome.jsonc, eslint.config.{mjs,cjs,ts}, and playwright.config.{mjs,cjs}", async () => {
    const bunDir = mkdtempSync(join(tmpdir(), "veris-bun-"));
    writeFileSync(join(bunDir, "package.json"), JSON.stringify({ name: "b" }));
    writeFileSync(join(bunDir, "bun.lock"), "");
    writeFileSync(join(bunDir, "biome.jsonc"), "{}\n");
    const bunProj = await detectProject(bunDir);
    expect(bunProj.packageManager).toBe("bun");
    expect(cap(bunProj, "lint")).toMatchObject({
      available: true,
      runner: "biome",
    });

    for (const cfg of [
      "eslint.config.mjs",
      "eslint.config.cjs",
      "eslint.config.ts",
    ]) {
      const dir = mkdtempSync(join(tmpdir(), "veris-eslint-"));
      writeFileSync(join(dir, cfg), "export default [];\n");
      const p = await detectProject(dir);
      expect(cap(p, "lint")).toMatchObject({
        available: true,
        runner: "eslint",
      });
    }

    for (const cfg of ["playwright.config.mjs", "playwright.config.cjs"]) {
      const dir = mkdtempSync(join(tmpdir(), "veris-pw-"));
      writeFileSync(join(dir, cfg), "export default {};\n");
      const p = await detectProject(dir);
      expect(cap(p, "browser")).toMatchObject({
        available: true,
        runner: "playwright",
      });
    }
  });
});

describe("detectProject — workspace root and packageManager resolution", () => {
  it("detects hoisted deps, root biome config, and root pnpm-lock.yaml from a workspace subpackage", async () => {
    const ws = makeTempDir("veris-ws-");
    const appDir = join(ws, "packages", "app");
    mkdirSync(appDir, { recursive: true });
    writeFileSync(
      join(ws, "package.json"),
      JSON.stringify({
        name: "monorepo",
        workspaces: ["packages/app"],
        devDependencies: {
          typescript: "^5.0.0",
          vitest: "^2.0.0",
          "@biomejs/biome": "^2.0.0",
        },
      }),
    );
    writeFileSync(join(ws, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
    writeFileSync(join(ws, "biome.json"), "{}\n");
    writeFileSync(
      join(appDir, "package.json"),
      JSON.stringify({ name: "app" }),
    );
    writeFileSync(join(appDir, "tsconfig.json"), "{}\n");

    const project = await detectProject(appDir);
    expect(project.packageManager).toBe("pnpm");
    expect(cap(project, "types")).toMatchObject({
      available: true,
      runner: "tsc",
    });
    expect(cap(project, "unit")).toMatchObject({
      available: true,
      runner: "vitest",
    });
    expect(cap(project, "lint")).toMatchObject({
      available: true,
      runner: "biome",
    });
  });

  it("supports pnpm-workspace.yaml and inherits root eslint config and yarn.lock", async () => {
    const ws = makeTempDir("veris-pnpm-ws-");
    const appDir = join(ws, "packages", "web");
    mkdirSync(appDir, { recursive: true });
    writeFileSync(
      join(ws, "pnpm-workspace.yaml"),
      "packages:\n  - 'packages/*'\n  - '!packages/ignored'\n",
    );
    writeFileSync(join(ws, "package.json"), JSON.stringify({ name: "root" }));
    writeFileSync(join(ws, "yarn.lock"), "");
    writeFileSync(join(ws, "eslint.config.mjs"), "export default [];\n");
    writeFileSync(
      join(appDir, "package.json"),
      JSON.stringify({ name: "web" }),
    );

    const project = await detectProject(appDir);
    expect(project.packageManager).toBe("yarn");
    expect(cap(project, "lint")).toMatchObject({
      available: true,
      runner: "eslint",
    });

    const ignoredDir = join(ws, "packages", "ignored");
    mkdirSync(ignoredDir, { recursive: true });
    writeFileSync(
      join(ignoredDir, "package.json"),
      JSON.stringify({ name: "ignored" }),
    );
    const ignored = await detectProject(ignoredDir);
    expect(ignored.packageManager).toBe("npm");
    expect(cap(ignored, "lint").available).toBe(false);
  });

  it("does not leak unrelated parent workspace config when root is outside workspaces", async () => {
    const parent = makeTempDir("veris-unrelated-");
    const isolated = join(parent, "examples", "standalone");
    mkdirSync(isolated, { recursive: true });
    writeFileSync(
      join(parent, "package.json"),
      JSON.stringify({
        name: "parent",
        workspaces: ["packages/*"],
        devDependencies: { vitest: "^2.0.0", typescript: "^5.0.0" },
      }),
    );
    writeFileSync(join(parent, "pnpm-lock.yaml"), "");
    writeFileSync(join(parent, "biome.json"), "{}\n");
    writeFileSync(
      join(isolated, "package.json"),
      JSON.stringify({ name: "standalone" }),
    );
    writeFileSync(join(isolated, "tsconfig.json"), "{}\n");

    const project = await detectProject(isolated);
    expect(project.packageManager).toBe("npm");
    expect(cap(project, "types").available).toBe(false);
    expect(cap(project, "unit").available).toBe(false);
    expect(cap(project, "lint").available).toBe(false);
  });

  it("honors local package.json packageManager field over lockfiles", async () => {
    const dir = makeTempDir("veris-pm-field-");
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({ name: "pm", packageManager: "bun@1.1.0" }),
    );
    writeFileSync(join(dir, "yarn.lock"), "");
    const project = await detectProject(dir);
    expect(project.packageManager).toBe("bun");
  });

  it("respects local package-lock.json inside a workspace root with pnpm-lock.yaml", async () => {
    const ws = makeTempDir("veris-local-lock-");
    const appDir = join(ws, "packages", "app");
    mkdirSync(appDir, { recursive: true });
    writeFileSync(
      join(ws, "package.json"),
      JSON.stringify({
        name: "root",
        workspaces: ["packages/*"],
        packageManager: "pnpm@9.0.0",
      }),
    );
    writeFileSync(join(ws, "pnpm-lock.yaml"), "");
    writeFileSync(
      join(appDir, "package.json"),
      JSON.stringify({ name: "app" }),
    );
    writeFileSync(join(appDir, "package-lock.json"), "{}\n");

    const project = await detectProject(appDir);
    expect(project.packageManager).toBe("npm");
  });

  it("detects pnpm-lock.yaml, yarn.lock, and bun.lockb lockfiles", async () => {
    const cases: Array<[string, string]> = [
      ["pnpm-lock.yaml", "pnpm"],
      ["yarn.lock", "yarn"],
      ["bun.lockb", "bun"],
    ];
    for (const [lockfile, expected] of cases) {
      const dir = makeTempDir(`veris-lock-${expected}-`);
      writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "x" }));
      writeFileSync(join(dir, lockfile), "");
      const project = await detectProject(dir);
      expect(project.packageManager).toBe(expected);
    }
  });
});

describe("detectProject — unit runner precedence and scripts", () => {
  it("honors explicit scripts.test: jest over vitest in devDependencies", async () => {
    const dir = makeTempDir("veris-unit-jest-");
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({
        name: "x",
        scripts: { test: "jest" },
        devDependencies: { vitest: "^2.0.0" },
      }),
    );
    const project = await detectProject(dir);
    expect(cap(project, "unit")).toMatchObject({
      available: true,
      runner: "jest",
    });
  });

  it("selects node-test for node with flags before --test over jest devDependency", async () => {
    const dir = makeTempDir("veris-unit-node-");
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({
        name: "x",
        scripts: { test: "node --experimental-strip-types --test" },
        devDependencies: { jest: "^29.0.0" },
      }),
    );
    const project = await detectProject(dir);
    expect(cap(project, "unit")).toMatchObject({
      available: true,
      runner: "node-test",
    });
  });

  it("selects vitest from scripts.test even without local vitest devDependency", async () => {
    const dir = makeTempDir("veris-unit-vitest-script-");
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({
        name: "x",
        scripts: { test: "vitest run" },
      }),
    );
    const project = await detectProject(dir);
    expect(cap(project, "unit")).toMatchObject({
      available: true,
      runner: "vitest",
    });
  });

  it("falls back to vitest devDependency when scripts is absent or placeholder", async () => {
    const noScripts = makeTempDir("veris-unit-noscripts-");
    writeFileSync(
      join(noScripts, "package.json"),
      JSON.stringify({
        name: "x",
        devDependencies: { vitest: "^2.0.0" },
      }),
    );
    expect(cap(await detectProject(noScripts), "unit")).toMatchObject({
      available: true,
      runner: "vitest",
    });

    const placeholder = makeTempDir("veris-unit-placeholder-");
    writeFileSync(
      join(placeholder, "package.json"),
      JSON.stringify({
        name: "x",
        scripts: { test: 'echo "Error: no test specified" && exit 1' },
        devDependencies: { vitest: "^2.0.0" },
      }),
    );
    expect(cap(await detectProject(placeholder), "unit")).toMatchObject({
      available: true,
      runner: "vitest",
    });
  });

  it("detects vitest and jest from config files and enforces vitest > jest > node-test precedence", async () => {
    const vitestCfg = makeTempDir("veris-vitest-cfg-");
    writeFileSync(
      join(vitestCfg, "package.json"),
      JSON.stringify({ name: "x" }),
    );
    writeFileSync(join(vitestCfg, "vitest.config.ts"), "export default {};\n");
    expect(cap(await detectProject(vitestCfg), "unit")).toMatchObject({
      available: true,
      runner: "vitest",
    });

    const jestCfg = makeTempDir("veris-jest-cfg-");
    writeFileSync(join(jestCfg, "package.json"), JSON.stringify({ name: "x" }));
    writeFileSync(join(jestCfg, "jest.config.js"), "module.exports = {};\n");
    expect(cap(await detectProject(jestCfg), "unit")).toMatchObject({
      available: true,
      runner: "jest",
    });

    const both = makeTempDir("veris-unit-prec-");
    writeFileSync(
      join(both, "package.json"),
      JSON.stringify({
        name: "x",
        devDependencies: { vitest: "^2.0.0", jest: "^29.0.0" },
        scripts: { "test:unit": "node --import tsx --test" },
      }),
    );
    expect(cap(await detectProject(both), "unit")).toMatchObject({
      available: true,
      runner: "vitest",
    });

    const jestOverNode = makeTempDir("veris-jest-node-");
    writeFileSync(
      join(jestOverNode, "package.json"),
      JSON.stringify({
        name: "x",
        devDependencies: { jest: "^29.0.0" },
        scripts: { "test:unit": "node --import tsx --test" },
      }),
    );
    expect(cap(await detectProject(jestOverNode), "unit")).toMatchObject({
      available: true,
      runner: "jest",
    });
  });

  it("ignores non-test scripts matching node --test while detecting test:* scripts", async () => {
    const nonTest = makeTempDir("veris-nontest-script-");
    writeFileSync(
      join(nonTest, "package.json"),
      JSON.stringify({
        name: "x",
        scripts: { build: "node --test" },
      }),
    );
    expect(cap(await detectProject(nonTest), "unit").available).toBe(false);

    const testSub = makeTempDir("veris-test-sub-");
    writeFileSync(
      join(testSub, "package.json"),
      JSON.stringify({
        name: "x",
        scripts: { "test:unit": "node --import tsx --test" },
      }),
    );
    expect(cap(await detectProject(testSub), "unit")).toMatchObject({
      available: true,
      runner: "node-test",
    });
  });
});

describe("detectProject — lint precedence and eslint dep detection", () => {
  it("detects eslint from devDependencies and prefers biome over eslint", async () => {
    const eslintOnly = makeTempDir("veris-eslint-dep-");
    writeFileSync(
      join(eslintOnly, "package.json"),
      JSON.stringify({
        name: "x",
        devDependencies: { eslint: "^9.0.0" },
      }),
    );
    expect(cap(await detectProject(eslintOnly), "lint")).toMatchObject({
      available: true,
      runner: "eslint",
    });

    const both = makeTempDir("veris-biome-eslint-");
    writeFileSync(
      join(both, "package.json"),
      JSON.stringify({
        name: "x",
        devDependencies: { "@biomejs/biome": "^2.0.0", eslint: "^9.0.0" },
      }),
    );
    expect(cap(await detectProject(both), "lint")).toMatchObject({
      available: true,
      runner: "biome",
    });
  });
});

describe("detectProject — malformed package.json and scripts", () => {
  it("normalizes non-string script entries without throwing", async () => {
    const dir = makeTempDir("veris-bad-scripts-");
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({
        name: "x",
        scripts: {
          test: null,
          "//": { doc: "meta" },
          lint: 123,
          build: "tsc",
        },
      }),
    );
    const project = await detectProject(dir);
    expect(project.scripts).toEqual({ build: "tsc" });
  });

  it("handles non-object scripts and non-object package.json without throwing", async () => {
    const badScripts = makeTempDir("veris-str-scripts-");
    writeFileSync(
      join(badScripts, "package.json"),
      JSON.stringify({ name: "x", scripts: "invalid" }),
    );
    expect((await detectProject(badScripts)).scripts).toEqual({});

    const arrayPkg = makeTempDir("veris-array-pkg-");
    writeFileSync(join(arrayPkg, "package.json"), JSON.stringify(["invalid"]));
    const project = await detectProject(arrayPkg);
    expect(project.scripts).toEqual({});
    expect(project.name).toBeUndefined();
  });
});

describe("detectProject — tools.js overrides", () => {
  it("honors tools.js overrides when multiple runners are present", async () => {
    const dir = makeTempDir("veris-js-overrides-");
    writeFileSync(
      join(dir, "package.json"),
      JSON.stringify({
        name: "x",
        devDependencies: {
          vitest: "^2.0.0",
          jest: "^29.0.0",
          "@biomejs/biome": "^2.0.0",
          eslint: "^9.0.0",
        },
      }),
    );
    const project = await detectProject(dir, {
      tools: { js: { unit: "jest", lint: "eslint" } },
    });
    expect(cap(project, "unit")).toMatchObject({
      available: true,
      runner: "jest",
    });
    expect(cap(project, "lint")).toMatchObject({
      available: true,
      runner: "eslint",
    });
  });

  it("reports unsupported tools.js runner overrides as unavailable without emitting an unregistered runner", async () => {
    const dir = makeTempDir("veris-js-bad-override-");
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "x" }));
    const project = await detectProject(dir, {
      tools: { js: { unit: "mocha" } },
    });
    const unit = cap(project, "unit");
    expect(unit.available).toBe(false);
    expect(unit.runner).toBeUndefined();
    expect(unit.reason).toContain("mocha");
  });
});
