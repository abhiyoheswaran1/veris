import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
// type-only namespace import — erased at build, so `typescript` NEVER enters
// the runtime bundle; the real module is loaded dynamically from the project.
import type * as ts from "typescript";
import { IGNORE, toPosix } from "./discover.js";
import {
  containedRel,
  NODE_MODULES_RE,
  safeRealpath,
  scannerImports,
} from "./scanner-resolver.js";

export interface ResolverChoice {
  resolver: "typescript" | "scanner";
  importsOf: (file: string) => string[];
}

// A TS 7.x native (Go-ported) package loads fine but has none of the classic
// JS compiler API — preProcessFile/resolveModuleName/readConfigFile/sys are
// all absent. Guard against that so we degrade to the scanner instead of
// crashing with an uncaught TypeError deep in loadCompilerOptions/tsImports.
export function hasClassicApi(mod: unknown): mod is typeof ts {
  const m = mod as Record<string, unknown> | null;
  return (
    !!m &&
    typeof m.preProcessFile === "function" &&
    typeof m.resolveModuleName === "function" &&
    typeof m.readConfigFile === "function" &&
    typeof m.parseJsonConfigFileContent === "function" &&
    typeof m.sys === "object" &&
    m.sys !== null
  );
}

export function loadTypeScript(root: string): typeof ts | null {
  try {
    const resolvedRoot = resolve(root);
    const require = createRequire(join(resolvedRoot, "__veris__.js"));
    // resolve the project's own typescript; require it (typescript is CJS)
    const tsPath = require.resolve("typescript");
    const mod = require(tsPath) as unknown;
    return hasClassicApi(mod) ? mod : null; // 7.x native package → null → scanner
  } catch {
    return null;
  }
}

export function loadCompilerOptions(
  tsmod: typeof ts,
  root: string,
  configPath?: string,
): ts.CompilerOptions {
  const resolvedRoot = resolve(root);
  const cfgPath = configPath
    ? resolve(configPath)
    : join(resolvedRoot, "tsconfig.json");
  const read = tsmod.readConfigFile(cfgPath, tsmod.sys.readFile);
  if (read.error || !read.config) return {};
  const parsed = tsmod.parseJsonConfigFileContent(
    read.config,
    tsmod.sys,
    dirname(cfgPath),
  );
  return parsed.options;
}

function hasAnyTsConfig(resolvedRoot: string): boolean {
  if (existsSync(join(resolvedRoot, "tsconfig.json"))) return true;
  const walk = (dir: string): boolean => {
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      return false;
    }
    for (const name of entries) {
      const abs = join(dir, name);
      const rel = toPosix(relative(resolvedRoot, abs));
      if (IGNORE.test(rel)) continue;
      let st: ReturnType<typeof lstatSync>;
      try {
        st = lstatSync(abs);
      } catch {
        continue;
      }
      if (st.isSymbolicLink()) continue;
      if (st.isFile() && name === "tsconfig.json") return true;
      if (st.isDirectory() && walk(abs)) return true;
    }
    return false;
  };
  return walk(resolvedRoot);
}

function findNearestTsConfig(
  resolvedRoot: string,
  startDir: string,
  cache: Map<string, string | null>,
): string | null {
  const visited: string[] = [];
  let dir = resolve(startDir);
  let found: string | null = null;
  while (dir === resolvedRoot || containedRel(resolvedRoot, dir) !== null) {
    if (cache.has(dir)) {
      found = cache.get(dir) ?? null;
      break;
    }
    visited.push(dir);
    const candidate = join(dir, "tsconfig.json");
    if (existsSync(candidate)) {
      found = candidate;
      break;
    }
    if (dir === resolvedRoot) break;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  for (const d of visited) cache.set(d, found);
  return found;
}

export function tsImports(
  tsmod: typeof ts,
  root: string,
  options: ts.CompilerOptions,
  file: string,
): string[] {
  const resolvedRoot = resolve(root);
  const realRoot = safeRealpath(resolvedRoot);
  const abs = join(resolvedRoot, file);
  let text: string;
  try {
    text = readFileSync(abs, "utf8");
  } catch {
    return [];
  }
  const out = new Set<string>();
  try {
    const pre = tsmod.preProcessFile(text, true, true);
    for (const imp of pre.importedFiles) {
      const res = tsmod.resolveModuleName(
        imp.fileName,
        abs,
        options,
        tsmod.sys,
      );
      const resolved = res.resolvedModule?.resolvedFileName;
      if (!resolved) continue;
      const realResolved = safeRealpath(resolved);
      const rel = containedRel(realRoot, realResolved);
      if (rel && !NODE_MODULES_RE.test(rel)) {
        out.add(rel);
      }
    }
  } catch {
    // a per-file TS error must not crash the whole graph build
  }
  return [...out];
}

export function selectResolver(root: string): ResolverChoice {
  const resolvedRoot = resolve(root);
  const rootConfigPath = join(resolvedRoot, "tsconfig.json");
  const hasRootConfig = existsSync(rootConfigPath);
  const tsmod =
    hasRootConfig || hasAnyTsConfig(resolvedRoot)
      ? loadTypeScript(resolvedRoot)
      : null;
  if (tsmod) {
    try {
      const rootOptions = hasRootConfig
        ? loadCompilerOptions(tsmod, resolvedRoot, rootConfigPath)
        : {};
      const dirToConfig = new Map<string, string | null>();
      const configToOptions = new Map<string, ts.CompilerOptions>();
      if (hasRootConfig) {
        dirToConfig.set(resolvedRoot, rootConfigPath);
        configToOptions.set(rootConfigPath, rootOptions);
      }
      return {
        resolver: "typescript",
        importsOf: (file) => {
          const cfgPath = findNearestTsConfig(
            resolvedRoot,
            dirname(join(resolvedRoot, file)),
            dirToConfig,
          );
          let options = rootOptions;
          if (cfgPath) {
            const cached = configToOptions.get(cfgPath);
            if (cached) {
              options = cached;
            } else {
              try {
                options = loadCompilerOptions(tsmod, resolvedRoot, cfgPath);
              } catch {
                options = rootOptions;
              }
              configToOptions.set(cfgPath, options);
            }
          }
          return tsImports(tsmod, resolvedRoot, options, file);
        },
      };
    } catch {
      // any failure loading config/setting up the TS resolver degrades to
      // the scanner rather than propagating and crashing the command.
    }
  }
  return {
    resolver: "scanner",
    importsOf: (file) => scannerImports(resolvedRoot, file),
  };
}
