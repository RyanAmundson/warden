import type { Command } from "commander";
import { findWardenRoot } from "../records/load.js";
import { root } from "./command-context.js";
import { runNewCapability } from "./new-capability.js";
import { runNewPack } from "./new-pack.js";
import { newRuleCommand } from "./new-rule.js";
import { runNewUnit } from "./new-unit.js";

export function newCommands(program: Command): void {
  const newRecord = program.command("new").description("scaffold Warden records");
  newRuleCommand(newRecord);
  newRecord.command("pack <id>")
    .description("create a pack manifest and its Unit document")
    .option("--bundled", "create a bundled pack in the Warden source checkout")
    .option("--unit-kind <kind>", "use a project-defined documentation layout (default: pack)")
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
}
