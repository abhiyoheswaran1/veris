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
        ? [{ id: 9, body: "old <!-- veriskit-report --> x" }]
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
          return [{ id: 105, body: "prev <!-- veriskit-report -->" }];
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
});
