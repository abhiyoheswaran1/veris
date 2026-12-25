import { type ChildProcess, spawn } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";

export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
  durationMs: number;
  timedOut: boolean;
  aborted?: boolean;
  spawnErrorCode?: string;
}

export interface ExecOptions {
  cwd?: string;
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
}

const CMD_META_RE = /([()[\]%!^"`<>&|;,])/g;
const CMD_PATH_META_RE = /([()[\]%!^"`<>&|;, ])/g;
const NODE_CMD_SHIM_RE =
  /(?:^|[&\s@])(?:"%_prog%"|"(?:%~dp0|%dp0%)[\\/]node\.exe"|node(?:\.exe)?)\s+"(?:%~dp0|%dp0%)[\\/]([^"\r\n]+\.(?:c|m)?js)"\s+%\*/im;

function resolveNodeCmdShim(cmd: string): string | null {
  if (!/\.cmd$/i.test(cmd)) return null;
  try {
    const content = readFileSync(cmd, "utf8");
    const match = NODE_CMD_SHIM_RE.exec(content);
    if (!match?.[1]) return null;
    const scriptPath = resolve(dirname(cmd), match[1].replace(/\\/g, "/"));
    if (statSync(scriptPath).isFile()) return scriptPath;
  } catch {
    // Fall back to cmd.exe if shim cannot be read or target does not exist.
  }
  return null;
}

function quoteWinCmdArg(arg: string): string {
  // 1. MSVC C-runtime quoting: double backslashes before quotes and at the
  //    end of the string, escape embedded quotes, and wrap in double quotes.
  const quoted = `"${arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, "$1$1")}"`;
  // 2. Caret-escape all cmd.exe metacharacters (including `"`) so cmd.exe
  //    never toggles quote state or interprets command separators/variables.
  return quoted.replace(CMD_META_RE, "^$1");
}

function escapeWinCmdPath(cmd: string): string {
  return cmd.replace(CMD_PATH_META_RE, "^$1");
}

export function prepareSpawn(
  cmd: string,
  args: string[],
  platform: NodeJS.Platform = process.platform,
  comSpec: string = process.env.ComSpec || "cmd.exe",
): { command: string; args: string[]; windowsVerbatimArguments?: boolean } {
  if (/[\0\r\n]/.test(cmd) || args.some((a) => a.includes("\0"))) {
    throw new Error(
      "Command and arguments must not contain null or newline characters",
    );
  }
  if (platform === "win32" && /\.(cmd|bat)$/i.test(cmd)) {
    if (cmd.includes('"')) {
      throw new Error(
        "Windows batch command path must not contain double quotes",
      );
    }
    if (args.some((a) => /[\0\r\n]/.test(a))) {
      throw new Error(
        "Windows batch arguments must not contain CR, LF, or null characters",
      );
    }
    const nodeScript = resolveNodeCmdShim(cmd);
    if (nodeScript) {
      return {
        command: process.execPath,
        args: [nodeScript, ...args],
      };
    }
    const cmdEscaped = escapeWinCmdPath(cmd);
    const escapedArgs = args.map(quoteWinCmdArg);
    const cmdLine =
      escapedArgs.length > 0
        ? `${cmdEscaped} ${escapedArgs.join(" ")}`
        : cmdEscaped;
    return {
      command: comSpec,
      args: ["/d", "/s", "/c", cmdLine],
      windowsVerbatimArguments: true,
    };
  }
  return { command: cmd, args };
}

function terminateChild(child: ChildProcess, isPosix: boolean): void {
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
        const killer = spawn(
          "taskkill",
          ["/pid", String(child.pid), "/T", "/F"],
          {
            stdio: "ignore",
            windowsHide: true,
          },
        );
        const fallbackKill = (): void => {
          try {
            child.kill("SIGKILL");
          } catch {
            // process already exited
          }
        };
        killer.on("error", fallbackKill);
        killer.on("close", (code) => {
          if (code !== 0) fallbackKill();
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
}

export function exec(
  cmd: string,
  args: string[],
  opts: ExecOptions = {},
): Promise<ExecResult> {
  return new Promise((resolvePromise) => {
    const start = performance.now();
    if (opts.signal?.aborted) {
      resolvePromise({
        code: 130,
        stdout: "",
        stderr: "",
        durationMs: Math.round(performance.now() - start),
        timedOut: false,
        aborted: true,
      });
      return;
    }
    const isPosix = process.platform !== "win32";
    let child: ChildProcess;
    try {
      const spec = prepareSpawn(cmd, args);
      child = spawn(spec.command, spec.args, {
        cwd: opts.cwd,
        env: opts.env ?? process.env,
        stdio: ["ignore", "pipe", "pipe"],
        shell: false,
        detached: isPosix,
        windowsVerbatimArguments: spec.windowsVerbatimArguments,
      });
    } catch (err) {
      const errCode =
        err instanceof Error && "code" in err
          ? (err as NodeJS.ErrnoException).code
          : undefined;
      resolvePromise({
        code: 127,
        stdout: "",
        stderr:
          err instanceof Error && err.message
            ? err.message
            : `failed to spawn ${cmd}`,
        durationMs: Math.round(performance.now() - start),
        timedOut: false,
        ...(typeof errCode === "string" ? { spawnErrorCode: errCode } : {}),
      });
      return;
    }

    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let aborted = false;
    let settled = false;

    const onAbort = (): void => {
      aborted = true;
      terminateChild(child, isPosix);
    };

    const finish = (
      code: number,
      fallbackStderr?: string,
      spawnErrorCode?: string,
    ): void => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onAbort);
      resolvePromise({
        code,
        stdout,
        stderr: fallbackStderr ?? stderr,
        durationMs: Math.round(performance.now() - start),
        timedOut,
        ...(aborted ? { aborted: true } : {}),
        ...(spawnErrorCode ? { spawnErrorCode } : {}),
      });
    };

    if (opts.signal) {
      opts.signal.addEventListener("abort", onAbort, { once: true });
    }

    const timer = opts.timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          terminateChild(child, isPosix);
        }, opts.timeoutMs)
      : null;

    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (d: string) => {
      stdout += d;
    });
    child.stderr?.on("data", (d: string) => {
      stderr += d;
    });
    child.on("exit", (code) => {
      if (timedOut || aborted) {
        finish(code ?? 1);
      }
    });
    child.on("close", (code) => {
      finish(code ?? 1);
    });
    child.on("error", (err) => {
      const errCode = (err as NodeJS.ErrnoException).code;
      finish(
        127,
        stderr || err.message || `failed to spawn ${cmd}`,
        typeof errCode === "string" ? errCode : undefined,
      );
    });
  });
}
