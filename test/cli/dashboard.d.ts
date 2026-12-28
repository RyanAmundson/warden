declare module "*web/app/views/key.js" {
  export const Key: (props: Record<string, unknown>) => import("react").ReactElement;
  export const toothDepth: (run: Record<string, unknown>) => number;
  export const capColor: (project: string, names: string[]) => string;
}

declare module "*web/app/views/runs.js" {
  export const filterRuns: <T>(runs: T[], filters: Record<string, string>) => T[];
}

declare module "*web/app/views/run.js" {
  export const runMessage: (run: Record<string, unknown>) => string[];
  export const streakOf: <T>(runs: T[], run: T) => T[];
}

declare module "*web/app/views/overview.js" {
  export const groupRuns: <T>(stream: T[]) => { runs: T[] }[];
  export const OverviewPage: () => import("react").ReactElement;
}

declare module "*web/app/views/checkouts.js" {
  export const versusMain: (here?: { status: string }, main?: { status: string }) => string | undefined;
}

declare module "*web/app/views/common.js" {
  export const actionWords: (text: string) => import("react").ReactNode[];
}

declare module "*web/app/views/catalog.js" {
  type Rule = Awaited<ReturnType<typeof import("../../src/cli/packs.js").bundledRuleCatalog>>["rules"][number];
  export const matchingRules: (rules: Rule[], view: { selected: Record<string, string>; query: string; sort: { key: string; direction: string } }) => Rule[];
  export const ruleLocations: (rule: Rule) => string;
  export const ruleKey: (rule: Rule) => string;
}
