export type AdapterType =
  | "Linter"
  | "Type checker"
  | "Static analyzer"
  | "Command runner"
  | "Runtime checker"
  | "Model evaluator"
  | "Review workflow"
  | "Generator";

export type NamedAdapter<T> = readonly [adapter: T, name: string, type: AdapterType, description: string];
