import { EventEmitter } from "node:events";
import {
  type FSWatcher,
  watch as fsWatch,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type WatchOptions, watch } from "./watcher.js";

function probeRecursiveFsWatch(): Promise<boolean> {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "veris-probe-")));
  return new Promise((resolve) => {
    let watcher: FSWatcher | null = null;
    let settled = false;
    const timers: ReturnType<typeof setTimeout>[] = [];
    const finish = (ok: boolean): void => {
      if (settled) return;
      settled = true;
      for (const t of timers) clearTimeout(t);
      watcher?.close();
      rmSync(dir, { recursive: true, force: true });
      resolve(ok);
    };
    try {
      watcher = fsWatch(dir, { recursive: true }, (_ev, filename) => {
        if (filename?.toString().includes("probe.txt")) finish(true);
      });
      watcher.on("error", () => finish(false));
    } catch {
      finish(false);
      return;
    }
    timers.push(
      setTimeout(() => writeFileSync(join(dir, "probe.txt"), "1"), 40),
      setTimeout(() => writeFileSync(join(dir, "probe.txt"), "2"), 160),
      setTimeout(() => finish(false), 500),
    );
  });
}

function onceBatch(dir: string, opts: WatchOptions = {}): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const timers: ReturnType<typeof setTimeout>[] = [];
    let stop: (() => void) | null = null;
    const cleanup = (): void => {
      for (const t of timers) clearTimeout(t);
      stop?.();
    };
    stop = watch(
      dir,
      { debounceMs: 40, pollIntervalMs: 40, ...opts },
      (batch) => {
        cleanup();
        resolve(batch);
      },
    );
    timers.push(
      setTimeout(
        () => writeFileSync(join(dir, "changed.ts"), "export const x = 1;\n"),
        60,
      ),
      setTimeout(
        () => writeFileSync(join(dir, "changed.ts"), "export const x = 2;\n"),
        250,
      ),
      setTimeout(() => {
        cleanup();
        reject(new Error("timed out waiting for watch batch"));
      }, 3000),
    );
  });
}

function createFakeWatcher() {
  let listener: ((event: string, filename: string | null) => void) | null =
    null;
  const emitter = new EventEmitter() as EventEmitter & {
    closed: boolean;
    close: () => void;
  };
  emitter.closed = false;
  emitter.close = () => {
    emitter.closed = true;
  };
  const watchFn = ((
    _root: string,
    _opts: unknown,
    cb: (event: string, filename: string | null) => void,
  ) => {
    listener = cb;
    return emitter as unknown as FSWatcher;
  }) as unknown as typeof fsWatch;
  return {
    watchFn,
    emitter,
    emitChange: (filename: string) => listener?.("change", filename),
  };
}

describe("watch", () => {
  it("emits a debounced batch on a file change (fs.watch)", async (ctx) => {
    if (!(await probeRecursiveFsWatch())) {
      ctx.skip();
    }
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "veris-watch-")));
    try {
      const batch = await onceBatch(dir);
      expect(batch.some((p) => p.includes("changed.ts"))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 5000);

  it("emits a batch in poll mode", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "veris-watch-")));
    try {
      const batch = await onceBatch(dir, { poll: true });
      expect(batch.some((p) => p.includes("changed.ts"))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 5000);

  it("detects deleted files in poll mode", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "veris-watch-del-")));
    const file = join(dir, "gone.ts");
    writeFileSync(file, "export const x = 1;\n");
    try {
      const batch = await new Promise<string[]>((resolve, reject) => {
        const timers: ReturnType<typeof setTimeout>[] = [];
        const stop = watch(
          dir,
          { poll: true, debounceMs: 30, pollIntervalMs: 30 },
          (paths) => {
            for (const t of timers) clearTimeout(t);
            stop();
            resolve(paths);
          },
        );
        timers.push(
          setTimeout(() => unlinkSync(file), 60),
          setTimeout(() => {
            stop();
            reject(new Error("timed out waiting for delete event"));
          }, 3000),
        );
      });
      expect(batch).toContain("gone.ts");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 5000);

  it("normalizes Windows backslashes, filters ignored/root paths, and handles FSWatcher errors without crashing", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "veris-watch-win-")));
    const fake = createFakeWatcher();
    const errors: Error[] = [];
    try {
      const batch = await new Promise<string[]>((resolve) => {
        const stop = watch(
          dir,
          {
            debounceMs: 25,
            watchFn: fake.watchFn,
            onError: (err) => errors.push(err),
          },
          (paths) => {
            stop();
            resolve(paths);
          },
        );
        fake.emitter.emit("error", new Error("EPERM"));
        fake.emitChange(basename(dir));
        fake.emitChange("node_modules\\pkg\\index.js");
        fake.emitChange(".git\\HEAD");
        fake.emitChange("src\\app.ts");
      });
      expect(errors.map((e) => e.message)).toEqual(["EPERM"]);
      expect(batch).toEqual(["src/app.ts"]);
      expect(fake.emitter.closed).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("skips symlink loops in poll mode without overflowing the stack", async () => {
    if (process.platform === "win32") return;
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "veris-watch-sym-")));
    try {
      symlinkSync(dir, join(dir, "loop"));
      const batch = await onceBatch(dir, { poll: true });
      expect(batch.some((p) => p.includes("changed.ts"))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 5000);

  describe("error propagation", () => {
    it("emits --poll guidance only for unsupported recursive watch errors", () => {
      const dir = realpathSync(mkdtempSync(join(tmpdir(), "veris-watch-err-")));
      try {
        for (const code of ["ERR_FEATURE_UNAVAILABLE_ON_PLATFORM", "ENOTSUP"]) {
          const watchFn = (() => {
            const err = new Error("not supported") as NodeJS.ErrnoException;
            err.code = code;
            throw err;
          }) as unknown as typeof fsWatch;
          expect(() => watch(dir, { watchFn }, () => {})).toThrow(/--poll/);
        }
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it("rethrows ENOENT/EACCES errors with context, code, and cause instead of --poll guidance", () => {
      const dir = realpathSync(mkdtempSync(join(tmpdir(), "veris-watch-err-")));
      try {
        for (const code of ["ENOENT", "EACCES"]) {
          const original = new Error(
            `${code} failure`,
          ) as NodeJS.ErrnoException;
          original.code = code;
          const watchFn = (() => {
            throw original;
          }) as unknown as typeof fsWatch;
          let caught: (Error & { code?: string; cause?: unknown }) | undefined;
          try {
            watch(dir, { watchFn }, () => {});
          } catch (err) {
            caught = err as Error & { code?: string; cause?: unknown };
          }
          expect(caught).toBeDefined();
          expect(caught?.message).not.toMatch(/--poll/);
          expect(caught?.message).toContain(dir);
          expect(caught?.message).toContain(`${code} failure`);
          expect(caught?.code).toBe(code);
          expect(caught?.cause).toBe(original);
        }
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });

  describe("debouncing and disposal", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it("coalesces rapid bursts and deduplicates paths within one debounce window", () => {
      vi.useFakeTimers();
      const dir = realpathSync(mkdtempSync(join(tmpdir(), "veris-watch-deb-")));
      const fake = createFakeWatcher();
      const batches: string[][] = [];
      try {
        const stop = watch(
          dir,
          { debounceMs: 50, watchFn: fake.watchFn },
          (paths) => batches.push(paths),
        );
        fake.emitChange("src/a.ts");
        vi.advanceTimersByTime(20);
        fake.emitChange("src/b.ts");
        fake.emitChange("src/a.ts");
        vi.advanceTimersByTime(49);
        expect(batches).toEqual([]);
        vi.advanceTimersByTime(1);
        expect(batches).toEqual([["src/a.ts", "src/b.ts"]]);
        stop();
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it("cancels pending batches on stop() and ignores events emitted after stop()", () => {
      vi.useFakeTimers();
      const dir = realpathSync(
        mkdtempSync(join(tmpdir(), "veris-watch-stop-")),
      );
      const fake = createFakeWatcher();
      const batches: string[][] = [];
      try {
        const stop = watch(
          dir,
          { debounceMs: 50, watchFn: fake.watchFn },
          (paths) => batches.push(paths),
        );
        fake.emitChange("src/a.ts");
        vi.advanceTimersByTime(20);
        stop();
        fake.emitChange("src/b.ts");
        vi.advanceTimersByTime(500);
        expect(batches).toEqual([]);
        expect(fake.emitter.closed).toBe(true);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });

  it("reports a real top-level file whose name matches basename(dir) in fs.watch and poll modes", async () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "veris-watch-same-")));
    const sameName = basename(dir);
    const filePath = join(dir, sameName);
    writeFileSync(filePath, "v1\n");
    try {
      // fs.watch via fake watcher
      const fake = createFakeWatcher();
      const fakeBatch = await new Promise<string[]>((resolve) => {
        const stop = watch(
          dir,
          { debounceMs: 20, watchFn: fake.watchFn },
          (paths) => {
            stop();
            resolve(paths);
          },
        );
        fake.emitChange(sameName);
      });
      expect(fakeBatch).toEqual([sameName]);

      // poll mode
      const pollBatch = await new Promise<string[]>((resolve, reject) => {
        const timers: ReturnType<typeof setTimeout>[] = [];
        const stop = watch(
          dir,
          { poll: true, debounceMs: 30, pollIntervalMs: 30 },
          (paths) => {
            for (const t of timers) clearTimeout(t);
            stop();
            resolve(paths);
          },
        );
        timers.push(
          setTimeout(() => writeFileSync(filePath, "v2\n"), 60),
          setTimeout(() => {
            stop();
            reject(new Error("timed out waiting for same-name file in poll"));
          }, 3000),
        );
      });
      expect(pollBatch).toContain(sameName);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 5000);
});
