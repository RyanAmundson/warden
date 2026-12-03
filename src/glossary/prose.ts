import { marked, type Token, type Tokens } from "marked";
import { decodeHTML } from "entities";

function visible(token: Token): string {
  switch (token.type) {
    case "blockquote": case "code": case "codespan": case "image": case "html": return "\n";
    case "br": case "space": case "hr": return "\n";
    case "list": return token.items.map(visible).join("\n");
    case "table": return [token.header, ...token.rows].flatMap(row => row.map((cell: Tokens.TableCell) => cell.tokens.map(visible).join(""))).join("\n");
  }
  if ("tokens" in token && Array.isArray(token.tokens)) return token.tokens.map(visible).join("");
  return "text" in token && typeof token.text === "string" ? decodeHTML(token.text) : "";
}

export function authoredProse(messages: string[], prompt: string): string {
  return messages.flatMap(text => marked.lexer(text).map(visible)).join("\n")
    .replace(/“([^”\n]+)”|"([^"\n]+)"/g, (whole: string, curly: string | undefined, straight: string) => prompt.includes(curly ?? straight) ? "\n" : whole).trim();
}
