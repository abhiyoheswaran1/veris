import { accessSync, constants, statSync } from "node:fs";
import { delimiter, dirname, join, resolve } from "node:path";
import type { Language } from "../core/model.js";

// Language-specific directories to search first, most-preferred first.
export function searchDirs(
  root: string,
  language: Language,
  platform: NodeJS.Platform = process.platform,
): string[] {
  if (language === "js") {
    const dirs: string[] = [];
    let cur = resolve(root);
    while (true) {
      dirs.push(join(cur, "node_modules", ".bin"));
      const parent = dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
    return dirs;
  }
  if (language === "python") {
    if (platform === "win32") {
      return [
        join(root, ".venv", "Scripts"),
        join(root, "venv", "Scripts"),
        join(root, ".venv", "bin"),
        join(root, "venv", "bin"),
      ];
    }
    return [join(root, ".venv", "bin"), join(root, "venv", "bin")];
  }
  return []; // go: PATH only
}

function pathDirs(): string[] {
  return (process.env.PATH ?? "").split(delimiter).filter(Boolean);
}

// Executable name variants to try (Windows appends common extensions, checked
// before the extensionless POSIX shim that npm/pip also emit).
function nameVariants(
  name: string,
  platform: NodeJS.Platform = process.platform,
): string[] {
  if (platform !== "win32") return [name];
  return [`${name}.exe`, `${name}.cmd`, `${name}.bat`, name];
}

const WIN_EXEC_EXT_RE = /\.(exe|cmd|bat|com)$/i;

// True only for a regular file that is executable. On Windows, require an
// executable file extension so extensionless POSIX shims are rejected.
function isExecutableFile(
  p: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  try {
    if (!statSync(p).isFile()) return false;
    if (platform === "win32") return WIN_EXEC_EXT_RE.test(p);
    accessSync(p, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

// Resolve a tool to a concrete command string by searching language-specific
// directories first and then PATH, matching executable files only.
export function resolveBin(
  root: string,
  language: Language,
  name: string,
  platform: NodeJS.Platform = process.platform,
): string {
  for (const dir of [...searchDirs(root, language, platform), ...pathDirs()]) {
    for (const variant of nameVariants(name, platform)) {
      const p = join(dir, variant);
      if (isExecutableFile(p, platform)) return p;
    }
  }
  if (language === "js") return join(root, "node_modules", ".bin", name);
  return name;
}

// Whether a tool is actually installed and runnable.
export function binExists(
  root: string,
  language: Language,
  name: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  for (const dir of [...searchDirs(root, language, platform), ...pathDirs()]) {
    for (const variant of nameVariants(name, platform)) {
      if (isExecutableFile(join(dir, variant), platform)) return true;
    }
  }
  return false;
}
