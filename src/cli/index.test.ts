import { afterEach, describe, expect, it, vi } from "vitest";
import { buildCli, main } from "./index.js";
import { CI_ENV_VARS, WORK_HINT_LINE } from "./work-hint.js";

const { runDoctorMock } = vi.hoisted(() => ({
  runDoctorMock: vi.fn<(root: string) => Promise<number>>(async () => 0),
}));

vi.mock("./commands/doctor.js", () => ({
  runDoctor: runDoctorMock,
}));

function withCleanWorkHintEnv<T>(fn: () => Promise<T>): Promise<T> {
  const keys = [...CI_ENV_VARS, "BASEFRAME_NO_WORK_HINT"];
  const saved = new Map<string, string | undefined>();
  for (const key of keys) {
    saved.set(key, process.env[key]);
    delete process.env[key];
  }
  return fn().finally(() => {
    for (const [key, value] of saved) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  });
}

afterEach(() => {
  process.exitCode = undefined;
  runDoctorMock.mockClear();
  vi.restoreAllMocks();
});

describe("cli", () => {
  it("exposes the package version", () => {
    const cli = buildCli();
    expect(cli.version).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it("outputs help when invoked with no arguments", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const err = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    await main(["node", "veris"]);
    expect(process.exitCode).toBeUndefined();
    expect(err).not.toHaveBeenCalled();
    expect(info.mock.calls.flat().join("\n")).toContain("Usage:");
  });

  it("exits 1 with an error message for unknown subcommands", async () => {
    const err = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    await main(["node", "veris", "not-a-real-command"]);
    expect(process.exitCode).toBe(1);
    expect(err.mock.calls.join("")).toContain("unknown command");
    expect(err.mock.calls.join("")).toContain("not-a-real-command");
  });

  it("exits 1 with Unknown option for unknown flags without a subcommand", async () => {
    const err = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    const out = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    await main(["node", "veris", "--unknown-flag"]);
    expect(process.exitCode).toBe(1);
    expect(err.mock.calls.join("")).toContain("Unknown option");
    expect(out).not.toHaveBeenCalled();

    process.exitCode = undefined;
    err.mockClear();
    out.mockClear();
    await main(["node", "veris", "--partial-ok"]);
    expect(process.exitCode).toBe(1);
    expect(err.mock.calls.join("")).toContain("Unknown option");
    expect(out).not.toHaveBeenCalled();
  });

  it("outputs help when only valid global options are passed without a subcommand", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const err = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    await main(["node", "veris", "--no-work-hint"]);
    expect(process.exitCode).toBeUndefined();
    expect(err).not.toHaveBeenCalled();
    expect(info.mock.calls.flat().join("\n")).toContain("Usage:");
  });

  it("outputs version without running the subcommand when --version or -v is passed with a subcommand", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const out = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    const err = vi.spyOn(process.stderr, "write").mockReturnValue(true);

    await withCleanWorkHintEnv(async () => {
      await main(["node", "veris", "doctor", "--version"]);
    });
    expect(runDoctorMock).not.toHaveBeenCalled();
    expect(process.exitCode).toBeUndefined();
    expect(err).not.toHaveBeenCalled();
    expect(info.mock.calls.flat().join("\n")).toContain("veris/");
    expect(out.mock.calls.join("")).not.toContain(WORK_HINT_LINE);

    info.mockClear();
    out.mockClear();
    err.mockClear();
    process.exitCode = undefined;

    await withCleanWorkHintEnv(async () => {
      await main(["node", "veris", "doctor", "-v"]);
    });
    expect(runDoctorMock).not.toHaveBeenCalled();
    expect(process.exitCode).toBeUndefined();
    expect(err).not.toHaveBeenCalled();
    expect(info.mock.calls.flat().join("\n")).toContain("veris/");
    expect(out.mock.calls.join("")).not.toContain(WORK_HINT_LINE);
  });

  it("exits 1 for unknown options passed to a subcommand", async () => {
    const err = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    const out = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    await withCleanWorkHintEnv(async () => {
      await main(["node", "veris", "doctor", "--bogus"]);
    });
    expect(process.exitCode).toBe(1);
    expect(err.mock.calls.join("")).toContain("Unknown option");
    expect(out.mock.calls.join("")).not.toContain(WORK_HINT_LINE);
    expect(runDoctorMock).not.toHaveBeenCalled();
  });

  it("exits 1 for missing required args on a subcommand", async () => {
    const err = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    const out = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    await withCleanWorkHintEnv(async () => {
      await main(["node", "veris", "evidence"]);
    });
    expect(process.exitCode).toBe(1);
    expect(err.mock.calls.join("")).toContain("missing required args");
    expect(out.mock.calls.join("")).not.toContain(WORK_HINT_LINE);
  });

  it("catches async command rejections inside main() and suppresses the work hint", async () => {
    const err = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    const out = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    runDoctorMock.mockRejectedValueOnce(new Error("async explosion"));
    await withCleanWorkHintEnv(async () => {
      await main(["node", "veris", "doctor"]);
    });
    expect(process.exitCode).toBe(1);
    expect(err.mock.calls.join("")).toContain("veris: async explosion");
    expect(err.mock.calls.join("")).not.toContain(WORK_HINT_LINE);
    expect(out.mock.calls.join("")).not.toContain(WORK_HINT_LINE);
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
