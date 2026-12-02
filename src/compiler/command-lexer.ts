type Token = { word: string } | { op: string } | { sub: string } | { unresolved: string };

interface Lexer {
  text: string;
  out: Token[];
  word: string | undefined;
  drop: boolean;
}

const closing = (text: string, open: number): number => {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const c = text[i];
    if (c === "\\") i++;
    else if (c === "'") {
      const close = text.indexOf("'", i + 1);
      if (close === -1) return -1;
      i = close;
    } else if (c === "(") depth++;
    else if (c === ")" && --depth === 0) return i;
  }
  return -1;
};

const endWord = (x: Lexer): void => {
  if (x.word !== undefined) {
    if (!x.drop) x.out.push({ word: x.word });
    x.drop = false;
  }
  x.word = undefined;
};

const backtickSub = (x: Lexer, i: number): number => {
  let j = i + 1;
  while (j < x.text.length && x.text[j] !== "`") j += x.text[j] === "\\" ? 2 : 1;
  x.out.push(j >= x.text.length ? { unresolved: x.text.slice(i) } : { sub: x.text.slice(i + 1, j) });
  return j;
};

const substitute = (x: Lexer, i: number): number => {
  x.word = `${x.word ?? ""}$`;
  if (x.text[i] === "`") return backtickSub(x, i);
  const j = closing(x.text, i + 1);
  if (j === -1) {
    x.out.push({ unresolved: x.text.slice(i) });
    return x.text.length;
  }
  if (x.text[i + 2] === "(") {
    if (/\$\(|`/.test(x.text.slice(i + 3, j - 1))) x.out.push({ unresolved: x.text.slice(i, j + 1) });
    return j;
  }
  x.out.push({ sub: x.text.slice(i + 2, j) });
  return j;
};

const singleQuoted = (x: Lexer, i: number): number => {
  const close = x.text.indexOf("'", i + 1);
  const stop = close === -1 ? x.text.length : close;
  x.word = (x.word ?? "") + x.text.slice(i + 1, stop);
  return stop;
};

const quotedChar = (x: Lexer, j: number): number => {
  const c = x.text[j] ?? "";
  if (c === "\\") {
    x.word = (x.word ?? "") + (x.text[++j] ?? "");
    return j;
  }
  if (c === "`" || (c === "$" && x.text[j + 1] === "(")) return substitute(x, j);
  x.word = (x.word ?? "") + c;
  return j;
};

const doubleQuoted = (x: Lexer, i: number): number => {
  let j = i + 1;
  for (; j < x.text.length && x.text[j] !== '"'; j++) j = quotedChar(x, j);
  x.word = x.word ?? "";
  return j;
};

const escaped = (x: Lexer, i: number): number => {
  x.word = (x.word ?? "") + (x.text[i + 1] ?? "");
  return i + 1;
};

const quotedEnd = (x: Lexer, c: string, i: number): number | undefined => {
  if (c === "'") return singleQuoted(x, i);
  if (c === '"') return doubleQuoted(x, i);
  if (c === "\\") return escaped(x, i);
  if (c === "`" || (c === "$" && x.text[i + 1] === "(")) return substitute(x, i);
  return undefined;
};

const commentEnd = (text: string, i: number): number => {
  while (i + 1 < text.length && text[i + 1] !== "\n") i++;
  return i;
};

const redirect = (x: Lexer, i: number): number => {
  if (x.word !== undefined && /^\d+$/.test(x.word)) x.word = undefined;
  endWord(x);
  if (x.text[i] === "<" && x.text[i + 1] === "<" && x.text[i + 2] !== "<") x.out.push({ unresolved: "a here-document" });
  while (/[<>&|]/.test(x.text[i + 1] ?? "")) i++;
  x.drop = true;
  return i;
};

export const lex = (text: string): Token[] => {
  const x: Lexer = { text, out: [], word: undefined, drop: false };
  for (let i = 0; i < text.length; i++) {
    const c = text.charAt(i);
    const quoted = quotedEnd(x, c, i);
    if (quoted !== undefined) i = quoted;
    else if (c === "#" && x.word === undefined) i = commentEnd(text, i);
    else if (c === "<" || c === ">") i = redirect(x, i);
    else if ("\n;&|()".includes(c)) {
      endWord(x);
      x.drop = false;
      x.out.push({ op: c });
    } else if (/\s/.test(c)) endWord(x);
    else x.word = (x.word ?? "") + c;
  }
  endWord(x);
  return x.out;
};
