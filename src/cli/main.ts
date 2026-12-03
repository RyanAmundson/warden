#!/usr/bin/env node
import { fileText } from "../io/sources/file-contents.js";
import { snapshot as readSnapshot } from "../io/bridges/snapshot.js";
import "./require-node.js";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Command, CommanderError } from "commander";
import { agentNote, guardFinding } from "../adapters/claude.js";
import { compile, wardenVersion } from "../compiler/compile.js";
import { thenRemoveExampleProjects } from "../compiler/examples.js";
import { COMMAND_PROBE, renderSkill, SKILL_HARNESSES, UNKNOWN_COMMAND } from "../compiler/skills.js";
import { RecordError, findWardenRoot, loadRecords } from "../records/load.js";
import { isAuditOnlyCheckout } from "../runner/daemon-state.js";
import { runBench } from "./bench.js";
import { oneOf, root } from "./command-context.js";
import { dashboardCommands } from "./dashboard-commands.js";
import { runDispute } from "./dispute.js";
import { runExplain } from "./explain.js";
import { messageOf } from "./type-guards.js";
import { runNewCapability } from "./new-capability.js";
import { runNewPack } from "./new-pack.js";
import { runNewUnit } from "./new-unit.js";
import { ownerCommands } from "./owner-commands.js";
import { runLearningReport, runReport } from "./report.js";
import { reviewCommands } from "./review-commands.js";
import { recordClaudeStalls } from "./session-end.js";
import { runRuns } from "./runs.js";
import { runWhere } from "./where.js";

const NEVER_BLOCK = new Set(["check", "audit", "guard", "session-end", "publish", "candidate", "reviewers", "glossary"]);
const reportVerdict = (verdict: number): void => {
  if (verdict !== 0) process.stderr.write(`Warden reported problems (verdict ${verdict}) and exits 0, because Warden never blocks work.\n`);
  process.exitCode = 0;
};

const outputClosed = new AbortController();
for (const stream of [process.stdout, process.stderr]) {
  stream.on("error", (cause: NodeJS.ErrnoException) => {
    if (cause.code !== "EPIPE") throw cause;
    outputClosed.abort();
  });
}

const program = new Command("warden").exitOverride().enablePositionalOptions().passThroughOptions();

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

const candidate = program.command("candidate <project> <ref> <base> <commit>")
  .description("report a signed enrollment rule's result for an exact Git candidate")
  .requiredOption("--rule <id>", "boundary Guardrail to run")
  .action(async (project: string, ref: string, base: string, commit: string) => {
    const { checkCandidate } = await import("../runner/enrollment-candidate.js");
    const { rule } = candidate.opts<{ rule: string }>();
    const report = await checkCandidate({ project, ref, base, candidate: commit, rule }, root(), { wardenRoot: findWardenRoot() });
    process.stdout.write(`${JSON.stringify(report)}\n`);
  });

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

const newRecord = program.command("new").description("scaffold Warden records");
newRecord.command("pack <id>")
  .description("create a project pack manifest at the first available layer")
  .option("--bundled", "create a bundled pack in the Warden source checkout")
  .option("--unit-kind <kind>", "declare the pack as a Unit and generate the document for this kind")
  .action(async (id: string, options: { bundled?: boolean; unitKind?: string }) => {
    await runNewPack(root(), findWardenRoot(), id, options);
  });

newRecord
  .command("unit <id> <folder>")
  .description("create a Unit record and its required document")
  .requiredOption("--kind <kind>", "Unit kind declared in .warden/config.yaml")
  .option("--term <term>", "Term that also identifies the Unit")
  .option("--public-entry <file>", "public JavaScript or TypeScript entry relative to the Unit folder")
  .action(async (id: string, folder: string, { kind, term, publicEntry }: { kind: string; term?: string; publicEntry?: string }) => {
    process.exitCode = await runNewUnit(root(), findWardenRoot(), {
      id, folder, kind,
      ...(term === undefined ? {} : { term }),
      ...(publicEntry === undefined ? {} : { publicEntry }),
    });
  });

for (const kind of ["skill", "tool"] as const) {
  newRecord.command(`${kind} <id>`)
    .description(`add a ${kind} Capability to a local pack`)
    .requiredOption("--pack <id>", "enabled local pack that will own the Capability")
    .requiredOption("--serves <term>", "Term that identifies its purpose")
    .requiredOption("--purpose <text>", "what the Capability does")
    .requiredOption("--when <text>", "when to use the Capability")
    .requiredOption("--command <commands...>", kind === "tool" ? "quoted Warden or local tool commands" : "quoted Warden command lines")
    .option("--upholds <practices...>", "Practices this Capability enforces", [])
    .option("--replaces <actions...>", "ad hoc actions this Capability replaces", [])
    .action(async (id: string, options: { pack: string; serves: string; purpose: string; when: string; command: string[]; upholds: string[]; replaces: string[] }) => {
      const { pack, command, ...fields } = options;
      process.exitCode = await runNewCapability(root(), findWardenRoot(), pack, { ...fields, id, kind, commands: command });
    });
}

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
      signal: AbortSignal.any([stop.signal, outputClosed.signal]),
      ...(o.html === undefined ? {} : { html: o.html }),
    });
  });

reviewCommands(program);
ownerCommands(program);
dashboardCommands(program, fileURLToPath(import.meta.url));

function canProbe(words: string[]): boolean {
  if (words.length === 0) return false;
  let scope = program;
  for (const word of words) {
    const command = scope.commands.find((entry) => entry.name() === word || entry.aliases().includes(word));
    if (command === undefined) return false;
    if (command.commands.length === 0) return true;
    scope = command;
  }
  return true;
}

await thenRemoveExampleProjects(
  async () => {
    program.version(await wardenVersion(findWardenRoot()));
    if (process.env[COMMAND_PROBE] === "1" && !canProbe(process.argv.slice(2, -1))) {
      process.exitCode = UNKNOWN_COMMAND;
      return;
    }
    await program.parseAsync(process.argv);
  },
  (cause) => {
    if (cause instanceof CommanderError) {
      if (cause.exitCode === 0) process.exitCode = 0;
      else if (NEVER_BLOCK.has(process.argv[2] ?? "")) reportVerdict(2);
      else process.exitCode = 2;
    } else {
      const location = cause instanceof RecordError ? [cause.file, cause.pointer].filter(Boolean).join(" ") : "";
      process.stderr.write(`${location === "" ? "" : `${location}: `}${messageOf(cause)}\n`);
      if (NEVER_BLOCK.has(process.argv[2] ?? "")) reportVerdict(2);
      else process.exitCode = 2;
    }
  },
);
