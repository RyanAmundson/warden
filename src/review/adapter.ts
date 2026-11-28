import type { NamedAdapter } from "../adapters/metadata.js";
import type { ReviewRule } from "../records/types.js";
import { codeReview } from "./code-review.js";
import { componentQualityReview } from "./component-quality.js";
import type { RawFinding, Touched } from "./findings.js";
import { ponytailReview } from "./ponytail.js";
import { superpowersReview } from "./superpowers.js";
import { uiQaReview } from "./ui-qa.js";

export interface ReviewScope {
  base: string;
  head: string;
  previousHead?: string;
  previous?: Pick<RawFinding, "n" | "title" | "file" | "line">[];
  requirements: string[];
  upholds: { id: string; statement: string }[];
  pullRequest?: string;
  committedChanges?: (base: string, head: string) => Touched;
  component?: { name: string; root: string };
  resolveCommit?: (abbreviation: string) => string;
}
export type Invocation =
  | { tool: "Agent"; input: { description: string; subagent_type: string; model: string; prompt: string } }
  | { tool: "Workflow"; input: { scriptPath: string; args: { component: string; repoPath: string } }; scope: Pick<ReviewScope, "base" | "head" | "requirements" | "upholds">; instructions: string[] };
export interface Normalized {
  verdict: "pass" | "fail";
  reviewedHead: string;
  findings: RawFinding[];
}
export interface ReviewAdapter {
  id: string;
  invocation(rule: ReviewRule, scope: ReviewScope): Invocation;
  normalize(report: string, scope: ReviewScope): Normalized;
}

export const builtInReviewAdapters: ReadonlyArray<NamedAdapter<ReviewAdapter>> = [
  [superpowersReview, "Independent Requirements Review", "Review workflow", "Prepares a Superpowers review of the committed change against its requirements and normalizes its findings.", "Judgment-based"],
  [ponytailReview, "Implementation Simplicity Review", "Review workflow", "Prepares a Ponytail review for unnecessary complexity and normalizes its findings.", "Judgment-based"],
  [uiQaReview, "Rendered Interface QA", "Review workflow", "Prepares a review of rendered interface behavior and visual quality and normalizes its findings.", "Judgment-based"],
  [componentQualityReview, "UI Component Quality Review", "Review workflow", "Prepares the Component Quality workflow for one UI component and normalizes its findings.", "Judgment-based"],
  [codeReview, "GitHub Pull Request Review", "Review workflow", "Prepares the Code Review skill for a GitHub pull request and normalizes its findings.", "Judgment-based"],
];

export const reviewAdapters = new Map(builtInReviewAdapters.map(([adapter]) => [adapter.id, adapter]));
