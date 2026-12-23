import { afterEach, describe, expect, it, vi } from "vitest";
import { buildCli, main } from "./index.js";

afterEach(() => {
  process.exitCode = undefined;
  vi.restoreAllMocks();
});

describe("cli", () => {
  it("exposes the package version", () => {
    const cli = buildCli();
    expect(cli.version).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it("exits 1 with an error message for unknown subcommands", async () => {
    const err = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    await main(["node", "veris", "not-a-real-command"]);
    expect(process.exitCode).toBe(1);
    expect(err.mock.calls.join("")).toContain("unknown command");
    expect(err.mock.calls.join("")).toContain("not-a-real-command");
  });

  it("catches async command rejections cleanly", async () => {
    const { raw } = buildCli();
    raw.command("boom", "fail async").action(async () => {
      throw new Error("async explosion");
    });
    raw.parse(["node", "veris", "boom"], { run: false });
    await expect(raw.runMatchedCommand()).rejects.toThrow("async explosion");
  });
});
