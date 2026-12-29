import { lex } from "../compiler/command-lexer.js";
import type { Command } from "../compiler/command-files.js";
import { ASSIGNMENT, unwrap } from "../compiler/command-wrappers.js";
import { basename } from "node:path";

export interface SimpleCommand {
  words: string[];
  assignments: string[];
  piped: boolean;
}

const HEREDOC = /<<-?\s*(['"]?)(\w+)\1([^\n]*)\n(?:.*?\n)??[ \t]*\2[ \t]*(?=\n|$)/gs;

const KEYWORDS = new Set(["if", "then", "else", "elif", "while", "until", "do", "!", "{"]);

const SHELLS = new Set(["sh", "bash", "zsh", "dash"]);

const loose = (): Command => ({
  w: { root: "/", realRoot: "/", scripts: {}, out: {}, strict: false, listed: new Set(), strictScripts: new Set(), nodeModules: new Set(), owner: { file: "", id: "" } },
  cwd: "/",
  form: "",
});

const strip = (found: SimpleCommand): string[] => {
  const { assignments } = found;
  let rest = found.words;
  for (;;) {
    const [head] = rest;
    if (head === undefined) return rest;
    if (ASSIGNMENT.test(head)) assignments.push(head);
    if (ASSIGNMENT.test(head) || KEYWORDS.has(head)) {
      rest = rest.slice(1);
      continue;
    }
    if (head === "xargs") found.piped = true;
    if (head === "env") assignments.push(...rest.filter((word) => ASSIGNMENT.test(word)));
    const inner = unwrap(loose(), rest) ?? [];
    if (inner.length === rest.length) return rest;
    rest = inner;
  }
};

const script = (words: string[]): string | undefined => {
  if (!SHELLS.has(basename(words[0] ?? ""))) return undefined;
  const flag = words.findIndex((word) => /^-[a-z]*c$/.test(word));
  return flag === -1 ? undefined : words[flag + 1];
};

const simple = (words: string[]): SimpleCommand[] => {
  const found: SimpleCommand = { words, assignments: [], piped: false };
  const rest = strip(found);
  const inner = script(rest);
  return inner === undefined ? [{ ...found, words: rest }] : [{ ...found, words: [] }, ...simpleCommands(inner)];
};

export function simpleCommands(source: string): SimpleCommand[] {
  const found: SimpleCommand[] = [];
  let words: string[] = [];
  let array = false;
  const flush = (): void => {
    if (words.length > 0 && !array) found.push(...simple(words));
    words = [];
  };
  const operator = (op: string): void => {
    const opensArray = op === "(" && /^\w+\+?=$/.test(words.at(-1) ?? "");
    flush();
    array = opensArray || (array && op !== ")");
  };
  for (const token of lex(source.replace(HEREDOC, "$3"))) {
    if ("word" in token) words.push(token.word);
    else if ("sub" in token) found.push(...simpleCommands(token.sub));
    else if ("op" in token) operator(token.op);
  }
  flush();
  return found;
}
