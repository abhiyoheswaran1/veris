import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { toPosix } from "./discover.js";

export const NODE_MODULES_RE = /(^|\/)node_modules(\/|$)/;

export function safeRealpath(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return resolve(p);
  }
}

export function containedRel(base: string, target: string): string | null {
  const nativeRel = relative(base, target);
  const rel = toPosix(nativeRel);
  if (!rel || rel === ".." || rel.startsWith("../") || isAbsolute(nativeRel)) {
    return null;
  }
  return rel;
}

const EXTS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];
const SPEC_RE =
  /(?:import|export)\b[^'"]*?\bfrom\s*['"]([^'"]+)['"]|(?:^|[^.\w])import\s*['"]([^'"]+)['"]|\bimport\(\s*['"]([^'"]+)['"]\s*\)|\brequire\(\s*['"]([^'"]+)['"]\s*\)/g;

export function extractSpecifiers(text: string): string[] {
  const specs: string[] = [];
  SPEC_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  m = SPEC_RE.exec(text);
  while (m !== null) {
    const s = m[1] ?? m[2] ?? m[3] ?? m[4];
    if (s) specs.push(s);
    m = SPEC_RE.exec(text);
  }
  return specs;
}

function isFile(p: string): boolean {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

function resolveRelative(fromDir: string, spec: string): string | null {
  const base = resolve(fromDir, spec);
  const candidates: string[] = [base];
  for (const ext of EXTS) candidates.push(base + ext);
  // ESM "./x.js" pointing at a TypeScript source: rewrite the extension
  const extMatch = base.match(/\.[cm]?[jt]sx?$/);
  if (extMatch) {
    const noExt = base.slice(0, -extMatch[0].length);
    for (const ext of EXTS) candidates.push(noExt + ext);
  }
  for (const ext of EXTS) candidates.push(join(base, `index${ext}`));
  for (const c of candidates) {
    if (existsSync(c) && isFile(c)) return c;
  }
  return null;
}

export function scannerImports(root: string, file: string): string[] {
  const resolvedRoot = resolve(root);
  const realRoot = safeRealpath(resolvedRoot);
  const abs = join(resolvedRoot, file);
  let text: string;
  try {
    text = readFileSync(abs, "utf8");
  } catch {
    return [];
  }
  const dir = dirname(abs);
  const out = new Set<string>();
  for (const spec of extractSpecifiers(text)) {
    if (!spec.startsWith(".")) continue; // relative specifiers only
    const resolved = resolveRelative(dir, spec);
    if (!resolved) continue;
    if (containedRel(resolvedRoot, resolved) === null) continue;
    const rel = containedRel(realRoot, safeRealpath(resolved));
    if (rel && !NODE_MODULES_RE.test(rel)) out.add(rel);
  }
  return [...out];
}
