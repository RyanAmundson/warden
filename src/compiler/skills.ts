import { firstValueFrom } from "rxjs";
import { commandReply } from "../io/sources/command-reply.js";
import { join } from "node:path";
import { stringify } from "yaml";
import type { Capability, RecordSet } from "../records/types.js";
import { probeToolCommand } from "../records/tools.js";
import type { Finding } from "./consistency.js";
import { literalCommand } from "./emit.js";
import { sha256 } from "./lock.js";

export const SKILLS_DIR = ".warden/generated/skills";
export const skillPath = (id: string): string => `${SKILLS_DIR}/${id}/SKILL.md`;

export const SKILL_HARNESSES = ["claude", "codex"] as const;
export type SkillHarness = typeof SKILL_HARNESSES[number];

export const skillTargets: Record<SkillHarness, { path: string; name: string }> = {
  claude: { path: ".claude/skills", name: "Claude Code" },
  codex: { path: ".agents/skills", name: "Codex" },
};


export const COMMAND_PROBE = "WARDEN_COMMAND_PROBE";
export const UNKNOWN_COMMAND = 64;

type SkillContent = Pick<Capability, "id" | "purpose" | "when" | "upholds" | "commands" | "replaces">;

const inlineCommand = (command: string): string => {
  const runs = command.match(/`+/g);
  if (runs === null) return `\`${command}\``;
  const fence = "`".repeat(1 + Math.max(...runs.map((run) => run.length)));
  return `${fence} ${command} ${fence}`;
};

const skill = (c: SkillContent, statements: Map<string, string>, formatCommand = (command: string) => `\`${command}\``): string =>
  [
    "---",
    stringify({ name: c.id, description: `${c.purpose} Use when ${c.when.endsWith(".") ? c.when : `${c.when}.`}` }, { defaultStringType: "QUOTE_DOUBLE", defaultKeyType: "PLAIN", lineWidth: 0 }).trimEnd(),
    "---",
    `# ${c.id}`,
    "",
    c.purpose,
    "",
    ...(c.upholds.length === 0 ? [] : ["## Upholds", "", ...c.upholds.map((id) => `- ${id}: ${statements.get(id)}`), ""]),
    ...(c.commands.length === 0 ? [] : ["## Steps", "", ...c.commands.map((command, i) => `${i + 1}. ${formatCommand(command)}`), ""]),
    ...(c.replaces.length === 0 ? [] : ["## Use this instead of", "", ...c.replaces.map((r) => typeof r === "string" ? `- ${r}` : `- \`${literalCommand(r.command)}\``), ""]),
    ...(c.commands.length === 0 ? [] : ["When a step fails, do its printed Next action, then run the step again. Fix the code, never the check.", ""]),
  ].join("\n");

const capabilities = (set: RecordSet): Capability[] => set.packs.flatMap((p) => p.capabilities);

export const skillGenerationAdapter = {
  id: "agent-skill",
  name: "Agent Skill Generator",
  type: "Generator" as const,
  verdictBehavior: "No verdict" as const,
  description: "Turns a rule or a skill Capability into SKILL.md for Claude Code or Codex. Pack links identify declared skill Capabilities.",
  render: skill,
};

const practiceStatements = (set: RecordSet): Map<string, string> =>
  new Map(set.packs.flatMap((p) => p.practices.map((x) => [x.id, x.statement] as const)));

export function emitSkills(set: RecordSet): Record<string, string> {
  const statements = practiceStatements(set);
  return Object.fromEntries(capabilities(set).filter((c) => c.kind === "skill").map((c) => [skillPath(c.id), skillGenerationAdapter.render(c, statements)]));
}

function capabilityContent(set: RecordSet, id: string): Capability {
  const matches = capabilities(set).filter((c) => c.id === id && c.kind === "skill");
  const [capability] = matches;
  if (capability === undefined || matches.length > 1) throw new Error(`Expected one enabled skill Capability named "${id}", found ${matches.length}. Check the enabled packs.`);
  return capability;
}

const skillName = (id: string): string => {
  if (/^[a-z0-9][a-z0-9-]{0,63}$/.test(id)) return id;
  const slug = id.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 50);
  return `${slug || "rule"}-${sha256(id).slice(0, 12)}`;
};

function ruleContent(set: RecordSet, id: string): SkillContent {
  if (/[\p{Cc}\u2028\u2029]/u.test(id)) throw new Error("A rule selector for skill generation must fit on one shell command line without control characters.");
  const matches = set.packs.flatMap((pack) => pack.practices.flatMap((practice) => {
    const guardrails = practice.guardrails.filter((guardrail) => practice.id === id || guardrail.id === id);
    return practice.id === id || guardrails.length > 0 ? [{ practice, guardrails }] : [];
  }));
  if (matches.length === 0) throw new Error(`No enabled Practice or Guardrail has id "${id}". Check the enabled packs.`);
  const purpose = [...new Set(matches.map(({ practice }) => practice.statement))].join("\n\n");
  const tiers = new Set(matches.flatMap(({ guardrails }) => guardrails.filter(({ kind }) => kind !== "instruction").flatMap(({ runs }) => runs)));
  const selector = /^[a-z0-9][a-z0-9-]*$/.test(id) ? `--rule ${id}` : `--rule='${id.replaceAll("'", "'\\''")}'`;
  return {
    id: skillName(id), purpose, when: "you need to apply this Warden rule", upholds: [],
    commands: [...tiers].map((tier) => `warden check ${selector} --tier ${tier}`),
    replaces: [],
  };
}

export function renderSkill(set: RecordSet, id: string, harness: SkillHarness, source: "capability" | "rule"): { path: string; markdown: string } {
  const content = source === "rule" ? ruleContent(set, id) : capabilityContent(set, id);
  const statements = practiceStatements(set);
  for (const practice of content.upholds) {
    if (!statements.has(practice)) throw new Error(`Skill Capability "${id}" upholds unknown Practice "${practice}". Check the enabled packs.`);
  }
  return { path: `${skillTargets[harness].path}/${content.id}/SKILL.md`, markdown: skillGenerationAdapter.render(content, statements, source === "rule" ? inlineCommand : undefined) };
}

export interface CommandReplacement {
  command: string;
  capability: string;
  replacement: string | undefined;
}

export function commandReplacements(set: RecordSet): CommandReplacement[] {
  return capabilities(set).flatMap((c) => c.replaces.flatMap((r) => typeof r === "string" ? [] : [{
    command: literalCommand(r.command), capability: c.id, replacement: c.commands[0],
  }]));
}

type Probe = "ok" | "unknown" | "unrunnable";

const helps = async (command: string, wardenRoot: string): Promise<Probe> => {
  if (!command.startsWith("warden ")) return "unknown";
  const rest = command.slice("warden ".length).trim().split(/\s+/);
  const end = rest.findIndex((w) => w.startsWith("-") || w.startsWith("<"));
  const path = end === -1 ? rest : rest.slice(0, end);
  if (path.length === 0 || path[0] === "") return "unknown";
  try {
    await firstValueFrom(commandReply(process.execPath, [join(wardenRoot, "bin/warden.js"), ...path, "--help"], { cwd: wardenRoot, env: { ...process.env, [COMMAND_PROBE]: "1" } }));
    return "ok";
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === UNKNOWN_COMMAND ? "unknown" : "unrunnable";
  }
};

export async function checkCommands(set: RecordSet, wardenRoot: string): Promise<Finding[]> {
  const fileOf = new Map(set.packs.map((p) => [p.id, p.file]));
  const checked = await Promise.all(capabilities(set).flatMap((c) => c.commands.map(async (command) => ({
    c, command, probe: c.kind === "tool" && probeToolCommand(set.root, command) ? "ok" : await helps(command, wardenRoot),
  }))));
  const broken = checked.filter(({ probe }) => probe === "unrunnable");
  const [first] = broken;
  const unrunnable: Finding[] =
    first === undefined
      ? []
      : [{ code: "warden-unrunnable", record: first.c.id, message: `Warden could not run ${join(wardenRoot, "bin/warden.js")} to check ${broken.length} Capability command(s), so none of them was judged. Next action: run npm run build:dist in ${wardenRoot}, then run warden compile again.` }];
  return [
    ...unrunnable,
    ...checked
      .filter(({ probe }) => probe === "unknown")
      .map(({ c, command }) => ({
        code: "unknown-command",
        record: c.id,
        message: `Capability ${c.id} runs "${command}", which does not resolve. Next action: use a Warden subcommand${c.kind === "tool" ? ", a declared npm script, or a local executable entry" : ""} in ${fileOf.get(c.pack) ?? ""}, then run warden compile.`,
      })),
  ];
}
