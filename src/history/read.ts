import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { EVIDENCE_SCHEMA, type EvidenceRecord } from "../evidence/record.js";

function isReadableRecord(value: unknown): value is EvidenceRecord {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const rec = value as Record<string, unknown>;
  if (rec.schema !== EVIDENCE_SCHEMA) return false;
  if (typeof rec.startedAt !== "string") return false;
  if (
    rec.verdict === null ||
    typeof rec.verdict !== "object" ||
    Array.isArray(rec.verdict) ||
    typeof (rec.verdict as Record<string, unknown>).state !== "string"
  ) {
    return false;
  }
  return Array.isArray(rec.checks);
}

export function loadRuns(root: string, limit = 20): EvidenceRecord[] {
  if (Number.isNaN(limit) || limit <= 0) return [];
  const runs = join(root, ".veris", "runs");
  let names: string[];
  try {
    names = readdirSync(runs, { withFileTypes: true })
      .filter((d) => d.isDirectory() && d.name !== "watch")
      .map((d) => d.name);
  } catch {
    return [];
  }
  const records: EvidenceRecord[] = [];
  for (const name of names) {
    try {
      const rec: unknown = JSON.parse(
        readFileSync(join(runs, name, "evidence.json"), "utf8"),
      );
      if (isReadableRecord(rec)) records.push(rec);
    } catch {
      // skip unreadable/invalid records
    }
  }
  records.sort((a, b) =>
    a.startedAt < b.startedAt ? 1 : a.startedAt > b.startedAt ? -1 : 0,
  );
  return limit === Number.POSITIVE_INFINITY
    ? records
    : records.slice(0, Math.floor(limit));
}
