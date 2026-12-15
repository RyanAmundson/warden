import { h } from "../h.js";
import { useResource } from "../bridges/use-resource.js";
import { Link, Section, Tag } from "./common.js";
import { plural } from "../../dashboard-format.js";

const FAILING = new Set(["Findings", "Could not run", "Timed out"]);

const failing = (result) => FAILING.has(result?.status);

const ONLY_HERE = "Only in this worktree";
const ALSO_MAIN = "Also failing on main";
const FIXED_HERE = "Fixed here, not on main yet";

export const versusMain = (here, main) => {
  if (failing(here)) return failing(main) ? ALSO_MAIN : ONLY_HERE;
  return failing(main) && here ? FIXED_HERE : undefined;
};

export const ComparedTag = ({ here, main }) => {
  const text = versusMain(here, main);
  return text ? h(Tag, { cls: text === ONLY_HERE ? "block" : "idle", text }) : null;
};

const enabledCheckIds = (checks) => new Set(checks.packs.filter((pack) => pack.on)
  .flatMap(({ id }) => checks.details.find((entry) => entry.id === id)?.checks.map((rule) => rule.id) ?? []));

const checkoutState = (checkout, count) => {
  if (count) return { cls: "err", text: plural(count, "failing check") };
  return checkout.checked ? { cls: "pass", text: "Passing" } : { cls: "idle", text: "No runs yet" };
};

const CheckoutLink = ({ checkout, project, selected, enabled }) => {
  const count = checkout.failing.filter((id) => enabled.has(id)).length;
  const params = checkout.main ? { project } : { project, root: checkout.root };
  return h("li", null, h(Link, { page: "project", params, title: checkout.root, ...(checkout.root === selected ? { "aria-current": "true" } : {}) },
    h("strong", null, checkout.main ? `${checkout.label} (main checkout)` : checkout.label), h(Tag, checkoutState(checkout, count))));
};

const Comparison = ({ checks, enabled }) => {
  if (!checks.mainResults) return null;
  const counts = new Map();
  for (const id of enabled) {
    const text = versusMain(checks.results[id], checks.mainResults[id]);
    if (text) counts.set(text, (counts.get(text) ?? 0) + 1);
  }
  const parts = [ONLY_HERE, ALSO_MAIN, FIXED_HERE].map((text) => `${counts.get(text) ?? 0} ${text.charAt(0).toLowerCase()}${text.slice(1)}`);
  return h("p", { className: "sub checkout-compare" }, `Compared with the main checkout: ${parts.join(" · ")}.`);
};

export const CheckoutSwitcher = ({ checks, project }) => {
  if (!checks.checkouts?.length) return null;
  const enabled = enabledCheckIds(checks);
  return h(Section, { id: "checkouts", title: "Watched checkouts", aside: plural(checks.checkouts.length, "checkout") },
    h("ul", { className: "checkout-list" }, checks.checkouts.map((checkout) => h(CheckoutLink, { key: checkout.root, checkout, project, selected: checks.checkout, enabled }))),
    h(Comparison, { checks, enabled }));
};

const isMain = (entry, root) => entry.repositories?.some(({ repo }) => repo === `${root}/.git`);

const byMainFirst = (entry) => (a, b) => Number(isMain(entry, b)) - Number(isMain(entry, a)) || a.localeCompare(b);

const CheckoutItem = ({ entry, root, selected }) => {
  const main = isMain(entry, root);
  const current = main ? !selected : root === selected;
  return h("li", null, h(Link, { page: "project", params: main ? { project: entry.project } : { project: entry.project, root }, title: root, ...(current ? { "aria-current": "page" } : {}) },
    main ? "main checkout" : root.split("/").at(-1)));
};

export const CheckoutNav = ({ project, selected }) => {
  const state = useResource("/api/projects?view=directory");
  const entry = state.data?.projects?.find((p) => p.project === project);
  if (!entry || entry.roots.length < 2) return null;
  return h("ul", { className: "checkout-nav", "aria-label": `${project} checkouts` },
    [...entry.roots].sort(byMainFirst(entry)).map((root) => h(CheckoutItem, { key: root, entry, root, selected })));
};
