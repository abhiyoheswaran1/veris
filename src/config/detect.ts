import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import type {
  Capability,
  CapabilityId,
  PackageManager,
  Project,
} from "../core/model.js";
import { readJsonIfExists } from "../util/fs-safe.js";
import { detectGo } from "./detect-go.js";
import { detectPython } from "./detect-python.js";
import { loadConfig, type VerisConfig } from "./load.js";

interface NormalizedPkgJson {
  name?: string;
  packageManager?: string;
  workspaces?: unknown;
  dependencies: Record<string, string>;
  devDependencies: Record<string, string>;
  scripts: Record<string, string>;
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
const VITEST_CONFIGS = [
  "vitest.config.ts",
  "vitest.config.js",
  "vitest.config.mjs",
  "vitest.config.cjs",
  "vitest.config.mts",
  "vitest.config.cts",
] as const;
const JEST_CONFIGS = [
  "jest.config.ts",
  "jest.config.js",
  "jest.config.mjs",
  "jest.config.cjs",
  "jest.config.mts",
  "jest.config.cts",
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
  ...VITEST_CONFIGS,
  ...JEST_CONFIGS,
  ...PLAYWRIGHT_CONFIGS,
] as const;

const VALID_JS_RUNNERS: Record<CapabilityId, ReadonlySet<string>> = {
  types: new Set(["tsc"]),
  unit: new Set(["vitest", "jest", "node-test"]),
  lint: new Set(["biome", "eslint"]),
  browser: new Set(["playwright"]),
};

const NODE_TEST_RE = /\bnode\b[^\n]*\s--test(?:\s|$)/;
const PLACEHOLDER_TEST_RE = /no test specified/i;
const TEST_SCRIPT_KEY_RE = /^test(?:[:._-]|$)/;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeStringRecord(value: unknown): Record<string, string> {
  if (!isPlainObject(value)) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(value)) {
    if (typeof v === "string") out[k] = v;
  }
  return out;
}

function normalizePkgJson(raw: unknown): NormalizedPkgJson {
  if (!isPlainObject(raw)) {
    return {
      dependencies: {},
      devDependencies: {},
      scripts: {},
    };
  }
  return {
    name: typeof raw.name === "string" ? raw.name : undefined,
    packageManager:
      typeof raw.packageManager === "string" ? raw.packageManager : undefined,
    workspaces: raw.workspaces,
    dependencies: normalizeStringRecord(raw.dependencies),
    devDependencies: normalizeStringRecord(raw.devDependencies),
    scripts: normalizeStringRecord(raw.scripts),
  };
}

function unquoteYaml(value: string): string {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

function parsePnpmWorkspacePatterns(content: string): string[] {
  const patterns: string[] = [];
  const lines = content.split(/\r?\n/);
  let inPackages = false;
  let packagesIndent = -1;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    const indent = rawLine.length - rawLine.trimStart().length;

    if (!inPackages) {
      const match = /^packages\s*:(.*)$/.exec(trimmed);
      if (match) {
        const rest = (match[1] ?? "").trim();
        if (rest.startsWith("[") && rest.endsWith("]")) {
          const inner = rest.slice(1, -1);
          for (const item of inner.split(",")) {
            const p = unquoteYaml(item);
            if (p) patterns.push(p);
          }
          return patterns;
        }
        inPackages = true;
        packagesIndent = indent;
      }
      continue;
    }

    if (trimmed.startsWith("-")) {
      const item = unquoteYaml(trimmed.slice(1).replace(/\s+#.*$/, ""));
      if (item) patterns.push(item);
      continue;
    }

    if (indent <= packagesIndent) break;
  }

  return patterns;
}

function extractPackageWorkspaces(workspaces: unknown): string[] {
  if (Array.isArray(workspaces)) {
    return workspaces.filter((w): w is string => typeof w === "string");
  }
  if (isPlainObject(workspaces) && Array.isArray(workspaces.packages)) {
    return workspaces.packages.filter(
      (w): w is string => typeof w === "string",
    );
  }
  return [];
}

function normalizeWorkspacePattern(pattern: string): string {
  return pattern
    .trim()
    .replaceAll("\\", "/")
    .replace(/^\.\//, "")
    .replace(/\/+$/, "");
}

function globToRegExp(pattern: string): RegExp {
  let regex = "^";
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === undefined) continue;
    if (ch === "*") {
      if (pattern[i + 1] === "*") {
        if (pattern[i + 2] === "/") {
          regex += "(?:.*/)?";
          i += 2;
        } else {
          regex += ".*";
          i += 1;
        }
      } else {
        regex += "[^/]*";
      }
    } else if (ch === "?") {
      regex += "[^/]";
    } else if (/[.+^${}()|[\]\\]/.test(ch)) {
      regex += `\\${ch}`;
    } else {
      regex += ch;
    }
  }
  regex += "$";
  return new RegExp(regex);
}

function matchesWorkspacePatterns(
  patterns: string[],
  relPath: string,
): boolean {
  const normalizedRel = relPath.replaceAll("\\", "/").replace(/\/+$/, "");
  if (!normalizedRel) return false;
  let matched = false;
  for (const rawPattern of patterns) {
    const trimmed = rawPattern.trim();
    if (!trimmed) continue;
    const isNegated = trimmed.startsWith("!");
    const pattern = normalizeWorkspacePattern(
      isNegated ? trimmed.slice(1) : trimmed,
    );
    if (!pattern) continue;
    if (globToRegExp(pattern).test(normalizedRel)) {
      matched = !isNegated;
    }
  }
  return matched;
}

async function findWorkspaceRoot(root: string): Promise<string | null> {
  const resolvedRoot = resolve(root);
  let cur = resolvedRoot;

  while (true) {
    const parent = dirname(cur);
    if (parent === cur) return null;
    cur = parent;

    const rel = relative(cur, resolvedRoot);
    const patterns: string[] = [];

    const pnpmWorkspacePath = join(cur, "pnpm-workspace.yaml");
    if (existsSync(pnpmWorkspacePath)) {
      try {
        const content = await readFile(pnpmWorkspacePath, "utf8");
        patterns.push(...parsePnpmWorkspacePatterns(content));
      } catch {
        // ignore unreadable pnpm-workspace.yaml
      }
    }

    const pkgPath = join(cur, "package.json");
    if (existsSync(pkgPath)) {
      const rawPkg = await readJsonIfExists<unknown>(pkgPath);
      if (isPlainObject(rawPkg)) {
        patterns.push(...extractPackageWorkspaces(rawPkg.workspaces));
      }
    }

    if (patterns.length > 0) {
      return matchesWorkspacePatterns(patterns, rel) ? cur : null;
    }
  }
}

function parsePackageManagerField(value: unknown): PackageManager | null {
  if (typeof value !== "string") return null;
  const name = value.trim().split("@", 1)[0];
  if (name === "pnpm" || name === "yarn" || name === "bun" || name === "npm") {
    return name;
  }
  return null;
}

function detectLockfile(dir: string): PackageManager | null {
  if (existsSync(join(dir, "pnpm-lock.yaml"))) return "pnpm";
  if (existsSync(join(dir, "yarn.lock"))) return "yarn";
  if (existsSync(join(dir, "bun.lockb")) || existsSync(join(dir, "bun.lock"))) {
    return "bun";
  }
  if (
    existsSync(join(dir, "package-lock.json")) ||
    existsSync(join(dir, "npm-shrinkwrap.json"))
  ) {
    return "npm";
  }
  return null;
}

function detectPackageManager(
  root: string,
  pkg: NormalizedPkgJson,
  workspaceRoot: string | null,
  workspacePkg: NormalizedPkgJson | null,
): PackageManager {
  const localField = parsePackageManagerField(pkg.packageManager);
  if (localField) return localField;

  const localLock = detectLockfile(root);
  if (localLock) return localLock;

  if (workspacePkg) {
    const wsField = parsePackageManagerField(workspacePkg.packageManager);
    if (wsField) return wsField;
  }

  if (workspaceRoot) {
    const wsLock = detectLockfile(workspaceRoot);
    if (wsLock) return wsLock;
  }

  return "npm";
}

function hasAnyConfig(
  dirs: readonly string[],
  files: readonly string[],
): boolean {
  return dirs.some((dir) => files.some((f) => existsSync(join(dir, f))));
}

function overrideCapability(
  id: CapabilityId,
  override: string | undefined,
): Capability | null {
  if (!override) return null;
  if (VALID_JS_RUNNERS[id].has(override)) {
    return { id, language: "js", available: true, runner: override };
  }
  return {
    id,
    language: "js",
    available: false,
    reason: `unsupported js ${id} runner override: ${override}`,
  };
}

export async function detectProject(
  root: string,
  config?: VerisConfig | null,
): Promise<Project> {
  const cfg = config === undefined ? await loadConfig(root) : config;
  const rawPkg = await readJsonIfExists<unknown>(join(root, "package.json"));
  const pkg = normalizePkgJson(rawPkg);
  const workspaceRoot = await findWorkspaceRoot(root);
  const workspacePkg = workspaceRoot
    ? normalizePkgJson(
        await readJsonIfExists<unknown>(join(workspaceRoot, "package.json")),
      )
    : null;

  const localDeps = { ...pkg.dependencies, ...pkg.devDependencies };
  const workspaceDeps = workspacePkg
    ? { ...workspacePkg.dependencies, ...workspacePkg.devDependencies }
    : {};
  const hasLocal = (name: string) => Object.hasOwn(localDeps, name);
  const has = (name: string) =>
    hasLocal(name) || Object.hasOwn(workspaceDeps, name);
  const scripts = pkg.scripts;
  const searchRoots = workspaceRoot ? [root, workspaceRoot] : [root];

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
  const frameworks = includeJs
    ? ["next", "vite", "react"].filter(hasLocal)
    : [];

  const jsOverrides = cfg?.tools?.js;
  const jsCapabilities: Capability[] = includeJs
    ? [
        detectTypes(root, has, jsOverrides?.types),
        detectUnit(root, has, scripts, jsOverrides?.unit),
        detectLint(searchRoots, has, jsOverrides?.lint),
        detectBrowser(root, has, jsOverrides?.browser),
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
    packageManager: detectPackageManager(
      root,
      pkg,
      workspaceRoot,
      workspacePkg,
    ),
    frameworks,
    languages,
    scripts,
    capabilities: [...jsCapabilities, ...pythonCapabilities, ...goCapabilities],
  };
}

function detectTypes(
  root: string,
  has: (n: string) => boolean,
  override?: string,
): Capability {
  const overridden = overrideCapability("types", override);
  if (overridden) return overridden;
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
  root: string,
  has: (n: string) => boolean,
  scripts: Record<string, string>,
  override?: string,
): Capability {
  const overridden = overrideCapability("unit", override);
  if (overridden) return overridden;

  const testScript = scripts.test;
  if (typeof testScript === "string" && !PLACEHOLDER_TEST_RE.test(testScript)) {
    if (/\bvitest\b/.test(testScript)) {
      return { id: "unit", language: "js", available: true, runner: "vitest" };
    }
    if (/\bjest\b/.test(testScript)) {
      return { id: "unit", language: "js", available: true, runner: "jest" };
    }
    if (NODE_TEST_RE.test(testScript)) {
      return {
        id: "unit",
        language: "js",
        available: true,
        runner: "node-test",
      };
    }
  }

  if (has("vitest") || hasAnyConfig([root], VITEST_CONFIGS))
    return { id: "unit", language: "js", available: true, runner: "vitest" };
  if (has("jest") || hasAnyConfig([root], JEST_CONFIGS))
    return { id: "unit", language: "js", available: true, runner: "jest" };
  if (
    Object.entries(scripts).some(
      ([k, s]) =>
        TEST_SCRIPT_KEY_RE.test(k) &&
        typeof s === "string" &&
        NODE_TEST_RE.test(s),
    )
  ) {
    return {
      id: "unit",
      language: "js",
      available: true,
      runner: "node-test",
    };
  }
  return {
    id: "unit",
    language: "js",
    available: false,
    reason: "no test runner detected",
  };
}

function detectLint(
  searchRoots: readonly string[],
  has: (n: string) => boolean,
  override?: string,
): Capability {
  const overridden = overrideCapability("lint", override);
  if (overridden) return overridden;
  if (hasAnyConfig(searchRoots, BIOME_CONFIGS) || has("@biomejs/biome"))
    return { id: "lint", language: "js", available: true, runner: "biome" };
  if (has("eslint") || hasAnyConfig(searchRoots, ESLINT_CONFIGS))
    return { id: "lint", language: "js", available: true, runner: "eslint" };
  return {
    id: "lint",
    language: "js",
    available: false,
    reason: "no linter configured",
  };
}

function detectBrowser(
  root: string,
  has: (n: string) => boolean,
  override?: string,
): Capability {
  const overridden = overrideCapability("browser", override);
  if (overridden) return overridden;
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
