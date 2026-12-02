import type { Linter } from "eslint";

export const NO_COMMENTS = "warden/no-comments";

export const NO_SUPPRESSIONS = "warden/no-suppressions";

export const BOM = /^\uFEFF/;

const annotatedLine = (lines: string[]): string | undefined => {
  let inBlock = false;
  for (const line of lines) {
    const text = line.trim();
    if (inBlock || text.startsWith("/*")) {
      inBlock = !text.slice(inBlock ? 0 : 2).includes("*/");
      continue;
    }
    if (text !== "" && !text.startsWith("//")) return line;
  }
  return undefined;
};

const joined = (before: string, after: string): string => {
  const head = before.trimEnd();
  const tail = after.trimStart();
  if (head === "") return `${before}${tail}`;
  if (tail === "" || /[([]$/.test(head) || /^[)\],;.]/.test(tail)) return `${head}${tail}`;
  return `${head} ${tail}`;
};

const hiddenRules = (removed: string): string[] => {
  const body = removed.replace(/^\/[/*]/, "").replace(/\*\/$/, "");
  const rest = /^\s*eslint-(?:disable|enable)(?:-next-line|-line)?(?=\s|$)(.*)$/s.exec(body)?.[1] ?? "";
  return (rest.split("--")[0] ?? "").split(",").map((r) => r.trim()).filter((r) => r !== "");
};

const HINTS: Record<string, (removed: string) => string> = {
  [NO_COMMENTS]: () => "Put any meaning in a name.",
  [NO_SUPPRESSIONS]: (removed) => {
    const named = hiddenRules(removed);
    if (named.length > 0) return `Fix the ${named.join(", ")} problem it hid.`;
    if (/@ts-(?:ignore|expect-error|nocheck)/.test(removed)) return "Fix the type error it hid.";
    return "Fix the rule it hid.";
  },
};

const offsetIn = (lines: string[], line: number, column: number): number =>
  lines.slice(0, line - 1).reduce((n, l) => n + l.length + 1, 0) + column - 1;

const endsAt = (lines: string[], line: number, column: number | undefined): number =>
  offsetIn(lines, line, column ?? (lines[line - 1] ?? "").length + 1);

const wholeLine = (lines: string[], id: string, m: Linter.LintMessage, endLine: number): string => {
  const annotated = id === NO_SUPPRESSIONS ? annotatedLine(lines.slice(endLine)) : undefined;
  if (annotated !== undefined) return annotated.trimEnd();
  return endLine === m.line ? "Delete this line." : `Delete lines ${m.line} to ${endLine}.`;
};

export const rewrite = (source: string, m: Linter.LintMessage, id: string): string | undefined => {
  const hint = HINTS[id];
  if (hint === undefined) return undefined;
  const lines = source.split("\n");
  const endLine = m.endLine ?? m.line;
  const from = offsetIn(lines, m.line, m.column);
  const to = endsAt(lines, endLine, m.endColumn);
  const removed = source.slice(from, to);
  if (!/^(\/\/|\/\*)/.test(removed)) return undefined;
  const before = (lines[m.line - 1] ?? "").slice(0, m.column - 1);
  const after = source.slice(to).split("\n")[0] ?? "";
  if (before.trim() === "" && after.trim() === "") return `${wholeLine(lines, id, m, endLine)}\n${hint(removed)}`;
  return `${joined(before, after).trimEnd()}\n${hint(removed)}`;
};

export const shippedDoThis = (shipped: Set<string>, id: string, message: string): string | undefined => {
  const at = message.indexOf(". ");
  return shipped.has(id.slice(0, id.indexOf("/"))) && at !== -1 ? message.slice(at + 2) : undefined;
};

export const doThisFor = (doThis: string | undefined): { doThis?: string } => (doThis === undefined ? {} : { doThis });
