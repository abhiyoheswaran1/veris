import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { main } from "./index.js";
import {
  CI_ENV_VARS,
  isCIEnv,
  isWorkHintOptOut,
  shouldShowWorkHint,
  WORK_HINT_LINE,
} from "./work-hint.js";

const bareJsFixture = fileURLToPath(
  new URL("../../test/fixtures/bare-js", import.meta.url),
);

function withCleanEnv(
  overrides: Record<string, string | undefined>,
  fn: () => Promise<void>,
): Promise<void> {
  const keys = [...CI_ENV_VARS, "BASEFRAME_NO_WORK_HINT"];
  const saved = new Map<string, string | undefined>();
  for (const key of keys) {
    saved.set(key, process.env[key]);
    delete process.env[key];
  }
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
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
  vi.restoreAllMocks();
});

describe("work-hint unit logic", () => {
  it("exports the exact static work hint line", () => {
    expect(WORK_HINT_LINE).toBe(
      "Using this at work? https://www.baseframelabs.com/team (set BASEFRAME_NO_WORK_HINT=1 to hide)",
    );
  });

  it("shows on a local successful human-readable run", () => {
    expect(
      shouldShowWorkHint({
        args: ["doctor"],
        command: "doctor",
        env: {},
        exitCode: 0,
      }),
    ).toBe(true);
    expect(
      shouldShowWorkHint({
        args: ["doctor"],
        command: "doctor",
        env: {},
        exitCode: undefined,
      }),
    ).toBe(true);
  });

  it("detects all CI env vars and treats 0, false, and empty string as false", () => {
    for (const key of CI_ENV_VARS) {
      expect(isCIEnv({ [key]: "true" })).toBe(true);
      expect(isCIEnv({ [key]: "1" })).toBe(true);
      expect(
        shouldShowWorkHint({
          args: ["doctor"],
          command: "doctor",
          env: { [key]: "true" },
          exitCode: 0,
        }),
      ).toBe(false);
      expect(isCIEnv({ [key]: "0" })).toBe(false);
      expect(isCIEnv({ [key]: "false" })).toBe(false);
      expect(isCIEnv({ [key]: "FALSE" })).toBe(false);
      expect(isCIEnv({ [key]: "" })).toBe(false);
    }
    expect(isCIEnv({ JENKINS_URL: "https://ci.example.com" })).toBe(true);
    expect(
      shouldShowWorkHint({
        args: ["doctor"],
        command: "doctor",
        env: { CI: "0", GITHUB_ACTIONS: "false" },
        exitCode: 0,
      }),
    ).toBe(true);
  });

  it("respects BASEFRAME_NO_WORK_HINT opt-out values", () => {
    for (const val of ["1", "true", "TRUE", "yes", "Yes"]) {
      expect(isWorkHintOptOut({ BASEFRAME_NO_WORK_HINT: val })).toBe(true);
      expect(
        shouldShowWorkHint({
          args: ["doctor"],
          command: "doctor",
          env: { BASEFRAME_NO_WORK_HINT: val },
          exitCode: 0,
        }),
      ).toBe(false);
    }
    for (const val of ["0", "false", "no", ""]) {
      expect(isWorkHintOptOut({ BASEFRAME_NO_WORK_HINT: val })).toBe(false);
      expect(
        shouldShowWorkHint({
          args: ["doctor"],
          command: "doctor",
          env: { BASEFRAME_NO_WORK_HINT: val },
          exitCode: 0,
        }),
      ).toBe(true);
    }
  });

  it("hides on --no-work-hint, machine-readable flags, and non-interactive commands", () => {
    for (const flag of [
      "--no-work-hint",
      "--json",
      "--version",
      "-v",
      "--help",
      "-h",
    ]) {
      expect(
        shouldShowWorkHint({
          args: ["doctor", flag],
          command: "doctor",
          env: {},
          exitCode: 0,
        }),
      ).toBe(false);
    }
    for (const cmd of ["badge", "watch", "report"]) {
      expect(
        shouldShowWorkHint({
          args: [cmd],
          command: cmd,
          env: {},
          exitCode: 0,
        }),
      ).toBe(false);
      expect(
        shouldShowWorkHint({
          args: [cmd],
          env: {},
          exitCode: 0,
        }),
      ).toBe(false);
    }
  });

  it("hides on non-zero exit codes", () => {
    for (const exitCode of [1, 2]) {
      expect(
        shouldShowWorkHint({
          args: ["verify"],
          command: "verify",
          env: {},
          exitCode,
        }),
      ).toBe(false);
    }
  });
});

describe("work-hint CLI integration", () => {
  async function invokeCli(
    args: string[],
    envOverrides: Record<string, string | undefined> = {},
  ): Promise<{ stdout: string; stderr: string; exitCode: number | undefined }> {
    let stdout = "";
    let stderr = "";
    process.exitCode = undefined;
    vi.spyOn(process, "cwd").mockReturnValue(bareJsFixture);
    vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      stdout += String(chunk);
      return true;
    });
    vi.spyOn(process.stderr, "write").mockImplementation((chunk) => {
      stderr += String(chunk);
      return true;
    });
    vi.spyOn(console, "info").mockImplementation((...parts) => {
      stdout += `${parts.map(String).join(" ")}\n`;
    });

    await withCleanEnv(envOverrides, async () => {
      await main(["node", "veris", ...args]);
    });

    return {
      stdout,
      stderr,
      exitCode:
        typeof process.exitCode === "number" ? process.exitCode : undefined,
    };
  }

  it("prints the work hint ONCE locally on a successful human-readable run", async () => {
    const res = await invokeCli(["doctor"]);
    expect(res.exitCode).toBe(0);
    expect(res.stdout).toContain("VerisKit doctor");
    const occurrences = res.stdout.split(WORK_HINT_LINE).length - 1;
    expect(occurrences).toBe(1);
  });

  it("never prints the work hint when CI=true or GITHUB_ACTIONS=true", async () => {
    const ciRes = await invokeCli(["doctor"], { CI: "true" });
    expect(ciRes.exitCode).toBe(0);
    expect(ciRes.stdout).not.toContain(WORK_HINT_LINE);

    const ghaRes = await invokeCli(["doctor"], { GITHUB_ACTIONS: "true" });
    expect(ghaRes.exitCode).toBe(0);
    expect(ghaRes.stdout).not.toContain(WORK_HINT_LINE);
  });

  it("hides the work hint when BASEFRAME_NO_WORK_HINT=1", async () => {
    const res = await invokeCli(["doctor"], { BASEFRAME_NO_WORK_HINT: "1" });
    expect(res.exitCode).toBe(0);
    expect(res.stdout).not.toContain(WORK_HINT_LINE);
  });

  it("hides the work hint when --no-work-hint is passed", async () => {
    const res = await invokeCli(["doctor", "--no-work-hint"]);
    expect(res.exitCode).toBe(0);
    expect(res.stdout).toContain("VerisKit doctor");
    expect(res.stdout).not.toContain(WORK_HINT_LINE);
  });

  it("hides the work hint on non-zero exit runs", async () => {
    const unknownRes = await invokeCli(["not-a-real-command"]);
    expect(unknownRes.exitCode).toBe(1);
    expect(unknownRes.stdout).not.toContain(WORK_HINT_LINE);
    expect(unknownRes.stderr).not.toContain(WORK_HINT_LINE);

    const badEvidenceRes = await invokeCli(["evidence", "verify"]);
    expect(badEvidenceRes.exitCode).toBe(1);
    expect(badEvidenceRes.stdout).not.toContain(WORK_HINT_LINE);
    expect(badEvidenceRes.stderr).not.toContain(WORK_HINT_LINE);
  });

  it("hides the work hint on report, --help, and --version", async () => {
    const reportRes = await invokeCli(["report"]);
    expect(reportRes.exitCode).toBe(0);
    expect(reportRes.stdout).not.toContain(WORK_HINT_LINE);

    const helpRes = await invokeCli(["--help"]);
    expect(helpRes.stdout).toContain("Usage:");
    expect(helpRes.stdout).not.toContain(WORK_HINT_LINE);

    const versionRes = await invokeCli(["--version"]);
    expect(versionRes.stdout).toContain("veris/");
    expect(versionRes.stdout).not.toContain(WORK_HINT_LINE);
  });
});
