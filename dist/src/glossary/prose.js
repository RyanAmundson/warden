import { marked } from "marked";
import { decodeHTML } from "entities";
const hidden = new Set(["blockquote", "code", "codespan", "image", "html", "br", "space", "hr"]);
function visible(token) {
    if (hidden.has(token.type))
        return "\n";
    switch (token.type) {
        case "list": return token.items.map(visible).join("\n");
        case "table": return [token.header, ...token.rows].flatMap(row => row.map((cell) => cell.tokens.map(visible).join(""))).join("\n");
    }
    if ("tokens" in token && Array.isArray(token.tokens))
        return token.tokens.map(visible).join("");
    return "text" in token && typeof token.text === "string" ? decodeHTML(token.text) : "";
}
export function authoredProse(messages, prompt) {
    return messages.flatMap(text => marked.lexer(text).map(visible)).join("\n")
        .replace(/“([^”\n]+)”|"([^"\n]+)"/g, (whole, curly, straight) => prompt.includes(curly ?? straight) ? "\n" : whole).trim();
}
