import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { CapabilityId, Language } from "../core/model.js";

export interface VerisConfig {
  $schema?: string;
  checks?: CapabilityId[];
  languages?: Partial<Record<Language, boolean>>;
  tools?: Partial<Record<Language, Partial<Record<CapabilityId, string>>>>;
}

const VALID_TOP_KEYS = new Set(["$schema", "checks", "languages", "tools"]);
const VALID_CAPABILITIES = new Set<string>([
  "types",
  "lint",
  "unit",
  "browser",
]);
const VALID_LANGUAGES = new Set<string>(["js", "python", "go"]);
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const SAFE_TOOL_NAME = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertNoForbiddenKeys(
  obj: Record<string, unknown>,
  path: string,
  context: string,
): void {
  for (const key of Object.getOwnPropertyNames(obj)) {
    if (FORBIDDEN_KEYS.has(key)) {
      throw new Error(
        `malformed config at ${path}: forbidden key "${key}" in ${context}`,
      );
    }
  }
}

function isSafeToolName(name: string): boolean {
  return (
    SAFE_TOOL_NAME.test(name) &&
    !name.includes("..") &&
    !Object.hasOwn(Object.prototype, name)
  );
}

function validateConfig(parsed: unknown, path: string): VerisConfig {
  if (!isPlainObject(parsed)) {
    throw new Error(`malformed config at ${path}: expected a JSON object`);
  }
  assertNoForbiddenKeys(parsed, path, "config");

  for (const key of Object.getOwnPropertyNames(parsed)) {
    if (!VALID_TOP_KEYS.has(key)) {
      throw new Error(`malformed config at ${path}: unknown key "${key}"`);
    }
  }

  if (parsed.$schema !== undefined && typeof parsed.$schema !== "string") {
    throw new Error(`malformed config at ${path}: "$schema" must be a string`);
  }

  if (parsed.checks !== undefined) {
    if (!Array.isArray(parsed.checks)) {
      throw new Error(`malformed config at ${path}: "checks" must be an array`);
    }
    for (const item of parsed.checks) {
      if (typeof item !== "string" || !VALID_CAPABILITIES.has(item)) {
        throw new Error(
          `malformed config at ${path}: invalid check id "${String(item)}"`,
        );
      }
    }
  }

  if (parsed.languages !== undefined) {
    if (!isPlainObject(parsed.languages)) {
      throw new Error(
        `malformed config at ${path}: "languages" must be an object`,
      );
    }
    assertNoForbiddenKeys(parsed.languages, path, "languages");
    for (const [lang, value] of Object.entries(parsed.languages)) {
      if (!VALID_LANGUAGES.has(lang)) {
        throw new Error(
          `malformed config at ${path}: unknown language "${lang}"`,
        );
      }
      if (typeof value !== "boolean") {
        throw new Error(
          `malformed config at ${path}: "languages.${lang}" must be a boolean`,
        );
      }
    }
  }

  if (parsed.tools !== undefined) {
    if (!isPlainObject(parsed.tools)) {
      throw new Error(`malformed config at ${path}: "tools" must be an object`);
    }
    assertNoForbiddenKeys(parsed.tools, path, "tools");
    for (const [lang, caps] of Object.entries(parsed.tools)) {
      if (!VALID_LANGUAGES.has(lang)) {
        throw new Error(
          `malformed config at ${path}: unknown language "${lang}" in tools`,
        );
      }
      if (!isPlainObject(caps)) {
        throw new Error(
          `malformed config at ${path}: "tools.${lang}" must be an object`,
        );
      }
      assertNoForbiddenKeys(caps, path, `tools.${lang}`);
      for (const [cap, tool] of Object.entries(caps)) {
        if (!VALID_CAPABILITIES.has(cap)) {
          throw new Error(
            `malformed config at ${path}: unknown capability "${cap}" in tools.${lang}`,
          );
        }
        if (typeof tool !== "string") {
          throw new Error(
            `malformed config at ${path}: "tools.${lang}.${cap}" must be a string`,
          );
        }
        if (!isSafeToolName(tool)) {
          throw new Error(
            `malformed config at ${path}: invalid tool name "${tool}" for tools.${lang}.${cap}`,
          );
        }
      }
    }
  }

  return parsed as VerisConfig;
}

export async function loadConfig(root: string): Promise<VerisConfig | null> {
  const path = join(root, ".veris", "config.json");
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === "ENOENT") return null;
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`malformed config at ${path}: ${message}`);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`malformed config at ${path}: invalid JSON (${message})`);
  }

  return validateConfig(parsed, path);
}
