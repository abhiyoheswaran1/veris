import { describe, expect, it } from "vitest";
import { isPlain } from "./tty.js";
import { CI_ENV_VARS } from "./work-hint.js";

const ENV_KEYS = [...CI_ENV_VARS, "NO_COLOR", "TERM"] as const;

function withEnvAndTTY(
  isTTY: boolean | undefined,
  envOverrides: Record<string, string | undefined>,
  fn: () => void,
): void {
  const savedTTY = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");
  const savedEnv = new Map<string, string | undefined>();
  for (const key of ENV_KEYS) {
    savedEnv.set(key, process.env[key]);
    delete process.env[key];
  }
  for (const [key, value] of Object.entries(envOverrides)) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
  Object.defineProperty(process.stdout, "isTTY", {
    configurable: true,
    value: isTTY,
  });
  try {
    fn();
  } finally {
    if (savedTTY) {
      Object.defineProperty(process.stdout, "isTTY", savedTTY);
    } else {
      delete (process.stdout as { isTTY?: boolean }).isTTY;
    }
    for (const [key, value] of savedEnv) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  }
}

describe("isPlain", () => {
  it("returns false for a clean interactive TTY", () => {
    withEnvAndTTY(true, { TERM: "xterm-256color" }, () => {
      expect(isPlain()).toBe(false);
    });
  });

  it("returns true when stdout is not a TTY", () => {
    withEnvAndTTY(false, {}, () => {
      expect(isPlain()).toBe(true);
    });
    withEnvAndTTY(undefined, {}, () => {
      expect(isPlain()).toBe(true);
    });
  });

  it("returns true for CI environment variables even on a TTY", () => {
    for (const env of [
      { CI: "true" },
      { CI: "TRUE" },
      { CI: "yes" },
      { GITHUB_ACTIONS: "true" },
      { JENKINS_URL: "https://ci.example.com" },
      { GITLAB_CI: "true" },
      { CIRCLECI: "true" },
      { BUILDKITE: "true" },
      { TF_BUILD: "True" },
    ]) {
      withEnvAndTTY(true, env, () => {
        expect(isPlain()).toBe(true);
      });
    }
  });

  it("returns true when NO_COLOR is non-empty and false when empty", () => {
    withEnvAndTTY(true, { NO_COLOR: "1" }, () => {
      expect(isPlain()).toBe(true);
    });
    withEnvAndTTY(true, { NO_COLOR: "" }, () => {
      expect(isPlain()).toBe(false);
    });
  });

  it("returns true when TERM is dumb", () => {
    withEnvAndTTY(true, { TERM: "dumb" }, () => {
      expect(isPlain()).toBe(true);
    });
  });
});
