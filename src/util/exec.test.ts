import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { exec, prepareSpawn } from "./exec.js";

describe("exec", () => {
  // These spawn real node subprocesses; process startup can exceed the default
  // 5s test timeout when the whole suite runs in parallel, so give them room.
  it("captures stdout and exit code 0", async () => {
    const r = await exec(process.execPath, [
      "-e",
      "process.stdout.write('hi')",
    ]);
    expect(r.code).toBe(0);
    expect(r.stdout).toBe("hi");
    expect(r.timedOut).toBe(false);
  }, 20000);

  it("reports non-zero exit code", async () => {
    const r = await exec(process.execPath, ["-e", "process.exit(3)"]);
    expect(r.code).toBe(3);
    expect(r.spawnErrorCode).toBeUndefined();
  }, 20000);

  it("propagates spawnErrorCode on ENOENT when the command does not exist", async () => {
    const r = await exec(join(tmpdir(), "veris-definitely-missing-bin"), []);
    expect(r.code).toBe(127);
    expect(r.timedOut).toBe(false);
    expect(r.spawnErrorCode).toBe("ENOENT");
    expect(r.stderr.length).toBeGreaterThan(0);
  });

  it("resolves cleanly with code 127 on synchronous spawn errors instead of rejecting", async () => {
    const r = await exec("bad\0cmd", []);
    expect(r.code).toBe(127);
    expect(r.timedOut).toBe(false);
    expect(r.stderr.length).toBeGreaterThan(0);
  });

  it("rejects arguments containing null bytes cleanly without spawning", async () => {
    const r = await exec(process.execPath, ["a\0b"]);
    expect(r.code).toBe(127);
    expect(r.timedOut).toBe(false);
    expect(r.stderr).toMatch(/null/i);
  });

  it("rejects commands containing CR or LF cleanly without spawning", async () => {
    for (const badCmd of ["foo\ncalc", "foo\rcalc"]) {
      const r = await exec(badCmd, []);
      expect(r.code).toBe(127);
      expect(r.timedOut).toBe(false);
      expect(r.stderr.length).toBeGreaterThan(0);
    }
  });

  it("kills the entire process group on timeout and resolves promptly even when a grandchild holds stdout open", async () => {
    if (process.platform === "win32") return;
    const script = `
      const { spawn } = require("node:child_process");
      const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { stdio: "inherit" });
      process.stdout.write(String(child.pid) + "\\n");
      setTimeout(() => {}, 30000);
    `;
    const started = performance.now();
    const r = await exec(process.execPath, ["-e", script], { timeoutMs: 300 });
    const elapsed = performance.now() - started;
    expect(r.timedOut).toBe(true);
    expect(elapsed).toBeLessThan(5000);
    const grandPid = Number(r.stdout.trim());
    if (Number.isInteger(grandPid) && grandPid > 0) {
      // Allow a brief tick for SIGKILL to reap the grandchild.
      await new Promise((res) => setTimeout(res, 100));
      let alive = true;
      try {
        process.kill(grandPid, 0);
      } catch {
        alive = false;
      }
      expect(alive).toBe(false);
    }
  }, 20000);

  it("returns immediately with aborted: true when signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const r = await exec(
      process.execPath,
      ["-e", "process.stdout.write('no')"],
      {
        signal: controller.signal,
      },
    );
    expect(r.aborted).toBe(true);
    expect(r.timedOut).toBe(false);
    expect(r.stdout).toBe("");
    expect(r.code).toBe(130);
  });

  it("closes stdin so child processes reading until EOF do not hang", async () => {
    const r = await exec(
      process.execPath,
      [
        "-e",
        "process.stdin.resume(); process.stdin.on('end', () => process.stdout.write('eof'));",
      ],
      { timeoutMs: 2000 },
    );
    expect(r.code).toBe(0);
    expect(r.timedOut).toBe(false);
    expect(r.stdout).toBe("eof");
  }, 20000);

  it("decodes multi-byte UTF-8 sequences split across chunk boundaries without replacement characters", async () => {
    const script = `
      const buf = Buffer.from("✓🚀日本語", "utf8");
      process.stdout.write(buf.subarray(0, 1));
      setTimeout(() => {
        process.stdout.write(buf.subarray(1, 5));
        setTimeout(() => {
          process.stdout.write(buf.subarray(5));
        }, 20);
      }, 20);
    `;
    const r = await exec(process.execPath, ["-e", script], { timeoutMs: 5000 });
    expect(r.code).toBe(0);
    expect(r.timedOut).toBe(false);
    expect(r.stdout).toBe("✓🚀日本語");
    expect(r.stdout).not.toContain("\uFFFD");
  }, 20000);

  it("falls back to child.kill('SIGKILL') on win32 timeout when taskkill exits non-zero", async () => {
    const originalPlatform = Object.getOwnPropertyDescriptor(
      process,
      "platform",
    );
    const childKill = vi.fn(() => true);
    const makeFakeChild = (pid: number) => {
      const ee = new EventEmitter() as EventEmitter & {
        pid: number;
        stdout: EventEmitter & { setEncoding: () => void; destroy: () => void };
        stderr: EventEmitter & { setEncoding: () => void; destroy: () => void };
        kill: typeof childKill;
      };
      ee.pid = pid;
      ee.stdout = Object.assign(new EventEmitter(), {
        setEncoding: vi.fn(),
        destroy: vi.fn(),
      });
      ee.stderr = Object.assign(new EventEmitter(), {
        setEncoding: vi.fn(),
        destroy: vi.fn(),
      });
      ee.kill = childKill;
      return ee;
    };

    const targetChild = makeFakeChild(4321);
    const killerChild = new EventEmitter();
    const mockSpawn = vi.fn((cmd: string) => {
      if (cmd === "taskkill") {
        setImmediate(() => {
          killerChild.emit("close", 128);
          targetChild.emit("exit", 1);
        });
        return killerChild;
      }
      return targetChild;
    });

    try {
      Object.defineProperty(process, "platform", {
        value: "win32",
        configurable: true,
      });
      vi.resetModules();
      vi.doMock("node:child_process", () => ({ spawn: mockSpawn }));
      const { exec: mockedExec } = await import("./exec.js");

      const r = await mockedExec("some-tool.exe", [], { timeoutMs: 25 });
      expect(r.timedOut).toBe(true);
      expect(mockSpawn).toHaveBeenCalledWith(
        "taskkill",
        ["/pid", "4321", "/T", "/F"],
        expect.objectContaining({ stdio: "ignore", windowsHide: true }),
      );
      expect(childKill).toHaveBeenCalledWith("SIGKILL");
    } finally {
      vi.doUnmock("node:child_process");
      vi.resetModules();
      if (originalPlatform) {
        Object.defineProperty(process, "platform", originalPlatform);
      }
    }
  });

  it("kills the entire process group on AbortSignal abort and resolves promptly", async () => {
    if (process.platform === "win32") return;
    const controller = new AbortController();
    const script = `
      const { spawn } = require("node:child_process");
      const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { stdio: "inherit" });
      process.stdout.write(String(child.pid) + "\\n");
      setTimeout(() => {}, 30000);
    `;
    const timer = setTimeout(() => controller.abort(), 300);
    const started = performance.now();
    const r = await exec(process.execPath, ["-e", script], {
      signal: controller.signal,
    });
    clearTimeout(timer);
    const elapsed = performance.now() - started;
    expect(r.aborted).toBe(true);
    expect(r.timedOut).toBe(false);
    expect(elapsed).toBeLessThan(5000);
    const grandPid = Number(r.stdout.trim());
    if (Number.isInteger(grandPid) && grandPid > 0) {
      await new Promise((res) => setTimeout(res, 100));
      let alive = true;
      try {
        process.kill(grandPid, 0);
      } catch {
        alive = false;
      }
      expect(alive).toBe(false);
    }
  }, 20000);
});

describe("prepareSpawn", () => {
  it("wraps non-node .cmd and .bat commands with cmd.exe /d /s /c and caret-escapes metacharacters on win32", () => {
    const spec = prepareSpawn(
      "C:\\my repo\\node_modules\\.bin\\vitest.cmd",
      ["run", "--reporter=json", "a & b", "%TEMP%"],
      "win32",
      "cmd.exe",
    );
    expect(spec.command).toBe("cmd.exe");
    expect(spec.args.slice(0, 3)).toEqual(["/d", "/s", "/c"]);
    expect(spec.windowsVerbatimArguments).toBe(true);
    const cmdLine = spec.args[3] as string;
    expect(cmdLine).toContain("vitest.cmd");
    expect(cmdLine.startsWith('"')).toBe(false);
    expect(cmdLine).toContain('^"a ^& b^"');
    expect(cmdLine).toContain('^"^%TEMP^%^"');
  });

  it("prevents BatBadBut quote-breakout by caret-escaping every quote and & in arguments", () => {
    const spec = prepareSpawn(
      "C:\\tools\\runner.bat",
      ['a"&calc&"'],
      "win32",
      "cmd.exe",
    );
    expect(spec.command).toBe("cmd.exe");
    expect(spec.windowsVerbatimArguments).toBe(true);
    const cmdLine = spec.args[3] as string;
    expect(cmdLine).toBe('C:\\tools\\runner.bat ^"a\\^"^&calc^&\\^"^"');
    // Every `"` and `&` must be immediately preceded by `^`.
    expect(cmdLine).not.toMatch(/(?<!\^)["&]/);
  });

  it("resolves standard npm/pnpm .cmd shims directly to process.execPath without cmd.exe", () => {
    const dir = mkdtempSync(join(tmpdir(), "veris-shim-"));
    const binDir = join(dir, "node_modules", ".bin");
    const pkgDir = join(dir, "node_modules", "vitest");
    mkdirSync(binDir, { recursive: true });
    mkdirSync(pkgDir, { recursive: true });
    const scriptPath = join(pkgDir, "vitest.mjs");
    writeFileSync(scriptPath, "console.log('ok');\n");

    const npmShim = join(binDir, "vitest.cmd");
    writeFileSync(
      npmShim,
      `@ECHO off\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\..\\vitest\\vitest.mjs" %*\r\n`,
    );
    const npmSpec = prepareSpawn(npmShim, ['a"&calc&"'], "win32", "cmd.exe");
    expect(npmSpec).toEqual({
      command: process.execPath,
      args: [scriptPath, 'a"&calc&"'],
    });

    const pnpmShim = join(binDir, "vitest-pnpm.cmd");
    writeFileSync(
      pnpmShim,
      `@SETLOCAL\r\n@IF EXIST "%~dp0\\node.exe" (\r\n  "%~dp0\\node.exe"  "%~dp0\\..\\vitest\\vitest.mjs" %*\r\n) ELSE (\r\n  node  "%~dp0\\..\\vitest\\vitest.mjs" %*\r\n)\r\n`,
    );
    const pnpmSpec = prepareSpawn(pnpmShim, ["run"], "win32", "cmd.exe");
    expect(pnpmSpec).toEqual({
      command: process.execPath,
      args: [scriptPath, "run"],
    });
  });

  it("rejects CR, LF, null bytes in batch args and quotes in batch command path", () => {
    expect(() =>
      prepareSpawn("C:\\tools\\runner.cmd", ["a\ncalc"], "win32"),
    ).toThrow();
    expect(() =>
      prepareSpawn("C:\\tools\\runner.cmd", ["a\rcalc"], "win32"),
    ).toThrow();
    expect(() =>
      prepareSpawn("C:\\tools\\runner.cmd", ["a\0b"], "win32"),
    ).toThrow();
    expect(() =>
      prepareSpawn('C:\\tools\\"bad".cmd', ["run"], "win32"),
    ).toThrow();
  });

  it("leaves non-.cmd commands untouched on win32 and POSIX", () => {
    const spec = prepareSpawn("/usr/bin/node", ["-v"], "linux");
    expect(spec).toEqual({ command: "/usr/bin/node", args: ["-v"] });
  });
});
