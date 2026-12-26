import type { VerificationRun } from "../core/model.js";
import { splitKey } from "../core/model.js";
import type { EvidenceRecord } from "../evidence/record.js";
import { renderMarkdown } from "../reporters/markdown.js";

export const MARKER = "<!-- veriskit-report -->";
export const MAX_COMMENT_LENGTH = 65_536;
export const MAX_CHECK_RUN_SUMMARY = 65_535;

const STATE_LABEL = {
  verified: "verified",
  failed: "failed",
  partial: "partial",
} as const;

function findOpenFence(text: string): string | null {
  let open: string | null = null;
  for (const line of text.split("\n")) {
    if (open === null) {
      const m = line.match(/^ {0,3}(`{3,})[^`]*$/);
      if (m?.[1]) open = m[1];
    } else {
      const m = line.match(/^ {0,3}(`{3,})[ \t\r]*$/);
      if (m?.[1] && m[1].length >= open.length) open = null;
    }
  }
  return open;
}

function safeSlice(text: string, cut: number): string {
  let end = cut;
  if (
    end > 0 &&
    end < text.length &&
    text.charCodeAt(end - 1) >= 0xd800 &&
    text.charCodeAt(end - 1) <= 0xdbff
  ) {
    end -= 1;
  }
  return text.slice(0, end);
}

export function truncateMarkdown(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  const detailsMatch = text.match(/(\n*<\/details>\s*)$/);
  const closingDetails = detailsMatch?.[1] ?? "";
  const notice = "\n\n_Output truncated to fit GitHub's size limit._\n";
  const baseOverhead = notice.length + closingDetails.length;
  let cut = Math.max(0, maxLen - baseOverhead);
  let head = safeSlice(text, cut);
  let openFence = findOpenFence(head);
  if (openFence) {
    const fenceClose = `\n${openFence}`;
    cut = Math.max(0, maxLen - baseOverhead - fenceClose.length);
    head = safeSlice(text, cut);
    openFence = findOpenFence(head);
    const close = openFence ? `\n${openFence}` : "";
    const out = `${head}${close}${notice}${closingDetails}`;
    return out.length <= maxLen ? out : safeSlice(out, maxLen);
  }
  const out = `${head}${notice}${closingDetails}`;
  return out.length <= maxLen ? out : safeSlice(out, maxLen);
}

export function renderComment(
  run: VerificationRun,
  record?: EvidenceRecord,
): string {
  const summary = run.results
    .filter((r) => r.status !== "skipped")
    .map((r) => `${splitKey(r.checkId).id} ${r.status}`)
    .join(" · ");
  const body = [
    MARKER,
    `**VerisKit: ${STATE_LABEL[run.verdict.state]}**`,
    "",
    summary,
    "",
    "<details><summary>Report</summary>",
    "",
    renderMarkdown(run, record),
    "",
    "</details>",
    "",
  ].join("\n");
  return truncateMarkdown(body, MAX_COMMENT_LENGTH);
}
