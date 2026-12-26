import { accessSync, constants, statSync } from "node:fs";
import { join } from "node:path";
import type { Capability, CapabilityId } from "../core/model.js";
import { binExists, searchDirs } from "../util/resolve-bin.js";
import type { VerisConfig } from "./load.js";

const MARKERS = ["pyproject.toml", "setup.py", "setup.cfg", "requirements.txt"];

const CANDIDATES: Record<"unit" | "types" | "lint", string[]> = {
  unit: ["pytest"],
  types: ["mypy", "pyright"],
  lint: ["ruff", "flake8", "pylint"],
};

function isFile(p: string): boolean {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

function isPython(root: string): boolean {
  return MARKERS.some((m) => isFile(join(root, m)));
}

function isExecutableInDir(dir: string, name: string): boolean {
  const variants =
    process.platform === "win32"
      ? [`${name}.exe`, `${name}.cmd`, `${name}.bat`, name]
      : [name];
  for (const variant of variants) {
    const p = join(dir, variant);
    try {
      if (!statSync(p).isFile()) continue;
      if (process.platform === "win32") return true;
      accessSync(p, constants.X_OK);
      return true;
    } catch {
      // Missing or non-executable candidate; try the next variant.
    }
  }
  return false;
}

// Choose a tool for one capability: a config override wins (even if absent —
// availability then reflects whether it is installed); otherwise the first
// installed candidate in preference order; otherwise the first candidate as the
// "expected but missing" tool for the skip reason.
function pick(
  root: string,
  id: CapabilityId,
  candidates: string[],
  override: string | undefined,
): Capability {
  if (override) {
    const available = binExists(root, "python", override);
    return {
      id,
      language: "python",
      available,
      runner: override,
      ...(available
        ? {}
        : { reason: `Python detected; configured ${override} not installed` }),
    };
  }
  const localDirs = searchDirs(root, "python");
  for (const tool of candidates) {
    if (localDirs.some((dir) => isExecutableInDir(dir, tool))) {
      return { id, language: "python", available: true, runner: tool };
    }
  }
  for (const tool of candidates) {
    if (binExists(root, "python", tool)) {
      return { id, language: "python", available: true, runner: tool };
    }
  }
  const expected = candidates.join(" / ");
  return {
    id,
    language: "python",
    available: false,
    reason: `Python detected; no ${id} tool installed (looked for ${expected})`,
  };
}

export function detectPython(
  root: string,
  config?: VerisConfig | null,
): Capability[] {
  if (!isPython(root)) return [];
  if (config?.languages?.python === false) return [];
  const overrides = config?.tools?.python ?? {};
  return (["unit", "types", "lint"] as const).map((id) =>
    pick(root, id, CANDIDATES[id], overrides[id]),
  );
}
