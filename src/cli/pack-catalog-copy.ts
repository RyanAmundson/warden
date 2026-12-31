interface PackDescription {
  name: string;
  description: string;
}

export const packDescriptions: Partial<Record<string, PackDescription>> = {
  architecture: { name: "Architecture Boundaries and Dependency Rules", description: "Checks source and sink isolation, typed ports, adapter boundaries, conformance tests, and dependency cycles." },
  "change-video": { name: "UI Change Recording and Verification", description: "Generates an agent skill for recording a UI change and verifying it with assertions and keyframes." },
  "collection-folders": { name: "Collection Folder Structure", description: "Checks collection naming, nesting, and that item folders share the same top-level shape." },
  behaviors: { name: "Behavior Records and Their Tests", description: "Flags behaviors marked as tested that no running test names, and tests that name a behavior nobody recorded." },
  core: { name: "Source Comments, Suppressions, and Skipped Tests", description: "Flags source comments, inline suppressions, and skipped tests in matching files." },
  "declarative-ui": { name: "React State and Rendering Rules", description: "Checks that views read changing state through bridge hooks, derive values during rendering, and avoid direct DOM changes." },
  "e2e-coverage": { name: "End-to-end coverage", description: "Runs journeys and reports registered pages, commands and required workflows without passing execution evidence." },
  "e2e-integrity": { name: "End-to-end test integrity", description: "Flags disabled journeys, missing outcome checks, hidden failures, simulated responses, and repeated browser actions." },
  "folder-contents": { name: "Output-only Folders", description: "Flags scripts and source files in configured output folders, including files Git ignores." },
  "folder-json": { name: "JSON-shaped Folder Structures", description: "Checks folders beneath collections for the expected layout of files, subfolders, and leaves." },
  generators: { name: "Generated Code and Regions", description: "Checks that generator-owned files pass their generator's check and that marked generated regions still match their recorded hash." },
  glossary: { name: "Project Glossary in Agent Replies", description: "Checks agent replies for banned synonyms, misused terms, and invented names for defined concepts." },
  idempotency: { name: "Replay and Crash-retry Idempotency", description: "Checks that declared operations reach the same state after replay or after a crash and retry." },
  machines: { name: "State Machine Definitions and Runtime Traces", description: "Checks deterministic, reachable state tables and compares recorded transitions with those tables." },
  performance: { name: "Nonblocking Event Loops", description: "Flags synchronous filesystem and subprocess calls in latency-sensitive code." },
  "plugin-compliance": { name: "Plugin SDK Boundaries and Published Contracts", description: "Checks plugin declarations, SDK-only access, isolation, versioned services and slots, and required contract tests and docs." },
  principles: { name: "Code Size, Complexity, and Duplication", description: "Checks function and file size, nesting, unused code and exports, duplicate blocks, and duplicate export names." },
  proofs: { name: "Lean Proofs and Implementation Conformance", description: "Checks Lean proofs and compares implementation results with the proved model on generated inputs." },
  "resource-discipline": { name: "Resource Discipline", description: "Reports broad TypeScript checks, concurrent test apps, overlapping work, removed checkouts and memory pressure on selected Macs." },
  review: { name: "Change Review and Regression Evidence", description: "Checks that new tests pass on the change and fail on its base, and generates a skill for independent requirements review." },
  "rxjs-declarative": { name: "RxJS State and Subscription Rules", description: "Checks that changing state uses observables, subjects stay private, and subscriptions are managed and composed." },
  signals: { name: "Signal-based State", description: "Checks that code under the signal-based state policy avoids RxJS subject imports." },
  tla: { name: "TLA+ Concurrency Model Checking", description: "Runs TLC against the declared concurrency protocol." },
  "tool-registration": { name: "Script and CLI Registration", description: "Checks that each new npm script, executable, or standalone launcher has a declared tool Capability." },
  typescript: { name: "TypeScript Strictness and Escape Hatches", description: "Checks strict compiler options and flags TypeScript syntax that bypasses type checking." },
  "unit-layout": { name: "Unit Layout and Documentation Contracts", description: "Checks declared Unit layouts, document links, shared term references, and documented public exports." },
};
