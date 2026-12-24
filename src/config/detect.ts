import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Capability, PackageManager, Project } from "../core/model.js";
import { readJsonIfExists } from "../util/fs-safe.js";
import { detectGo } from "./detect-go.js";
import { detectPython } from "./detect-python.js";
import { loadConfig, type VerisConfig } from "./load.js";

interface PkgJson {
  name?: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  scripts?: Record<string, string>;
}

const BIOME_CONFIGS = ["biome.json", "biome.jsonc"] as const;
const ESLINT_CONFIGS = [
  ".eslintrc",
  ".eslintrc.json",
  ".eslintrc.cjs",
  "eslint.config.js",
  "eslint.config.mjs",
  "eslint.config.cjs",
  "eslint.config.ts",
] as const;
const PLAYWRIGHT_CONFIGS = [
  "playwright.config.ts",
  "playwright.config.js",
  "playwright.config.mjs",
  "playwright.config.cjs",
] as const;
const JS_MARKERS = [
  "package.json",
  "tsconfig.json",
  ...BIOME_CONFIGS,
  ...ESLINT_CONFIGS,
  ...PLAYWRIGHT_CONFIGS,
] as const;

function detectPackageManager(root: string): PackageManager {
  if (existsSync(join(root, "pnpm-lock.yaml"))) return "pnpm";
  if (existsSync(join(root, "yarn.lock"))) return "yarn";
  if (existsSync(join(root, "bun.lockb")) || existsSync(join(root, "bun.lock")))
    return "bun";
  return "npm";
}

export async function detectProject(
  root: string,
  config?: VerisConfig | null,
): Promise<Project> {
  const cfg = config === undefined ? await loadConfig(root) : config;
  const pkg =
    (await readJsonIfExists<PkgJson>(join(root, "package.json"))) ?? {};
  const deps = { ...pkg.dependencies, ...pkg.devDependencies };
  const has = (name: string) => name in deps;
  const scripts = pkg.scripts ?? {};

  const pythonCapabilities = detectPython(root, cfg);
  const goCapabilities = detectGo(root, cfg);

  const jsDisabled = cfg?.languages?.js === false;
  const hasJsMarkers = JS_MARKERS.some((f) => existsSync(join(root, f)));
  const includeJs =
    !jsDisabled &&
    (hasJsMarkers ||
      (pythonCapabilities.length === 0 && goCapabilities.length === 0));

  const jsLanguages = includeJs
    ? existsSync(join(root, "tsconfig.json"))
      ? ["typescript", "javascript"]
      : ["javascript"]
    : [];
  const frameworks = includeJs ? ["next", "vite", "react"].filter(has) : [];

  const jsCapabilities: Capability[] = includeJs
    ? [
        detectTypes(root, has),
        detectUnit(has, scripts),
        detectLint(root, has),
        detectBrowser(root, has),
      ]
    : [];

  const languages = [
    ...jsLanguages,
    ...(pythonCapabilities.length ? ["python"] : []),
    ...(goCapabilities.length ? ["go"] : []),
  ];

  return {
    root,
    name: pkg.name ?? undefined,
    packageManager: detectPackageManager(root),
    frameworks,
    languages,
    scripts,
    capabilities: [...jsCapabilities, ...pythonCapabilities, ...goCapabilities],
  };
}

function detectTypes(root: string, has: (n: string) => boolean): Capability {
  if (existsSync(join(root, "tsconfig.json")) && has("typescript"))
    return { id: "types", language: "js", available: true, runner: "tsc" };
  return {
    id: "types",
    language: "js",
    available: false,
    reason: "no tsconfig.json + typescript dependency",
  };
}

function detectUnit(
  has: (n: string) => boolean,
  scripts: Record<string, string>,
): Capability {
  if (has("vitest"))
    return { id: "unit", language: "js", available: true, runner: "vitest" };
  if (has("jest"))
    return { id: "unit", language: "js", available: true, runner: "jest" };
  if (Object.values(scripts).some((s) => s.includes("node --test")))
    return {
      id: "unit",
      language: "js",
      available: true,
      runner: "node-test",
    };
  return {
    id: "unit",
    language: "js",
    available: false,
    reason: "no test runner detected",
  };
}

function detectLint(root: string, has: (n: string) => boolean): Capability {
  if (
    BIOME_CONFIGS.some((f) => existsSync(join(root, f))) ||
    has("@biomejs/biome")
  )
    return { id: "lint", language: "js", available: true, runner: "biome" };
  if (has("eslint") || ESLINT_CONFIGS.some((f) => existsSync(join(root, f))))
    return { id: "lint", language: "js", available: true, runner: "eslint" };
  return {
    id: "lint",
    language: "js",
    available: false,
    reason: "no linter configured",
  };
}

function detectBrowser(root: string, has: (n: string) => boolean): Capability {
  if (
    has("@playwright/test") ||
    PLAYWRIGHT_CONFIGS.some((f) => existsSync(join(root, f)))
  ) {
    return {
      id: "browser",
      language: "js",
      available: true,
      runner: "playwright",
    };
  }
  return {
    id: "browser",
    language: "js",
    available: false,
    reason: "no browser runner configured",
  };
}
