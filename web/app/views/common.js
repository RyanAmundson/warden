import { useState } from "react";
import { h } from "../h.js";
import { navigate, pathFor } from "../store/route.js";
import { outcome } from "../../run-outcome.js";

const plainClick = (event) => event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;

export const Link = ({ page, params, children, ...rest }) => {
  const to = pathFor(page, params);
  const open = (event) => {
    if (!plainClick(event)) return;
    event.preventDefault();
    navigate(to);
  };
  return h("a", { href: to, onClick: open, ...rest }, children);
};

export const Tag = ({ cls, text }) => h("span", { className: `tag tag-${cls}` }, text);

export const RunTag = ({ run }) => h(Tag, outcome(run));

export const Copy = ({ text, label = "Copy" }) => {
  const [done, setDone] = useState(false);
  const copy = () => navigator.clipboard.writeText(text).then(() => setDone(true));
  return h("button", { type: "button", className: "btn btn-quiet", onClick: copy }, done ? "Copied" : label);
};

const CODE_WORD = /[/=`]|^--?[a-z]|^[0-9a-f]{7,}$|^\S+\.(?:json|ya?ml|ts|js|md)$/;

const COMMAND = /(?<![\w./-])(?:npx|warden|git|npm) [^,;]*?(?=[,;]|\s+in\s|\.\s|\.?$)/;

const codeWord = (word, key) => {
  const [, body, mark] = word.match(/^(.*?)([,.;:]?)$/);
  return CODE_WORD.test(body) ? [h("code", { key }, body), mark] : word;
};

const prose = (text, at) => text.split(/(\s+)/).flatMap((word, index) => codeWord(word, `${at}-${index}`));

export const actionWords = (text) => {
  const found = text.match(COMMAND);
  if (!found) return prose(text, "p");
  const end = found.index + found[0].length;
  return [...prose(text.slice(0, found.index), "a"), h("code", { key: "command", className: "command" }, found[0]), ...prose(text.slice(end), "b")];
};

export const NextAction = ({ text }) => text
  ? h("div", { className: "next" }, h("span", { className: "label" }, "Next action"), h("p", { className: "next-text" }, actionWords(text)), h(Copy, { text }))
  : null;

export const PageHead = ({ title, sub, children }) => h("header", { className: "page-head" },
  h("div", null, h("h1", null, title), sub ? h("p", { className: "sub" }, sub) : null),
  children ? h("div", { className: "page-actions" }, children) : null);

export const Section = ({ title, aside, children, id }) => h("section", { className: "panel", "aria-labelledby": id },
  h("div", { className: "panel-head" }, h("h2", { id }, title), aside ? h("div", { className: "panel-aside" }, aside) : null),
  children);

export const Empty = ({ children }) => h("p", { className: "empty" }, children);

export const Problem = ({ error }) => error
  ? h("div", { className: "problem", role: "alert" }, h("p", null, error.error), h(NextAction, { text: error.next }))
  : null;

export const Pending = ({ what }) => h("p", { className: "pending", role: "status" }, `Loading ${what}…`);

export const Held = ({ state, what, children }) => {
  if (state.data !== undefined) return h("div", { className: state.error ? "held stale" : "held" }, h(Problem, { error: state.error }), children(state.data));
  if (state.error) return h(Problem, { error: state.error });
  return h(Pending, { what });
};
