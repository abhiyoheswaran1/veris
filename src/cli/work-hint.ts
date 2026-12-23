export const WORK_HINT_LINE =
  "Using this at work? https://www.baseframelabs.com/team (set BASEFRAME_NO_WORK_HINT=1 to hide)";

export const CI_ENV_VARS = [
  "CI",
  "GITHUB_ACTIONS",
  "GITLAB_CI",
  "CIRCLECI",
  "BUILDKITE",
  "JENKINS_URL",
  "TF_BUILD",
] as const;

const SUPPRESSED_FLAGS = new Set([
  "--no-work-hint",
  "--json",
  "--version",
  "-v",
  "--help",
  "-h",
]);

const SUPPRESSED_COMMANDS = new Set(["badge", "watch", "report"]);

export function isCIEnv(env: NodeJS.ProcessEnv = process.env): boolean {
  for (const name of CI_ENV_VARS) {
    const raw = env[name];
    if (raw === undefined) continue;
    const normalized = raw.trim().toLowerCase();
    if (normalized !== "" && normalized !== "0" && normalized !== "false") {
      return true;
    }
  }
  return false;
}

export function isWorkHintOptOut(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const raw = env.BASEFRAME_NO_WORK_HINT;
  if (raw === undefined) return false;
  const normalized = raw.trim().toLowerCase();
  return normalized === "1" || normalized === "true" || normalized === "yes";
}

export interface WorkHintOptions {
  args?: readonly string[];
  command?: string;
  env?: NodeJS.ProcessEnv;
  exitCode?: number | string | null | undefined;
}

export function shouldShowWorkHint(options: WorkHintOptions = {}): boolean {
  const { args = [], command, env = process.env, exitCode } = options;

  if (exitCode !== undefined && exitCode !== null && Number(exitCode) !== 0) {
    return false;
  }

  if (isCIEnv(env) || isWorkHintOptOut(env)) {
    return false;
  }

  let firstPositional: string | undefined;
  for (const arg of args) {
    if (arg === "--") break;
    if (SUPPRESSED_FLAGS.has(arg) || arg === "--work-hint=false") {
      return false;
    }
    if (!firstPositional && !arg.startsWith("-")) {
      firstPositional = arg;
    }
  }

  const effectiveCommand = command ?? firstPositional;
  if (effectiveCommand && SUPPRESSED_COMMANDS.has(effectiveCommand)) {
    return false;
  }

  return true;
}
