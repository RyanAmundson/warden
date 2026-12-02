import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
export const markdownSections = (text) => {
    const marked = require("marked");
    return marked.lexer(text)
        .filter((token) => token.type === "heading" && token.depth === 2)
        .map((token) => token.text);
};
const codeLabels = (items) => {
    const labels = [];
    for (const item of items) {
        const firstBlock = item.tokens[0];
        if (firstBlock?.type !== "text" && firstBlock?.type !== "paragraph")
            continue;
        const firstLabel = firstBlock.tokens?.[0];
        if (firstLabel?.type === "codespan")
            labels.push(firstLabel.text);
    }
    return labels;
};
export const markdownListLabels = (text, section) => {
    const marked = require("marked");
    const labels = [];
    let inside = false;
    for (const token of marked.lexer(text)) {
        if (token.type === "heading" && token.depth <= 2)
            inside = token.depth === 2 && token.text === section;
        if (inside && token.type === "list")
            labels.push(...codeLabels(token.items));
    }
    return labels;
};
export const markdownLinks = (text) => {
    const marked = require("marked");
    const { decodeHTMLAttribute } = require("entities");
    const links = [];
    marked.walkTokens(marked.lexer(text), (token) => {
        if (token.type === "link" || token.type === "image") {
            const { href } = token;
            links.push(decodeHTMLAttribute(href));
        }
    });
    return links;
};
export const markdownProse = (text, canonicalDefinition = false) => {
    const marked = require("marked");
    const { decodeHTML } = require("entities");
    const inlineText = (tokens) => tokens.map((token) => {
        if (token.type === "html")
            return canonicalDefinition ? token.raw : "";
        if (token.type === "image")
            return "";
        if (token.type === "br")
            return " ";
        if ("tokens" in token && Array.isArray(token.tokens))
            return inlineText(token.tokens);
        if ("text" in token && typeof token.text === "string") {
            return token.type === "codespan" ? token.text : decodeHTML(token.text);
        }
        return "";
    }).join("");
    if (canonicalDefinition)
        return [inlineText(marked.Lexer.lexInline(text))];
    const blocks = [];
    marked.walkTokens(marked.lexer(text), (token) => {
        if (token.type === "paragraph")
            blocks.push(inlineText(token.tokens ?? []));
        if (token.type === "text" && Array.isArray(token.tokens))
            blocks.push(inlineText(token.tokens));
        if (token.type === "table") {
            for (const row of [token.header, ...token.rows]) {
                for (const cell of row)
                    blocks.push(inlineText(cell.tokens));
            }
        }
    });
    return blocks;
};
export const markdownAnchors = (text) => {
    const { Marked } = require("marked");
    const { default: GithubSlugger } = require("github-slugger");
    const { parseFragment, defaultTreeAdapter } = require("parse5");
    const slugger = new GithubSlugger();
    const anchors = [];
    const renderer = new Marked({
        renderer: {
            html: ({ text }) => text.replace(/<(\/?(?:title|textarea|style|xmp|iframe|noembed|noframes|script|plaintext))(?=[\s/>])/gi, "&lt;$1"),
        },
    });
    const headingText = (node) => {
        if (defaultTreeAdapter.isTextNode(node))
            return node.value;
        return "childNodes" in node ? node.childNodes.map(headingText).join("") : "";
    };
    const visit = (node) => {
        if (defaultTreeAdapter.isElementNode(node)) {
            if (/^h[1-6]$/.test(node.tagName))
                anchors.push(slugger.slug(headingText(node).trim()));
            const name = node.tagName === "a" ? node.attrs.find((attribute) => attribute.name === "name") : undefined;
            if (name !== undefined)
                anchors.push(name.value);
        }
        if ("childNodes" in node)
            node.childNodes.forEach(visit);
    };
    visit(parseFragment(renderer.parse(text, { async: false })));
    return anchors;
};
