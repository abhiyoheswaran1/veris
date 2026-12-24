import { accessSync, constants, existsSync, statSync } from "node:fs";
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

// True only for a regular file that is executable. On Windows an extension
// match (via nameVariants) implies executability, so isFile() is enough.
function isExecutableFile(p: string): boolean {
  try {
    if (!statSync(p).isFile()) return false;
    if (process.platform === "win32") return true;
    accessSync(p, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

// Resolve a tool to a concrete command string. JS always yields the
// node_modules/.bin path (identical to the old localBin). Python yields a venv
// path when present, else the bare name (resolved via PATH at spawn time). Go
// always yields the bare name.
export function resolveBin(
  root: string,
  language: Language,
  name: string,
): string {
  for (const dir of searchDirs(root, language)) {
    for (const variant of nameVariants(name)) {
      const p = join(dir, variant);
      if (existsSync(p)) return p;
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
): boolean {
  for (const dir of [...searchDirs(root, language), ...pathDirs()]) {
    for (const variant of nameVariants(name)) {
      if (isExecutableFile(join(dir, variant))) return true;
    }
  }
  return false;
}
