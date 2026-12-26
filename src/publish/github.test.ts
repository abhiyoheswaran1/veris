import { afterEach, describe, expect, it, vi } from "vitest";
import type { PublishContext } from "./context.js";
import { createCheckRun, GitHubApiError, upsertComment } from "./github.js";

const ctx: PublishContext = {
  owner: "acme",
  repo: "widgets",
  token: "sekret",
  prNumber: 42,
  headSha: "abc123",
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function mockFetch(handlers: (url: string, init: RequestInit) => unknown) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit = {}) => {
      calls.push({ url, init });
      const body = handlers(url, init);
      return { ok: true, status: 200, json: async () => body };
    }),
  );
  return calls;
}

describe("upsertComment", () => {
  it("PATCHes an existing marked comment", async () => {
    const calls = mockFetch((_url, init) =>
      init.method === undefined || init.method === "GET"
        ? [{ id: 9, body: "<!-- veriskit-report -->\nold body" }]
        : {},
    );
    await upsertComment(ctx, "new body");
    const patch = calls.find((c) => c.init.method === "PATCH");
    expect(patch?.url).toContain("/issues/comments/9");
  });

  it("POSTs a new comment when none is marked", async () => {
    const calls = mockFetch((_url, init) =>
      init.method === undefined || init.method === "GET" ? [] : {},
    );
    await upsertComment(ctx, "new body");
    const post = calls.find((c) => c.init.method === "POST");
    expect(post?.url).toContain("/issues/42/comments");
  });

  it("paginates PR comments past 100 to find and PATCH an existing marked comment", async () => {
    const page1 = Array.from({ length: 100 }, (_, i) => ({
      id: i + 1,
      body: `comment ${i + 1}`,
    }));
    const calls = mockFetch((url, init) => {
      if (init.method === undefined || init.method === "GET") {
        const page = new URL(url).searchParams.get("page");
        if (page === "1") return page1;
        if (page === "2") {
          return [{ id: 105, body: "<!-- veriskit-report -->\nprev" }];
        }
        return [];
      }
      return {};
    });
    await upsertComment(ctx, "updated body");
    const patch = calls.find((c) => c.init.method === "PATCH");
    expect(patch?.url).toContain("/issues/comments/105");
    expect(calls.some((c) => c.init.method === "POST")).toBe(false);
  });

  it("respects GITHUB_API_URL for GitHub Enterprise Server", async () => {
    vi.stubEnv("GITHUB_API_URL", "https://ghe.example.com/api/v3/");
    const calls = mockFetch((_url, init) =>
      init.method === undefined || init.method === "GET" ? [] : {},
    );
    await upsertComment(ctx, "new body");
    expect(calls[0]?.url).toMatch(
      /^https:\/\/ghe\.example\.com\/api\/v3\/repos\/acme\/widgets\/issues\/42\/comments/,
    );
    expect(calls[1]?.url).toBe(
      "https://ghe.example.com/api/v3/repos/acme/widgets/issues/42/comments",
    );
  });

  it("ignores non-bot comments and comments that only mention the marker mid-body", async () => {
    const calls = mockFetch((_url, init) =>
      init.method === undefined || init.method === "GET"
        ? [
            {
              id: 1,
              body: "quoting <!-- veriskit-report --> in a review",
              user: { type: "Bot" },
            },
            {
              id: 2,
              body: "<!-- veriskit-report -->\nspoofed by human",
              user: { type: "User" },
            },
          ]
        : {},
    );
    await upsertComment(ctx, "<!-- veriskit-report -->\nreal");
    expect(calls.some((c) => c.init.method === "PATCH")).toBe(false);
    expect(calls.some((c) => c.init.method === "POST")).toBe(true);

    const botCalls = mockFetch((_url, init) =>
      init.method === undefined || init.method === "GET"
        ? [
            {
              id: 77,
              body: "  <!-- veriskit-report -->\nold bot report",
              user: { type: "Bot" },
            },
          ]
        : {},
    );
    await upsertComment(ctx, "<!-- veriskit-report -->\nupdated");
    const patch = botCalls.find((c) => c.init.method === "PATCH");
    expect(patch?.url).toContain("/issues/comments/77");
  });

  it("truncates oversized 100KB comment bodies to <= 65536 chars while preserving </details>", async () => {
    const calls = mockFetch((_url, init) =>
      init.method === undefined || init.method === "GET" ? [] : {},
    );
    const huge = `<!-- veriskit-report -->\n<details>\n\`\`\`\n${"a".repeat(100_000)}\n\`\`\`\n</details>\n`;
    await upsertComment(ctx, huge);
    const post = calls.find((c) => c.init.method === "POST");
    const sent = JSON.parse(String(post?.init.body)) as { body: string };
    expect(sent.body.length).toBeLessThanOrEqual(65_536);
    expect(sent.body.trimEnd().endsWith("</details>")).toBe(true);
  });

  it("redacts ctx.token and GitHub token patterns from comment body", async () => {
    const calls = mockFetch((_url, init) =>
      init.method === undefined || init.method === "GET" ? [] : {},
    );
    const ghPat = `ghp_${"A".repeat(24)}`;
    await upsertComment(
      ctx,
      `leaked ${ctx.token} and ${ghPat} and ${ctx.token}`,
    );
    const post = calls.find((c) => c.init.method === "POST");
    const raw = String(post?.init.body);
    expect(raw).not.toContain(ctx.token);
    expect(raw).not.toContain(ghPat);
    expect(raw).toContain("[REDACTED]");
  });
});

describe("createCheckRun", () => {
  it("posts a completed check run with the conclusion", async () => {
    const calls = mockFetch(() => ({}));
    await createCheckRun(ctx, {
      name: "VerisKit",
      conclusion: "success",
      title: "VerisKit: verified",
      summary: "all good",
    });
    const post = calls.find((c) => c.init.method === "POST");
    expect(post?.url).toContain("/check-runs");
    expect(String(post?.init.body)).toContain("success");
  });

  it("truncates oversized 100KB check run summary to <= 65535 chars", async () => {
    const calls = mockFetch(() => ({}));
    await createCheckRun(ctx, {
      name: "VerisKit",
      conclusion: "failure",
      title: "VerisKit: failed",
      summary: `\`\`\`\n${"b".repeat(100_000)}\n\`\`\``,
    });
    const post = calls.find((c) => c.init.method === "POST");
    const sent = JSON.parse(String(post?.init.body)) as {
      output: { summary: string };
    };
    expect(sent.output.summary.length).toBeLessThanOrEqual(65_535);
    const fenceLines = sent.output.summary
      .split("\n")
      .filter((l) => /^`{3,}$/.test(l));
    expect(fenceLines.length % 2).toBe(0);
  });

  it("redacts ctx.token from check run title and summary", async () => {
    const calls = mockFetch(() => ({}));
    await createCheckRun(ctx, {
      name: "VerisKit",
      conclusion: "failure",
      title: `VerisKit failed with ${ctx.token}`,
      summary: `outputTail leaked https://x-access-token:${ctx.token}@github.com/acme/widgets.git`,
    });
    const post = calls.find((c) => c.init.method === "POST");
    const raw = String(post?.init.body);
    expect(raw).not.toContain(ctx.token);
    expect(raw).toContain("[REDACTED]");
  });
});

describe("GitHubApiError", () => {
  it("throws on a non-2xx and never includes the token", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: false, status: 403, json: async () => ({}) })),
    );
    await expect(upsertComment(ctx, "x")).rejects.toBeInstanceOf(
      GitHubApiError,
    );
    await upsertComment(ctx, "x").catch((e: GitHubApiError) => {
      expect(e.message).not.toContain("sekret");
      expect(e.status).toBe(403);
    });
  });

  it("surfaces GitHub's error message but not the token", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: false,
        status: 403,
        json: async () => ({
          message: "Resource not accessible by integration",
        }),
      })),
    );
    await expect(upsertComment(ctx, "x")).rejects.toThrow(
      "Resource not accessible by integration",
    );
    await upsertComment(ctx, "x").catch((e: GitHubApiError) => {
      expect(e.message).not.toContain("sekret");
    });
  });

  it("redacts ctx.token when echoed in an error response message", async () => {
    expect.assertions(3);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: false,
        status: 401,
        json: async () => ({
          message: `Bad credentials for token ${ctx.token}`,
        }),
      })),
    );
    await upsertComment(ctx, "x").catch((e: GitHubApiError) => {
      expect(e).toBeInstanceOf(GitHubApiError);
      expect(e.message).not.toContain(ctx.token);
      expect(e.message).toContain("[REDACTED]");
    });
  });

  it("passes an AbortSignal timeout to fetch", async () => {
    const calls = mockFetch(() => []);
    await upsertComment(ctx, "x");
    expect(calls[0]?.init.signal).toBeInstanceOf(AbortSignal);
  });

  it("includes field-level errors from 422 Validation Failed responses", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: false,
        status: 422,
        json: async () => ({
          message: "Validation Failed",
          errors: [{ field: "head_sha", code: "invalid" }],
        }),
      })),
    );
    await expect(
      createCheckRun(ctx, {
        name: "VerisKit",
        conclusion: "success",
        title: "ok",
        summary: "ok",
      }),
    ).rejects.toThrow(/Validation Failed.*head_sha.*invalid/);
  });
});
