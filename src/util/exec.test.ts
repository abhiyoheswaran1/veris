import { describe, expect, it } from "vitest";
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
  }, 20000);

  it("resolves cleanly with code 127 on synchronous spawn errors instead of rejecting", async () => {
    const r = await exec("bad\0cmd", []);
    expect(r.code).toBe(127);
    expect(r.timedOut).toBe(false);
    expect(r.stderr.length).toBeGreaterThan(0);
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
});

describe("prepareSpawn", () => {
  it("wraps .cmd and .bat commands with cmd.exe /d /s /c on win32", () => {
    const spec = prepareSpawn(
      "C:\\my repo\\node_modules\\.bin\\vitest.cmd",
      ["run", "--reporter=json", "a & b", "%TEMP%"],
      "win32",
      "cmd.exe",
    );
    expect(spec.command).toBe("cmd.exe");
    expect(spec.args.slice(0, 3)).toEqual(["/d", "/s", "/c"]);
    expect(spec.windowsVerbatimArguments).toBe(true);
    expect(spec.args[3]).toContain("vitest.cmd");
    expect(spec.args[3]).toContain('"^%"TEMP"^%"');
  });

  it("leaves non-.cmd commands untouched on win32 and POSIX", () => {
    const spec = prepareSpawn("/usr/bin/node", ["-v"], "linux");
    expect(spec).toEqual({ command: "/usr/bin/node", args: ["-v"] });
  });
});
