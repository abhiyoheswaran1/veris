import { randomBytes } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { readFile, rename, unlink, writeFile } from "node:fs/promises";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path";
import type { VerificationRun } from "../core/model.js";
import { ensureDir, readJsonIfExists } from "../util/fs-safe.js";
import type { Attestation } from "./attestation.js";
import type { AttestationV2 } from "./dsse.js";
import type { EvidenceRecord } from "./record.js";
import { sha256 } from "./record.js";

let counter = 0;

function isSafeSegment(value: string): boolean {
  if (
    value.length === 0 ||
    value === "." ||
    value === ".." ||
    value.includes("/") ||
    value.includes("\\") ||
    value.includes("\0")
  ) {
    return false;
  }
  return true;
}

function resolveInside(base: string, segment: string, label: string): string {
  if (!isSafeSegment(segment)) {
    throw new Error(`invalid ${label}: ${JSON.stringify(segment)}`);
  }
  const baseResolved = resolve(base);
  const target = resolve(baseResolved, segment);
  const rel = relative(baseResolved, target);
  if (
    rel.length === 0 ||
    rel === ".." ||
    rel.startsWith(`..${sep}`) ||
    isAbsolute(rel)
  ) {
    throw new Error(`invalid ${label}: ${JSON.stringify(segment)}`);
  }
  return target;
}

async function atomicWriteFile(
  targetPath: string,
  content: string,
): Promise<void> {
  const tmpPath = join(
    dirname(targetPath),
    `.${basename(targetPath)}.${process.pid}.${randomBytes(8).toString("hex")}.tmp`,
  );
  try {
    await writeFile(tmpPath, content, "utf8");
    await rename(tmpPath, targetPath);
  } catch (err) {
    try {
      await unlink(tmpPath);
    } catch {
      // ignore cleanup failure if temp file was never created
    }
    throw err;
  }
}

function logFileName(checkId: string): string {
  if (!isSafeSegment(checkId)) {
    throw new Error(`invalid check id: ${JSON.stringify(checkId)}`);
  }
  return `${checkId.replace(/:/g, "-")}.log`;
}

export function newRunId(): string {
  counter += 1;
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  return `${stamp}-${counter}`;
}

export async function createRunDir(root: string, id: string): Promise<string> {
  const dir = resolveInside(join(root, ".veris", "runs"), id, "run id");
  await ensureDir(dir);
  return dir;
}

export async function writeLog(
  runDir: string,
  checkId: string,
  content: string,
): Promise<string> {
  const ref = resolveInside(runDir, logFileName(checkId), "check id");
  await atomicWriteFile(ref, content);
  return ref;
}

export async function writeReport(
  root: string,
  id: string,
  markdown: string,
): Promise<string> {
  if (!isSafeSegment(id)) {
    throw new Error(`invalid report id: ${JSON.stringify(id)}`);
  }
  const dir = join(root, ".veris", "reports");
  const ref = resolveInside(dir, `verify-${id}.md`, "report id");
  await ensureDir(dir);
  await atomicWriteFile(ref, markdown);
  return ref;
}

export async function writeEvidence(
  runDir: string,
  record: EvidenceRecord,
): Promise<string> {
  const ref = join(runDir, "evidence.json");
  await atomicWriteFile(ref, `${JSON.stringify(record, null, 2)}\n`);
  return ref;
}

export async function digestLogs(
  run: VerificationRun,
): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const r of run.results) {
    if (!r.logRef) continue;
    try {
      out[r.checkId] = sha256(await readFile(r.logRef, "utf8"));
    } catch {
      // log missing: leave this check without a digest
    }
  }
  return out;
}

export async function readRunLogs(
  runDir: string,
  checkIds: string[],
): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const id of checkIds) {
    if (typeof id !== "string" || !isSafeSegment(id)) continue;
    try {
      const ref = resolveInside(runDir, logFileName(id), "check id");
      out[id] = await readFile(ref, "utf8");
    } catch {
      // no log for this check
    }
  }
  return out;
}

export function latestRunDir(root: string): string | null {
  const runs = join(root, ".veris", "runs");
  try {
    const dirs = readdirSync(runs, { withFileTypes: true })
      .filter(
        (d) =>
          d.isDirectory() &&
          d.name !== "watch" &&
          existsSync(join(runs, d.name, "evidence.json")),
      )
      .map((d) => d.name)
      .sort();
    const latest = dirs.at(-1);
    return latest ? join(runs, latest) : null;
  } catch {
    return null;
  }
}

export async function ensureEvidenceDir(root: string): Promise<string> {
  const dir = join(root, ".veris", "evidence");
  await ensureDir(dir);
  return dir;
}

export function attestationsDir(root: string): string {
  return join(root, ".veris", "attestations");
}

export async function writeAttestation(
  root: string,
  id: string,
  att: Attestation | AttestationV2,
): Promise<string> {
  if (!isSafeSegment(id)) {
    throw new Error(`invalid attestation id: ${JSON.stringify(id)}`);
  }
  const dir = attestationsDir(root);
  const ref = resolveInside(dir, `${id}.att.json`, "attestation id");
  await ensureDir(dir);
  await atomicWriteFile(ref, `${JSON.stringify(att, null, 2)}\n`);
  return ref;
}

export function latestAttestation(
  root: string,
): { path: string; att: Attestation | AttestationV2 } | null {
  try {
    const files = readdirSync(attestationsDir(root))
      .filter((f) => f.endsWith(".att.json"))
      .sort();
    const latest = files.at(-1);
    if (!latest) return null;
    const path = join(attestationsDir(root), latest);
    return {
      path,
      att: JSON.parse(readFileSync(path, "utf8")) as
        | Attestation
        | AttestationV2,
    };
  } catch {
    return null;
  }
}

export async function readLatestRecord(
  root: string,
): Promise<EvidenceRecord | null> {
  const dir = latestRunDir(root);
  if (!dir) return null;
  return readJsonIfExists<EvidenceRecord>(join(dir, "evidence.json"));
}
