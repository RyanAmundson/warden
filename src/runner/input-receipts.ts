export interface InputValidation {
  path: string;
  check: string;
  outcome: "passed" | "failed" | "missing";
  detail?: string;
}

export interface FileInput {
  path: string;
  access: "read" | "load";
  source: "checkout" | "commit" | "signed enrollment" | "live link";
  originPath?: string;
  outcome: "used" | "error";
  sha256?: string;
  detail?: string;
}

export interface RuleInputs {
  pack: string;
  rule: string;
  coverage: "partial";
  files: FileInput[];
  settings: { name: string; value: unknown; source: "config" | "pack default"; sourcePath: string; validation: "passed" }[];
  validation: InputValidation[];
}
