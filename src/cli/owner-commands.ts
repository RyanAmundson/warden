import { Command } from "commander";
import { findWardenRoot } from "../records/load.js";
import { runTrustCommand, type TrustOptions } from "./trust.js";
import { oneOf, root } from "./command-context.js";

function trustCommand(program: Command): void {
  program
    .command("trust [commit]")
    .description("sign owner approval for one commit or the repository's pending unchecked commits")
    .option("--pending", "review and approve all pending unchecked commits with one key unlock")
    .option("--preview", "list pending commits without signing (requires --pending)")
    .option("--key <file>", "owner key (defaults to ~/.ssh/warden_owner for --pending)")
    .option("--reason <text>", "reason for approval (prompted for --pending if omitted)")
    .action(async (commit: string | undefined, options: TrustOptions) => {
      process.exitCode = await runTrustCommand(root(), findWardenRoot(), { ...options, commit });
    });
}

function publishCommand(program: Command): void {
  program.command("publish <adapter> <project> <report>")
    .description("publish an external check report for an enrolled Git ref")
    .option("--snapshot <directory>", "Git checkout that produced the report", process.cwd())
    .option("--format <format>", "eslint or json; use json for a project-contributed adapter")
    .action(async (adapter: string, project: string, report: string, o: { snapshot: string; format?: string }) => {
      const format = o.format === undefined && adapter === "eslint" ? "eslint" : oneOf("publish", "format", o.format ?? "missing", ["eslint", "json"] as const);
      const { publishReport } = await import("./publish.js");
      const { run, ref, commit, result, files, kinds } = publishReport(format, adapter, { project, report, snapshot: o.snapshot, wardenRoot: findWardenRoot() });
      process.stdout.write(`${JSON.stringify({ project, run, ref, commit, result, files, findings: kinds?.lint })}\n`);
    });
}

function enrollCommands(program: Command): void {
  const enroll = program.command("enroll").description("audit a repository's ref from WARDEN_HOME, without reading policy from or writing to the repository");

  enroll
    .command("migrate <repo>")
    .description("copy a repository's in-repo .warden and pack data into WARDEN_HOME, and compile it with this Warden")
    .requiredOption("--ref <ref>", "the full ref the daemon audits, such as refs/remotes/origin/main")
    .option("--from <commit>", "the commit whose .warden to copy; defaults to the ref")
    .option("--data <glob...>", "repository paths a pack reads as records, such as plugins/*/contracts.lock.json", [])
    .option("--link <path...>", "repository paths linked into the audit checkout from the working tree, such as node_modules", [])
    .option("--keep-local", "continue local enforcement and hook checks alongside published audits")
    .option("--initial-base <commit>", "the commit the first audit compares against; defaults to the first audited commit's parent")
    .action(async (repo: string, o: { ref: string; from?: string; data: string[]; link: string[]; keepLocal?: boolean; initialBase?: string }) => {
      const { runEnrollMigrate } = await import("./enroll.js");
      process.exitCode = await runEnrollMigrate(repo, o.ref, {
        wardenRoot: findWardenRoot(),
        data: o.data,
        links: o.link,
        keepLocal: o.keepLocal === true,
        ...(o.from === undefined ? {} : { from: o.from }),
        ...(o.initialBase === undefined ? {} : { initialBase: o.initialBase }),
      });
    });

  enroll
    .command("compile <repo>")
    .description("recompile an enrolled policy with this Warden, after an upgrade or a config change")
    .requiredOption("--ref <ref>", "the enrolled full ref")
    .action(async (repo: string, o: { ref: string }) => {
      const { runEnrollCompile } = await import("./enroll.js");
      process.exitCode = await runEnrollCompile(repo, o.ref, findWardenRoot());
    });

  enroll
    .command("sign <repo>")
    .description("as the owner, sign an enrolled policy so the daemon audits with it; asks for your trust key's passphrase")
    .requiredOption("--ref <ref>", "the enrolled full ref")
    .requiredOption("--key <file>", "your passphrase-protected private key listed in Warden's trust_signers")
    .action(async (repo: string, o: { ref: string; key: string }) => {
      const { runEnrollSign } = await import("./enroll.js");
      process.exitCode = runEnrollSign(repo, o.ref, o.key, findWardenRoot());
    });
}

export function ownerCommands(program: Command): void {
  trustCommand(program);
  publishCommand(program);
  enrollCommands(program);
}
