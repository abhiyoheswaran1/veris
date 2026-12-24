import { type ChildProcess, spawn } from "node:child_process";

export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
  durationMs: number;
  timedOut: boolean;
}

export interface ExecOptions {
  cwd?: string;
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
}

function quoteWinCmdArg(arg: string): string {
  // Double backslashes preceding a quote or the end of the string, escape
  // embedded quotes for C runtime parsing, and neutralize cmd.exe `%`
  // environment variable expansion outside quotes.
  const escaped = arg
    .replace(/(\\*)"/g, '$1$1\\"')
    .replace(/(\\+)$/, "$1$1")
    .replace(/%/g, '"^%"');
  return `"${escaped}"`;
}

export function prepareSpawn(
  cmd: string,
  args: string[],
  platform: NodeJS.Platform = process.platform,
  comSpec: string = process.env.ComSpec || "cmd.exe",
): { command: string; args: string[]; windowsVerbatimArguments?: boolean } {
  if (platform === "win32" && /\.(cmd|bat)$/i.test(cmd)) {
    const cmdLine = [cmd, ...args].map(quoteWinCmdArg).join(" ");
    return {
      command: comSpec,
      args: ["/d", "/s", "/c", `"${cmdLine}"`],
      windowsVerbatimArguments: true,
    };
  }
  return { command: cmd, args };
}

export function exec(
  cmd: string,
  args: string[],
  opts: ExecOptions = {},
): Promise<ExecResult> {
  return new Promise((resolve) => {
    const start = performance.now();
    const spec = prepareSpawn(cmd, args);
    const isPosix = process.platform !== "win32";
    let child: ChildProcess;
    try {
      child = spawn(spec.command, spec.args, {
        cwd: opts.cwd,
        env: opts.env ?? process.env,
        shell: false,
        detached: isPosix,
        windowsVerbatimArguments: spec.windowsVerbatimArguments,
      });
    } catch (err) {
      resolve({
        code: 127,
        stdout: "",
        stderr:
          err instanceof Error && err.message
            ? err.message
            : `failed to spawn ${cmd}`,
        durationMs: Math.round(performance.now() - start),
        timedOut: false,
      });
      return;
    }

    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let settled = false;

    const finish = (code: number, fallbackStderr?: string): void => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve({
        code,
        stdout,
        stderr: fallbackStderr ?? stderr,
        durationMs: Math.round(performance.now() - start),
        timedOut,
      });
    };

    const timer = opts.timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          if (child.pid !== undefined) {
            if (isPosix) {
              try {
                process.kill(-child.pid, "SIGKILL");
              } catch {
                try {
                  child.kill("SIGKILL");
                } catch {
                  // process already exited
                }
              }
            } else {
              try {
                spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
                  stdio: "ignore",
                  windowsHide: true,
                });
              } catch {
                try {
                  child.kill("SIGKILL");
                } catch {
                  // process already exited
                }
              }
            }
          }
          child.stdout?.destroy();
          child.stderr?.destroy();
        }, opts.timeoutMs)
      : null;

    child.stdout?.on("data", (d) => {
      stdout += d.toString();
    });
    child.stderr?.on("data", (d) => {
      stderr += d.toString();
    });
    child.on("exit", (code) => {
      if (timedOut) {
        finish(code ?? 1);
      }
    });
    child.on("close", (code) => {
      finish(code ?? 1);
    });
    child.on("error", (err) => {
      finish(127, stderr || err.message || `failed to spawn ${cmd}`);
    });
  });
}
