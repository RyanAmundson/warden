import { Fragment, h } from "../h.js";
import { useSignal } from "../bridges/use-signal.js";
import { health, lastBeat, lost, currentTime } from "../store/live.js";
import { currentRoute } from "../store/route.js";
import { Link } from "./common.js";

const EVERYDAY = [["overview", "Ring"], ["projects", "Projects"]];

const REPORTS = [["tamper", "Tamper"], ["determinism", "Determinism"]];

const QUIET = [["configuration", "Settings"], ["pack-catalog", "Pack catalog"], ["rule-catalog", "Rule catalog"], ["about", "About"]];

const current = (on) => (on ? { "aria-current": "page" } : {});

const NavList = ({ items, page, label }) => h("ul", { className: "rail-nav", "aria-label": label },
  items.map(([id, text]) => h("li", { key: id }, h(Link, { page: id, ...current(page === id) }, text))));

const ago = (seconds) => (seconds < 60 ? `${seconds} s ago` : seconds < 3600 ? `${Math.floor(seconds / 60)} min ago` : `${Math.floor(seconds / 3600)} h ago`);

const Heartbeat = () => {
  const state = useSignal(health);
  const isLost = useSignal(lost);
  const seconds = Math.max(0, Math.round((useSignal(currentTime) - useSignal(lastBeat)) / 1000));
  return h("div", { className: `beat${isLost ? " beat-lost" : ""}`, role: "status" },
    h("i", { "aria-hidden": true }),
    h("div", null, h("strong", null, isLost ? "Daemon not answering" : "Daemon live"),
      h("span", null, `Heartbeat ${ago(seconds)} · Warden ${state.data?.version ?? "–"}`)));
};

const inMenu = (page) => [...REPORTS, ...QUIET].some(([id]) => id === page);

const closeOnPick = (event) => {
  if (event.target.closest("a")) event.currentTarget.hidePopover();
};

const Menu = ({ page }) => h(Fragment, null,
  h("button", { type: "button", className: `rail-menu${inMenu(page) ? " rail-menu-here" : ""}`, "aria-label": "Menu", popoverTarget: "menu-pages" }, h("i", { "aria-hidden": true })),
  h("div", { className: "rail-rest", id: "menu-pages", popover: "auto", onClick: closeOnPick },
    h(NavList, { items: REPORTS, page, label: "Reports" }),
    h("div", { className: "rail-foot" }, h(NavList, { items: QUIET, page, label: "Settings and reference" }), h(Heartbeat))));

export const Rail = () => {
  const at = useSignal(currentRoute);
  return h("nav", { className: "rail", "aria-label": "Warden" },
    h(Link, { page: "overview", className: "brand" }, h("span", { className: "brand-mark", "aria-hidden": true }), "Warden"),
    h(NavList, { items: EVERYDAY, page: at.page, label: "Dashboard" }),
    h(Menu, { page: at.page }));
};
