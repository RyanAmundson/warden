import { h } from "../h.js";
import { Link, PageHead } from "./common.js";
import { Anchor } from "./catalog.js";

const RULE_EXAMPLE = `id: warden-no-comments
kind: lint
runs: [edit, commit]
budgetMs: 5000
version: 1
implementation: "eslint:warden/no-comments"
mustFail: |
  // A greeting
  export const greeting = "Hello";
mustPass: |
  export const greeting = "Hello";`;

const c = (text) => h("code", null, text);

const Reference = ({ items }) => h("dl", { className: "about-reference" },
  items.flatMap(([term, ...body]) => [h("dt", { key: `t-${term}` }, term), h("dd", { key: `d-${term}` }, ...body)]));

const Topic = ({ title, id, children }) => h("section", { "aria-labelledby": id },
  h("h2", { id, tabIndex: -1 }, title), children);

const TIMING = [
  ["Edit", "Trusted Claude Code edit hooks and the Codex patch hook run ", c("edit"), " rules. For example, ESLint can flag comments, inline suppressions, and skipped tests in matching source files."],
  ["Agent command", "In projects selected with ", c('"commands": "report"'), " in ", c("resource-discipline.json"), ", the Claude Code and Codex command hooks run ", c("command"), " rules before an agent's shell command. They report to the agent, and the command always runs."],
  ["Commit", "The Git pre-commit hook runs ", c("commit"), " rules for the proposed commit. For example, the TypeScript Compiler reports type diagnostics."],
  ["Boundary", "Run ", c("warden audit --tier boundary"), " to evaluate ", c("boundary"), " rules. Packs can run tests, validate project structure, check a model, or request a judgment. For a signed enrollment, ", c("warden candidate"), " evaluates one boundary rule against exact base and candidate commits."],
  ["Published branch", "When an enrolled ref such as ", c("origin/main"), " advances locally, the daemon runs ", c("edit"), " and ", c("boundary"), " rules from the signed policy in a temporary checkout. Each receipt identifies the ref, commit, base, and enabled packs."],
  ["After the fact", "The daemon checks watched repositories for missing commit verification and policy drift. At Claude Code session end, Warden records unresolved edit findings when the judged file still matches the recorded evidence. You can also publish an external check report for an enrolled ref with ", c("warden publish"), "."],
];

const methods = () => [
  ["Static analysis", "ESLint inspects source syntax, TypeScript checks types, and graph rules inspect imports. These checks can report findings without running the application."],
  ["Runtime checks", "The command adapter can run tests or builds. Warden can also validate recorded transitions against a state machine definition."],
  ["Models and proofs", "TLC checks TLA+ models. Lean checks proofs, and Warden can compare implementation results with a proved model."],
  ["Judgment and review", "The Jev and Laya Model Judgment adapter evaluates a question against selected inputs using a pinned model through System One. A review capability selects a ", h(Anchor, { key: "a", page: "pack-catalog", hash: "catalog-review-adapter" }, "review adapter"), " to prepare the review and normalize its findings."],
  ["Written guidance", "An ", c("instruction"), " rule describes a practice without invoking an execution adapter."],
];

const STRENGTH = [
  ["Deterministic", "Code applies a check you can repeat, such as a compiler check, a lint rule, or a test."],
  ["Judgment", "A model or reviewer evaluates a rule that calls for interpretation."],
  ["Prose", "Written guidance describes what to do. A prose rule alone produces no automated test result."],
];

const Basics = () => [
  h(Topic, { key: "does", id: "about-does", title: "What Warden does" },
    h("p", null, "Warden records checks from edits, commits, and scheduled audits of published branches. It surfaces rule findings and setup problems while work continues.")),
  h(Topic, { key: "packs", id: "about-packs", title: "Packs" },
    h("p", null, "A pack groups related checks and capabilities you can enable for a project. A check can need a tool, project configuration, or credentials in the runner. Open a project's Checks tab to see the checks and setup for each pack."),
    h("p", null, h(Link, { page: "pack-catalog" }, "Browse packs and adapters"))),
  h(Topic, { key: "adapter", id: "about-adapter", title: "What an adapter does" },
    h("p", null, "An adapter translates a normalized record into something that can run. A check adapter reads a Guardrail’s ", c("implementation"), " and uses the named checker to return a verdict and findings. A review adapter prepares a review and translates the report into the same review record format regardless of the reviewer."),
    h("p", null, "The ", h(Anchor, { page: "pack-catalog", hash: "skill-adapter-agent-skill" }, "Agent Skill Generator"), " renders a Practice, Guardrail, or skill Capability as ", c("SKILL.md"), ". Render a rule when needed with ", c("warden skill render <id> --rule --harness claude"), " or select ", c("--harness codex"), ". A skill Capability can combine multiple Practices and commands.")),
];

const RuleRun = () => h(Topic, { id: "about-rule", title: "How a rule runs" },
  h("p", null, "Warden calls a rule a Guardrail. A pack groups Guardrails under practices that describe what to check and which paths to include."),
  h("pre", { className: "rule-example" }, h("code", null, RULE_EXAMPLE)),
  h("p", null, "For the rule above, Warden selects ", h(Anchor, { page: "pack-catalog", hash: "adapter-eslint" }, c("eslint")), " from ", c("implementation"), ". The adapter runs ", c("warden/no-comments"), " on matching files at edit and commit time. Warden reports any findings and tracks the run against ", c("budgetMs"), ". Some adapters also read rule-specific ", c("options"), "."),
  h("p", null, c("version"), " identifies the rule revision. During policy compilation, Warden checks that ", c("mustFail"), " produces a finding and ", c("mustPass"), " passes."));

export const AboutPage = () => h("div", { className: "page ref" },
  h(PageHead, { title: "About Warden", sub: "Advisory checks for the projects you work on." }),
  h("article", { className: "panel about" },
    h(Basics),
    h(Topic, { id: "check-timing", title: "When checks run" },
      h("p", null, "A Guardrail lists its eligible tiers in ", c("runs"), ". Warden selects rules from enabled packs for the tier it is running."),
      h(Reference, { items: TIMING })),
    h(Topic, { id: "check-methods", title: "How checks evaluate code and evidence" }, h(Reference, { items: methods() })),
    h(RuleRun),
    h(Topic, { id: "about-strength", title: "Rule strength" }, h(Reference, { items: STRENGTH })),
    h(Topic, { id: "about-tamper", title: "Tamper alerts" },
      h("p", null, "Warden compares policy files, signatures, and check setup with their expected state. An alert points to what changed and what to inspect."))));
