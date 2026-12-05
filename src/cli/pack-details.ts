import * as constants from "node:constants";
import { join } from "node:path";
import { type Pack } from "../records/types.js";
import { describeRules } from "../runner/rule-details.js";
import { accessibleFile, onPath } from "../runner/needs.js";
import { missingTlcJar } from "../runner/tlc.js";
import { adapters, prefixOf } from "../runner/run.js";
import { isRecord } from "./type-guards.js";

type Readiness = { status: "Ready" | "Needs setup" | "Verify in runner" | "Unavailable"; setup: string };

export function jevReadiness(): Readiness {
  if (!adapters.has("system-one")) return { status: "Unavailable", setup: "This Warden build lacks the System One adapter." };
  const missing = [
    ...(process.env.TYPESAFE_API_KEY ? [] : ["TYPESAFE_API_KEY"]),
    ...(process.env.WARDEN_TYPESAFE === "1" ? [] : ["WARDEN_TYPESAFE=1"]),
  ];
  return {
    status: missing.length === 0 ? "Verify in runner" : "Needs setup",
    setup: [
      missing.length === 0 ? "The dashboard has the live-call settings. Verify provider access in the runner." : `Set ${missing.join(" and ")} in the evaluation runner for live calls.`,
      "A Guardrail needs a pinned model, a question, approved input files, and decision thresholds. Cached results can be reused without live credentials.",
    ].join(" "),
  };
}

const tlaReadiness = (): Readiness => {
  const java = onPath("java");
  const problem = missingTlcJar();
  return {
    status: java && problem === undefined ? "Verify in runner" : "Needs setup",
    setup: `Java on PATH: ${java ? "found" : "missing"}. ${problem ?? "The official TLC 1.7.4 JAR matches its pin"}. Run the check to verify the project model and its configuration.`,
  };
};

const reviewReadiness = (): Readiness => ({
  status: "Verify in runner",
  setup: `Install the project dependencies and verify the configured test command and optional build. Claude on the dashboard PATH: ${onPath("claude") ? "found" : "missing"}. Native Claude review requires an authenticated harness with the selected review plugin.`,
});

const proofsReadiness = (): Readiness => {
  const lake = onPath("lake");
  return {
    status: lake ? "Verify in runner" : "Needs setup",
    setup: `Lake on PATH: ${lake ? "found" : "missing"}. Install Lean with elan, pin the version in the Lean project's lean-toolchain, and give each conformance spec a model command. Run the checks to verify the proofs build.`,
  };
};

function commandReadiness(pack: Pack): Readiness {
  if (pack.id === "tla") return tlaReadiness();
  if (pack.id === "review") return reviewReadiness();
  if (pack.id === "proofs") return proofsReadiness();
  if (pack.id === "folder-json") return { status: "Ready", setup: "Uses Node and Git from the standard Warden setup." };
  return { status: "Verify in runner", setup: "Install the executables and dependencies used by this pack's commands. The dashboard does not run pack commands." };
}

function adapterReadiness(root: string, pack: Pack, id: string): Readiness {
  if (!adapters.has(id)) return { status: "Unavailable", setup: "This Warden build does not register the adapter." };
  switch (id) {
    case "system-one": return jevReadiness();
    case "tsc": {
      const hasConfig = accessibleFile(join(root, "tsconfig.json"), constants.R_OK);
      return {
        status: hasConfig ? "Verify in runner" : "Needs setup",
        setup: "Warden bundles TypeScript. Add a readable tsconfig.json and install the project's dependencies. Run the checks to verify compilation.",
      };
    }
    case "cmd": return commandReadiness(pack);
    case "module": return { status: "Verify in runner", setup: "Warden loads each module with its bundled TypeScript, which runs the module's code. Install the project's dependencies so its imports resolve. Run the checks to verify each module loads." };
    case "tool": return { status: "Ready", setup: "Built into Warden. Set the project's manifest and script paths if they differ from the pack defaults." };
    default: return { status: "Ready", setup: "Bundled with Warden. No separate adapter installation." };
  }
}

const projectSetup = new Map([
  ["change-video", "Put agent-browser 0.26 or later and jq on PATH, and run the project's dev server. Recordings stay in WARDEN_HOME/videos, outside git."],
  ["idempotency", "Add an <operation>.idempotency.js, .mjs, or .ts spec with setup, run, snapshot, and inputs. Call step() between the operation's writes so Warden can test a crash and retry."],
  ["machines", "Add a .machine.json transition table. Add a matching .trace.json when you want Warden to verify recorded transitions."],
  ["plugin-compliance", "Keep the pack's paths at **/* and set plugins to the folders that each hold one plugin. Set sharedCode, hostImports, and legacyImports for the project's layout. Install the project's dependencies so each plugin.ts loads its SDK."],
  ["proofs", "Add a Lean 4 Lake project at the project setting, default proofs. Add a <logic>.conformance.js, .mjs, or .ts spec that names the proved model's command and the implementation it checks."],
  ["unit-layout", "Set unitKinds and units in .warden/config.yaml. Add each Unit's declared Markdown document and headings."],
]);

export function packDefinition(pack: Pack) {
  const names = describeRules([pack], new Set(pack.practices.flatMap(({ guardrails }) => guardrails.map(({ id }) => id))));
  const checks = pack.practices.flatMap(({ statement, guardrails }) => guardrails.map((g) => {
    const adapter = g.kind === "instruction" ? null : prefixOf(g);
    const options = g.options;
    const model = adapter === "system-one" && isRecord(options) ? options.model : undefined;
    return { id: g.id, name: names[g.id]?.name ?? g.id, kind: g.kind, statement, adapter, runs: g.runs, ...(typeof model === "string" && /^(?:jev|laya)-\d+\.\d+\.\d+$/.test(model) ? { model } : {}) };
  }));
  return { id: pack.id, checks };
}

export function packDetails(root: string, pack: Pack) {
  const definition = packDefinition(pack);
  const required = new Set(definition.checks.flatMap(({ adapter }) => adapter === null ? [] : [adapter]));
  const settings = pack.settings?.properties;
  const keys = settings !== null && typeof settings === "object" ? Object.keys(settings) : [];
  return {
    ...definition,
    adapters: [...required].map((id) => ({ id, ...adapterReadiness(root, pack, id) })),
    setup: projectSetup.get(pack.id) ?? (keys.length === 0 ? null : `Review these project settings if the defaults do not fit: ${keys.join(", ")}.`),
  };
}
