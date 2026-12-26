import { realpathSync } from "node:fs";
import { argv } from "node:process";
import { pathToFileURL } from "node:url";
import cac from "cac";
import { VERSION } from "../version.js";
import { shouldShowWorkHint, WORK_HINT_LINE } from "./work-hint.js";

export function buildCli() {
  const cli = cac("veris");
  cli.version(VERSION);
  cli.help();
  cli.option("--no-work-hint", "Hide the post-run work link");

  cli
    .command("doctor", "Report environment + capabilities (read-only)")
    .action(async () => {
      const { runDoctor } = await import("./commands/doctor.js");
      process.exitCode = await runDoctor(process.cwd());
    });

  cli.command("test", "Run the detected unit test runner").action(async () => {
    const { runTest } = await import("./commands/test.js");
    process.exitCode = await runTest(process.cwd());
  });

  cli
    .command("init", "Detect the stack and set up .veris (idempotent)")
    .action(async () => {
      const { runInit } = await import("./commands/init.js");
      process.exitCode = await runInit(process.cwd());
    });

  cli
    .command("verify", "Run the full check set and produce a verdict + report")
    .option("--partial-ok", "Exit 0 even when the verdict is partial")
    .option(
      "--github",
      "Publish the verdict to the GitHub PR (comment + check run)",
    )
    .option("--browser", "Also run browser tests (Playwright), when available")
    .action(
      async (opts: {
        partialOk?: boolean;
        github?: boolean;
        browser?: boolean;
      }) => {
        const { runVerify } = await import("./commands/verify.js");
        process.exitCode = await runVerify(process.cwd(), {
          partialOk: opts.partialOk,
          github: opts.github,
          browser: opts.browser,
        });
      },
    );

  cli
    .command("report", "Print the latest verification report")
    .action(async () => {
      const { runReport } = await import("./commands/report.js");
      process.exitCode = await runReport(process.cwd());
    });

  cli
    .command("affected", "Run only the checks affected by changed files")
    .option("--base <ref>", "Compare against a git ref instead of HEAD")
    .option("--partial-ok", "Exit 0 even when the verdict is partial")
    .option(
      "--github",
      "Publish the verdict to the GitHub PR (comment + check run)",
    )
    .action(
      async (opts: {
        base?: string;
        partialOk?: boolean;
        github?: boolean;
      }) => {
        const { runAffected } = await import("./commands/affected.js");
        process.exitCode = await runAffected(process.cwd(), {
          base: opts.base,
          partialOk: opts.partialOk,
          github: opts.github,
        });
      },
    );

  cli
    .command("watch", "Re-run affected checks as files change (Ctrl-C to stop)")
    .option("--poll", "Use mtime polling instead of native fs.watch")
    .action(async (opts: { poll?: boolean }) => {
      const { runWatch } = await import("./commands/watch.js");
      process.exitCode = await runWatch(process.cwd(), { poll: opts.poll });
    });

  cli
    .command("scan", "Map the import graph and untested areas (read-only)")
    .action(async () => {
      const { runScan } = await import("./commands/scan.js");
      process.exitCode = await runScan(process.cwd());
    });

  cli
    .command(
      "plan",
      "Recommend what to test, from the import graph (read-only)",
    )
    .option("--base <ref>", "Also factor in changes vs a git ref")
    .action(async (opts: { base?: string }) => {
      const { runPlan } = await import("./commands/plan.js");
      process.exitCode = await runPlan(process.cwd(), { base: opts.base });
    });

  cli
    .command(
      "evidence <action> [file]",
      "Evidence: verify <file> | bundle | show [file] | keygen | sign <file>",
    )
    .option("--out <file>", "For bundle/keygen/sign: output path")
    .option("--key <file>", "For sign: the private signing key (PEM)")
    .option("--pubkey <file>", "For verify: assert the signer's public key")
    .option("--key-id <id>", "For verify: assert the signer's key id")
    .option("--sig <file>", "For verify: signature path (default <file>.sig)")
    .action(
      async (
        action: string,
        file: string | undefined,
        opts: {
          out?: string;
          key?: string;
          pubkey?: string;
          keyId?: string;
          sig?: string;
        },
      ) => {
        const mod = await import("./commands/evidence.js");
        if (action === "verify") {
          if (!file) {
            process.stderr.write("veris: evidence verify needs a <file>\n");
            process.exitCode = 1;
            return;
          }
          process.exitCode = await mod.runEvidenceVerify(file, {
            pubkey: opts.pubkey,
            keyId: opts.keyId,
            sig: opts.sig,
          });
        } else if (action === "bundle") {
          process.exitCode = await mod.runEvidenceBundle(process.cwd(), {
            out: opts.out,
          });
        } else if (action === "show") {
          process.exitCode = await mod.runEvidenceShow(process.cwd(), file);
        } else if (action === "keygen") {
          process.exitCode = await mod.runEvidenceKeygen(process.cwd(), {
            out: opts.out,
          });
        } else if (action === "sign") {
          if (!file) {
            process.stderr.write("veris: evidence sign needs a <file>\n");
            process.exitCode = 1;
            return;
          }
          process.exitCode = await mod.runEvidenceSign(file, {
            key: opts.key,
            out: opts.out,
          });
        } else {
          process.stderr.write(
            `veris: unknown evidence action '${action}' (use verify | bundle | show | keygen | sign)\n`,
          );
          process.exitCode = 1;
        }
      },
    );

  cli
    .command(
      "badge",
      "Write a shields.io endpoint JSON from the latest verdict",
    )
    .option("--out <file>", "Output path (default .veris/badge.json)")
    .action(async (opts: { out?: string }) => {
      const { runBadge } = await import("./commands/badge.js");
      process.exitCode = await runBadge(process.cwd(), { out: opts.out });
    });

  cli
    .command(
      "attest",
      "Package + sign the latest verification as a portable attestation",
    )
    .option(
      "--key <path>",
      "Ed25519 private key PEM (else VERISKIT_SIGNING_KEY)",
    )
    .option("--out <path>", "write the attestation to this path")
    .action(async (opts: { key?: string; out?: string }) => {
      const { runAttest } = await import("./commands/attest.js");
      process.exitCode = await runAttest(process.cwd(), {
        key: opts.key,
        out: opts.out,
      });
    });

  cli
    .command(
      "gate",
      "Block unless a valid attestation meets .veris/policy.json",
    )
    .option("--policy <path>", "policy file (default .veris/policy.json)")
    .option("--attestation <path>", "attestation file (default: latest)")
    .option("--pubkey <path>", "require this public key's signer")
    .option("--key-id <id>", "require this key id")
    .action(
      async (opts: {
        policy?: string;
        attestation?: string;
        pubkey?: string;
        keyId?: string;
      }) => {
        const { runGate } = await import("./commands/gate.js");
        process.exitCode = await runGate(process.cwd(), {
          policy: opts.policy,
          attestation: opts.attestation,
          pubkey: opts.pubkey,
          keyId: opts.keyId,
        });
      },
    );

  cli
    .command("log", "List past verification runs (local history)")
    .option("--limit <n>", "How many runs to show (default 20)")
    .option("--flaky", "Show only checks that flip-flop across runs")
    .action(async (opts: { limit?: string; flaky?: boolean }) => {
      const { runLog } = await import("./commands/log.js");
      process.exitCode = await runLog(process.cwd(), {
        limit: opts.limit ? Number(opts.limit) : undefined,
        flaky: opts.flaky,
      });
    });

  return { raw: cli, version: VERSION };
}

export async function main(argv: string[]): Promise<void> {
  try {
    const { raw } = buildCli();
    if (argv.length <= 2) {
      raw.outputHelp();
      return;
    }
    const parsed = raw.parse(argv, { run: false });
    if (
      !raw.matchedCommand &&
      !parsed.options.help &&
      !parsed.options.version
    ) {
      if (raw.args.length > 0) {
        process.stderr.write(
          `veris: unknown command '${raw.args[0]}' (run \`veris --help\` for usage)\n`,
        );
        process.exitCode = 1;
        return;
      }
      raw.globalCommand.checkUnknownOptions();
      raw.outputHelp();
      return;
    }
    if (raw.matchedCommand && parsed.options.version) {
      raw.outputVersion();
      return;
    }
    await raw.runMatchedCommand();
    if (
      raw.matchedCommand &&
      shouldShowWorkHint({
        args: argv.slice(2),
        command: raw.matchedCommandName,
        env: process.env,
        exitCode: process.exitCode,
      })
    ) {
      process.stdout.write(`\n${WORK_HINT_LINE}\n`);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    process.stderr.write(`veris: ${msg}\n`);
    process.exitCode = 1;
  }
}

const invokedPath = argv[1] ? realpathSync(argv[1]) : "";
const isEntry = import.meta.url === pathToFileURL(invokedPath).href;
if (isEntry) void main(argv);
