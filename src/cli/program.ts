import { fileText } from "../io/sources/file-contents.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import { resolve } from "node:path";
import { Command } from "commander";
import { agentNote, guardFinding } from "../adapters/claude.js";
import { compile } from "../compiler/compile.js";
import { renderSkill, SKILL_HARNESSES } from "../compiler/skills.js";
import { findWardenRoot, loadRecords } from "../records/load.js";
import { isAuditOnlyCheckout } from "../runner/daemon-state.js";
import { runBench } from "./bench.js";
import { oneOf, root } from "./command-context.js";
import { dashboardCommands } from "./dashboard-commands.js";
import { runDispute } from "./dispute.js";
import { runExplain } from "./explain.js";
import { newCommands } from "./new-commands.js";
import { ownerCommands } from "./owner-commands.js";
import { runLearningReport, runReport } from "./report.js";
import { reviewCommands } from "./review-commands.js";
import { recordClaudeStalls } from "./session-end.js";
import { runRuns } from "./runs.js";
import { runWhere } from "./where.js";

export const reportVerdict = (verdict: number): void => {
  if (verdict !== 0) process.stderr.write(`Warden reported problems (verdict ${verdict}) and exits 0, because Warden never blocks work.\n`);
  process.exitCode = 0;
};

function setupCommands(program: Command): void {
  program
    .command("init")
    .description("create .warden, compile, and baseline current violations")
    .option("--packs <ids>", "comma-separated pack ids; must include core", "core")
    .option("--base <ref>", "the branch or ref that changes are measured against; must resolve to a commit", "main")
    .action(async (o: { packs: string; base: string }) => {
      const { runInit } = await import("./init.js");
      process.exitCode = await runInit(root(), findWardenRoot(), o.packs.split(",").map((id) => id.trim()), o.base);
    });

  program
    .command("doctor")
    .description("check Warden's tools, commands, hooks and generated skill links")
    .option("--harness <harness>", "which harness to check: claude or codex", "claude")
    .action(async ({ harness }: { harness: string }) => {
      const { runDoctor } = await import("./init.js");
      process.exitCode = await runDoctor(root(), findWardenRoot(), oneOf("doctor", "harness", harness, SKILL_HARNESSES));
    });

  const packs = program.command("packs").description("list available packs and which are on").option("--format <format>", "text or json", "text").action(async (o: { format: string }) => {
    const { runPacks } = await import("./packs.js");
    process.exitCode = await runPacks(root(), findWardenRoot(), oneOf("packs", "format", o.format, ["text", "json"] as const) === "json");
  });

  packs.command("verify [id]").description("verify enabled packs using their rule examples and capability commands")
    .option("--format <format>", "text or json", "text")
    .action(async (id: string | undefined, o: { format: string }) => {
      const { verifyPacks } = await import("./verify-packs.js");
      await verifyPacks(root(), findWardenRoot(), id, oneOf("packs verify", "format", o.format, ["text", "json"] as const) === "json");
    });
}

function compilerCommands(program: Command): void {
  program.command("skill").description("generate agent skills from enabled Warden packs")
    .command("render <id>")
    .description("render a skill without writing files")
    .requiredOption("--harness <harness>", "target harness: claude or codex")
    .option("--rule", "render a Practice or Guardrail with a single-line ID instead of a skill Capability")
    .option("--path", "print the target repository path instead of Markdown")
    .action(async (id: string, options: { harness: string; path?: boolean; rule?: boolean }) => {
      const harness = oneOf("skill render", "harness", options.harness, SKILL_HARNESSES);
      const output = renderSkill(await loadRecords(root(), findWardenRoot()), id, harness, options.rule === true ? "rule" : "capability");
      process.stdout.write(options.path === true ? `${output.path}\n` : output.markdown);
    });

  program.command("compile").description("compile records into tool configs and the lock").action(async () => {
    const { findings, written, notices } = await compile(root(), findWardenRoot());
    for (const notice of notices) process.stderr.write(`${notice}\n`);
    for (const f of findings) process.stderr.write(`${f.code} ${f.record}: ${f.message}\n`);
    if (findings.length === 0) process.stdout.write(`${written.join("\n")}\n`);
    process.exitCode = findings.length > 0 ? 2 : 0;
  });
}

function checkCommand(program: Command): void {
  program
    .command("check [paths...]")
    .description("run Guardrails")
    .option("--rule <id>", "only this Practice or Guardrail")
    .option("--tier <tier>", "edit, commit, or boundary", "commit")
    .option("--format <format>", "text, agent, or json", "text")
    .option("--hook <hook>", "claude")
    .option("--base <ref>", "the branch this work merges into")
    .option("--trigger <trigger>", "what started this check: git-commit or manual", "manual")
    .action(async (paths: string[], o: { rule?: string; tier: string; format: string; hook?: string; base?: string; trigger: string }) => {
      const checkout = root();
      const trigger = oneOf("check", "trigger", o.trigger, ["git-commit", "manual"] as const);
      if ((o.hook !== undefined || trigger === "git-commit") && (await isAuditOnlyCheckout(checkout))) return;
      const { runCheck } = await import("./check.js");
      reportVerdict(await runCheck({
        root: checkout,
        wardenRoot: findWardenRoot(),
        ...(paths.length > 0 ? { paths: paths.map((p) => resolve(p)) } : {}),
        ...(o.rule === undefined ? {} : { rule: o.rule }),
        ...(o.base === undefined ? {} : { base: o.base }),
        tier: oneOf("check", "tier", o.tier, ["edit", "commit", "boundary"] as const),
        format: oneOf("check", "format", o.format, ["text", "agent", "json"] as const),
        ...(o.hook === undefined ? {} : { hook: oneOf("check", "hook", o.hook, ["claude"] as const) }),
        ...(o.hook === undefined ? {} : { hookInput: readSnapshot(fileText(0, "utf8")) }),
        trigger,
      }));
    });
}

function auditCommands(program: Command): void {
  program
    .command("audit [paths...]")
    .description("run advisory checks and report findings")
    .option("--rule <id>", "only this Practice or Guardrail")
    .option("--snapshot-pack <id>", "scan one pack against the full snapshot, including baselined findings")
    .option("--tier <tier>", "edit or boundary", "edit")
    .option("--format <format>", "text or json", "text")
    .option("--base <ref>", "the branch this work merges into")
    .action(async (paths: string[], o: { rule?: string; snapshotPack?: string; tier: string; format: string; base?: string }) => {
      const { runAudit } = await import("./check.js");
      reportVerdict(await runAudit({
        root: root(),
        wardenRoot: findWardenRoot(),
        ...(paths.length > 0 ? { paths: paths.map((p) => resolve(p)) } : {}),
        ...(o.rule === undefined ? {} : { rule: o.rule }),
        ...(o.snapshotPack === undefined ? {} : { snapshotPack: o.snapshotPack }),
        ...(o.base === undefined ? {} : { base: o.base }),
        tier: oneOf("audit", "tier", o.tier, ["edit", "boundary"] as const),
        format: oneOf("audit", "format", o.format, ["text", "json"] as const),
      }));
    });

  program.command("audit-packs").description("audit all enabled packs in one process with a separate result for each scope")
    .option("--base <ref>", "the branch or commit to compare against")
    .action(async ({ base }: { base?: string }) => {
      const { auditPacks } = await import("./audit-packs.js");
      reportVerdict(await auditPacks(root(), findWardenRoot(), base));
    });

  const candidate = program.command("candidate <project> <ref> <base> <commit>")
    .description("report a signed enrollment rule's result for an exact Git candidate")
    .requiredOption("--rule <id>", "boundary Guardrail to run")
    .action(async (project: string, ref: string, base: string, commit: string) => {
      const { checkCandidate } = await import("../runner/enrollment-candidate.js");
      const { rule } = candidate.opts<{ rule: string }>();
      const report = await checkCandidate({ project, ref, base, candidate: commit, rule }, root(), { wardenRoot: findWardenRoot() });
      process.stdout.write(`${JSON.stringify(report)}\n`);
    });
}

function agentCommands(program: Command): void {
  program
    .command("guard")
    .description("check a harness PreToolUse request against Warden's editing, commit, and command policies; read input on stdin")
    .option("--compiled-replacements", "require the compiled Capability command policy for shell requests")
    .action(async (options: { compiledReplacements?: boolean }) => {
      const checkout = root();
      if ((await isAuditOnlyCheckout(checkout))) return;
      const finding = guardFinding(checkout, readSnapshot(fileText(0, "utf8")), options.compiledReplacements === true);
      if (finding !== undefined) process.stdout.write(agentNote("PreToolUse", finding));
    });

  program.command("command-rules")
    .description("judge an agent's shell command by the machine's command rules and report what it finds; read input on stdin")
    .action(async () => {
      const { commandFinding } = await import("./command-rules.js");
      const finding = await commandFinding(process.cwd(), findWardenRoot(), readSnapshot(fileText(0, "utf8")));
      if (finding !== undefined) process.stdout.write(agentNote("PreToolUse", finding));
    });

  program.command("reviewers")
    .description("prepare and report available primary and standby reviewers")
    .option("--refresh", "check capacity again now")
    .option("--hook", "report unavailable reviewer capacity at session start")
    .action(async (o: { refresh?: boolean; hook?: boolean }) => {
      if (o.hook && await isAuditOnlyCheckout(root())) return;
      const { prepareReviewers } = await import("../glossary/readiness.js");
      const state = await prepareReviewers(o.refresh);
      if (o.hook) {
        if (!state.ready.length) process.stdout.write(JSON.stringify({ systemMessage: "Warden glossary review is unavailable. " + state.issues.join(" ") }) + "\n");
        else if (state.ready.length === 1 && !process.env.WARDEN_REVIEW_RUNNER) process.stdout.write(JSON.stringify({ systemMessage: "Warden has one verified glossary reviewer. Standby capacity is unavailable." }) + "\n");
        return;
      }
      process.stdout.write(JSON.stringify({ checked: new Date(state.checked).toISOString(), ready: state.ready, issues: state.issues }) + "\n");
    });

  program.command("glossary <harness>")
    .description("check a Stop event from stdin against the compiled project glossary")
    .option("--feedback", "deliver completed glossary advisories for this chat")
    .action(async (harness: string, options: { feedback?: boolean }) => {
      const checkout = root();
      if (await isAuditOnlyCheckout(checkout)) return;
      const { checkReply } = await import("../glossary/check.js");
      await checkReply(checkout, oneOf("glossary", "harness", harness, ["claude", "codex"] as const), readSnapshot(fileText(0, "utf8")), options.feedback);
    });

  program
    .command("session-end", { hidden: true })
    .action(async () => {
      const checkout = root();
      if ((await isAuditOnlyCheckout(checkout))) return;
      recordClaudeStalls(checkout, readSnapshot(fileText(0, "utf8")));
    });
}

function inspectionCommands(program: Command): void {
  program
    .command("bench")
    .description("measure how each Guardrail's time grows with input size, and fail on a superlinear one")
    .option("--rule <id>", "only this Practice or Guardrail")
    .option("--pack <id>", "only this pack")
    .action(async (o: { rule?: string; pack?: string }) => {
      process.exitCode = await runBench(root(), findWardenRoot(), o);
    });

  program.command("where <term-unit-or-path>")
    .description("locate a Unit document or the Capability that serves a Term")
    .option("--capability", "search only for a Capability serving this Term")
    .action(async (query: string, options: { capability?: boolean }) => {
      process.exitCode = await runWhere(root(), findWardenRoot(), query, options.capability === true);
    });

  newCommands(program);

  program.command("explain <id>").description("explain a Practice or Guardrail").action(async (id: string) => {
    process.exitCode = await runExplain(root(), findWardenRoot(), id);
  });

  program
    .command("dispute <guardrail> <path>")
    .description("record an objection and the compliant approaches already tried")
    .option("--reason <reason>", "why the Guardrail does not fit")
    .option("--attempt <approaches...>", "compliant approaches you tried")
    .action(async (guardrail: string, path: string, options: { reason?: string; attempt?: string[] }) => {
      process.exitCode = await runDispute(root(), findWardenRoot(), { guardrail, path: resolve(path) }, options);
    });
}

function reportCommands(program: Command, outputClosed: AbortSignal): void {
  program
    .command("report")
    .description("Guardrails grouped by Practice, strongest kind first")
    .option("--learning", "show precision and confirmed Practice escapes")
    .option("--json", "print JSON")
    .option("--format <format>", "text or json", "text")
    .action(async (o: { learning?: boolean; json?: boolean; format: string }) => {
      const report = o.learning === true ? runLearningReport : runReport;
      process.exitCode = await report(root(), findWardenRoot(), o.json === true || oneOf("report", "format", o.format, ["text", "json"] as const) === "json");
    });

  program
    .command("runs")
    .description("the most recent checks: when, what started them, and whether they passed")
    .option("--limit <n>", "how many runs to show", "20")
    .option("--format <format>", "text or json", "text")
    .option("--follow", "print each new run as it lands, until interrupted")
    .option("--html <file>", "write one self-contained page of the runs, Practices, and failures")
    .action(async (o: { limit: string; format: string; follow?: boolean; html?: string }) => {
      const stop = new AbortController();
      if (o.follow === true) process.once("SIGINT", () => stop.abort());
      process.exitCode = await runRuns(root(), findWardenRoot(), {
        limit: Number(o.limit),
        format: oneOf("runs", "format", o.format, ["text", "json"] as const),
        follow: o.follow === true,
        signal: AbortSignal.any([stop.signal, outputClosed]),
        ...(o.html === undefined ? {} : { html: o.html }),
      });
    });
}

export function createProgram(entry: string, outputClosed: AbortSignal): Command {
  const program = new Command("warden").exitOverride().enablePositionalOptions().passThroughOptions();

  setupCommands(program);
  compilerCommands(program);
  checkCommand(program);
  auditCommands(program);
  agentCommands(program);
  inspectionCommands(program);
  reportCommands(program, outputClosed);
  reviewCommands(program);
  ownerCommands(program);
  dashboardCommands(program, entry);

  return program;
}
