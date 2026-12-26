import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadConfig } from "./load.js";

function writeConfig(raw: string): string {
  const root = mkdtempSync(join(tmpdir(), "veris-cfg-"));
  const cfgDir = join(root, ".veris");
  mkdirSync(cfgDir, { recursive: true });
  writeFileSync(join(cfgDir, "config.json"), raw);
  return root;
}

describe("loadConfig", () => {
  it("returns null when no config present", async () => {
    const dir = mkdtempSync(join(tmpdir(), "veris-"));
    expect(await loadConfig(dir)).toBeNull();
  });

  it("reads .veris/config.json when present", async () => {
    const dir = writeConfig(JSON.stringify({ checks: ["unit"] }));
    const cfg = await loadConfig(dir);
    expect(cfg?.checks).toEqual(["unit"]);
  });

  it("accepts empty checks array and optional $schema string", async () => {
    const dir = writeConfig(
      JSON.stringify({
        $schema: "https://example.com/veris.schema.json",
        checks: [],
      }),
    );
    const cfg = await loadConfig(dir);
    expect(cfg?.checks).toEqual([]);
    expect(cfg?.$schema).toBe("https://example.com/veris.schema.json");
  });

  it("rejects corrupt JSON instead of returning null", async () => {
    const dir = writeConfig("{invalid");
    await expect(loadConfig(dir)).rejects.toThrow(/malformed config at/);
  });

  it("rejects unreadable path (directory) instead of returning null", async () => {
    const root = mkdtempSync(join(tmpdir(), "veris-cfg-"));
    mkdirSync(join(root, ".veris", "config.json"), { recursive: true });
    await expect(loadConfig(root)).rejects.toThrow(/malformed config at/);
  });
});

describe("loadConfig — polyglot fields", () => {
  it("reads languages and tools overrides", async () => {
    const root = writeConfig(
      JSON.stringify({
        languages: { python: true, go: false },
        tools: { python: { lint: "flake8" } },
      }),
    );
    const cfg = await loadConfig(root);
    expect(cfg?.languages?.go).toBe(false);
    expect(cfg?.tools?.python?.lint).toBe("flake8");
  });
});

describe("loadConfig — validation", () => {
  it.each([
    "[]",
    "null",
    '"str"',
    "123",
    "true",
  ])("rejects non-object root: %s", async (raw) => {
    const root = writeConfig(raw);
    await expect(loadConfig(root)).rejects.toThrow(/expected a JSON object/);
  });

  it("rejects non-array checks", async () => {
    const root = writeConfig(JSON.stringify({ checks: "unit" }));
    await expect(loadConfig(root)).rejects.toThrow(/"checks" must be an array/);
  });

  it("rejects null checks", async () => {
    const root = writeConfig(JSON.stringify({ checks: null }));
    await expect(loadConfig(root)).rejects.toThrow(/"checks" must be an array/);
  });

  it("rejects unknown check IDs", async () => {
    const root = writeConfig(JSON.stringify({ checks: ["unitt"] }));
    await expect(loadConfig(root)).rejects.toThrow(/invalid check id "unitt"/);
  });

  it("rejects non-boolean languages values", async () => {
    const root = writeConfig(
      JSON.stringify({ languages: { python: "false" } }),
    );
    await expect(loadConfig(root)).rejects.toThrow(
      /"languages\.python" must be a boolean/,
    );
  });

  it("rejects unknown language keys", async () => {
    const root = writeConfig(
      JSON.stringify({ languages: { typescript: false } }),
    );
    await expect(loadConfig(root)).rejects.toThrow(
      /unknown language "typescript"/,
    );
  });

  it("rejects non-string tools overrides", async () => {
    const root = writeConfig(
      JSON.stringify({ tools: { python: { lint: 123 } } }),
    );
    await expect(loadConfig(root)).rejects.toThrow(
      /"tools\.python\.lint" must be a string/,
    );
  });

  it("rejects unknown language or capability keys in tools", async () => {
    const badLang = writeConfig(
      JSON.stringify({ tools: { rust: { lint: "clippy" } } }),
    );
    await expect(loadConfig(badLang)).rejects.toThrow(
      /unknown language "rust"/,
    );

    const badCap = writeConfig(
      JSON.stringify({ tools: { python: { format: "ruff" } } }),
    );
    await expect(loadConfig(badCap)).rejects.toThrow(
      /unknown capability "format"/,
    );
  });

  it("rejects unknown top-level keys", async () => {
    const root = writeConfig(JSON.stringify({ language: { python: true } }));
    await expect(loadConfig(root)).rejects.toThrow(/unknown key "language"/);
  });

  it("rejects non-string $schema", async () => {
    const root = writeConfig(JSON.stringify({ $schema: 123 }));
    await expect(loadConfig(root)).rejects.toThrow(
      /"\$schema" must be a string/,
    );
  });
});

describe("loadConfig — security", () => {
  it.each([
    "../../../../bin/sh",
    "bin/ruff",
    "..\\evil",
    "ruff..tool",
    ".hidden",
    "-flag",
    "",
  ])("rejects unsafe tool override path/name: %s", async (tool) => {
    const root = writeConfig(
      JSON.stringify({ tools: { python: { lint: tool } } }),
    );
    await expect(loadConfig(root)).rejects.toThrow(/invalid tool name/);
  });

  it.each([
    "__proto__",
    "constructor",
    "prototype",
  ])("rejects forbidden prototype key %s on root, languages, tools, and nested tool map", async (key) => {
    const rootPayload = writeConfig(`{"${key}": {}}`);
    await expect(loadConfig(rootPayload)).rejects.toThrow(/forbidden key/);

    const langPayload = writeConfig(`{"languages": {"${key}": true}}`);
    await expect(loadConfig(langPayload)).rejects.toThrow(/forbidden key/);

    const toolsPayload = writeConfig(`{"tools": {"${key}": {}}}`);
    await expect(loadConfig(toolsPayload)).rejects.toThrow(/forbidden key/);

    const nestedPayload = writeConfig(
      `{"tools": {"python": {"${key}": "ruff"}}}`,
    );
    await expect(loadConfig(nestedPayload)).rejects.toThrow(/forbidden key/);
  });

  it.each([
    "__proto__",
    "constructor",
    "toString",
    "valueOf",
  ])("rejects Object.prototype property name as tool override: %s", async (tool) => {
    const root = writeConfig(
      JSON.stringify({ tools: { python: { lint: tool } } }),
    );
    await expect(loadConfig(root)).rejects.toThrow(/invalid tool name/);
  });
});
