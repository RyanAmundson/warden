export type AdapterType =
  | "Linter"
  | "Type checker"
  | "Static analyzer"
  | "Command runner"
  | "Runtime checker"
  | "Model evaluator"
  | "Review workflow"
  | "Generator";

export const VERDICT_BEHAVIORS = ["Deterministic", "Depends on the check", "Judgment-based", "No verdict"] as const;
export type VerdictBehavior = typeof VERDICT_BEHAVIORS[number];

export type NamedAdapter<T> = readonly [
  adapter: T, name: string, type: AdapterType, description: string, verdictBehavior: VerdictBehavior,
];
