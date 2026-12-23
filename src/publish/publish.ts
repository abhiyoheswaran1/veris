import type { VerificationRun } from "../core/model.js";
import type { EvidenceRecord } from "../evidence/record.js";
import { renderMarkdown } from "../reporters/markdown.js";
import { renderComment } from "./comment.js";
import { resolvePublishContext } from "./context.js";
import { createCheckRun, GitHubApiError, upsertComment } from "./github.js";

const CONCLUSION = {
  verified: "success",
  failed: "failure",
  partial: "neutral",
} as const;

function formatPublishFailure(
  target: "PR comment" | "check run",
  err: unknown,
): string {
  const msg = err instanceof Error ? err.message : String(err);
  if (err instanceof GitHubApiError && err.status === 403) {
    const perm =
      target === "PR comment" ? "pull-requests: write" : "checks: write";
    return `${target} failed: ${msg} (hint: grant \`${perm}\` in workflow permissions; fork PRs receive read-only tokens)`;
  }
  return `${target} failed: ${msg}`;
}

export async function publishToGitHub(
  run: VerificationRun,
  record?: EvidenceRecord,
): Promise<void> {
  const ctx = resolvePublishContext();
  if (!ctx) {
    process.stdout.write(
      "veris: --github set but no GitHub PR context found (need GITHUB_TOKEN + a pull_request event); skipping publish.\n",
    );
    return;
  }
  const [commentRes, checkRes] = await Promise.allSettled([
    upsertComment(ctx, renderComment(run, record)),
    createCheckRun(ctx, {
      name: "VerisKit",
      conclusion: CONCLUSION[run.verdict.state],
      title: `VerisKit: ${run.verdict.state}`,
      summary: renderMarkdown(run, record),
    }),
  ]);

  const commentOk = commentRes.status === "fulfilled";
  const checkOk = checkRes.status === "fulfilled";

  if (commentOk && checkOk) {
    process.stdout.write(
      `veris: published the verdict to PR #${ctx.prNumber}\n`,
    );
    return;
  }

  if (commentOk && checkRes.status === "rejected") {
    process.stdout.write(
      `veris: published PR comment to PR #${ctx.prNumber} (check run failed)\n`,
    );
    process.stderr.write(
      `veris: GitHub publish — ${formatPublishFailure("check run", checkRes.reason)}\n`,
    );
    return;
  }

  if (checkOk && commentRes.status === "rejected") {
    process.stdout.write(
      `veris: published check run to PR #${ctx.prNumber} (PR comment failed)\n`,
    );
    process.stderr.write(
      `veris: GitHub publish — ${formatPublishFailure("PR comment", commentRes.reason)}\n`,
    );
    return;
  }

  const failures: string[] = [];
  if (commentRes.status === "rejected") {
    failures.push(formatPublishFailure("PR comment", commentRes.reason));
  }
  if (checkRes.status === "rejected") {
    failures.push(formatPublishFailure("check run", checkRes.reason));
  }
  process.stderr.write(
    `veris: GitHub publish failed:\n${failures.map((f) => `  - ${f}`).join("\n")}\n`,
  );
}
