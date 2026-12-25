import { exec } from "../util/exec.js";

export interface ChangeSet {
  files: string[];
  base: string | null; // null => working tree vs HEAD
}

function collect(set: Set<string>, out: string): void {
  for (const entry of out.split("\0")) {
    if (entry) set.add(entry);
  }
}

export async function changedFiles(
  root: string,
  opts: { base?: string } = {},
): Promise<ChangeSet> {
  const base = opts.base ?? null;
  if (
    base !== null &&
    (base.length === 0 || base.startsWith("-") || base.includes("\0"))
  ) {
    throw new Error(`invalid git base ref: ${JSON.stringify(base)}`);
  }
  const files = new Set<string>();

  const diffArgs = [
    "diff",
    "--name-only",
    "-z",
    "--no-renames",
    "--end-of-options",
    base ?? "HEAD",
    "--",
  ];
  const diff = await exec("git", diffArgs, { cwd: root });
  if (diff.code === 0) {
    collect(files, diff.stdout);
  } else if (base !== null) {
    const detail = diff.stderr.trim();
    throw new Error(
      `git diff failed for base ${JSON.stringify(base)}${detail ? `: ${detail}` : ` (exit ${diff.code})`}`,
    );
  } else {
    const gitDir = await exec("git", ["rev-parse", "--git-dir"], { cwd: root });
    if (gitDir.code !== 0) {
      const detail = gitDir.stderr.trim() || diff.stderr.trim();
      throw new Error(
        `not a git repository${detail ? `: ${detail}` : ` (exit ${gitDir.code})`}`,
      );
    }
    const head = await exec("git", ["rev-parse", "--verify", "HEAD"], {
      cwd: root,
    });
    if (head.code !== 0) {
      // Unborn HEAD (no commits yet): list staged files directly.
      const staged = await exec("git", ["ls-files", "-z", "--cached"], {
        cwd: root,
      });
      if (staged.code !== 0) {
        const detail = staged.stderr.trim();
        throw new Error(
          `git ls-files --cached failed${detail ? `: ${detail}` : ` (exit ${staged.code})`}`,
        );
      }
      collect(files, staged.stdout);
    } else {
      const detail = diff.stderr.trim();
      throw new Error(
        `git diff failed${detail ? `: ${detail}` : ` (exit ${diff.code})`}`,
      );
    }
  }

  const untracked = await exec(
    "git",
    ["ls-files", "-z", "--others", "--exclude-standard"],
    { cwd: root },
  );
  if (untracked.code !== 0) {
    const detail = untracked.stderr.trim();
    throw new Error(
      `git ls-files --others failed${detail ? `: ${detail}` : ` (exit ${untracked.code})`}`,
    );
  }
  collect(files, untracked.stdout);

  return { files: [...files].sort(), base };
}

export interface GitAnchor {
  commit: string;
  branch: string;
  dirty: boolean;
  changedFiles: number;
}

export async function gitAnchor(root: string): Promise<GitAnchor | null> {
  const head = await exec("git", ["rev-parse", "HEAD"], { cwd: root });
  if (head.code !== 0) return null; // not a repo, or no commits yet
  const commit = head.stdout.trim();

  const branchRes = await exec("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
    cwd: root,
  });
  const branch = branchRes.code === 0 ? branchRes.stdout.trim() : "HEAD";

  const status = await exec("git", ["status", "--porcelain"], { cwd: root });
  if (status.code !== 0) {
    return {
      commit,
      branch,
      dirty: true,
      changedFiles: 1,
    };
  }
  const lines = status.stdout
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);

  return {
    commit,
    branch,
    dirty: lines.length > 0,
    changedFiles: lines.length,
  };
}

// Like gitAnchor, but untracked files confined entirely to `.veris/attestations/`
// (VerisKit's own shareable, deliberately-not-gitignored output) do NOT count
// as dirty — so a freshly-written attestation doesn't make the tree look dirty
// to attest/gate. Staged/tracked changes and any non-attestation changes still
// trip dirty.
export async function anchorIgnoringAttestations(
  root: string,
): Promise<GitAnchor | null> {
  const anchor = await gitAnchor(root);
  if (!anchor?.dirty) return anchor;

  const [status, prefixRes] = await Promise.all([
    exec("git", ["status", "--porcelain", "-z", "-uall"], { cwd: root }),
    exec("git", ["rev-parse", "--show-prefix"], { cwd: root }),
  ]);
  if (status.code !== 0 || prefixRes.code !== 0) {
    return {
      ...anchor,
      dirty: true,
      changedFiles: Math.max(anchor.changedFiles, 1),
    };
  }

  const prefix = prefixRes.stdout.replace(/\r?\n$/, "");
  const attPrefix = `${prefix}.veris/attestations/`;
  const tokens = status.stdout.split("\0");
  let meaningfulCount = 0;

  for (let i = 0; i < tokens.length; i += 1) {
    const entry = tokens[i];
    if (!entry) continue;
    const xy = entry.slice(0, 2);
    const filePath = entry.slice(3);
    // Renames and copies emit a second NUL-terminated original path.
    if (xy[0] === "R" || xy[0] === "C" || xy[1] === "R" || xy[1] === "C") {
      i += 1;
    }
    if (xy === "??" && filePath.startsWith(attPrefix)) {
      continue;
    }
    meaningfulCount += 1;
  }

  if (meaningfulCount > 0) {
    return { ...anchor, dirty: true, changedFiles: meaningfulCount };
  }
  return { ...anchor, dirty: false, changedFiles: 0 };
}
