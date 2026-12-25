import { basename } from "node:path";
import pc from "picocolors";
import { isPlain } from "../cli/tty.js";
import type { CheckResult, VerificationRun } from "../core/model.js";
import type { EvidenceRecord } from "../evidence/record.js";
import { checkLabel, runSpansLanguages } from "./label.js";

const ESC = String.fromCharCode(0x1b);
const BEL = String.fromCharCode(0x07);
const ANSI_RE = new RegExp(
  `${ESC}(?:\\][^${BEL}${ESC}]*(?:${BEL}|${ESC}\\\\)|\\[[0-9;?]*[ -/]*[@-~])`,
  "g",
);

function stripAnsi(value: string): string {
  return value.replace(ANSI_RE, "");
}

function glyph(status: CheckResult["status"], plain: boolean): string {
  const map: Record<CheckResult["status"], string> = {
    passed: "✓",
    failed: "✗",
    skipped: "⊘",
    unknown: "?",
  };
  const g = map[status];
  if (plain) return g;
  if (status === "passed") return pc.green(g);
  if (status === "failed") return pc.red(g);
  return pc.dim(g);
}

function secs(ms: number): string {
  return ms === 0 ? "" : `${(ms / 1000).toFixed(1)}s`;
}

export function renderRun(
  run: VerificationRun,
  record?: EvidenceRecord,
): string {
  const plain = isPlain();
  const bold = (s: string) => (plain ? s : pc.bold(s));
  const dim = (s: string) => (plain ? s : pc.dim(s));
  const lines: string[] = [];
  const scoped = run.scope?.kind;
  if (scoped) {
    lines.push(bold(`VerisKit — ${scoped}`));
    lines.push("");
    lines.push(`Scope       ${run.scope?.changedCount ?? 0} changed file(s)`);
  } else {
    lines.push(bold("VerisKit"));
    lines.push("");
    lines.push(`Project     ${basename(run.project.root) || run.project.root}`);
    lines.push(`Risk        ${dim("—")}`);
  }
  lines.push("");
  lines.push("Checks");
  const showLang = runSpansLanguages(run.results);
  for (const r of run.results) {
    const g = glyph(r.status, plain); // always reflect the real status — cached failures stay ✗
    const dur = secs(r.durationMs);
    const detail =
      r.status === "skipped"
        ? dim(`skipped — ${r.summary}`)
        : r.cached
          ? dim(`⟳ cached · ${dur || "—"}`)
          : r.status === "unknown"
            ? dim(`${r.summary || "unknown"}${dur ? ` · ${dur}` : ""}`)
            : dur;
    const label = checkLabel(r.checkId, showLang);
    lines.push(
      detail
        ? `  ${g} ${label.padEnd(showLang ? 16 : 14)} ${detail}`
        : `  ${g} ${label}`,
    );
    if (r.outputTail) {
      const cleaned = (plain ? stripAnsi(r.outputTail) : r.outputTail)
        .replace(/\r?\n|\r/g, "\n")
        .replace(/\n+$/, "");
      if (cleaned) {
        for (const tail of cleaned.split("\n")) {
          lines.push(dim(`    ${tail}`));
        }
      }
    }
  }
  lines.push("");
  lines.push("Result");
  const label =
    run.verdict.state === "verified"
      ? scoped
        ? "✓ Affected checks passed"
        : "✓ Verified"
      : run.verdict.state === "failed"
        ? scoped
          ? "✗ Affected checks failed"
          : "✗ Failed"
        : scoped
          ? "▲ Affected: partial"
          : "▲ Partial";
  const color =
    run.verdict.state === "verified"
      ? pc.green
      : run.verdict.state === "failed"
        ? pc.red
        : pc.yellow;
  lines.push(`  ${plain ? label : color(label)}`);
  if (record?.git) {
    const g = record.git;
    lines.push("");
    lines.push(
      `Commit      ${g.commit.slice(0, 7)} ${g.dirty ? "· tree dirty" : "· tree clean"}`,
    );
  }
  if (run.reportRef) {
    lines.push("");
    lines.push("Report");
    lines.push(`  ${run.reportRef}`);
  }
  return lines.join("\n");
}
