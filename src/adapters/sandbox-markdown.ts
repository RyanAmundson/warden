import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

export const markdownSections = (text: string): string[] => {
  const marked: typeof import("marked") = require("marked");
  return marked.lexer(text)
    .filter((token): token is import("marked").Tokens.Heading => token.type === "heading" && token.depth === 2)
    .map((token) => token.text);
};

const codeLabels = (items: import("marked").Tokens.ListItem[]): string[] => {
  const labels: string[] = [];
  for (const item of items) {
    const firstBlock = item.tokens[0];
    if (firstBlock?.type !== "text" && firstBlock?.type !== "paragraph") continue;
    const firstLabel = firstBlock.tokens?.[0];
    if (firstLabel?.type === "codespan") labels.push(firstLabel.text);
  }
  return labels;
};

export const markdownListLabels = (text: string, section: string): string[] => {
  const marked: typeof import("marked") = require("marked");
  const labels: string[] = [];
  let inside = false;
  for (const token of marked.lexer(text)) {
    if (token.type === "heading" && token.depth <= 2) inside = token.depth === 2 && token.text === section;
    if (inside && token.type === "list") labels.push(...codeLabels(token.items));
  }
  return labels;
};

export const markdownLinks = (text: string): string[] => {
  const marked: typeof import("marked") = require("marked");
  const { decodeHTMLAttribute }: typeof import("entities") = require("entities");
  const links: string[] = [];
  marked.walkTokens(marked.lexer(text), (token) => {
    if (token.type === "link" || token.type === "image") {
      const { href } = token;
      links.push(decodeHTMLAttribute(href));
    }
  });
  return links;
};

export const markdownProse = (text: string, canonicalDefinition = false): string[] => {
  const marked: typeof import("marked") = require("marked");
  const { decodeHTML }: typeof import("entities") = require("entities");
  type Token = import("marked").Token;
  const inlineText = (tokens: Token[]): string => tokens.map((token) => {
    if (token.type === "html") return canonicalDefinition ? token.raw : "";
    if (token.type === "image") return "";
    if (token.type === "br") return " ";
    if ("tokens" in token && Array.isArray(token.tokens)) return inlineText(token.tokens);
    if ("text" in token && typeof token.text === "string") {
      return token.type === "codespan" ? token.text : decodeHTML(token.text);
    }
    return "";
  }).join("");
  if (canonicalDefinition) return [inlineText(marked.Lexer.lexInline(text))];
  const blocks: string[] = [];
  marked.walkTokens(marked.lexer(text), (token) => {
    if (token.type === "paragraph") blocks.push(inlineText(token.tokens ?? []));
    if (token.type === "text" && Array.isArray(token.tokens)) blocks.push(inlineText(token.tokens));
    if (token.type === "table") {
      for (const row of [token.header, ...token.rows]) {
        for (const cell of row) blocks.push(inlineText(cell.tokens));
      }
    }
  });
  return blocks;
};

export const markdownAnchors = (text: string): string[] => {
  const { Marked }: typeof import("marked") = require("marked");
  const { default: GithubSlugger }: typeof import("github-slugger") = require("github-slugger");
  const { parseFragment, defaultTreeAdapter }: typeof import("parse5") = require("parse5");
  type Node = import("parse5").DefaultTreeAdapterTypes.Node;
  const slugger = new GithubSlugger();
  const anchors: string[] = [];
  const renderer = new Marked({
    renderer: {
      html: ({ text }) => text.replace(/<(\/?(?:title|textarea|style|xmp|iframe|noembed|noframes|script|plaintext))(?=[\s/>])/gi, "&lt;$1"),
    },
  });
  const headingText = (node: Node): string => {
    if (defaultTreeAdapter.isTextNode(node)) return node.value;
    return "childNodes" in node ? node.childNodes.map(headingText).join("") : "";
  };
  const visit = (node: Node): void => {
    if (defaultTreeAdapter.isElementNode(node)) {
      if (/^h[1-6]$/.test(node.tagName)) anchors.push(slugger.slug(headingText(node).trim()));
      const name = node.tagName === "a" ? node.attrs.find((attribute) => attribute.name === "name") : undefined;
      if (name !== undefined) anchors.push(name.value);
    }
    if ("childNodes" in node) node.childNodes.forEach(visit);
  };
  visit(parseFragment(renderer.parse(text, { async: false })));
  return anchors;
};
