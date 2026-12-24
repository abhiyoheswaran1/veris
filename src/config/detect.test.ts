import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { runners } from "../runners/index.js";
import { detectProject } from "./detect.js";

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
