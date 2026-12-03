import { Command } from "commander";
import { findWardenRoot } from "../records/load.js";
import { runDisputeRuling } from "./dispute.js";
import { runBrief, runReviewRecord, runTriage } from "./review.js";
import { type ReviewOptions, reviewOptions } from "./review-options.js";
import { runReviewConfirm, runReviewHistory, runReviewProposals, runReviewRule } from "./review-history.js";
import { MAX_KEYFRAMES, runVideoRecord } from "./video.js";
import { oneOf, root } from "./command-context.js";

type AttributionOptions = { role: string; actor: string; reason: string; evidence: string };
type ReviewAttributionOptions = AttributionOptions & { series: string; target: string; capability: string; round: string; finding: string };

const reviewScopeFlags = (c: Command): Command =>
  c
    .option("--capability <id>", "the Capability with a review block")
    .option("--base <ref>", "the branch the change merges into")
    .option("--head <ref>", "the head to review")
    .option("--component <name>", "the component to audit with component-quality")
    .option("--pull-request <url>", "the GitHub pull request to review with code-review")
    .option("--requirements <paths...>", "files that state what the change must do");

const reviewFlags = (c: Command): Command =>
  reviewScopeFlags(c)
    .option("--previous-head <ref>", "the head the previous round reviewed; makes this round 2")
    .option("--previous-report <file>", "the reviewer's report of the previous round; needs --previous-head");

const reviewSeriesFlags = (c: Command): Command =>
  c.requiredOption("--series <id>", "the controller's stable change ID")
    .requiredOption("--target <name>", "the Unit or other review target");

const attributionFlags = (c: Command): Command =>
  c.requiredOption("--role <role>", "independent-reviewer or repository-owner")
    .requiredOption("--actor <name>", "the identity of the person or reviewer who made the ruling")
    .requiredOption("--reason <text>", "the reason for the ruling")
    .requiredOption("--evidence <reference>", "evidence supporting the ruling");

const reviewAttributionFlags = (c: Command): Command =>
  attributionFlags(reviewSeriesFlags(c)
    .requiredOption("--capability <id>", "the recording Capability")
    .requiredOption("--round <id>", "the completed round ID")
    .requiredOption("--finding <n>", "the original finding number"));

function videoCommands(program: Command): void {
  program.command("video").description("record a UI change for the owner with the change-video pack")
    .command("record")
    .description("replay a UI change in agent-browser, record a WebM for the owner, and keep it with this checkout's latest run, which must have checked HEAD")
    .requiredOption("--url <url>", "the dev server page your change affects")
    .requiredOption("--steps <file>", "a Bash file of the flow your diff changes; see below")
    .addHelpText("after", `
The steps file runs inside the recording, after the page at --url opens at
1280 x 800. Call agent-browser through ab, and use wait as the assertions:

  ab wait '#save'                          # fails the replay if it never appears
  ab screenshot "$OUT/01-before.jpg"
  ab click '#save'
  ab wait --text 'Saved' --timeout 5000
  ab screenshot "$OUT/02-after.jpg"

Cover only the flow your diff changes. A page error also fails the replay.
For another width, run ab set viewport <width> <height> and take one keyframe
for it.

Cost rules:
- Never read the video or extract frames from it. It is for the owner.
- Take at most ${MAX_KEYFRAMES} keyframes, saved as "$OUT/NN-name.jpg"; write nothing
  else to $OUT. Read each one and compare it with what the change must show.
- Run the replay once per coherent change, not after every edit.
- Use agent-browser snapshot -i only to find selectors, scoped to your change.
- Reuse the dev server that serves this checkout.

When the replay fails, fix the app if it is wrong; fix the steps only when a
selector or expected text is wrong, and say which one you changed.

Report, one line each: the exit code and any failed assertion; what each
keyframe shows against what the change requires; the run page link and the
paths of the video, keyframes, and steps file; and what the replay does not
cover, such as other widths, empty states, or error states.`)
    .action(async (o: { url: string; steps: string }) => {
      process.exitCode = await runVideoRecord(root(), findWardenRoot(), o);
    });
}

function reviewRounds(review: Command): void {
  review.command("verify").description("check every changed test in a committed comparison with a separate deadline per build and test file, and print the JSON result")
    .requiredOption("--base <ref>", "the trusted base to compare with this checkout's clean HEAD")
    .action(async (o: { base: string }) => {
      const { runReviewVerify } = await import("./review-verify.js");
      await runReviewVerify(root(), findWardenRoot(), o.base);
    });
  reviewFlags(review.command("brief").description("print the reviewer's full invocation as JSON"))
    .option("--previous <file>", "the triage JSON of the previous round")
    .action(async (o: Partial<ReviewOptions>) => {
      process.exitCode = await runBrief(root(), findWardenRoot(), reviewOptions("brief", o));
    });
  reviewFlags(review.command("triage").description("route the reviewer's report by kind to one next action"))
    .option("--report <file>", "the reviewer's report")
    .option("--format <format>", "text or json", "text")
    .action(async (o: Partial<ReviewOptions>) => {
      process.exitCode = await runTriage(root(), findWardenRoot(), reviewOptions("triage", { ...o, format: oneOf("review triage", "format", o.format ?? "text", ["text", "json"] as const) }));
    });

  reviewSeriesFlags(reviewScopeFlags(review.command("record").description("validate and save a completed review round")))
    .option("--report <file>", "the reviewer's report")
    .option("--previous-round <id>", "the preceding completed round ID")
    .action(async (o: Partial<ReviewOptions> & { series: string; target: string; previousRound?: string }) => {
      process.exitCode = await runReviewRecord(root(), findWardenRoot(), reviewOptions("record", o), o);
    });
  reviewSeriesFlags(review.command("history").description("list completed review rounds for a series"))
    .requiredOption("--capability <id>", "the recording Capability")
    .option("--round <id>", "show the full record and native report for this round")
    .action((o: { series: string; target: string; capability: string; round?: string }) => {
      process.exitCode = runReviewHistory(root(), o);
    });
}

function reviewFindings(review: Command): void {
  review.command("proposals").description("list repository proposals or Add proposals for one review series")
    .option("--series <id>", "the change ID for a series query")
    .option("--target <name>", "the target for a series query")
    .option("--capability <id>", "the recording Capability for a series query")
    .option("--record", "save the proposals with their evidence and immutable IDs")
    .action(async (o: { series?: string; target?: string; capability?: string; record?: boolean }) => {
      process.exitCode = await runReviewProposals(root(), findWardenRoot(), o);
    });
  review.command("mutations").description("measure the Guardrails against their declared must-fail variants")
    .requiredOption("--base <ref>", "the trusted branch the policy is compared against")
    .option("--rule <id>", "select one Practice or Guardrail")
    .option("--format <format>", "text or json", "text")
    .action(async (o: { base: string; rule?: string; format: string }) => {
      const { runMutationReview } = await import("./mutations.js");
      process.exitCode = await runMutationReview(root(), findWardenRoot(), { requestedBase: o.base, rule: o.rule, format: oneOf("review mutations", "format", o.format, ["text", "json"] as const) });
    });

  attributionFlags(review.command("dispute <id>").description("record an attributed Guardrail dispute ruling"))
    .requiredOption("--status <status>", "upheld or rejected")
    .action(async (id: string, o: AttributionOptions & { status: string }) => {
      const status = oneOf("review dispute", "status", o.status, ["upheld", "rejected"] as const);
      const role = oneOf("review dispute", "role", o.role, ["independent-reviewer", "repository-owner"] as const);
      process.exitCode = await runDisputeRuling(root(), findWardenRoot(), id, { ...o, status, role });
    });

  reviewAttributionFlags(review.command("rule").description("record a reviewer error on one finding"))
    .action((o: ReviewAttributionOptions) => {
      process.exitCode = runReviewRule(root(), { ...o, role: oneOf("review rule", "role", o.role, ["independent-reviewer", "repository-owner"] as const) });
    });
  reviewAttributionFlags(review.command("confirm").description("confirm a finding as an escape for a Practice"))
    .requiredOption("--practice <id>", "the Practice that failed to catch the finding")
    .action(async (o: ReviewAttributionOptions & { practice: string }) => {
      process.exitCode = await runReviewConfirm(root(), findWardenRoot(), { ...o, role: oneOf("review confirm", "role", o.role, ["independent-reviewer", "repository-owner"] as const) });
    });
}

export function reviewCommands(program: Command): void {
  videoCommands(program);
  const review = program.command("review").description("brief a reviewer on a change, and triage the reviewer's report");
  reviewRounds(review);
  reviewFindings(review);
}
