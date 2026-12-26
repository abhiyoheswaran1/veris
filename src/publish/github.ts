import {
  MARKER,
  MAX_CHECK_RUN_SUMMARY,
  MAX_COMMENT_LENGTH,
  truncateMarkdown,
} from "./comment.js";
import type { PublishContext } from "./context.js";

export class GitHubApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "GitHubApiError";
    this.status = status;
  }
}

function headers(token: string): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": "veriskit",
    "Content-Type": "application/json",
  };
}

function apiBase(): string {
  return (process.env.GITHUB_API_URL || "https://api.github.com").replace(
    /\/+$/,
    "",
  );
}

const GITHUB_TIMEOUT_MS = 15_000;
const GH_TOKEN_RE =
  /\b(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g;

function redactToken(text: string, token: string): string {
  const out = token.length >= 6 ? text.replaceAll(token, "[REDACTED]") : text;
  return out.replace(GH_TOKEN_RE, "[REDACTED]");
}

async function gh(
  method: string,
  url: string,
  token: string,
  body?: unknown,
): Promise<unknown> {
  const res = await fetch(url, {
    method,
    headers: headers(token),
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS),
  });
  if (!res.ok) {
    // Surface GitHub's own error message (e.g. "Resource not accessible by
    // integration" for a missing permission) so a failure is diagnosable,
    // while scrubbing any echoed token.
    const base = apiBase();
    const path = url.startsWith(base) ? url.slice(base.length) : url;
    let detail = "";
    try {
      const errBody = (await res.json()) as {
        message?: string;
        errors?: Array<
          string | { message?: string; field?: string; code?: string }
        >;
      };
      const parts: string[] = [];
      if (errBody?.message) parts.push(errBody.message);
      if (Array.isArray(errBody?.errors) && errBody.errors.length > 0) {
        const errDetails = errBody.errors
          .map((e) => {
            if (typeof e === "string") return e;
            if (!e || typeof e !== "object") return "";
            if (e.message)
              return e.field ? `${e.field}: ${e.message}` : e.message;
            if (e.field && e.code) return `${e.field} (${e.code})`;
            return e.field ?? e.code ?? "";
          })
          .filter(Boolean);
        if (errDetails.length > 0) parts.push(`[${errDetails.join("; ")}]`);
      }
      if (parts.length > 0) detail = `: ${parts.join(" ")}`;
    } catch {
      // no JSON error body
    }
    throw new GitHubApiError(
      res.status,
      redactToken(
        `GitHub API ${method} ${path} -> ${res.status}${detail}`,
        token,
      ),
    );
  }
  return res.status === 204 ? null : res.json();
}

function repoBase(ctx: PublishContext): string {
  return `${apiBase()}/repos/${ctx.owner}/${ctx.repo}`;
}

const MAX_COMMENT_PAGES = 50;

interface IssueComment {
  id: number;
  body?: string;
  user?: { type?: string } | null;
}

export async function upsertComment(
  ctx: PublishContext,
  body: string,
): Promise<void> {
  const safeBody = truncateMarkdown(
    redactToken(body, ctx.token),
    MAX_COMMENT_LENGTH,
  );
  const base = repoBase(ctx);
  let existing: IssueComment | undefined;
  for (let page = 1; page <= MAX_COMMENT_PAGES; page += 1) {
    const comments = (await gh(
      "GET",
      `${base}/issues/${ctx.prNumber}/comments?per_page=100&page=${page}`,
      ctx.token,
    )) as IssueComment[];
    if (!Array.isArray(comments)) break;
    existing = comments.find(
      (c) =>
        (c.body ?? "").trimStart().startsWith(MARKER) &&
        (!c.user || c.user.type === "Bot"),
    );
    if (existing || comments.length < 100) break;
  }
  if (existing) {
    await gh("PATCH", `${base}/issues/comments/${existing.id}`, ctx.token, {
      body: safeBody,
    });
  } else {
    await gh("POST", `${base}/issues/${ctx.prNumber}/comments`, ctx.token, {
      body: safeBody,
    });
  }
}

export async function createCheckRun(
  ctx: PublishContext,
  opts: { name: string; conclusion: string; title: string; summary: string },
): Promise<void> {
  await gh("POST", `${repoBase(ctx)}/check-runs`, ctx.token, {
    name: opts.name,
    head_sha: ctx.headSha,
    status: "completed",
    conclusion: opts.conclusion,
    output: {
      title: redactToken(opts.title, ctx.token),
      summary: truncateMarkdown(
        redactToken(opts.summary, ctx.token),
        MAX_CHECK_RUN_SUMMARY,
      ),
    },
  });
}
